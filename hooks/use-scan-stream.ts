"use client";

import { useCallback, useMemo, useState } from "react";

import { useNdjsonRequest } from "@/hooks/use-ndjson-request";
import {
  createPendingSignalResults,
  type AnalysisResult,
  type ApiError,
  type SignalResults,
} from "@/lib/domain/types";

interface ScanState {
  url: string;
  startedAt: string | null;
  signals: SignalResults;
  result: AnalysisResult | null;
  error: ApiError | null;
  isStreaming: boolean;
}

const initialState = (): ScanState => ({
  url: "",
  startedAt: null,
  signals: createPendingSignalResults(),
  result: null,
  error: null,
  isStreaming: false,
});

export function useScanStream(
  onComplete?: (result: AnalysisResult) => void,
  previous?: AnalysisResult | null,
) {
  const [state, setState] = useState<ScanState>(() => ({
    ...initialState(),
    result: previous ?? null,
  }));
  const patch = useCallback(
    (next: Partial<ScanState>) =>
      setState((previous) => ({ ...previous, ...next })),
    [],
  );
  const request = useNdjsonRequest({
    endpoint: "/api/analyze",
    requestLabel: "Scan request",
  });

  const startScan = useCallback(
    async (url: string) => {
      setState({ ...initialState(), url, isStreaming: true });

      await request.start(
        { url },
        {
          onEvent: (rawEvent, { sanitizeAnalyzeEvent }) => {
            const event = sanitizeAnalyzeEvent(rawEvent);
            if (!event) {
              return "continue";
            }

            if (event.type === "scan_started") {
              patch({ url: event.url, startedAt: event.startedAt });
            }

            if (event.type === "signal_result") {
              setState((previous) => ({
                ...previous,
                signals: {
                  ...previous.signals,
                  [event.name]: event.result,
                },
              }));
            }

            if (event.type === "scan_complete") {
              patch({ result: event.result, isStreaming: false, error: null });
              onComplete?.(event.result);
            }

            if (event.type === "scan_error") {
              patch({ error: event.error, isStreaming: false });
            }

            return event.type === "scan_complete" || event.type === "scan_error"
              ? "terminal"
              : "continue";
          },
          onError: (error) => patch({ error, isStreaming: false }),
        },
      );
    },
    [request, onComplete, patch],
  );

  const cancelScan = useCallback(() => {
    request.cancel();
    patch({ isStreaming: false });
  }, [request, patch]);

  return useMemo(
    () => ({ state, startScan, cancelScan }),
    [state, startScan, cancelScan],
  );
}
