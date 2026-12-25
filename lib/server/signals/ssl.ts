import tls from "node:tls";
import { isIP } from "node:net";

import {
  describeCertificateProblem,
  otherSiteCertificateNote,
  STAYS_ON_HTTP_CERTIFICATE_NOTE,
} from "@/lib/domain/certificate";
import { getRegistrableDomain } from "@/lib/domain/registrable-domain";
import type { RedirectData, SSLData } from "@/lib/domain/types";
import { bareHostname } from "@/lib/domain/url";
import {
  checkFailureMessage,
  type CheckFailureOptions,
} from "@/lib/server/client-error";
import { errorCode } from "@/lib/server/http";
import {
  assertPublicNetworkTarget,
  isNoRouteError,
  NO_ROUTE_MESSAGE,
  selectPublicProbeAddresses,
} from "@/lib/server/public-network-target";

export type TlsProbeTarget =
  | {
      hostname: string;
      port: number;
      /** The chain stayed on plain HTTP: ask the link's own 443. */
      offered?: true;
    }
  /** The chain answered and never reached HTTPS: no certificate in its path. */
  | { skip: "no-https" }
  /** The chain answered, then stopped before it reached HTTPS. */
  | { skip: "chain-stopped" };

/**
 * Where the TLS probe reads a certificate:
 * - an https: link: its own host and port;
 * - an http: link: the first HTTPS address its redirect chain reached;
 * - a chain that stayed on HTTP: the link's own 443 (`offered`), where
 *   browsers that try HTTPS first ask, unless the link names its port;
 * - a chain that answered, then stopped: none, since it never showed which
 *   certificate comes next;
 * - a chain that never answered: the link's own host, because a site that
 *   answers only over TLS still counts as answering.
 * Never port 80, where a web server answers a TLS hello with plain HTTP. An
 * explicit :0 stays 0, the endpoint the redirect probe uses.
 */
export function getTlsProbeTarget(
  url: string,
  chain?: RedirectData | null,
): TlsProbeTarget {
  const target = new URL(url);
  if (target.protocol === "http:" && chain) {
    const firstHttps = [...chain.hops.map((hop) => hop.url), chain.finalUrl]
      .map((value) => URL.parse(value))
      .find((candidate) => candidate?.protocol === "https:");
    if (firstHttps) {
      return endpointOf(firstHttps);
    }
    if (chain.reachable) {
      return target.port === ""
        ? { ...endpointOf(target), offered: true }
        : { skip: "no-https" };
    }
    if (chain.hops.length > 0) {
      return { skip: "chain-stopped" };
    }
  }

  return endpointOf(target);
}

function endpointOf(target: URL) {
  return {
    hostname: bareHostname(target),
    port: target.port === "" ? 443 : Number(target.port),
  };
}

/** Aggregate budget across every probed address. */
const SSL_SIGNAL_BUDGET_MS = 12_000;
const SSL_PROBE_TIMEOUT_MS = 8_000;
/**
 * A plain-HTTP link's own 443 (`offered`): Chrome gives an HTTPS upgrade
 * 3 seconds before it falls back to HTTP, so the probe waits no longer.
 */
const OFFERED_PROBE_BUDGET_MS = 3_000;

/** `redirects` is the scan's shared redirect run, so the link opens once. */
export async function runSslSignal(
  url: string,
  signal?: AbortSignal,
  scanId?: string,
  redirects?: () => Promise<RedirectData>,
): Promise<SSLData> {
  const chain =
    redirects && new URL(url).protocol === "http:"
      ? await redirects().catch(() => null)
      : null;
  const probeTarget = getTlsProbeTarget(url, chain);
  if ("skip" in probeTarget) {
    return probeTarget.skip === "no-https"
      ? createNoHttpsSslData()
      : createUnavailableSslData(
          "The redirects stopped before reaching HTTPS, so there was no certificate to read.",
        );
  }

  const result = await probeEndpoint(
    probeTarget.hostname,
    probeTarget.port,
    url,
    signal,
    scanId,
    probeTarget.offered ? OFFERED_PROBE_BUDGET_MS : SSL_SIGNAL_BUDGET_MS,
  );
  if (probeTarget.offered) {
    // Browsers fall back to HTTP when 443 offers no certificate they accept
    // (refused, no TLS, an error, too slow), so the visitor never meets it:
    // not scored, and not lost coverage.
    return result.available &&
      (result.validationState === "trusted" ||
        result.validationState === "warning")
      ? {
          ...result,
          observations: [
            STAYS_ON_HTTP_CERTIFICATE_NOTE,
            ...result.observations,
          ],
        }
      : createNoHttpsSslData();
  }
  // The certificate of the site an http:// link moves to: say whose it is,
  // and let nothing pair its age with the link's own domain (`otherSite`).
  const linkSite = getRegistrableDomain(bareHostname(url));
  const probedSite = getRegistrableDomain(probeTarget.hostname);
  if (!result.available || probedSite === linkSite) {
    return result;
  }
  const problem = describeCertificateProblem({
    ...result,
    otherSite: probedSite,
  });
  return {
    ...result,
    ...(problem ? { problem } : {}),
    otherSite: probedSite,
    observations: [
      otherSiteCertificateNote(probedSite),
      ...result.observations,
    ],
  };
}

