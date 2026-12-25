"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";

import { readNdjsonStream } from "@/lib/client/ndjson";
import { streamFailureApiError } from "@/lib/client/stream-error";
import { PublicError } from "@/lib/domain/public-error";
import { loadResultValidators } from "@/lib/client/result-validators";
import type { ApiError } from "@/lib/domain/types";

interface NdjsonRequestOptions {
  endpoint: string;
  /** Prefix for HTTP-level failures, e.g. "Scan request". */
  requestLabel: string;
}

/** What a visitor is told however a response stops short. */
const STOPPED = "The check stopped before it finished. Try again.";

interface NdjsonRequestHandlers {
  onEvent: (
    rawEvent: unknown,
    validators: typeof import("@/lib/domain/runtime-safety"),
  ) => "continue" | "terminal";
  onError: (error: ApiError) => void;
  onAborted: () => void;
}

/**
 * Shared POST-and-stream core for the scan hooks: abort lifecycle, HTTP
 * error sanitizing, NDJSON consumption, and cancel semantics. Callers own
 * their state; this owns the wire.
 */
export function useNdjsonRequest(options: NdjsonRequestOptions) {
  const { endpoint, requestLabel } = options;
  const abortRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const start = useCallback(
    async (body: unknown, handlers: NdjsonRequestHandlers) => {
      // A control that outlived the page, such as a notice's action, never
      // sends a link nobody would see checked.
      if (!mounted.current) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const isActive = () => abortRef.current === controller;

      try {
        // Focus normally starts this download. If it fails, stop before
        // sending the link or spending scan quota on an unreadable result.
        const validators = await loadResultValidators();
        controller.signal.throwIfAborted();
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const payload = await response.json().catch(() => null);
          controller.signal.throwIfAborted();
          if (isActive()) {
            handlers.onError(
              validators.sanitizeApiErrorResponse(
                payload,
                `${requestLabel} failed with status ${response.status}.`,
              ),
            );
          }
          return;
        }

        const outcome = await readNdjsonStream(response, (event) => {
          controller.signal.throwIfAborted();
          return handlers.onEvent(event, validators);
        });
        if (outcome === "eof") {
          throw new PublicError("stream_truncated", STOPPED, {
            retryable: true,
          });
        }
      } catch (error) {
        if (!isActive()) return;

        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          handlers.onAborted();
          return;
        }

        handlers.onError(streamFailureApiError(error, STOPPED));
      } finally {
        if (isActive()) abortRef.current = null;
      }
    },
    [endpoint, requestLabel],
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return useMemo(() => ({ start, cancel }), [start, cancel]);
}
