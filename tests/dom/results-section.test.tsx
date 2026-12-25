import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyzerRuntimeProvider,
  useAnalyzerRuntime,
} from "@/components/scrutinix/analyzer-runtime";
import { ResultsSection } from "@/components/scrutinix/results-section";
import { ScanForm } from "@/components/scrutinix/scan-form";
import { VERDICT_HEADING_ID } from "@/components/scrutinix/verdict-panel";
import { sanitizeHistoryEntry } from "@/lib/domain/runtime-safety";
import {
  buildSharedSnapshot,
  encodeSharedSnapshot,
} from "@/lib/domain/signal-signature";
import { buildThreatAssessment } from "@/lib/domain/verdict";
import { resetEnvForTests } from "@/lib/config/env";
import type { SharedView } from "@/lib/domain/signal-signature";
import { resolveSharedView } from "@/lib/server/share-metadata";
import { signSharePayload } from "@/lib/server/share-signing";
import {
  createPendingSignalResults,
  signalNames,
  type AnalysisResult,
  type SignalResults,
} from "@/lib/domain/types";
import { scanStarted, stubScanStream } from "@/tests/dom/helpers/scan-stream";
import { spokenTextNodes, visibleText } from "@/tests/dom/helpers/speech";
import { cleanSignals } from "@/tests/fixtures/lure-signals";
import { fixtureSignals } from "@/tests/fixtures/scenario-signals";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

/** Eight finished checks; VirusTotal convicts when `malicious` is set. */
function buildSignals(malicious: number): SignalResults {
  const signals = createPendingSignalResults();
  for (const name of signalNames) {
    signals[name] = {
      status: "skipped",
      data: null,
      error: "Not applicable in this test.",
      durationMs: 1,
    };
  }
  signals.virusTotal = {
    status: "success",
    error: null,
    durationMs: 20,
    data: {
      malicious,
      suspicious: 0,
      harmless: 40,
      undetected: 20,
      timeout: 0,
      results: [],
      permalink: "https://www.virustotal.com/gui/url/x",
    },
  };
  signals.googleSafeBrowsing = {
    status: "success",
    error: null,
    durationMs: 8,
    data: { checkedAt: "", matches: [] },
  };
  return signals;
}

function buildResult(
  id: string,
  malicious: number,
  url = "https://evil.example/",
): AnalysisResult {
  return resultFrom(id, buildSignals(malicious), url);
}

function resultFrom(
  id: string,
  signals: SignalResults,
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
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}

function scanEvents(result: AnalysisResult) {
  return [
    scanStarted(result.id, result.url),
    { type: "scan_complete", result },
  ] as const;
}

function OpenStored({
  result,
  label = "open stored",
}: {
  result: AnalysisResult;
  label?: string;
}) {
  const { openStoredResult } = useAnalyzerRuntime().history;
  return (
    <button type="button" onClick={() => openStoredResult(result)}>
      {label}
    </button>
  );
}

const TEST_SHARE_SECRET = "dom-test-share-secret-0123456789abcdef";

/**
 * What `app/page.tsx` hands the runtime for a `?shared=` link, resolved by
 * the real server code: signed (verified) by default, or as it arrives
 * without a valid signature.
 */
function withTestSecret<T>(run: () => T): T {
  vi.stubEnv("SHARE_SIGNING_SECRET", TEST_SHARE_SECRET);
  resetEnvForTests();
  try {
    return run();
  } finally {
    vi.unstubAllEnvs();
    resetEnvForTests();
  }
}

/** The request time shared links are judged against (3h after capture). */
const SHARE_NOW = Date.parse("2026-10-06T12:00:00.000Z");

function sharedViewFor(
  payload: string,
  { signed = true, now = SHARE_NOW }: { signed?: boolean; now?: number } = {},
): SharedView | null {
  return withTestSecret(() =>
    resolveSharedView(payload, signed ? signSharePayload(payload) : null, now),
  );
}

function renderApp(
  extra?: React.ReactNode,
  shared?: { payload: string; signed?: boolean; now?: number },
) {
  return render(
    <AnalyzerRuntimeProvider
      shared={
        shared
          ? sharedViewFor(shared.payload, {
              signed: shared.signed,
              now: shared.now,
            })
          : null
      }
    >
      <ScanForm />
      <ResultsSection />
      {extra}
    </AnalyzerRuntimeProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const lookalikeShare = encodeSharedSnapshot({
  verdict: "safe",
  url: "https://paypal.com.secure-login.xyz/verify",
  summary: "No check flagged this link.",
  capturedAt: "2026-10-06T09:00:00.000Z",
  signature: Array(8).fill("clear"),
});

/**
 * The link as drawn, without the anatomy's captions or the spoken copy of
 * each part (screen-reader only).
 */
function linkText(element: Element | null): string | null {
  if (!element) return null;
  const copy = element.cloneNode(true) as Element;
  copy
    .querySelectorAll(".sx-anat-caption, .sr-only")
    .forEach((node) => node.remove());
  return copy.textContent;
}

// First in the file on purpose: the Public Suffix List parser is cached at
// module level once any test loads it, which would hide the server path.
describe("shared snapshot first paint", () => {
  it("hedges a shared look-alike from the first render, before the parser loads", () => {
    renderApp(undefined, { payload: lookalikeShare });
    expect(linkText(document.querySelector("#sx-link-anatomy"))).toBe(
      "https://paypal.com.secure-login.xyz/verify",
    );

    // Synchronous: no waiting on the lazily loaded parser.
    const band = screen.getByLabelText(/^scan result: look-alike$/i);
    expect(
      within(band).getByText("Don't sign in or enter details here."),
    ).toBeTruthy();
    expect(band.getAttribute("style")).toContain("var(--sx-suspicious-fg)");
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" &&
          /This link belongs to secure-login\.xyz, not paypal\.com\./.test(
            node.textContent ?? "",
          ),
      ),
    ).toBeTruthy();
  });

  it("names the impersonated brand in one visible sentence", () => {
    renderApp(undefined, { payload: lookalikeShare });
    // Visible prose outside the anatomy breakdown (the link itself) and
    // outside screen-reader-only text.
    const sentences = Array.from(
      document.querySelectorAll("p, li, dd, h2, h3"),
    ).filter(
      (node) =>
        node.id !== "sx-link-anatomy" &&
        !node.closest(".sr-only, [aria-live]") &&
        /paypal\.com/.test(visibleText(node)),
    );
    expect(sentences).toHaveLength(1);
    expect(visibleText(sentences[0]!)).toBe(
      "This link belongs to secure-login.xyz, not paypal.com.",
    );
    // Heard once too, as one string.
    expect(spokenTextNodes(sentences[0]!)).toEqual([
      "This link belongs to secure-login.xyz, not paypal.com.",
    ]);
  });
});

