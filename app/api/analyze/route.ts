import { runAnalysis, SCAN_BUDGET_MS } from "@/lib/server/analyze";
import { parseScanRequest } from "@/lib/server/scan-request";
import { withResultShare } from "@/lib/server/share-signing";
import { createNdjsonResponse } from "@/lib/server/stream";

export const maxDuration = 120;

export async function POST(request: Request) {
  const parsed = await parseScanRequest(request, "single");
  if (!parsed.ok) {
    return parsed.response;
  }

  const target = parsed.targets[0]!;
  const scanId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  return createNdjsonResponse(
    async (writer, clientGone) => {
      writer.startKeepalive();
      const signal = AbortSignal.any([
        request.signal,
        clientGone,
        AbortSignal.timeout(SCAN_BUDGET_MS),
      ]);

      const result = await runAnalysis(target, {
        scanId,
        startedAt,
        signal,
        onScanReady: (cached) => {
          writer.send({
            type: "scan_started",
            scanId,
            url: target.normalizedUrl,
            cached,
            startedAt,
          });
        },
        onSignal: ({ name, result }) => {
          writer.send({
            type: "signal_result",
            name,
            result,
          });
        },
      });

      writer.send({
        type: "scan_complete",
        // The server-issued (signed) share link travels with the result.
        result: withResultShare(result),
      });
    },
    {
      errorType: "scan_error",
      correlationId: scanId,
      summary: "The scan failed unexpectedly.",
      code: "scan_failed",
      logEvent: "scan.failed",
      redact: [target.normalizedUrl, target.hostname],
    },
  );
}
