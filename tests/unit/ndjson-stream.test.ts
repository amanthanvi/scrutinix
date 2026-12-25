import { describe, expect, it } from "vitest";

import { readNdjsonStream } from "@/lib/client/ndjson";

/** What the reader hands on from these chunks, then how the stream ended. */
async function read(...chunks: string[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const seen: unknown[] = [];
  const outcome = await readNdjsonStream(new Response(body), (event) => {
    seen.push(event);
  });
  return [...seen, outcome];
}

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
    // One JSON event split mid-token across three chunks.
    expect(
      await read('{"type":"spl', 'it","value":4', '2}\n{"type":"next"}\n'),
    ).toEqual([{ type: "split", value: 42 }, { type: "next" }, "eof"]);
  });

  it("parses a final line without a trailing newline", async () => {
    expect(await read('{"type":"a"}\n{"type":"final"}')).toEqual([
      { type: "a" },
      { type: "final" },
      "eof",
    ]);
  });

  it("reports the end of a stream cut off mid-line, for the caller to word", async () => {
    expect(await read('{"type":"a"}\n{"type":"trunca')).toEqual([
      { type: "a" },
      "eof",
    ]);
  });
});