async function probeEndpoint(
  hostname: string,
  port: number,
  url: string,
  signal: AbortSignal | undefined,
  scanId: string | undefined,
  budgetMs: number,
): Promise<SSLData> {
  const deadline = Date.now() + budgetMs;
  const publicTarget = await assertPublicNetworkTarget(hostname, {
    signal,
    timeoutMs: Math.max(0, deadline - Date.now()),
  });

  if (!publicTarget.ok) {
    return createUnavailableSslData(publicTarget.error);
  }
  const probeAddresses = selectPublicProbeAddresses(publicTarget.resolution);

  let lastResult: SSLData | null = null;
  // An unexpected failure on one address is lost coverage even when the
  // next address merely refuses or times out; only a certificate clears it.
  let unexpectedFailure: SSLData | null = null;
  let noRoute = false;

  for (const probeAddress of probeAddresses) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal?.aborted) {
      break;
    }

    const result = await runSslProbe(
      // As resolved: without a trailing dot, which some servers refuse as
      // a TLS server name.
      publicTarget.resolution.hostname,
      port,
      probeAddress,
      Math.min(SSL_PROBE_TIMEOUT_MS, remaining),
      { correlationId: scanId, redact: [url, hostname] },
      signal,
    );
    // Never probed: another address's answer stands.
    if (result === "no-route") {
      noRoute = true;
      continue;
    }
    if (result.available) {
      return result;
    }
    if (result.probeFailed) {
      unexpectedFailure ??= result;
    }
    lastResult = result;
  }

  return (
    unexpectedFailure ??
    lastResult ??
    (noRoute
      ? { ...createUnavailableSslData(NO_ROUTE_MESSAGE), probeFailed: true }
      : createUnavailableSslData(
          "The TLS probe failed for every resolved address.",
        ))
  );
}

function runSslProbe(
  hostname: string,
  port: number,
  probeAddress: string,
  timeoutMs: number,
  failureLog: ProbeFailureLog,
  signal?: AbortSignal,
): Promise<SSLData | "no-route"> {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: probeAddress,
      port,
      servername: isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: false,
    });

    const onAbort = () => {
      socket.destroy();
      resolve(
        createUnavailableSslData(
          "The TLS probe was cancelled before it completed.",
        ),
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    // Wall-clock time: `socket.setTimeout` measures silence, so it starts
    // over at every step of the connection. It runs until the socket
    // closes, so a host that never closes its side is dropped too.
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(
        createUnavailableSslData(
          "The host did not complete a TLS handshake before the timeout.",
        ),
      );
    }, timeoutMs);
    socket.once("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });

    let handshakeDone = false;
    socket.once("secureConnect", () => {
      handshakeDone = true;
      const certificate = socket.getPeerCertificate();
      socket.end();

      if (!certificate || Object.keys(certificate).length === 0) {
        resolve(
          createUnavailableSslData(
            "The endpoint did not present a TLS certificate.",
          ),
        );
        return;
      }

      const validTo = parseCertificateTime(certificate.valid_to);
      const validFrom = parseCertificateTime(certificate.valid_from);
      // Whole days left; below zero from the moment it expires.
      const daysRemaining = validTo
        ? Math.floor((Date.parse(validTo) - Date.now()) / (1000 * 60 * 60 * 24))
        : null;
      const issuerCommonName = normalizeCertificateName(certificate.issuer?.CN);
      const subjectCommonName = normalizeCertificateName(
        certificate.subject?.CN,
      );
      const authorizationError =
        typeof socket.authorizationError === "string"
          ? socket.authorizationError
          : null;
      const selfSigned =
        issuerCommonName !== null && issuerCommonName === subjectCommonName;
      const validationState = getValidationState(
        authorizationError,
        daysRemaining,
        selfSigned,
      );

      const facts = {
        validationState,
        authorizationError,
        validTo,
        daysRemaining,
        selfSigned,
      };
      // Plain words for the row and Summary; the code stays in
      // `authorizationError` and never reaches a sentence.
      const problem = describeCertificateProblem(facts);
      resolve({
        ...facts,
        ...(problem ? { problem } : {}),
        protocol: socket.getProtocol() ?? "unknown",
        available: true,
        authorized:
          validationState === "trusted" || validationState === "warning",
        issuer: issuerCommonName,
        subject: subjectCommonName,
        validFrom,
        fingerprint256: certificate.fingerprint256 ?? null,
        observations: buildSslObservations(facts, problem),
      });
    });

    socket.once("error", (error) => {
      socket.destroy();
      // The certificate was read; a server that wanted one from us too
      // hangs up after the handshake.
      if (handshakeDone) {
        return;
      }
      if (isNoRouteError(error)) {
        resolve("no-route");
        return;
      }
      resolve(describeTlsFailure(error, port, failureLog));
    });
  });
}

