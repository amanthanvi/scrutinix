import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AnalyzerRuntimeProvider } from "@/components/scrutinix/analyzer-runtime";
import { NoLinkNote } from "@/components/scrutinix/no-link-note";
import { announce, Announcer } from "@/components/ui/announcer";
import { ResultsSection } from "@/components/scrutinix/results-section";
import { ScanForm } from "@/components/scrutinix/scan-form";
import { NO_LINK_NOTE } from "@/lib/domain/share-launch";
import { storedResult } from "@/tests/dom/helpers/parser-states";
import { stubFinishedScan } from "@/tests/dom/helpers/scan-stream";

const stubScan = (url: string) =>
  stubFinishedScan(storedResult("malicious", url));

const LINK = "https://parcel-help.example/track";

/** The page as `/?nolink=1` renders it: the note under the form. */
function renderArrival() {
  return render(
    <AnalyzerRuntimeProvider>
      <ScanForm />
      <NoLinkNote note={NO_LINK_NOTE} />
      <ResultsSection />
      <Announcer />
    </AnalyzerRuntimeProvider>,
  );
}

function urlInput() {
  return screen.getByRole<HTMLInputElement>("textbox", {
    name: /url to analyze/i,
  });
}

/** The visible line (in reading order too), if drawn. */
function visibleNote() {
  return (
    [...document.querySelectorAll("p:not([role='status'])")].find(
      (node) => node.textContent === NO_LINK_NOTE,
    ) ?? null
  );
}

beforeEach(() => {
  window.history.replaceState(null, "", "/?nolink=1");
  // The page's status region is one per page; start each test with it empty.
  announce("");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("arriving from a share with no link to fill in (/?nolink=1)", () => {
  it("says so in one line, once, until the person types, and fills in and scans nothing", async () => {
    const fetchMock = stubScan(LINK);
    renderArrival();

    // Drawn from the first render; the status region is there, empty, so
    // the sentence that lands in it is a change a screen reader speaks.
    expect(visibleNote()).not.toBeNull();
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    const changes: string[] = [];
    const observer = new MutationObserver(() => {
      changes.push(region.textContent ?? "");
    });
    observer.observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    await waitFor(() => expect(region.textContent).toBe(NO_LINK_NOTE));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 1_000)));
    observer.disconnect();
    expect(changes).toEqual([NO_LINK_NOTE]);

    expect(urlInput().value).toBe("");
    expect(document.activeElement).toBe(document.body);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(urlInput(), { target: { value: "h" } });
    expect(region.textContent).toBe("");
  });

  it("goes for good once the person types, even if they clear the field", async () => {
    renderArrival();
    fireEvent.change(urlInput(), { target: { value: "h" } });
    expect(visibleNote()).toBeNull();
    fireEvent.change(urlInput(), { target: { value: "" } });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(visibleNote()).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("goes once the person types in Batch instead", async () => {
    renderArrival();
    fireEvent.click(screen.getByRole("tab", { name: "Batch" }));
    const batchInput = await screen.findByRole("textbox", {
      name: /urls to analyze/i,
    });
    // Switching tabs alone changes nothing the note says.
    expect(visibleNote()).not.toBeNull();
    fireEvent.change(batchInput, { target: { value: "example.com" } });
    expect(visibleNote()).toBeNull();
  });

  it("gives way to the form's own error on an empty Analyze, so it is said once", async () => {
    const fetchMock = stubScan(LINK);
    renderArrival();
    fireEvent.click(screen.getByRole("button", { name: /analyze url/i }));
    await screen.findByText("Paste a link to check.");
    expect(visibleNote()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves the address once a result lands", async () => {
    stubScan(LINK);
    renderArrival();
    fireEvent.change(urlInput(), { target: { value: LINK } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /analyze url/i }));
    });
    // The address is cleaned up in an effect after the report renders.
    await waitFor(() => {
      expect(screen.getByLabelText(/^scan result: /i)).toBeDefined();
      expect(window.location.search).toBe("");
    });
  });
});