describe("ResultsSection", () => {
  it("explains an empty submit instead of a dead, disabled button", async () => {
    renderApp();

    const analyze = screen.getByRole("button", { name: "Analyze URL" });
    expect(analyze.hasAttribute("disabled")).toBe(false);
    fireEvent.click(analyze);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Paste a link to check.",
    );
  });

  it("returns to the field when the same empty link is submitted again", () => {
    renderApp();
    const analyze = screen.getByRole("button", { name: "Analyze URL" });
    for (let press = 0; press < 2; press++) {
      act(() => analyze.focus());
      fireEvent.click(analyze);
      expect(document.activeElement?.id).toBe("sx-url-input");
      expect(screen.getByRole("alert").textContent).toMatch(/link/i);
    }
  });

  it.each(["Single", "Batch"])(
    "keeps an input method's own keys from starting or stopping a %s scan",
    async (mode) => {
      const stream = stubScanStream();
      renderApp();
      fireEvent.click(screen.getByRole("tab", { name: mode }));
      const field = await screen.findByRole("textbox", {
        name: /^URLs? to analyze/,
      });
      fireEvent.change(field, { target: { value: "example.com" } });
      const press = (key: string, own: object = {}) =>
        act(async () => {
          fireEvent.keyDown(field, { key, metaKey: key === "Enter", ...own });
        });
      const running = () =>
        screen.queryByRole("button", { name: /^Cancel (scan|batch)$/ });

      await press("Enter", { isComposing: true });
      await press("Enter", { keyCode: 229 });
      expect(running()).toBeNull();
      await press("Enter");
      expect(running()).toBeTruthy();
      await press("Escape", { isComposing: true });
      await press("Escape", { keyCode: 229 });
      expect(running()).toBeTruthy();
      await press("Escape");
      expect(running()).toBeNull();
      stream.close();
    },
  );

  it("announces the verdict and answers five questions in Summary", async () => {
    const result = buildResult("scan-1", 7);
    const stream = stubScanStream();
    stream.send(...scanEvents(result));
    stream.close();
    renderApp();

    fireEvent.change(screen.getByRole("textbox", { name: "URL to analyze" }), {
      target: { value: "evil.example" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
    });

    await waitFor(() => {
      expect(document.querySelector("[aria-live='polite']")?.textContent).toBe(
        `Result for evil.example: Malicious, ${result.threatInfo?.score} out of 100. Don't open this link.`,
      );
    });

    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
    const checks = screen.getByRole("button", { name: "8 checks" });
    expect(checks.getAttribute("aria-expanded")).toBe("false");
    expect(checks.querySelectorAll("[data-severity]")).toHaveLength(8);
    expect(document.getElementById("sx-check-index")?.childElementCount).toBe(
      0,
    );
    fireEvent.click(checks);
    expect(screen.getByRole("meter", { name: "Threat score" })).toBeTruthy();
    // Summary: five questions, each a heading under "Evidence", no rows.
    const questions = screen.getByRole("list", { name: "Questions" });
    expect(
      within(questions)
        .getAllByRole("heading", { level: 4 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Has it been reported?",
      "Where does it lead?",
      "Any other warnings?",
      "Does HTTPS make it safe?",
      "What does DNS show?",
    ]);
    const reported = questions.querySelector('[data-question="reported"]');
    expect(reported?.textContent).toContain(
      "7 of 67 VirusTotal engines flag it as malicious.",
    );
    // The question opens named, numbered references.
    const toggle = screen.getByRole("button", {
      name: "Has it been reported?",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(checks);
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
    fireEvent.click(checks);
    expect(
      screen.getByRole("button", {
        name: "Has it been reported?",
        expanded: true,
      }),
    ).toBe(toggle);
    expect(reported?.textContent).toContain(
      "Sources: VirusTotal, Safe Browsing, Threat feeds",
    );
    // A copy gives the plain list once: the numbered line is for the eye,
    // hidden from assistive technology and not selectable.
    const numbered = reported?.querySelector(
      ".sx-sources > [aria-hidden='true']",
    );
    expect(
      Array.from(numbered!.children, (tag) => [
        tag.firstElementChild?.textContent,
        tag.lastChild?.textContent,
      ]),
    ).toEqual([
      ["1", "VirusTotal"],
      ["3", "Safe Browsing"],
      ["4", "Threat feeds"],
    ]);
    expect(numbered?.classList.contains("select-none")).toBe(true);
    expect(screen.queryByRole("list", { name: "Signals" })).toBeNull();
    // No severity colour in the questions: the strip carries it once.
    expect(questions.querySelector("[data-severity]")).toBeNull();

    // The switch's name contains its visible labels (WCAG 2.5.3).
    const viewSwitch = screen.getByRole("switch", { name: /^Summary Full/ });
    expect(viewSwitch.getAttribute("aria-checked")).toBe("false");

    // Full keeps the eight per-check rows exactly as before.
    fireEvent.click(viewSwitch);
    expect(viewSwitch.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
    const list = screen.getByRole("list", { name: "Signals" });
    expect(
      Array.from(list.querySelectorAll("li[data-signal]")).map(
        (row) => (row as HTMLElement).dataset.signal,
      ),
    ).toEqual([...signalNames]);
    expect(
      screen
        .getByLabelText(/^VirusTotal: /, { selector: "summary, li" })
        .getAttribute("aria-label"),
    ).toBe("VirusTotal: 7 engines flagged this link as malicious.");

    // Result actions precede the evidence and say what they export.
    const download = screen.getByRole("button", {
      name: "Download result (JSON)",
    });
    expect(
      download.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    expect(
      screen.queryByRole("textbox", { name: "URL to analyze" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check another link" }));
    // With a result on screen, Analyze steps back until the input changes.
    const analyze = screen.getByRole("button", { name: "Analyze URL" });
    expect(analyze.getAttribute("data-variant")).toBe("outline");
    fireEvent.change(screen.getByRole("textbox", { name: "URL to analyze" }), {
      target: { value: "other.example" },
    });
    expect(analyze.getAttribute("data-variant")).toBe("primary");
  });

  it("holds each question's space with a placeholder until its checks land", async () => {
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
      stream.send({ type: "signal_result", name: "ssl", result: clean.ssl });
    });

    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    const questions = await screen.findByRole("list", { name: "Questions" });
    await waitFor(() => {
      const https = questions.querySelector('[data-question="https"]');
      expect(https?.getAttribute("aria-busy")).toBeNull();
      expect(https?.textContent).toContain(
        "No. The site has a valid certificate.",
      );
    });
    const reported = questions.querySelector('[data-question="reported"]');
    expect(reported?.getAttribute("aria-busy")).toBe("true");
    expect(reported?.textContent).toContain("Checking…");
    // The sources are known before the answer.
    expect(reported?.textContent).toContain("Sources:");

    await act(async () => {
      stream.close();
    });
  });

  it("hides the band's because line while the questions state the evidence", async () => {
    const result = buildResult("because", 7);
    expect(result.threatInfo?.summary).toBeTruthy();
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    expect(screen.getByText(result.threatInfo!.summary)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    await screen.findByRole("list", { name: "Questions" });
    expect(screen.queryByText(result.threatInfo!.summary)).toBeNull();
    // The imperative and the confidence line stay.
    const band = screen.getByLabelText(/^scan result: malicious$/i);
    expect(within(band).getByText("Don't open this link.")).toBeTruthy();
    expect(screen.getByText(/confidence$/, { selector: "span" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "8 checks" }));
    expect(within(band).getByText(result.threatInfo!.summary)).toBeTruthy();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("moves focus to the verdict when a stored result opens", async () => {
    const stored = buildResult("stored-1", 0);
    renderApp(<OpenStored result={stored} />);

    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    await waitFor(() => {
      expect(document.activeElement?.id).toBe(VERDICT_HEADING_ID);
    });
    await waitFor(() => {
      expect(
        document.querySelector("[aria-live='polite']")?.textContent,
      ).toMatch(/^Result for evil\.example: Safe/);
    });
  });

  it("keeps the selected history result when the next input is invalid", async () => {
    renderApp(<OpenStored result={buildResult("stored", 9)} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(screen.getByRole("button", { name: "Check another link" }));
    const field = screen.getByRole("textbox", { name: "URL to analyze" });
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Paste a link to check.",
    );
    expect(screen.getByLabelText("Scan result: Malicious")).toBeTruthy();
  });

  it("announces an opened saved verdict even while a scan is streaming", async () => {
    const stream = stubScanStream();
    stream.send(scanStarted("live", "https://live.example/"));
    const { unmount } = renderApp(
      <OpenStored result={buildResult("stored-1", 0)} />,
    );
    const region = document.querySelector("[aria-live='polite']")!;

    try {
      fireEvent.change(
        screen.getByRole("textbox", { name: "URL to analyze" }),
        { target: { value: "live.example" } },
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
      });
      await waitFor(() => {
        expect(region.textContent).toBe("Checking the link: 8 checks running.");
      });

      fireEvent.click(screen.getByRole("button", { name: "open stored" }));

      await waitFor(() => {
        expect(region.textContent).toMatch(/^Result for evil\.example: Safe/);
      });
      expect(region.textContent).not.toMatch(/checks finished/);
    } finally {
      unmount();
      try {
        stream.close();
      } catch {
        // Already cancelled by the unmount.
      }
    }
  });

  it("brings a finished scan's verdict into view, but never pulls the page off an opened result", async () => {
    // jsdom measures everything at 0; place the band below the fold.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      top: 2_000,
      bottom: 2_100,
      left: 0,
      right: 0,
      width: 0,
      height: 100,
      x: 0,
      y: 2_000,
      toJSON: () => ({}),
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const streamScan = (result: AnalysisResult) => {
      const stream = stubScanStream();
      stream.send(scanStarted(result.id, result.url));
      return () => {
        stream.send({ type: "scan_complete", result });
        stream.close();
      };
    };

    const startScan = async (value: string) => {
      fireEvent.change(
        screen.getByRole("textbox", { name: "URL to analyze" }),
        { target: { value } },
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
      });
    };

    const { unmount } = renderApp(
      <OpenStored result={buildResult("stored-1", 0)} />,
    );
    try {
      // A scan the person is watching lands below the fold: scroll to it.
      const finishFirst = streamScan(
        buildResult("live-1", 9, "https://live.example/"),
      );
      await startScan("live.example");
      await act(async () => finishFirst());
      await waitFor(() => {
        expect(screen.getByLabelText(/^scan result: malicious$/i)).toBeTruthy();
      });
      expect(scrollIntoView).toHaveBeenCalled();

      // The person opens a saved result while the next scan runs: when that
      // scan finishes in the background, the page stays where they are.
      fireEvent.click(
        screen.getByRole("button", { name: "Check another link" }),
      );
      scrollIntoView.mockClear();
      const finishSecond = streamScan(
        buildResult("live-2", 9, "https://other.example/"),
      );
      await startScan("other.example");
      fireEvent.click(screen.getByRole("button", { name: "open stored" }));
      await act(async () => finishSecond());
      await waitFor(() => {
        expect(screen.getByLabelText(/^scan result: safe$/i)).toBeTruthy();
      });
      // The opened result stays on screen; the finished scan went to history.
      expect(screen.queryByLabelText(/^scan result: malicious$/i)).toBeNull();
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      unmount();
      vi.restoreAllMocks();
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("leaves the page where it is when the verdict and instruction already show", async () => {
    // The hidden room under the instruction runs past the fold; the line
    // itself doesn't.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const room = this.matches(".sx-slot");
        return new DOMRect(0, 100, 300, room ? window.innerHeight : 60);
      },
    );
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { unmount } = renderApp();
    try {
      const stream = stubScanStream();
      const result = buildResult("seen", 9, "https://seen.example/");
      fireEvent.change(
        screen.getByRole("textbox", { name: "URL to analyze" }),
        { target: { value: result.url } },
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
      });
      const band = document.querySelector(".sx-band");
      expect(band?.querySelector(".sx-band-imperative.sx-slot")).toBeTruthy();
      await act(async () => {
        stream.send(...scanEvents(result));
        stream.close();
      });
      expect(
        await screen.findByLabelText(/^scan result: malicious$/i),
      ).toBeTruthy();
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      unmount();
      vi.restoreAllMocks();
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("dates a reopened report in the reader's own time, as its details do", async () => {
    vi.stubEnv("TZ", "America/New_York");
    try {
      const result = buildResult("night", 9);
      result.metadata.completedAt = "2026-12-24T02:00:00.000Z";
      renderApp(<OpenStored result={result} />);
      fireEvent.click(screen.getByRole("button", { name: "open stored" }));
      expect(
        await screen.findByText("Checked Dec 23, 2026, 09:00 PM"),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "8 checks" }));
      expect(screen.getByText(/finished Dec 23, 09:00 PM$/)).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("re-announces every opened result, even one that reads the same", async () => {
    const first = buildResult("stored-a", 0, "https://one.example/");
    const second = buildResult("stored-b", 0, "https://two.example/");

    function OpenBoth() {
      const { openStoredResult } = useAnalyzerRuntime().history;
      return (
        <>
          <button type="button" onClick={() => openStoredResult(first)}>
            open first
          </button>
          <button type="button" onClick={() => openStoredResult(second)}>
            open second
          </button>
        </>
      );
    }
    renderApp(<OpenBoth />);
    const region = document.querySelector("[aria-live='polite']")!;
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      seen.push(region.textContent ?? "");
    });
    observer.observe(region, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    const announce = (host: string) =>
      `Result for ${host}: Safe, ${first.threatInfo?.score} out of 100. ${
        first.threatInfo?.confidenceLabel === "high"
          ? "Looks safe to open."
          : "Probably safe — still check who sent it."
      }`;

    for (const [button, host] of [
      ["open first", "one.example"],
      ["open second", "two.example"],
      ["open second", "two.example"],
    ] as const) {
      seen.length = 0;
      fireEvent.click(screen.getByRole("button", { name: button }));
      await waitFor(() => {
        expect(region.textContent).toBe(announce(host));
        // Blanked, then refilled: a real change even for identical text.
        // (The first open starts from an empty region already.)
        if (button !== "open first") expect(seen).toContain("");
      });
    }
    observer.disconnect();
  });

  it("states the clean Safe result once", async () => {
    const result = resultFrom(
      "clean",
      await fixtureSignals("example.com"),
      "https://example.com/",
    );
    renderApp(<OpenStored result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    expect(await screen.findByText("Looks safe to open.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "8 checks" }));
    expect(screen.getAllByText("Not on any list we checked.")).toHaveLength(1);
    expect(screen.queryByText("No check flagged this link.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Show all checks/ }),
    ).toBeNull();
  });

  it("keeps a reopened result's ages on its own check time", async () => {
    const checkedAt = Date.parse("2026-10-06T09:00:00.000Z");
    const signals = cleanSignals();
    signals.ssl.data!.validFrom = new Date(
      checkedAt - 2 * 60 * 60 * 1000,
    ).toISOString();
    // The server counts domain age when it checks; it never moves after.
    signals.whois.data!.ageDays = 3;
    signals.threatFeeds.data!.matches = [
      {
        feed: "urlhaus",
        matchedUrl: "https://example.com/",
        detail: "lists this link as active malware distribution",
        confidence: "high",
        matchType: "url",
        listedAt: new Date(checkedAt - 6 * 60 * 60 * 1000).toISOString(),
      },
    ];
    const result = resultFrom("aged", signals, "https://example.com/");
    result.metadata.completedAt = new Date(checkedAt).toISOString();
    result.metadata.checkedAt = new Date(checkedAt).toISOString();

    // Reopened from history 30 days later.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(checkedAt + 30 * 24 * 60 * 60 * 1000);
    try {
      renderApp(<OpenStored result={result} />);
      fireEvent.click(screen.getByRole("button", { name: "open stored" }));
      fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
      const questions = await screen.findByRole("list", { name: "Questions" });
      const text = (id: string) =>
        questions.querySelector(`[data-question="${id}"]`)?.textContent ?? "";

      expect(text("https")).toContain(
        "This certificate was issued 2 hours ago.",
      );
      expect(text("concern")).toContain(
        "Its domain was registered 3 days ago.",
      );
      expect(text("reported")).toContain("(listed 6 hours ago)");
      // The pairing the engine scored still reads as it did.
      expect(text("https")).toContain(
        "A brand-new certificate on a brand-new domain",
      );

      // Full counts its ages from the same moment; expiry still counts from now.
      fireEvent.click(screen.getByRole("switch", { name: /^summary full/i }));
      const rows = await screen.findByRole("list", { name: "Signals" });
      const row = (name: string) =>
        rows.querySelector(`li[data-signal="${name}"]`)?.textContent ?? "";
      expect(row("threatFeeds")).toContain("Listed6 hours ago");
      expect(row("ssl")).toContain("Certificate age0 days");
      expect(row("ssl")).not.toMatch(/Certificate age30 days/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("states each driving fact once in the compact and expanded report", async () => {
    for (const [host, fact, pattern] of [
      [
        "malicious.scrutinix.test",
        "VirusTotal engines flag",
        /VirusTotal engines flag/g,
      ],
      ["feed-hit.scrutinix.test", "lists this link", /lists this link/g],
    ] as const) {
      const result = resultFrom(
        host,
        await fixtureSignals(host),
        `https://${host}/`,
      );
      const { unmount, container } = renderApp(<OpenStored result={result} />);
      fireEvent.click(screen.getByRole("button", { name: "open stored" }));
      await screen.findByRole("heading", { level: 2, name: "Malicious" });

      expect(seenText(container)).toContain(result.threatInfo!.summary);
      fireEvent.click(screen.getByRole("button", { name: "8 checks" }));
      const visible = seenText(container);
      expect(visible.match(pattern)?.length, `${host}: ${fact}`).toBe(1);
      unmount();
    }
  });

  it("names each check by its state, describes the finding and opens its question or row", async () => {
    const signals = buildSignals(7);
    signals.dns = cleanSignals().dns;
    renderApp(
      <OpenStored
        result={resultFrom("strip", signals, "https://evil.example/")}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    const strip = await screen.findByRole("toolbar", { name: "Checks" });
    const cells = within(strip).getAllByRole("button");
    expect(cells).toHaveLength(8);
    expect(cells[0]?.getAttribute("aria-label")).toBe("VirusTotal: Flagged");
    const finding = cells[0]?.getAttribute("aria-describedby");
    expect(document.getElementById(finding ?? "")?.textContent).toBe(
      "7 engines flagged this link as malicious.",
    );
    // One cell in the tab order; arrows move between them.
    expect(cells.filter((cell) => cell.tabIndex === 0)).toHaveLength(1);
    cells[0]?.focus();
    fireEvent.keyDown(cells[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(cells[1]);
    fireEvent.keyDown(cells[1]!, { key: "End" });
    expect(document.activeElement).toBe(cells[7]);
    // Each cell shows its number, 1-8 in signal order: the Summary cites
    // it. It is drawn from data-n, so the cell's visible text is its name.
    expect(
      cells.map((cell) =>
        cell.querySelector(".sx-tag")?.getAttribute("data-n"),
      ),
    ).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    // Phones (no wide-layout media match here) run the cells down two
    // columns: Down steps in order and wraps; Up from the first cell wraps
    // to the last.
    fireEvent.keyDown(cells[7]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(cells[0]);
    fireEvent.keyDown(cells[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(cells[7]);

    // Summary: a cell moves focus to the question that cites its check.
    expect(stripHint(strip)).toBe(
      "Each check moves to the question it answers below.",
    );
    const dnsCell = cells.find(
      (cell) => cell.dataset.signal === "dns",
    ) as HTMLElement;
    fireEvent.click(dnsCell);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("heading", {
          name: "What does DNS show?",
        }),
      );
    });
    fireEvent.click(cells[0]!);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Has it been reported?" }),
      );
    });
    expect(
      screen
        .getByRole("switch", { name: /^Summary Full/ })
        .getAttribute("aria-checked"),
    ).toBe("false");

    // Full: the same cell opens the check's row and focuses it.
    fireEvent.click(screen.getByRole("switch", { name: /^Summary Full/ }));
    expect(stripHint(strip)).toBe("Each check opens its evidence below.");
    fireEvent.click(dnsCell);
    await waitFor(() => {
      const row = screen.getByLabelText(/^DNS Profile:/);
      expect(document.activeElement).toBe(row);
      expect(row.closest("details")?.open).toBe(true);
    });
  });

  it("keeps keyboard focus on the band through a Re-scan", async () => {
    const stored = buildResult("stored-rescan", 7);
    const fresh = buildResult("fresh-rescan", 7);
    const stream = stubScanStream();
    renderApp(<OpenStored result={stored} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    const rescan = await screen.findByRole("button", { name: "Re-scan" });
    rescan.focus();
    await act(async () => {
      fireEvent.click(rescan);
    });

    // The button is gone; focus is parked on the band, not <body>.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Re-scan" })).toBeNull();
      expect(document.activeElement?.id).toBe(VERDICT_HEADING_ID);
      expect(document.activeElement?.textContent).toBe("Checking");
    });

    await act(async () => {
      stream.send(...scanEvents(fresh));
      stream.close();
    });
    await waitFor(() => {
      expect(document.activeElement?.id).toBe(VERDICT_HEADING_ID);
      expect(document.activeElement?.textContent).toBe("Malicious");
    });
  });
});

describe("shared links and their signature", () => {
  const maliciousShare = encodeSharedSnapshot({
    verdict: "malicious",
    url: "https://example.com/login",
    summary: "Google Safe Browsing lists this link as phishing.",
    capturedAt: "2026-10-06T09:00:00.000Z",
    signature: Array(8).fill("malicious"),
  });
  // What an attacker would forge: a reassuring verdict for a look-alike.
  const forgedSafe = encodeSharedSnapshot({
    verdict: "safe",
    url: "https://paypal.com.secure-login.xyz/verify",
    summary: "Scrutinix checked this link and it is safe.",
    capturedAt: "2026-10-06T09:00:00.000Z",
    signature: Array(8).fill("clear"),
  });

  it("states a signed snapshot's verdict, summary, strip, and verification", () => {
    renderApp(undefined, { payload: maliciousShare });
    const band = screen.getByLabelText(/^scan result: malicious$/i);
    expect(within(band).getByRole("heading").textContent).toBe("Malicious");
    expect(band.getAttribute("style")).toContain("var(--sx-malicious-fg)");
    expect(
      within(band).getByText(
        "Google Safe Browsing lists this link as phishing.",
      ),
    ).toBeTruthy();
    expect(band.textContent).toMatch(
      /Verified Scrutinix result · checked Oct 6, 2026, 09:00 AM UTC\. It may be out of date\./,
    );
    expect(screen.queryByRole("list", { name: "Checks" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "8 checks" }));
    expect(
      within(screen.getByRole("list", { name: "Checks" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(8);
    expect(
      within(band).getByRole("button", { name: "Run a fresh scan" }),
    ).toBeTruthy();
    // A snapshot carries no check data: no questions, no rows.
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Signals" })).toBeNull();
  });

  it("shows nothing an unsigned payload claims", () => {
    renderApp(undefined, { payload: forgedSafe, signed: false });

    const band = screen.getByLabelText("Shared link, not verified");
    expect(within(band).getByRole("heading").textContent).toBe(
      "Check this shared link yourself",
    );
    expect(
      within(band).getByText(
        "We can't confirm the result in this link came from Scrutinix. It may be old or edited, so we're not showing it.",
      ),
    ).toBeTruthy();
    // The viewer saw no earlier scan, so nothing is "fresh".
    expect(
      within(band).getByRole("button", { name: "Scan this link" }),
    ).toBeTruthy();
    expect(
      within(band).queryByRole("button", { name: "Run a fresh scan" }),
    ).toBeNull();
    // Neutral surface, no verdict word, score, summary, or strip.
    expect(band.getAttribute("style")).toContain("var(--sx-pending-fg)");
    expect(band.textContent).not.toMatch(/safe|malicious|verified scrutinix/i);
    expect(screen.queryByLabelText(/^scan result/i)).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText(/checked this link and it is safe/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Checks" })).toBeNull();
    expect(screen.queryByRole("toolbar")).toBeNull();

    // The link's anatomy is Scrutinix's own computation, so it stays.
    expect(linkText(document.querySelector("#sx-link-anatomy"))).toBe(
      "https://paypal.com.secure-login.xyz/verify",
    );
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" &&
          /This link belongs to secure-login\.xyz, not paypal\.com\./.test(
            node.textContent ?? "",
          ),
      ),
    ).toBeTruthy();
  });

  it("treats a payload edited after signing as unverified", () => {
    // A real signature, carried over to a different payload.
    const view = withTestSecret(() =>
      resolveSharedView(
        forgedSafe,
        signSharePayload(maliciousShare),
        SHARE_NOW,
      ),
    );
    expect(view?.snapshot).toBeNull();

    render(
      <AnalyzerRuntimeProvider shared={view}>
        <ResultsSection />
      </AnalyzerRuntimeProvider>,
    );
    expect(screen.getByLabelText("Shared link, not verified")).toBeTruthy();
    expect(screen.queryByLabelText(/^scan result/i)).toBeNull();
  });

  it("shows nothing from a signed result older than three days, and says why", () => {
    // The attack: a genuine signed verdict, captured while the link was
    // benign, reshared after it turned. 72 hours and a minute later.
    renderApp(undefined, {
      payload: forgedSafe,
      now: Date.parse("2026-10-09T09:01:00.000Z"),
    });

    const band = screen.getByLabelText("Shared result, expired");
    expect(within(band).getByRole("heading").textContent).toBe(
      "Check this shared link yourself",
    );
    expect(
      within(band).getByText(
        "This shared result is more than 3 days old, so we're not showing it.",
      ),
    ).toBeTruthy();
    expect(
      within(band).getByRole("button", { name: "Scan this link" }),
    ).toBeTruthy();
    expect(band.getAttribute("style")).toContain("var(--sx-pending-fg)");
    expect(band.textContent).not.toMatch(/safe|malicious|verified scrutinix/i);
    expect(screen.queryByLabelText(/^scan result/i)).toBeNull();
    expect(screen.queryByText(/checked this link and it is safe/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Checks" })).toBeNull();
    expect(screen.queryByText("Shared link, not verified")).toBeNull();
  });

  it("still shows a signed result just inside three days", () => {
    renderApp(undefined, {
      payload: maliciousShare,
      now: Date.parse("2026-10-09T09:00:00.000Z"),
    });
    expect(screen.getByLabelText(/^scan result: malicious$/i)).toBeTruthy();
  });

  it.each([
    ["critical.scrutinix.test", "Don't open this link — it's a known threat."],
    ["example.com", "Looks safe to open."],
  ])(
    "gives the recipient of %s the instruction the sender's band showed",
    async (host, imperative) => {
      const result = resultFrom(
        host,
        await fixtureSignals(host),
        `https://${host}/login`,
      );
      const instruction = (band: HTMLElement) =>
        band.querySelector(".sx-band-imperative:not(.sx-slot)")?.textContent;

      // The sender's own band.
      const sender = renderApp(<OpenStored result={result} />);
      fireEvent.click(screen.getByRole("button", { name: "open stored" }));
      await waitFor(() =>
        expect(instruction(screen.getByLabelText(/^scan result: /i))).toBe(
          imperative,
        ),
      );
      sender.unmount();

      // The share the server issues for it, opened by the recipient.
      renderApp(undefined, {
        payload: encodeSharedSnapshot(buildSharedSnapshot(result)),
      });
      const band = screen.getByLabelText(/^scan result: /i);
      expect(band.textContent).toMatch(/Verified Scrutinix result/);
      expect(instruction(band)).toBe(imperative);
    },
  );

  it("keeps a snapshot signed before the basis existed hedged", () => {
    for (const [verdict, hedged] of [
      ["critical", "Don't open this link."],
      ["safe", "Probably safe — still check who sent it."],
    ] as const) {
      const { unmount } = renderApp(undefined, {
        payload: encodeSharedSnapshot({
          verdict,
          url: "https://example.com/login",
          summary: "",
          capturedAt: "2026-10-06T09:00:00.000Z",
          signature: Array(8).fill("clear"),
        }),
      });
      const band = screen.getByLabelText(/^scan result: /i);
      expect(
        band.querySelector(".sx-band-imperative:not(.sx-slot)")?.textContent,
        verdict,
      ).toBe(hedged);
      unmount();
    }
  });
});

describe("ResultsSection focus and states", () => {
  it.each([
    { shared: true, stop: "cancel" },
    { shared: true, stop: "fail" },
    { shared: false, stop: "cancel" },
    { shared: false, stop: "fail" },
  ])(
    "removes interrupted checks on $stop (shared: $shared)",
    async ({ shared, stop }) => {
      const stream = stubScanStream();
      renderApp(undefined, shared ? { payload: lookalikeShare } : undefined);
      const input = screen.getByRole("textbox", { name: "URL to analyze" });
      const other = "https://another.example/";
      fireEvent.change(input, { target: { value: other } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
        stream.send(scanStarted("interrupted", other), {
          type: "signal_result",
          name: "virusTotal",
          result: buildSignals(9).virusTotal,
        });
      });
      fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
      const checks = await screen.findByRole("toolbar", { name: "Checks" });
      expect(
        checks.querySelectorAll('[data-severity="malicious"]'),
      ).toHaveLength(1);
      expect(checks.querySelectorAll('[data-severity="pending"]')).toHaveLength(
        7,
      );

      await act(async () => {
        if (stop === "cancel") {
          fireEvent.click(screen.getByRole("button", { name: "Cancel scan" }));
        } else {
          stream.send({
            type: "scan_error",
            error: {
              code: "failed",
              retryable: true,
              message: "The scan stopped.",
            },
          });
        }
        stream.close();
      });
      if (stop === "fail")
        expect(await screen.findByText("The scan stopped.")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Evidence" })).toBeNull();
      expect(screen.queryByRole("toolbar", { name: "Checks" })).toBeNull();
      expect((input as HTMLInputElement).value).toBe(other);
      if (shared) {
        const original = screen.getByRole("list", { name: "Checks" });
        expect(
          original.querySelectorAll('[data-severity="clear"]'),
        ).toHaveLength(8);
        expect(screen.getByLabelText("Scan result: Look-alike")).toBeTruthy();
      } else {
        expect(screen.queryByRole("list", { name: "Checks" })).toBeNull();
        expect(screen.queryByLabelText(/^scan result:/i)).toBeNull();
      }
    },
  );

  it("keeps focus on the band when a shared snapshot's fresh scan starts", async () => {
    const stream = stubScanStream();
    const fresh = buildResult(
      "fresh-shared",
      7,
      "https://paypal.com.secure-login.xyz/verify",
    );
    renderApp(undefined, { payload: lookalikeShare });

    const run = screen.getByRole("button", { name: "Run a fresh scan" });
    run.focus();
    await act(async () => {
      fireEvent.click(run);
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Run a fresh scan" }),
      ).toBeNull();
      expect(document.activeElement?.id).toBe(VERDICT_HEADING_ID);
      expect(document.activeElement?.textContent).toBe("Checking");
    });

    await act(async () => {
      stream.send(...scanEvents(fresh));
      stream.close();
    });
    await waitFor(() => {
      expect(document.activeElement?.id).toBe(VERDICT_HEADING_ID);
      expect(document.activeElement?.textContent).toBe("Malicious");
    });
  });

  it("hands focus to the link field when a scan is cancelled", async () => {
    stubScanStream();
    renderApp();
    fireEvent.change(screen.getByRole("textbox", { name: "URL to analyze" }), {
      target: { value: "slow.example" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Analyze URL" }));
    });

    const cancel = await screen.findByRole("button", { name: "Cancel scan" });
    cancel.focus();
    await act(async () => {
      fireEvent.click(cancel);
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Cancel scan" })).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "URL to analyze" }),
      );
    });
  });

  it("says plainly when a saved entry predates per-check results", async () => {
    const legacy = sanitizeHistoryEntry({
      id: "legacy-1",
      url: "https://old.example/",
      verdict: "safe",
      signals: {},
      metadata: { scanId: "legacy-1" },
      savedAt: "2025-01-01T00:00:00.000Z",
    });
    expect(legacy).not.toBeNull();
    renderApp(<OpenStored result={legacy!} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    expect(
      await screen.findByText(/saved before per-check results were kept/),
    ).toBeTruthy();
    // No strip claiming eight failed checks, no rows, and no questions.
    expect(screen.queryByRole("toolbar", { name: "Checks" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Signals" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
  });

  it("draws eight failed cells for a real scan whose checks all failed", async () => {
    const signals = createPendingSignalResults();
    for (const name of signalNames) {
      signals[name] = {
        status: "error",
        data: null,
        error: "The provider timed out.",
        durationMs: 0,
      };
    }
    const failed = resultFrom("all-failed", signals, "https://down.example/");
    renderApp(<OpenStored result={failed} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));

    const evidence = await screen.findByRole("region", { name: "Evidence" });
    fireEvent.click(screen.getByRole("button", { name: "8 checks" }));
    expect(visibleText(evidence)).toContain("All failed");
    expect(
      visibleText(evidence).match(/The provider timed out\./g),
    ).toHaveLength(1);
    const strip = await screen.findByRole("toolbar", { name: "Checks" });
    expect(strip.querySelectorAll('[data-severity="error"]').length).toBe(8);
    expect(screen.queryByText(/saved before per-check results/)).toBeNull();
    // Nothing to answer with: Summary keeps the eight failed rows.
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
    expect(
      screen.getByRole("list", { name: "Signals" }).querySelectorAll("li"),
    ).toHaveLength(8);
  });

  it("keeps each reason with its check when failures differ", async () => {
    const signals = createPendingSignalResults();
    for (const name of signalNames) {
      signals[name] = {
        status: "error",
        data: null,
        error:
          name === "dns" ? "DNS did not respond." : "The provider timed out.",
        durationMs: 0,
      };
    }
    const failed = resultFrom(
      "mixed-failures",
      signals,
      "https://down.example/",
    );
    renderApp(<OpenStored result={failed} />);
    fireEvent.click(screen.getByRole("button", { name: "open stored" }));
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    const rows = await screen.findByRole("list", { name: "Signals" });
    expect(visibleText(rows.querySelector('[data-signal="dns"]')!)).toContain(
      "DNS did not respond.",
    );
    expect(visibleText(rows.querySelector('[data-signal="ssl"]')!)).toContain(
      "The provider timed out.",
    );
  });

  it("draws no Summary/Full switch for an Error result and keeps the choice for the next", async () => {
    const signals = createPendingSignalResults();
    for (const name of signalNames) {
      signals[name] = {
        status: "error",
        data: null,
        error: "The provider timed out.",
        durationMs: 0,
      };
    }
    const failed = resultFrom("all-failed", signals, "https://down.example/");
    expect(failed.verdict).toBe("error");
    const safe = resultFrom("safe", cleanSignals(), "https://example.com/");
    expect(safe.verdict).toBe("safe");
    renderApp(
      <>
        <OpenStored result={failed} label="open error" />
        <OpenStored result={safe} label="open safe" />
      </>,
    );
    const viewSwitch = () =>
      screen.queryByRole("switch", { name: /^Summary Full/ });

    // One view, so no control: nothing claims Summary while rows show.
    fireEvent.click(screen.getByRole("button", { name: "open error" }));
    await screen.findByRole("heading", { level: 2, name: "Error" });
    fireEvent.click(await screen.findByRole("button", { name: "8 checks" }));
    expect(viewSwitch()).toBeNull();
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
    expect(
      screen.getByRole("list", { name: "Signals" }).querySelectorAll("li"),
    ).toHaveLength(8);
    // The strip leads to the rows it shows, and a cell focuses its row.
    // They hold no evidence, so the hint promises a move, not an opening.
    const strip = screen.getByRole("toolbar", { name: "Checks" });
    expect(stripHint(strip)).toBe("Each check moves to its row below.");
    fireEvent.click(within(strip).getByRole("button", { name: /^Redirects:/ }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        document.querySelector('li[data-signal="redirectChain"]'),
      );
    });
    // A row with no evidence is a plain item read as one line, not a
    // named group whose name and contents both speak.
    const row = document.activeElement!;
    expect(row.hasAttribute("aria-label")).toBe(false);
    expect(spokenTextNodes(row)).toEqual([
      "Redirect Chain: The provider timed out.",
    ]);

    // The stored choice (Summary) is untouched for the next result.
    fireEvent.click(screen.getByRole("button", { name: "open safe" }));
    await screen.findByRole("list", { name: "Questions" });
    expect(viewSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(stripHint(screen.getByRole("toolbar", { name: "Checks" }))).toBe(
      "Each check moves to the question it answers below.",
    );

    // Full, then an Error, then back: Full is still the choice.
    fireEvent.click(viewSwitch()!);
    expect(viewSwitch()?.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "open error" }));
    await screen.findByRole("heading", { level: 2, name: "Error" });
    expect(viewSwitch()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "open safe" }));
    await screen.findByRole("list", { name: "Signals" });
    expect(viewSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("list", { name: "Questions" })).toBeNull();
  });
});

/**
 * The strip's description: one hint per mode, each with its own id (Safari
 * kept a hint's first words when its text changed), hidden and outside the
 * toolbar, which holds only the eight cells.
 */
function stripHint(strip: HTMLElement): string | null {
  const id = strip.getAttribute("aria-describedby") ?? "";
  expect(id).toMatch(/^sx-strip-hint-/);
  const hint = document.getElementById(id);
  expect(hint?.hidden).toBe(true);
  expect(strip.contains(hint)).toBe(false);
  expect(Array.from(strip.children).map((cell) => cell.tagName)).toEqual(
    Array(8).fill("BUTTON"),
  );
  expect(document.querySelectorAll('[id^="sx-strip-hint"]')).toHaveLength(1);
  return hint?.textContent ?? null;
}

/** Text a sighted user sees: closed <details> show only their <summary>. */
function seenText(root: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? "");
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.classList.contains("sr-only") || node.hasAttribute("hidden"))
      return;
    if (node.tagName === "DETAILS" && !(node as HTMLDetailsElement).open) {
      const summary = node.querySelector(":scope > summary");
      if (summary) walk(summary);
      return;
    }
    node.childNodes.forEach(walk);
  };
  walk(root);
  return parts.join(" ");
}

vi.mock("@/components/ui/lazy-toaster", () => ({
  getToast: async () => (await import("sonner")).toast,
}));
