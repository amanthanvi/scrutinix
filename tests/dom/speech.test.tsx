import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyzerRuntimeProvider,
  useAnalyzerRuntime,
} from "@/components/scrutinix/analyzer-runtime";
import { HistoryPanel } from "@/components/scrutinix/history-panel";
import { ResultsSection } from "@/components/scrutinix/results-section";
import { ScanForm } from "@/components/scrutinix/scan-form";
import {
  ANNOUNCEMENT_MS,
  announce,
  Announcer,
} from "@/components/ui/announcer";
import type { AnalysisResult, HistoryEntry } from "@/lib/domain/types";
import { buildThreatAssessment } from "@/lib/domain/verdict";
import { scanStarted, stubScanStream } from "@/tests/dom/helpers/scan-stream";
import { spokenTextNodes } from "@/tests/dom/helpers/speech";
import { cleanSignals } from "@/tests/fixtures/lure-signals";
import { fixtureSignals } from "@/tests/fixtures/scenario-signals";

/*
 * What screen readers are given, checked against what TalkBack (Chrome on
 * Android) and VoiceOver (Safari) actually said in round one.
 */

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  announce("");
});

async function resultFor(host: string, url = `https://${host}/`) {
  const signals = await fixtureSignals(host);
  return resultFrom(host, signals, url);
}

function resultFrom(
  id: string,
  signals: AnalysisResult["signals"],
  url: string,
): AnalysisResult {
  const { verdict, threatInfo } = buildThreatAssessment(signals);
  return {
    id,
    url,
    verdict,
    signals,
    threatInfo,
    metadata: {
      scanId: id,
      startedAt: "2026-10-06T00:00:00.000Z",
      completedAt: "2026-10-06T00:00:01.000Z",
      checkedAt: "2026-10-06T00:00:00.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}

function OpenStored({ result }: { result: AnalysisResult }) {
  const { openStoredResult } = useAnalyzerRuntime().history;
  return (
    <button type="button" onClick={() => openStoredResult(result)}>
      open stored
    </button>
  );
}

function renderApp(extra?: React.ReactNode) {
  return render(
    <AnalyzerRuntimeProvider shared={null}>
      <ScanForm />
      <ResultsSection />
      {extra}
      <Announcer />
    </AnalyzerRuntimeProvider>,
  );
}

function liveRegion() {
  const region = document.querySelector("[aria-live='polite']");
  if (!region) throw new Error("no live region");
  return region;
}

describe("the scan mode tabs", () => {
  it("switch only when chosen, never because a screen reader moved focus", async () => {
    renderApp(
      <OpenStored
        result={resultFrom("safe", cleanSignals(), "https://example.com/")}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    await screen.findByLabelText(/^scan result: safe$/i);

    fireEvent.click(screen.getByRole("button", { name: "Check another link" }));
    // VoiceOver moves focus as it reads; Batch must not take over then.
    const batch = screen.getByRole("tab", {
      name: "Batch",
      description: "up to 10 links",
    });
    act(() => batch.focus());
    expect(document.activeElement).toBe(batch);
    expect(
      screen.getByRole("tab", { name: "Single" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByLabelText(/^scan result: safe$/i)).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "URL to analyze" }),
    ).toBeTruthy();

    // Enter (or Space, or a click) chooses it.
    fireEvent.keyDown(batch, { key: "Enter" });
    expect(batch.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByLabelText(/^scan result: safe$/i)).toBeNull();
  });

  it("names the URL field once, with no hidden label of its own", () => {
    renderApp();
    expect(
      screen.getByRole("textbox", { name: "URL to analyze" }),
    ).toBeTruthy();
    expect(document.querySelector("label[for='sx-url-input']")).toBeNull();
  });
});

describe("the one-time link warning", () => {
  const ONE_TIME = "This may be a one-time link. A scan could use it up.";
  const link = "https://example.org/reset-password";
  const type = (value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: /^URLs? to an/ }), {
      target: { value },
    });
  const paste = (text: string) =>
    fireEvent.paste(screen.getByRole("textbox", { name: "URL to analyze" }), {
      clipboardData: { getData: () => text },
    });
  /** What the region says after the edit, once it has had time to. */
  const said = () => {
    act(() => {
      vi.advanceTimersByTime(100);
    });
    return screen.getByRole("status").textContent;
  };

  it("is spoken by the page's own region when an edit brings it up", () => {
    vi.useFakeTimers();
    renderApp();
    type(link);
    // On screen beside the field, in no region of its own: VoiceOver
    // ignores one inserted with its message.
    expect(
      screen.getByText(ONE_TIME).closest("[role='status'], [aria-live]"),
    ).toBeNull();
    expect(said()).toBe(ONE_TIME);
    act(() => {
      vi.advanceTimersByTime(ANNOUNCEMENT_MS);
    });
    // Said once, not for every letter that follows.
    type(`${link}/a`);
    expect(said()).toBe("");
  });

  it("is taken back when the edit goes", () => {
    vi.useFakeTimers();
    renderApp();
    type(link);
    expect(said()).toBe(ONE_TIME);
    type("https://example.org/");
    expect(said()).toBe("");
  });

  it("is said with the news of a pasted message or list, not over it", () => {
    vi.useFakeTimers();
    renderApp();
    paste(`Is this one safe?\n${link}`);
    expect(said()).toBe(
      `One link found in your message. ${ONE_TIME} Review it before scanning.`,
    );
    // Cleared, none of it holds any more.
    fireEvent.click(screen.getByRole("button", { name: "Clear link" }));
    expect(said()).toBe("");
    paste(`example.org\n\n${link}`);
    expect(said()).toBe(
      "Links pasted into Batch. Line 3 may contain a one-time link. A scan could use it up. Review the list before starting.",
    );
  });

  it("names the line in Batch, again when it moves", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("tab", { name: "Batch" }));
    await screen.findByRole("textbox", { name: /^URLs to analyze/ });
    vi.useFakeTimers();
    const warning = (line: number) =>
      `Line ${line} may contain a one-time link. A scan could use it up.`;
    type(`example.org\n${link}`);
    expect(said()).toBe(warning(2));
    type(`example.org\n\n${link}`);
    expect(said()).toBe(warning(3));
    type("example.org");
    expect(said()).toBe("");
  });
});