/**
 * A certificate date as an ISO time; null when it is absent or unreadable
 * (OpenSSL prints "Bad time value" for a malformed one).
 */
function parseCertificateTime(value: string | undefined): string | null {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/**
 * Notes beside the certificate fields. Plain sentences only; a problem
 * (expired included) is the row's own finding (`problem`), not repeated.
 */
function buildSslObservations(
  facts: Parameters<typeof describeCertificateProblem>[0],
  problem: string | null,
) {
  const observations: string[] = [];

  if (facts.validationState === "warning" && facts.authorizationError) {
    observations.push(
      "The certificate chain could not be fully verified from the scanning runtime.",
    );
  }

  if (
    !problem &&
    facts.daysRemaining !== null &&
    facts.daysRemaining >= 0 &&
    facts.daysRemaining < 14
  ) {
    observations.push("The certificate expires within the next 14 days.");
  }

  return observations;
}

/**
 * A plain-HTTP link whose redirects never reach HTTPS, and whose own host
 * offers no certificate a browser accepts on 443 (or that names its port):
 * there is no certificate in its path. An answer, not lost coverage: the
 * cell reads "didn't apply", and the result stays complete and cacheable.
 */
function createNoHttpsSslData(): SSLData {
  return {
    ...createUnavailableSslData(
      "This link never moves to HTTPS, so there's no certificate to check.",
    ),
    noHttps: true,
  };
}

function createUnavailableSslData(message: string): SSLData {
  return {
    protocol: null,
    available: false,
    validationState: "unavailable",
    authorized: false,
    authorizationError: null,
    issuer: null,
    subject: null,
    validFrom: null,
    validTo: null,
    daysRemaining: null,
    selfSigned: false,
    fingerprint256: null,
    observations: [message],
  };
}

function getValidationState(
  authorizationError: string | null,
  daysRemaining: number | null,
  selfSigned: boolean,
): SSLData["validationState"] {
  if (daysRemaining !== null && daysRemaining < 0) {
    return "invalid";
  }

  if (
    selfSigned ||
    authorizationError === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    authorizationError === "SELF_SIGNED_CERT_IN_CHAIN"
  ) {
    return "untrusted";
  }

  if (!authorizationError) {
    return "trusted";
  }

  if (
    authorizationError === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" ||
    authorizationError === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
  ) {
    return "warning";
  }

  return "invalid";
}

const TLS_FAILURE_SUMMARIES: Record<string, (port: number) => string> = {
  ECONNREFUSED: (port) => `The host refused a TLS connection on port ${port}.`,
  ECONNRESET: () =>
    "The TLS connection was reset before the handshake completed.",
  ETIMEDOUT: () => "The TLS probe timed out before the host responded.",
  // Plain HTTP (or another protocol) on the port: the host answered, just
  // not with TLS. A finding about the endpoint, not a probe failure.
  ERR_SSL_WRONG_VERSION_NUMBER: (port) =>
    `The host answered on port ${port} without TLS.`,
  ERR_SSL_PACKET_LENGTH_TOO_LONG: (port) =>
    `The host answered on port ${port} without TLS.`,
};

type ProbeFailureLog = Pick<CheckFailureOptions, "correlationId" | "redact">;

function describeTlsFailure(
  error: unknown,
  port: number,
  failureLog: ProbeFailureLog,
): SSLData {
  const summary = TLS_FAILURE_SUMMARIES[errorCode(error)];
  if (summary) {
    return createUnavailableSslData(summary(port));
  }

  return {
    ...createUnavailableSslData(
      checkFailureMessage(error, {
        ...failureLog,
        summary: "The TLS probe failed unexpectedly.",
        logEvent: "ssl.probe_failed",
      }),
    ),
    probeFailed: true,
  };
}

function normalizeCertificateName(
  value: string | string[] | undefined,
): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}
