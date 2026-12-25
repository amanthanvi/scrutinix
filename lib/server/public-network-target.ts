import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { isBlockedNetworkAddress } from "@/lib/domain/blocked-address";

export interface PublicNetworkTargetResolution {
  hostname: string;
  addresses: string[];
}

export type PublicNetworkTargetResult =
  | {
      ok: true;
      resolution: PublicNetworkTargetResolution;
    }
  | {
      ok: false;
      error: string;
    };

export interface PublicNetworkTargetOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const BLOCKED_TARGET_MESSAGE =
  "The active network probe was blocked because the target resolves to a private, local, multicast, or reserved network address.";
const DNS_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Every address must be public. Connect to an address this returns, never
 * to the hostname again: a second DNS answer could name a private one.
 */
export async function assertPublicNetworkTarget(
  urlOrHostname: string | URL,
  options: PublicNetworkTargetOptions = {},
): Promise<PublicNetworkTargetResult> {
  const hostname = normalizeHostname(
    urlOrHostname instanceof URL
      ? urlOrHostname.hostname
      : extractHostname(urlOrHostname),
  );

  if (!hostname) {
    return {
      ok: false,
      error:
        "The active network probe was blocked because the target hostname is empty.",
    };
  }

  const literalVersion = isIP(hostname);
  if (literalVersion !== 0) {
    return createResult(hostname, [hostname]);
  }

  let records: Array<{ address: string }>;

  const aborted = Symbol("DNS lookup aborted");
  const timedOut = Symbol("DNS lookup timed out");
  let onAbort: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const interruptionPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(aborted);
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    timeout = setTimeout(
      () => reject(timedOut),
      Math.max(0, options.timeoutMs ?? DNS_LOOKUP_TIMEOUT_MS),
    );
  });

  try {
    records = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      interruptionPromise,
    ]);
  } catch (error) {
    if (error === aborted) {
      return {
        ok: false,
        error:
          "The hostname resolution was cancelled before the active network probe could start.",
      };
    }

    if (error === timedOut) {
      return {
        ok: false,
        error:
          "The hostname resolution exceeded the active network probe time budget.",
      };
    }

    return {
      ok: false,
      error: "The hostname could not be resolved for the active network probe.",
    };
  } finally {
    if (onAbort) {
      options.signal?.removeEventListener("abort", onAbort);
    }
    if (timeout) {
      clearTimeout(timeout);
    }
  }

  const addresses = records.map((record) => record.address);
  if (addresses.length === 0) {
    return {
      ok: false,
      error:
        "The hostname did not resolve to an address for the active network probe.",
    };
  }

  return createResult(hostname, addresses);
}

export { isBlockedNetworkAddress };

function createResult(
  hostname: string,
  addresses: string[],
): PublicNetworkTargetResult {
  const blockedAddress = addresses.find((address) =>
    isBlockedNetworkAddress(address),
  );

  if (blockedAddress) {
    return {
      ok: false,
      error: `${BLOCKED_TARGET_MESSAGE} Blocked address: ${blockedAddress}.`,
    };
  }

  return {
    ok: true,
    resolution: {
      hostname,
      addresses,
    },
  };
}

function extractHostname(value: string) {
  try {
    return new URL(value).hostname;
  } catch {
    return value;
  }
}

function normalizeHostname(hostname: string) {
  const trimmed = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
}

/**
 * Socket errors that mean this machine has no way to the address (often an
 * IPv6 address and no IPv6 network), not that the site turned us away.
 */
const NO_ROUTE_CODES = new Set([
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
]);

/** Shown only when no other address of the host gave a reason of its own. */
export const NO_ROUTE_MESSAGE =
  "Our server had no network route to the host's address.";

export function isNoRouteError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    NO_ROUTE_CODES.has(error.code)
  );
}

/**
 * Cap active probes at one IPv4 plus one IPv6 address. Hosts with many A
 * records would otherwise multiply per-address timeouts into minutes of
 * probing for no additional evidence.
 */
export function selectPublicProbeAddresses(
  resolution: PublicNetworkTargetResolution,
) {
  const ipv4 = resolution.addresses.find((address) => isIP(address) === 4);
  const ipv6 = resolution.addresses.find((address) => isIP(address) === 6);
  return [ipv4, ipv6].filter((address): address is string => Boolean(address));
}
