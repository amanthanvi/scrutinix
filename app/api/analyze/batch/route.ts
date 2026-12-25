import { createErrorAnalysisResult } from "@/lib/domain/analysis-result";
import {
  PublicError,
  unexpectedClientMessage,
} from "@/lib/domain/public-error";
import { runAnalysis, SCAN_BUDGET_MS } from "@/lib/server/analyze";
import { checkFailureMessage } from "@/lib/server/client-error";
import { parseScanRequest } from "@/lib/server/scan-request";
import { withResultShare } from "@/lib/server/share-signing";
import { createNdjsonResponse } from "@/lib/server/stream";

export const maxDuration = 300;

const CONCURRENCY = 3;
const BATCH_FAILURE = "The batch failed unexpectedly.";

export async function POST(request: Request) {
  const parsed = await parseScanRequest(request, "batch");
  if (!parsed.ok) {
    return parsed.response;
  }

  const targets = parsed.targets;
  const batchId = crypto.randomUUID();
  // The app uses url_complete as it arrives. Keep the full final array
  // for callers that read only the terminal event.
  const streamOnly =
    new URL(request.url).searchParams.get("results") === "stream";

  return createNdjsonResponse(
    async (writer, clientGone) => {
      writer.startKeepalive();
      writer.send({
        type: "batch_started",
        total: targets.length,
        startedAt: new Date().toISOString(),
      });

      const dispatchSignal = AbortSignal.any([request.signal, clientGone]);
      const results = await mapWithConcurrency(
        targets,
        CONCURRENCY,
        dispatchSignal,
        async (target, index) => {
          const scanId = crypto.randomUUID();
          const startedAt = new Date().toISOString();
          const signal = AbortSignal.any([
            request.signal,
            clientGone,
            AbortSignal.timeout(SCAN_BUDGET_MS),
          ]);

          writer.send({
            type: "url_started",
            index,
            url: target.normalizedUrl,
          });

          let analysed;
          try {
            analysed = await runAnalysis(target, {
              scanId,
              startedAt,
              signal,
            });
          } catch (error) {
            // The message lands in all eight rows; the result shows its
            // reference (this scan id) once, in the verdict details.
            analysed = createErrorAnalysisResult({
              url: target.normalizedUrl,
              scanId,
              startedAt,
              message: checkFailureMessage(error, {
                correlationId: scanId,
                summary: "This URL could not be scanned.",
                logEvent: "scan.failed",
                redact: [target.normalizedUrl, target.hostname],
                logFields: { batchId },
              }),
            });
          }

          // The server-issued (signed) share link travels with the result.
          const result = withResultShare(analysed);
          writer.send({
            type: "url_complete",
            index,
            url: result.url,
            result,
          });

          return result;
        },
      ).catch((error: unknown) => {
        // The visitor cancelled or left, seen through either signal: not a
        // failure, so end with public copy, which is never logged.
        throw dispatchSignal.aborted && error === dispatchSignal.reason
          ? new PublicError(
              "batch_failed",
              unexpectedClientMessage(BATCH_FAILURE, batchId),
              { retryable: true },
            )
          : error;
      });

      writer.send({
        type: "batch_complete",
        results: streamOnly ? [] : results,
      });
    },
    {
      errorType: "batch_error",
      correlationId: batchId,
      summary: BATCH_FAILURE,
      code: "batch_failed",
      logEvent: "batch.failed",
      redact: targets.flatMap((target) => [
        target.normalizedUrl,
        target.hostname,
      ]),
    },
  );
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T, index: number) => Promise<R>,
) {
  const results = new Array<R>(items.length);
  // The runners share one iterator, so each item is taken once.
  const queue = items.entries();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (const [index, item] of queue) {
        signal.throwIfAborted();
        results[index] = await worker(item, index);
      }
    }),
  );
  return results;
}
