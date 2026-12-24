"use client";

import { useCallback, useMemo, useState } from "react";

import { useNdjsonRequest } from "@/hooks/use-ndjson-request";
import { normalizeUrlInput } from "@/lib/domain/url";
import type { AnalysisResult, ApiError } from "@/lib/domain/types";

export interface BatchItem {
  index: number;
  url: string;
  status: "pending" | "complete";
  result: AnalysisResult | null;
}

interface BatchState {
  items: BatchItem[];
  isStreaming: boolean;
  error: ApiError | null;
  /** Total scans the server acknowledged for this batch. */
  total: number | null;
  /** Index of the most recently started URL, for progress display. */
  activeIndex: number | null;
}

function completedResults(items: BatchItem[]): AnalysisResult[] {
  return items.flatMap((item) => (item.result ? [item.result] : []));
}

export function useBatchStream(
  onUrlComplete?: (result: AnalysisResult) => void,
  initialItems: BatchItem[] = [],
  initialError: ApiError | null = null,
) {
  const [state, setState] = useState<BatchState>({
    items: initialItems,
    isStreaming: false,
    error: initialError,
    total: null,
    activeIndex: null,
  });
  const request = useNdjsonRequest({
    // We already keep every url_complete by index. Older servers can
    // still send the full array at the end.
    endpoint: "/api/analyze/batch?results=stream",
    requestLabel: "Batch request",
    streamFailureMessage: "The batch request stream failed unexpectedly.",
  });

  const startBatch = useCallback(
    async (urls: string[]) => {
      setState({
        items: urls.map((url, index) => ({
          index,
          url,
          status: "pending",
          result: null,
        })),
        isStreaming: true,
        error: null,
        total: urls.length,
        activeIndex: null,
      });

      // A position completes once, and never with another submitted link's
      // result. A different address alone proves nothing: Chromium encodes
      // "|" in a path and the server doesn't.
      const links = urls.map((url) => {
        const parsed = normalizeUrlInput(url);
        return parsed.ok ? parsed.value.normalizedUrl : null;
      });
      const waiting = new Set(links.keys());
      const complete = (index: number, result: AnalysisResult | null) => {
        if (!result || !waiting.has(index)) return;
        if (links[index] !== result.url && links.includes(result.url)) return;
        waiting.delete(index);
        setState((previous) => ({
          ...previous,
          items: previous.items.map((item) =>
            item.index === index
              ? { ...item, url: result.url, status: "complete", result }
              : item,
          ),
        }));
        onUrlComplete?.(result);
      };

      await request.start(
        { urls },
        {
          onEvent: (rawEvent, { sanitizeBatchEvent }) => {
            const event = sanitizeBatchEvent(rawEvent);
            if (!event) {
              return "continue";
            }

            if (event.type === "batch_started") {
              setState((previous) => ({
                ...previous,
                total: event.total,
              }));
            }

            if (event.type === "url_started") {
              setState((previous) => ({
                ...previous,
                activeIndex: event.index,
              }));
            }

            if (event.type === "url_complete") {
              complete(event.index, event.result);
            }

            if (event.type === "batch_complete") {
              // A full legacy response can recover missed lines. Only a
              // matching position can add a row to the report and history.
              if (event.results.length === urls.length) {
                event.results.forEach((result, index) =>
                  complete(index, result),
                );
              }
              setState((previous) => ({
                ...previous,
                isStreaming: false,
                activeIndex: null,
                error: previous.items.some((item) => !item.result)
                  ? {
                      code: "stream_truncated",
                      message:
                        "Some results didn't arrive. Check the missing links again.",
                      retryable: true,
                    }
                  : null,
              }));
            }

            if (event.type === "batch_error") {
              setState((previous) => ({
                ...previous,
                isStreaming: false,
                error: event.error,
              }));
            }

            return event.type === "batch_complete" ||
              event.type === "batch_error"
              ? "terminal"
              : "continue";
          },
          onError: (error) => {
            setState((previous) => ({
              ...previous,
              error,
              isStreaming: false,
            }));
          },
          onAborted: () => {
            setState((previous) => ({
              ...previous,
              isStreaming: false,
            }));
          },
        },
      );
    },
    [request, onUrlComplete],
  );

  const cancelBatch = useCallback(() => {
    request.cancel();
    setState((previous) => ({
      ...previous,
      isStreaming: false,
    }));
  }, [request]);

  const value = useMemo(() => {
    const results = completedResults(state.items);
    return {
      state: {
        ...state,
        results,
      },
      startBatch,
      cancelBatch,
    };
  }, [state, startBatch, cancelBatch]);

  return value;
}
