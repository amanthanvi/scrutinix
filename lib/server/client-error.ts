import { isIP } from "node:net";

import {
  isPublicError,
  unexpectedClientMessage,
} from "@/lib/domain/public-error";
import type { ApiError } from "@/lib/domain/types";
import { logError } from "@/lib/server/logger";

// file:// stack frames stay readable. Every other scheme (https, redis, …) is a URL.
const URL_IN_TEXT = /\b(?!file:\/\/)[a-z][a-z0-9+.-]*:\/\/[^\s"'<>\\]+/gi;

// Candidates only: each match is kept unless node:net confirms it is an IP,
// so times ("12:34:56") and stack positions (":120:7") stay readable. The
// dotted tail comes first so ::ffff:198.51.100.7 is one address.
const IPV6_CANDIDATE =
  /(?<![0-9a-f:])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4})?(?![0-9a-f:])/gi;
const IPV4_CANDIDATE = /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g;

function redactIpLiterals(value: string): string {
  return value
    .replace(IPV6_CANDIDATE, (match) => (isIP(match) === 6 ? "[ip]" : match))
    .replace(IPV4_CANDIDATE, (match) => (isIP(match) === 4 ? "[ip]" : match));
}

export interface CheckFailureOptions {
  /** Client copy for an error that isn't public. */
  summary: string;
  logEvent: string;
  /** The scan or batch id: this log line matches the reference shown for it. */
  correlationId?: string;
  /**
   * Substrings that must not appear in logs. Pass the scanned URL and
   * hostname; scheme-bearing URLs are stripped even when omitted.
   */
  redact?: readonly string[];
  logFields?: Record<string, unknown>;
}

export interface ClientErrorOptions extends CheckFailureOptions {
  correlationId: string;
  /** Code used when the thrown value is not a PublicError. */
  code?: string;
}

/**
 * Replace scanned URLs, hostnames, any scheme-bearing URL (Redis DSNs,
 * request URLs embedded in parser errors), and IP literals before a string
 * is logged. A socket error names the scanned site's address
 * ("connect ECONNREFUSED 93.184.215.14:443"), which says which site was
 * scanned as surely as its hostname.
 */
export function redactForLogs(value: string, secrets: readonly string[] = []) {
  let redacted = value;
  const needles = secrets
    .filter((secret) => secret.length >= 4)
    .sort((left, right) => right.length - left.length);

  for (const needle of needles) {
    redacted = redacted.split(needle).join("[redacted]");
  }

  return redactIpLiterals(redacted.replace(URL_IN_TEXT, "[url]"));
}

/**
 * Map a thrown value to the terminal error a client may see.
 *
 * PublicError messages pass through unchanged. Anything else is logged with
 * URLs redacted and replaced with the summary plus `Reference: <id>.`
 */
export function exposeClientError(
  error: unknown,
  options: ClientErrorOptions,
): ApiError {
  const published = publishOrLog(error, options);
  if (published) {
    return {
      code: published.code,
      message: published.message,
      retryable: published.retryable,
    };
  }

  return {
    code: options.code ?? "internal_error",
    message: unexpectedClientMessage(options.summary, options.correlationId),
    retryable: true,
  };
}

/**
 * Client copy for a failure inside one check (a signal, a feed lookup, a
 * probe). Same allowlist as `exposeClientError`, but the fallback is the
 * plain summary: several failed checks in one scan must not each carry a
 * reference.
 */
export function checkFailureMessage(
  error: unknown,
  options: CheckFailureOptions,
) {
  return publishOrLog(error, options)?.message ?? options.summary;
}

function logInternalFailure(error: unknown, options: CheckFailureOptions) {
  const thrown = describeThrown(error);
  const cause =
    error instanceof Error && error.cause !== undefined
      ? describeThrown(error.cause)
      : undefined;

  logError(options.logEvent, {
    correlationId: options.correlationId,
    ...options.logFields,
    errorName: thrown.name,
    errorMessage: redactForLogs(thrown.message, options.redact),
    errorStack: thrown.stack && redactForLogs(thrown.stack, options.redact),
    causeName: cause?.name,
    causeMessage: cause && redactForLogs(cause.message, options.redact),
  });
}

/** The PublicError to show, or null after logging an internal failure. */
function publishOrLog(error: unknown, options: CheckFailureOptions) {
  if (!isPublicError(error)) {
    logInternalFailure(error, options);
    return null;
  }

  if (error.cause !== undefined) {
    logInternalFailure(error.cause, {
      ...options,
      logFields: { ...options.logFields, publicCode: error.code },
    });
  }

  return error;
}

function describeThrown(
  error: unknown,
): Pick<Error, "name" | "message" | "stack"> {
  if (error instanceof Error) {
    return error;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return { name: "StringError", message: error };
  }

  return {
    name: "UnknownError",
    message: "A non-error value was thrown.",
  };
}
