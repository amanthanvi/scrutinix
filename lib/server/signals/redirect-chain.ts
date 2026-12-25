import http from "node:http";
import https from "node:https";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

import { analyzePageContent } from "@/lib/domain/content-analysis";
import { REDIRECT_STATUSES } from "@/lib/domain/signal-severity";
import type { RedirectData } from "@/lib/domain/types";
import { bareHostname } from "@/lib/domain/url";
import { checkFailureMessage } from "@/lib/server/client-error";
import { errorCode, SCRUTINIX_USER_AGENT } from "@/lib/server/http";
import {
  assertPublicNetworkTarget,
  isNoRouteError,
  NO_ROUTE_MESSAGE,
  selectPublicProbeAddresses,
  type PublicNetworkTargetResolution,
} from "@/lib/server/public-network-target";

/** Addresses opened per chain; a redirect in the last one is not followed. */
const MAX_RESPONSES = 5;
const REQUEST_TIMEOUT_MS = 8_000;
/** Aggregate budget across the whole chain (all hops, all addresses). */
const REDIRECT_SIGNAL_BUDGET_MS = 12_000;
/** Cap on captured terminal-page HTML; enough for head, forms, and inline scripts. */
const BODY_CAPTURE_LIMIT_BYTES = 64 * 1024;
const BODY_CAPTURE_TIMEOUT_MS = 3_000;

export async function runRedirectSignal(
  url: string,
  signal?: AbortSignal,
  scanId?: string,
): Promise<RedirectData> {
  const hops: RedirectData["hops"] = [];
  let currentUrl = url;
  let lastProbedUrl = url;
  let terminalStatus: number | null = null;
  let terminalError: string | null = null;
  let terminalBody: string | null = null;
  const observations: string[] = [];
  const deadline = Date.now() + REDIRECT_SIGNAL_BUDGET_MS;

  for (let attempt = 0; attempt < MAX_RESPONSES; attempt += 1) {
    const publicTarget = await assertPublicNetworkTarget(
      bareHostname(currentUrl),
      { signal, timeoutMs: Math.max(0, deadline - Date.now()) },
    );
    if (!publicTarget.ok) {
      terminalError = publicTarget.error;
      break;
    }

    if (Date.now() >= deadline || signal?.aborted) {
      terminalError = signal?.aborted
        ? "The redirect probe was cancelled before the chain was fully followed."
        : "The redirect probe stopped before the chain was fully followed (time budget exhausted).";
      currentUrl = lastProbedUrl;
      break;
    }

    const outcome = await requestRedirectHop(
      currentUrl,
      publicTarget.resolution,
      deadline,
      scanId,
      signal,
    );
    if ("error" in outcome) {
      terminalError = outcome.error;
      break;
    }

    const { status, location } = outcome;
    lastProbedUrl = currentUrl;
    terminalStatus = status;
    hops.push({
      url: currentUrl,
      status,
      location: location ?? undefined,
    });

    if (!location || !REDIRECT_STATUSES.has(status)) {
      terminalBody = outcome.body ?? null;
      break;
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      observations.push(
        "The redirect chain stopped at a Location header that is not a valid URL.",
      );
      break;
    }

    // Only follow web schemes; a redirect into file:/data:/ftp: territory is
    // recorded as an observation and never fetched.
    if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
      observations.push(
        `The redirect chain stopped at a non-HTTP scheme (${nextUrl.protocol.replace(/:$/, "")}).`,
      );
      break;
    }

    if (attempt === MAX_RESPONSES - 1) {
      terminalError = `We stopped after opening ${MAX_RESPONSES} addresses; the last one still redirected.`;
      break;
    }

    currentUrl = nextUrl.toString();
  }

  return {
    finalUrl: currentUrl,
    totalHops: hops.filter(
      (hop) => hop.location && REDIRECT_STATUSES.has(hop.status),
    ).length,
    httpsUpgraded:
      new URL(url).protocol === "http:" &&
      new URL(currentUrl).protocol === "https:",
    reachable: terminalError === null,
    terminalStatus,
    terminalError,
    hops,
    observations: terminalError === null ? observations : [terminalError],
    content: terminalBody ? analyzePageContent(terminalBody, currentUrl) : null,
  };
}

