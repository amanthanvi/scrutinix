import { describe, expect, it } from "vitest";

import { readNdjsonStream } from "@/lib/client/ndjson";
import { streamFailureApiError } from "@/lib/client/stream-error";
import { PublicError } from "@/lib/domain/public-error";

describe("readNdjsonStream", () => {
  it("skips isolated malformed lines instead of killing the stream", async () => {
    const response = new Response('{"type":"a"}\nnot-json\n{"type":"b"}\n', {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

    const events: unknown[] = [];
    await readNdjsonStream(response, (event) => {
      events.push(event);
    });

    expect(events).toEqual([{ type: "a" }, { type: "b" }]);
  });

  it("rejects when the stream is riddled with malformed lines", async () => {
    const junk = Array.from({ length: 7 }, (_, i) => `garbage-${i}`).join("\n");
    const response = new Response(`${junk}\n{"type":"ok"}\n`, {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

    await expect(readNdjsonStream(response, () => {})).rejects.toThrow(
      "The results arrived damaged. Try again.",
    );
  });

  it("reassembles events split across chunk boundaries", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // One JSON event split mid-token across three chunks.
        controller.enqueue(encoder.encode('{"type":"spl'));
        controller.enqueue(encoder.encode('it","value":4'));
        controller.enqueue(encoder.encode('2}\n{"type":"next"}\n'));
        controller.close();
      },
    });
    const response = new Response(body, {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

    const events: unknown[] = [];
    await readNdjsonStream(response, (event) => {
      events.push(event);
    });

    expect(events).toEqual([{ type: "split", value: 42 }, { type: "next" }]);
  });

  it("parses a final line without a trailing newline", async () => {
    const response = new Response('{"type":"a"}\n{"type":"final"}', {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

    const events: unknown[] = [];
    await readNdjsonStream(response, (event) => {
      events.push(event);
    });

    expect(events).toEqual([{ type: "a" }, { type: "final" }]);
  });

  it("reports the end of a stream cut off mid-line, for the caller to word", async () => {
    const response = new Response('{"type":"a"}\n{"type":"trunca', {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

    const events: unknown[] = [];
    await expect(
      readNdjsonStream(response, (event) => void events.push(event)),
    ).resolves.toBe("eof");
    expect(events).toEqual([{ type: "a" }]);
  });
});

describe("streamFailureApiError", () => {
  it("keeps intentional public messages and hides other exception text", () => {
    expect(
      streamFailureApiError(
        new PublicError(
          "stream_corrupt",
          "The results arrived damaged. Try again.",
        ),
        "fallback",
      ),
    ).toEqual({
      code: "stream_corrupt",
      message: "The results arrived damaged. Try again.",
      retryable: false,
    });

    expect(
      streamFailureApiError(
        new Error("redis://default:s3cret@host WRONGPASS"),
        "The check stopped before it finished. Try again.",
      ),
    ).toEqual({
      code: "unexpected_error",
      message: "The check stopped before it finished. Try again.",
      retryable: true,
    });
  });

  it("uses the fallback when the thrown value has no message", () => {
    expect(
      streamFailureApiError(
        {},
        "The check stopped before it finished. Try again.",
      ),
    ).toEqual({
      code: "unexpected_error",
      message: "The check stopped before it finished. Try again.",
      retryable: true,
    });
  });
});
