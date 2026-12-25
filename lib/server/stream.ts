import type { AnalyzeEvent, BatchEvent } from "@/lib/domain/types";
import {
  exposeClientError,
  type ClientErrorOptions,
} from "@/lib/server/client-error";

type StreamEvent = AnalyzeEvent | BatchEvent | { type: "keepalive" };

const KEEPALIVE_INTERVAL_MS = 15_000;

/**
 * NDJSON streaming response. `run` receives the writer plus an AbortSignal
 * that fires when the client disconnects, so in-flight signal work can stop
 * instead of burning provider quota on an audience of zero.
 *
 * An exception from `run` becomes the stream's last line, an `errorType`
 * event with public copy. `controller.error()` would drop that line: the
 * browser only sees a broken stream and never receives the reference id.
 * `errorType` has no default because a client ignores the other route's
 * event.
 */
export function createNdjsonResponse(
  run: (writer: NdjsonWriter, clientGone: AbortSignal) => Promise<void>,
  options: ClientErrorOptions & { errorType: "scan_error" | "batch_error" },
) {
  const encoder = new TextEncoder();
  const disconnect = new AbortController();
  let activeWriter: NdjsonWriter | null = null;

  return new Response(
    new ReadableStream({
      async start(controller) {
        const writer = new NdjsonWriter(controller, encoder);
        activeWriter = writer;
        try {
          await run(writer, disconnect.signal);
        } catch (error) {
          writer.send({
            type: options.errorType,
            error: exposeClientError(error, options),
          });
        }
        writer.close();
      },
      cancel() {
        activeWriter?.markClosed();
        disconnect.abort(new Error("The client disconnected."));
      },
    }),
    {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
}

export class NdjsonWriter {
  private closed = false;
  private keepalive?: NodeJS.Timeout;

  constructor(
    private readonly controller: ReadableStreamDefaultController<Uint8Array>,
    private readonly encoder: TextEncoder,
  ) {}

  send(event: StreamEvent) {
    if (this.closed) {
      return;
    }

    // A disconnected client makes enqueue throw; treat that as a close
    // instead of letting the error reject the whole scan pipeline.
    try {
      this.controller.enqueue(
        this.encoder.encode(`${JSON.stringify(event)}\n`),
      );
    } catch {
      this.markClosed();
    }
  }

  /**
   * Emit periodic `{"type":"keepalive"}` lines so a slow check (VirusTotal
   * polling can use most of the scan budget) doesn't leave the stream silent
   * long enough for intermediaries to kill it. Clients drop unknown event
   * types.
   */
  startKeepalive() {
    this.keepalive = setInterval(() => {
      this.send({ type: "keepalive" });
    }, KEEPALIVE_INTERVAL_MS);
    this.keepalive.unref();
  }

  /** Mark the stream unusable without touching the controller. */
  markClosed() {
    this.closed = true;
    clearInterval(this.keepalive);
  }

  close() {
    if (this.closed) {
      return;
    }

    this.markClosed();
    try {
      this.controller.close();
    } catch {
      // Already errored or cancelled upstream.
    }
  }
}