async function requestRedirectHop(
  url: string,
  resolution: PublicNetworkTargetResolution,
  deadline: number,
  scanId: string | undefined,
  signal?: AbortSignal,
) {
  const target = new URL(url);
  const client = target.protocol === "https:" ? https : http;
  const addresses = selectPublicProbeAddresses(resolution);

  let lastError: string | null = null;
  let noRoute = false;

  for (const address of addresses) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal?.aborted) {
      return {
        error:
          lastError ??
          "The redirect probe ran out of time before the host responded.",
      };
    }

    const outcome = await requestRedirectHopAtAddress(
      client,
      target,
      resolution.hostname,
      address,
      Math.min(REQUEST_TIMEOUT_MS, remaining),
      deadline,
      scanId,
      signal,
    );
    // Never probed: another address's answer stands.
    if (outcome === "no-route") {
      noRoute = true;
      continue;
    }
    if (!("error" in outcome)) {
      return outcome;
    }
    lastError = outcome.error;
  }

  return {
    error:
      lastError ??
      (noRoute
        ? NO_ROUTE_MESSAGE
        : "The redirect probe failed for every resolved address."),
  };
}

async function requestRedirectHopAtAddress(
  client: typeof http | typeof https,
  target: URL,
  servername: string,
  address: string,
  timeoutMs: number,
  deadline: number,
  scanId: string | undefined,
  signal?: AbortSignal,
) {
  return await new Promise<
    | { status: number; location: string | null; body: string | null }
    | { error: string }
    | "no-route"
  >((resolve) => {
    const request = client.request(
      {
        protocol: target.protocol,
        hostname: address,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: "GET",
        rejectUnauthorized: false,
        // An IP address is not a TLS server name (RFC 6066).
        servername: isIP(servername) ? undefined : servername,
        headers: {
          host: target.host,
          "user-agent": SCRUTINIX_USER_AGENT,
        },
      },
      (response) => {
        clearTimeout(timer);
        const location = response.headers.location ?? null;
        const status = response.statusCode ?? 0;
        const contentType = response.headers["content-type"] ?? "";
        const isTerminalHtml =
          !(location && REDIRECT_STATUSES.has(status)) &&
          contentType.toLowerCase().includes("text/html");

        if (isTerminalHtml) {
          // Capture a bounded slice of the final page for content analysis;
          // the same response is already SSRF-gated, so no new fetch happens.
          const captureBudgetMs = Math.min(
            BODY_CAPTURE_TIMEOUT_MS,
            deadline - Date.now(),
          );
          if (captureBudgetMs <= 0) {
            response.destroy();
            resolve({ status, location, body: null });
            return;
          }

          void captureBody(response, captureBudgetMs).then((body) => {
            resolve({ status, location, body });
          });
          return;
        }

        resolve({ status, location, body: null });

        // Headers are all we need; destroy instead of draining the body so
        // a link to a multi-gigabyte file doesn't transfer the whole thing.
        response.destroy();
      },
    );

    const onAbort = () => {
      request.destroy();
      resolve({ error: "The redirect probe was cancelled." });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    // Wall-clock time until the headers are in: `request.setTimeout`
    // measures silence, so a host that drips header bytes never trips it.
    const timer = setTimeout(() => {
      request.destroy();
      resolve({
        error: "The host did not respond to the redirect probe in time.",
      });
    }, timeoutMs);
    request.once("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });

    request.once("error", (error) => {
      resolve(
        isNoRouteError(error)
          ? "no-route"
          : { error: describeRedirectFailure(error, target, scanId) },
      );
    });

    request.end();
  });
}

/** Read up to BODY_CAPTURE_LIMIT_BYTES within the remaining signal budget. */
function captureBody(
  response: IncomingMessage,
  timeoutMs: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      response.destroy();
      resolve(total > 0 ? Buffer.concat(chunks).toString("utf8") : null);
    };

    const timer = setTimeout(finish, timeoutMs);

    response.on("data", (chunk: Buffer) => {
      const captured = chunk.subarray(0, BODY_CAPTURE_LIMIT_BYTES - total);
      chunks.push(captured);
      total += captured.length;
      if (total >= BODY_CAPTURE_LIMIT_BYTES) {
        finish();
      }
    });
    response.once("end", finish);
    response.once("error", finish);
  });
}

const REDIRECT_FAILURE_SUMMARIES: Record<string, string> = {
  ECONNREFUSED: "The host refused the redirect probe on the target port.",
  ECONNRESET:
    "The redirect probe connection was reset before a response arrived.",
  ETIMEDOUT: "The redirect probe timed out before the host responded.",
};

function describeRedirectFailure(
  error: unknown,
  target: URL,
  scanId: string | undefined,
) {
  const summary = REDIRECT_FAILURE_SUMMARIES[errorCode(error)];
  if (summary) {
    return summary;
  }

  return checkFailureMessage(error, {
    correlationId: scanId,
    summary: "The redirect probe failed unexpectedly.",
    logEvent: "redirect.probe_failed",
    redact: [target.toString(), target.hostname],
  });
}