describe("the result's live region", () => {
  it("says a scan started, not every check that finishes", async () => {
    const stream = stubScanStream();
    renderApp();
    fireEvent.change(screen.getByRole("textbox", { name: "URL to analyze" }), {
      target: { value: "example.com" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
    });
    const clean = cleanSignals();
    await act(async () => {
      stream.send(scanStarted("live", "https://example.com/"));
    });
    await waitFor(() => {
      expect(liveRegion().textContent).toBe(
        "Checking the link: 8 checks running.",
      );
    });
    await act(async () => {
      stream.send({ type: "signal_result", name: "ssl", result: clean.ssl });
      stream.send({ type: "signal_result", name: "dns", result: clean.dns });
    });
    // The band counts; the live region doesn't announce each one.
    await screen.findByText("2 of 8 checks finished");
    expect(liveRegion().textContent).toBe(
      "Checking the link: 8 checks running.",
    );
    await act(async () => {
      stream.close();
    });
  });

  it("clears a result once it has been said, and says it again when reopened", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const result = await resultFor("malicious.scrutinix.test");
    renderApp(<OpenStored result={result} />);
    const said =
      /^Result for malicious\.scrutinix\.test: Malicious, \d+ out of 100\. Don't open this link\.$/;

    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    await waitFor(() => expect(liveRegion().textContent).toMatch(said));

    // It sits before the band: a reader moving through the page must not
    // meet the result twice. Once the link's parts are on screen nothing
    // sets the message again; until then, on a slow runner, the parser
    // landing late can (CI saw it), and each setting is cleared in turn.
    await waitFor(() =>
      expect(document.body.textContent).toContain("Registered domain"),
    );
    for (let round = 0; round < 3 && liveRegion().textContent; round += 1) {
      act(() => {
        vi.advanceTimersByTime(ANNOUNCEMENT_MS);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(liveRegion().textContent).toBe("");
    expect(screen.getByLabelText(/^scan result: malicious$/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    await waitFor(() => expect(liveRegion().textContent).toMatch(said));
  });
});

describe("lists, rows, and cells", () => {
  it("marks every unstyled list as a list, so Safari counts its items", async () => {
    const result = await resultFor("malicious.scrutinix.test");
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    const questions = await screen.findByRole("list", { name: "Questions" });
    expect(questions.getAttribute("role")).toBe("list");
    fireEvent.click(screen.getByRole("switch", { name: /^Summary Full/ }));
    expect(
      screen.getByRole("list", { name: "Signals" }).getAttribute("role"),
    ).toBe("list");
    for (const list of document.querySelectorAll("ul")) {
      expect(list.getAttribute("role"), list.outerHTML.slice(0, 80)).toBe(
        "list",
      );
    }
  });

  it("reads a Full row with evidence once, by its name", async () => {
    const result = await resultFor("malicious.scrutinix.test");
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    await screen.findByRole("list", { name: "Questions" });
    fireEvent.click(screen.getByRole("switch", { name: /^Summary Full/ }));

    const summary = screen.getByLabelText(/^VirusTotal: /, {
      selector: "summary",
    });
    // TalkBack read the visible text, then the name: the name alone now.
    expect(spokenTextNodes(summary)).toEqual([]);
    expect(summary.textContent).toContain("VirusTotal");
  });

  it("hides generated numbers and stand-ins on themselves inside a named control", async () => {
    const result = await resultFor("malicious.scrutinix.test");
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    await screen.findByRole("list", { name: "Questions" });
    fireEvent.click(screen.getByRole("switch", { name: /^Summary Full/ }));

    // Chrome 124 (TalkBack) described a Full row by the ::before number of
    // a tag hidden only by its parent ("1, collapsed, VirusTotal: …"). A
    // control named by aria-label keeps all of its generated text hidden
    // on the element that generates it.
    const named = document.querySelectorAll(
      "summary[aria-label], button[aria-label]",
    );
    expect(named.length).toBeGreaterThan(8);
    let generated = 0;
    for (const control of named) {
      for (const part of control.querySelectorAll(
        "[data-n], [data-stand-in]",
      )) {
        generated += 1;
        expect(part.getAttribute("aria-hidden"), part.outerHTML).toBe("true");
      }
    }
    // The eight strip cells, each Full row with evidence, and Analyze's
    // stand-in.
    expect(generated).toBe(
      8 + document.querySelectorAll("summary[aria-label]").length + 1,
    );
  });

  it("names each strip cell once and gives the full name and state on hover", async () => {
    const result = await resultFor("malicious.scrutinix.test");
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    const strip = await screen.findByRole("toolbar", { name: "Checks" });
    const cells = within(strip).getAllByRole("button");
    expect(cells).toHaveLength(8);
    for (const cell of cells) {
      // A title on the cell was read as a second name.
      expect(cell.hasAttribute("title")).toBe(false);
      const hover = cell.querySelector("[title]");
      expect(hover?.getAttribute("aria-hidden")).toBe("true");
    }
    expect(cells[0]?.querySelector("[title]")?.getAttribute("title")).toBe(
      "VirusTotal: flagged the link",
    );
  });

  it("prints each check state without repeating it in the spoken label", async () => {
    const result = await resultFor("malicious.scrutinix.test");
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    await screen.findByRole("toolbar", { name: "Checks" });
    const cells = within(
      screen.getByRole("toolbar", { name: "Checks" }),
    ).getAllByRole("button");
    expect(
      cells.map((cell) => cell.querySelector(".sx-check-state")?.textContent),
    ).toEqual(["Flagged", ...Array(7).fill("No flags")]);
    for (const cell of cells) {
      expect(
        cell.querySelector(".sx-check-state")?.closest("[aria-hidden='true']"),
      ).toBeTruthy();
    }
  });
});

describe("history", () => {
  function History({
    write,
    afterReport = false,
  }: {
    write?: () => Promise<void>;
    afterReport?: boolean;
  }) {
    const [entries, setEntries] = useState<HistoryEntry[]>(() => [
      {
        ...resultFrom("safe", cleanSignals(), "https://example.com/"),
        savedAt: new Date().toISOString(),
      },
    ]);
    const [cleared, setCleared] = useState<HistoryEntry[]>([]);
    return (
      <>
        <HistoryPanel
          afterReport={afterReport}
          exportingJson={false}
          onExportingJsonChange={() => {}}
          entries={entries}
          totalCount={entries.length}
          historyQuery=""
          onHistoryQueryChange={() => {}}
          onSelect={() => {}}
          onClear={async () => {
            if (write) await write();
            setCleared(entries);
            setEntries([]);
          }}
          canUndoClear={cleared.length > 0}
          onUndoClear={async () => {
            if (write) await write();
            setEntries(cleared);
            setCleared([]);
          }}
        />
        <Announcer />
      </>
    );
  }

  it("ignores repeated writes and keeps focus where the user moved it", async () => {
    let release!: () => void;
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <>
        <input aria-label="New link" />
        <History write={write} />
      </>,
    );
    const input = screen.getByRole("textbox", { name: "New link" });
    const clear = screen.getByRole("button", { name: "Clear all history" });
    clear.focus();
    // A second confirm used to replace the snapshot with an empty one.
    for (let i = 0; i < 4; i++) fireEvent.click(clear);
    expect(write).toHaveBeenCalledTimes(1);
    expect(clear.getAttribute("aria-busy")).toBe("true");
    input.focus();
    await act(async () => release());
    const undo = await screen.findByRole("button", {
      name: "Undo clear history",
    });
    expect(document.activeElement).toBe(input);
    undo.focus();
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(write).toHaveBeenCalledTimes(2);
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    input.focus();
    await act(async () => release());
    expect(screen.getByRole("listitem")).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it("doesn't announce a restoration when a new scan follows a failed Undo", async () => {
    vi.useFakeTimers();
    const fresh = {
      ...resultFrom("fresh", cleanSignals(), "https://example.com/"),
      savedAt: new Date().toISOString(),
    };
    const panel = (entries: HistoryEntry[]) => (
      <>
        <HistoryPanel
          entries={entries}
          totalCount={entries.length}
          exportingJson={false}
          onExportingJsonChange={() => {}}
          historyQuery=""
          onHistoryQueryChange={() => {}}
          onSelect={() => {}}
          onClear={() => {}}
          canUndoClear={!entries.length}
          // The hook reports a failed write and keeps the Undo option.
          onUndoClear={async () => {}}
        />
        <Announcer />
      </>
    );
    const { rerender } = render(panel([]));
    const undo = screen.getByRole("button", { name: "Undo clear history" });
    await act(async () => {
      fireEvent.click(undo);
    });
    expect(undo.hasAttribute("aria-busy")).toBe(false);
    rerender(panel([fresh]));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("returns focus to folded history when Undo restores a list after a report", async () => {
    const { rerender } = render(<History />);
    fireEvent.click(screen.getByRole("button", { name: "Clear all history" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm clear all history" }),
    );
    const undo = await screen.findByRole("button", {
      name: "Undo clear history",
    });
    await waitFor(() => expect(document.activeElement).toBe(undo));
    rerender(<History afterReport />);
    fireEvent.click(undo);
    const toggle = await screen.findByRole("button", {
      name: "History 1 scan",
      expanded: false,
    });
    await waitFor(() => expect(document.activeElement).toBe(toggle));
  });

  it("says what Clear and Undo did, and keeps focus on the button that reverses it", async () => {
    render(
      <main tabIndex={-1}>
        <History />
      </main>,
    );
    // WebKit can leave pointer focus on the nearest focusable ancestor.
    screen.getByRole("main").focus();
    const status = screen.getByRole("status");
    expect(
      screen.getByRole("heading", { level: 2, name: "History (1 scan)" }),
    ).toBeTruthy();
    expect(screen.getByRole("list").getAttribute("role")).toBe("list");

    fireEvent.click(screen.getByRole("button", { name: "Clear all history" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm clear all history" }),
    );
    const undo = await screen.findByRole("button", {
      name: "Undo clear history",
    });
    await waitFor(() => expect(document.activeElement).toBe(undo));
    await waitFor(() =>
      expect(status.textContent).toBe(
        "History was cleared. Undo restores the previous list.",
      ),
    );

    fireEvent.click(undo);
    const clear = await screen.findByRole("button", {
      name: "Clear all history",
    });
    await waitFor(() => expect(document.activeElement).toBe(clear));
    await waitFor(() => expect(status.textContent).toBe("History restored."));
  });
});

vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => (await import("sonner")).toast,
}));
