import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HistoryPanel } from "@/components/scrutinix/history-panel";
import { getLinkParserStatus } from "@/hooks/use-link-anatomy";
import { downloadTextFile } from "@/lib/client/export";
import * as formats from "@/lib/client/export-formats";
import type { HistoryEntry } from "@/lib/domain/types";
import {
  LOOK_ALIKE_URL,
  storedResult,
} from "@/tests/dom/helpers/parser-states";

// The browser's lazy parser chunk (tldts and `lib/client/link-parser.ts`):
// it fails, or waits for the test to release it (a slow network or a cold
// chunk on a first visit).
const parser = vi.hoisted(() => {
  const state = {
    fail: true,
    gate: Promise.resolve(),
    release: () => {},
    hold() {
      state.gate = new Promise<void>((resolve) => {
        state.release = resolve;
      });
    },
  };
  return state;
});
vi.mock("@/lib/client/link-parser", async (importOriginal) => {
  await parser.gate;
  if (parser.fail) {
    throw new TypeError("Failed to fetch dynamically imported module");
  }
  return importOriginal();
});

vi.mock("@/lib/client/export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/export")>()),
  downloadTextFile: vi.fn(),
}));

const download = vi.mocked(downloadTextFile);
const exportError = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => ({ error: exportError }),
}));

function History({ entries }: { entries: HistoryEntry[] }) {
  const [exportingJson, setExportingJson] = useState(false);
  if (!entries.length) return null;
  return (
    <HistoryPanel
      exportingJson={exportingJson}
      onExportingJsonChange={setExportingJson}
      entries={entries}
      totalCount={entries.length}
      historyQuery=""
      onHistoryQueryChange={() => {}}
      onSelect={() => {}}
      onClear={() => {}}
      canUndoClear={false}
      onUndoClear={() => {}}
    />
  );
}

function renderHistory(savedAt = "2026-10-06T00:00:02.000Z") {
  return render(
    <History
      entries={[{ ...storedResult("safe", LOOK_ALIKE_URL), savedAt }]}
    />,
  );
}

function exportedRow(): string {
  const csv = String(download.mock.calls.at(-1)?.[1] ?? "");
  return csv.replace(/^\uFEFF/, "").split("\r\n")[1] ?? "";
}

it("keeps one JSON download for the selection at click time and allows retry", async () => {
  download.mockClear();
  const entry = { ...storedResult("safe", LOOK_ALIKE_URL), savedAt: "" };
  let release!: (json: string) => void;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const format = vi
    .spyOn(formats, "historyToJson")
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error("interrupted"));
  try {
    const { rerender } = render(<History entries={[entry]} />);
    const button = () =>
      screen.getByRole("button", { name: "Export history JSON" });
    fireEvent.click(button());
    rerender(<History entries={[]} />);
    rerender(<History entries={[entry]} />);
    expect(button().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button());
    expect(format).toHaveBeenCalledTimes(1);
    await act(async () => release("first selection"));
    expect(download).toHaveBeenCalledWith(
      "scan-history.json",
      "first selection",
      "application/json",
    );
    fireEvent.click(button());
    await waitFor(() => expect(exportError).toHaveBeenCalledOnce());
    expect(button().hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(button());
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2));
  } finally {
    format.mockRestore();
    download.mockClear();
  }
});

it("refreshes a saved time at local midnight without another scan", () => {
  const saved = new Date(2026, 6, 1, 23, 59, 59);
  vi.useFakeTimers({ now: saved });
  try {
    const { unmount } = renderHistory(saved.toISOString());
    const row = screen.getByRole("listitem");
    expect(row.textContent).toContain("23:59");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(row.textContent).toContain("Jul 1");
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

// In order: the parser is cached at module level once it loads.
describe("history CSV export while the link parser settles", () => {
  it("says the look-alike column wasn't checked when the parser can't load", async () => {
    const { unmount } = renderHistory();
    fireEvent.click(screen.getByRole("button", { name: "Export history CSV" }));

    await waitFor(() => expect(download).toHaveBeenCalledTimes(1), {
      timeout: 3_000,
    });
    expect(getLinkParserStatus()).toBe("failed");
    // A blank cell would read as "not a look-alike".
    expect(exportedRow()).toContain('"safe","Not checked"');
    unmount();
  });

  it("waits for a load in progress, so the export names the look-alike", async () => {
    download.mockClear();
    parser.fail = false;
    parser.hold();
    const { unmount } = renderHistory();
    fireEvent.click(screen.getByRole("button", { name: "Export history CSV" }));

    // Nothing is written while the address parser is still on its way.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(download).not.toHaveBeenCalled();

    parser.release();
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(download.mock.calls[0]?.[0]).toBe("scan-history.csv");
    expect(exportedRow()).toContain('"safe","paypal.com"');
    unmount();
  });
});
