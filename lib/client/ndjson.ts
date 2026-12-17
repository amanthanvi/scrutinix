import { PublicError } from "@/lib/domain/public-error";

/** Malformed lines tolerated before the stream is treated as corrupt. */
const MAX_SKIPPED_LINES = 5;

export async function readNdjsonStream(
  response: Response,
  onEvent: (event: unknown) => "continue" | "terminal" | void,
): Promise<"terminal" | "eof"> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new PublicError(
      "stream_unavailable",
      "Readable response body is not available.",
    );
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let skipped = 0;

  // A single malformed line is skipped rather than killing the stream; only
  // repeated corruption aborts.
  const handleLine = (line: string, final = false) => {
    if (!line.trim()) {
      return;
    }

    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      if (final) {
        throw new PublicError(
          "stream_truncated",
          "The result stream ended before completing.",
        );
      }
      skipped += 1;
      if (skipped > MAX_SKIPPED_LINES) {
        throw new PublicError(
          "stream_corrupt",
          "The result stream contained too many malformed lines.",
        );
      }
      return;
    }

    return onEvent(event);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        // A terminal event settles the request even if the sender keeps the
        // connection open or writes another error after the result.
        if (handleLine(line) === "terminal") return "terminal";
      }
    }

    // A final line without a newline is valid only if it is complete.
    return handleLine(buffer + decoder.decode(), true) === "terminal"
      ? "terminal"
      : "eof";
  } finally {
    // Release the server and the reader on success, truncation, or cancellation.
    void reader.cancel().catch(() => {});
  }
}
