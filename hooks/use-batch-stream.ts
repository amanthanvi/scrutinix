"use client";

import { useCallback, useMemo, useState } from "react";

import { useNdjsonRequest } from "@/hooks/use-ndjson-request";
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
) {
  const [state, setState] = useState<BatchState>({
    items: initialItems,
    isStreaming: false,
    error: null,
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
              setState((previous) => ({
                ...previous,
                items: previous.items.map((item) =>
                  item.index === event.index
                    ? {
                        ...item,
                        url: event.result.url,
                        status: "complete",
                        result: event.result,
                      }
                    : item,
                ),
              }));
              onUrlComplete?.(event.result);
            }

            if (event.type === "batch_complete") {
              setState((previous) => {
                // Validation drops invalid rows. A shortened legacy array
                // can no longer be matched to the inputs by position.
                const full = event.results.length === previous.items.length;
                const items = previous.items.map((item): BatchItem => {
                  const result = full && event.results[item.index];
                  return result
                    ? { ...item, url: result.url, status: "complete", result }
                    : item;
                });
                // A malformed line can be skipped. If even the final event
                // leaves a gap, keep the other results and say what happened.
                return {
                  ...previous,
                  isStreaming: false,
                  activeIndex: null,
                  items,
                  error: items.some((item) => !item.result)
                    ? {
                        code: "stream_truncated",
                        message:
                          "Some results didn't arrive. Check the missing links again.",
                        retryable: true,
                      }
                    : null,
                };
              });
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
