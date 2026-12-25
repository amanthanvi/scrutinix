import { PublicError } from "@/lib/domain/public-error";
import packageJson from "@/package.json";

/**
 * Outbound identity; rdap.org rejects requests with no or a generic UA
 * (403). The release's own version, so it never lags a release again.
 */
export const SCRUTINIX_USER_AGENT = `scrutinix/${packageJson.version}`;

/**
 * `fetch` with one time limit for the whole exchange. `fetch` resolves when
 * the headers arrive, so the timer keeps running after that: a server that
 * sends headers and then stalls has its body read rejected at the same
 * limit. Once the body is read, the late abort does nothing.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 8_000,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(
      new PublicError("lookup_failed", `Timed out after ${timeoutMs}ms.`),
    );
  }, timeoutMs);
  timeout.unref();

  // Combine the caller's signal with the timeout instead of letting one
  // silently disable the other.
  const signal = init.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal;

  try {
    return await fetch(input, {
      ...init,
      signal,
      cache: "no-store",
    });
  } catch (error) {
    clearTimeout(timeout);
    throw error;
  }
}

/**
 * `label` is client-visible when the timeout wins. Pass a fixed phrase,
 * never a URL, hostname, or other request data.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
) {
  let timeoutId: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(
      () =>
        reject(
          new PublicError(
            "lookup_failed",
            `${label} timed out after ${timeoutMs}ms.`,
          ),
        ),
      timeoutMs,
    );
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Rejects a failed response, naming its status. */
export function assertOk(response: Response, label: string) {
  if (!response.ok) {
    throw new PublicError(
      "lookup_failed",
      `${label} failed with status ${response.status}.`,
    );
  }
}

/** A Node network error's code ("ENOTFOUND"), or "" when it has none. */
export function errorCode(error: unknown): string {
  const code = asRecord(error)?.code;
  return typeof code === "string" ? code : "";
}

/** Narrow an untrusted JSON value to a plain object record, or null. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as Record<string, unknown>;
}
