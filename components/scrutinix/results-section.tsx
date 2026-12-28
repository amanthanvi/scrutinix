"use client";

import { flushSync } from "react-dom";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { getToast } from "@/components/ui/lazy-toaster";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import {
  LinkAnatomyCompact,
  LinkAnatomyView,
} from "@/components/scrutinix/link-anatomy";
import { retryableChunk } from "@/components/scrutinix/retryable-chunk";
import { SignalRow } from "@/components/scrutinix/signal-row";
import {
  cellNumber,
  SignalStrip,
  SignatureStrip,
} from "@/components/scrutinix/signal-strip";
import {
  SummaryQuestionList,
  questionHeadingId,
} from "@/components/scrutinix/summary-questions";
import {
  VERDICT_HEADING_ID,
  formatSnapshotTime,
  VerdictBand,
  VerdictDetails,
  VerdictScore,
} from "@/components/scrutinix/verdict-panel";
import { SIGNAL_COUNT } from "@/components/shared/scrutinix-types";
import { ANNOUNCEMENT_MS } from "@/components/ui/announcer";
import { Button } from "@/components/ui/button";
import {
  getLoadedLinkParser,
  useLinkAnatomy,
  warmLinkParser,
} from "@/hooks/use-link-anatomy";
import { downloadTextFile } from "@/lib/client/export";
import {
  signalLabels,
  signalNames,
  type AnalysisResult,
  type SignalName,
  type SignalResults,
  type SignalSignature,
} from "@/lib/domain/types";
import { CHECK_FAILURE, countOf } from "@/lib/domain/copy";
import { SignalCell } from "@/components/scrutinix/signal-cell";
import {
  getSignalSignature,
  isLegacySignalRecord,
} from "@/lib/domain/signal-signature";
import {
  evidenceTimeOf,
  getSummaryQuestions,
  questionCiting,
} from "@/lib/domain/summary-questions";
import { normalizeUrlInput } from "@/lib/domain/url";
import { getVerdictAnnouncement } from "@/lib/domain/verdict-guidance";
import {
  ArrowLeft,
  Chevron,
  FileDown,
  Repeat,
  Share,
} from "@/components/ui/icons";

// Opened with the Batch tab, like Batch's input: a failed chunk stays here
// rather than hiding the scan form.
const BatchTable = retryableChunk(
  () =>
    import("@/components/scrutinix/batch-table").then(
      (module) => module.BatchTable,
    ),
  "Batch results didn't load. Check your connection and try again.",
  () => (
    <p className="text-meta text-[var(--sx-text-soft)]">
      Loading batch results…
    </p>
  ),
);

function RuntimeSignalRow<N extends SignalName>({
  evidenceTime,
  index,
  name,
  scored,
  signals,
}: {
  evidenceTime: number | undefined;
  index: number;
  name: N;
  scored: boolean;
  signals: SignalResults;
}) {
  return (
    <SignalRow
      name={name}
      result={signals[name]}
      index={index}
      scored={scored}
      evidenceTime={evidenceTime}
    />
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/**
 * Text the person must see to decide: the verdict word through the
 * instruction.
 */
function bringVerdictIntoView(
  heading: HTMLElement,
  behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth",
) {
  const answer =
    heading.closest("section")?.querySelector(".sx-band-imperative") ?? heading;
  const top = heading.getBoundingClientRect().top;
  const bottom = answer.getBoundingClientRect().bottom;
  if (top >= 0 && bottom <= window.innerHeight) return;
  heading.closest("section")?.scrollIntoView?.({ block: "start", behavior });
}

export function ResultsSection() {
  const { results } = useAnalyzerRuntime();
  return <Results {...results} />;
}

const Results = memo(function Results({
  reportOnly,
  inputEditedSinceResult,
  setEditingReport,
  active,
  activeTab,
  batch,
  batchEdited,
  selection,
  submittedSite,
  differentDraft,
  showPrevious,
  setShowPrevious,
  setActiveTab,
  openStoredResult,
  rescanUrl,
  scan,
  shareResult,
  shared,
  checksOpen,
  setChecksOpen,
  viewMode,
  setViewMode,
  verdictFocusRequest,
}: ReturnType<typeof useAnalyzerRuntime>["results"]) {
  const folded = differentDraft && !showPrevious;
  const batchReturn = useRef<number | null>(null);
  const sharedSnapshot = shared?.snapshot ?? null;
  const signals = active?.signals ?? scan.state.signals;
  const done = signalNames.filter((name) =>
    ["success", "error", "skipped"].includes(signals[name].status),
  ).length;
  // Both the strip and Full rows must mark every check that affected the score.
  const scored = new Set(active?.threatInfo?.scoredSignals);

  const linkUrl =
    active?.url ??
    (scan.state.isStreaming ? scan.state.url : null) ??
    shared?.url ??
    null;
  // A shared link arrives with the anatomy the server computed (same tldts,
  // same splitLinkAnatomy), so the browser parser is fetched only for other
  // links, and a shared look-alike hedges from the first paint.
  const serverAnatomy =
    shared && linkUrl === shared.url ? shared.anatomy : null;
  const parsed = useLinkAnatomy(
    activeTab === "single" && !serverAnatomy ? linkUrl : null,
  );
  const anatomy = serverAnatomy ?? parsed.anatomy;
  // Whether `impersonates` is final. A Safe band holds while "pending" and
  // reads "Unconfirmed" if the parser "failed": absent anatomy never means
  // "not a look-alike".
  const addressCheck = serverAnatomy ? "ready" : parsed.status;
  const impersonates = anatomy?.impersonates ?? null;

  const mismatch =
    submittedSite &&
    submittedSite.url === linkUrl &&
    anatomy &&
    submittedSite.site !== impersonates &&
    submittedSite.site !== anatomy.registeredDomain.toLowerCase()
      ? submittedSite.site
      : null;

  // Batch rows can be opened as results: have the parser ready by then.
  const hasBatchItems = batch.state.items.length > 0;
  useEffect(() => {
    if (hasBatchItems) warmLinkParser();
  }, [hasBatchItems]);

  // A stored result (history, batch "Open") replaced the view: move focus
  // to its verdict so keyboard and screen-reader users land on the answer,
  // and blank the live region for a beat so the same text (reopening the
  // same entry) is a real change and gets spoken again. The region itself
  // stays mounted: a freshly inserted live region is announced unreliably.
  const [announcedRequest, setAnnouncedRequest] = useState(0);
  // Hold a Safe verdict's announcement until the link's anatomy is settled,
  // so a look-alike is spoken with its hedge, never first as "Safe". A
  // failed parser settles it too: the announcement then says so. Any other
  // verdict is already a warning and is spoken at once.
  const reannouncing =
    verdictFocusRequest !== announcedRequest ||
    (active?.verdict === "safe" &&
      activeTab === "single" &&
      addressCheck === "pending");
  useEffect(() => {
    if (verdictFocusRequest === 0) return;
    document.getElementById(VERDICT_HEADING_ID)?.focus();
    const timer = window.setTimeout(
      () => setAnnouncedRequest(verdictFocusRequest),
      100,
    );
    return () => window.clearTimeout(timer);
  }, [verdictFocusRequest]);

  // On Back, the browser can restore the old scroll offset after focus has
  // returned to the heading: at once in WebKit, and in Chromium and Firefox
  // as a glide, because the page scrolls smoothly. Undo that once, only for
  // a restored view and only while focus is still there. Any later scroll,
  // and any after the reader's own input, is theirs.
  useEffect(() => {
    const heading = document.getElementById(VERDICT_HEADING_ID);
    if (!heading || document.activeElement !== heading) return;
    const stop = new AbortController();
    const listen = { signal: stop.signal, capture: true, passive: true };
    const keepInView = () => {
      if (stop.signal.aborted) return;
      if (document.activeElement !== heading) return stop.abort();
      const offset = window.scrollY;
      bringVerdictIntoView(heading, "instant");
      if (window.scrollY !== offset) stop.abort();
    };
    const frame = requestAnimationFrame(keepInView);
    window.addEventListener("scroll", keepInView, listen);
    window.addEventListener(
      "wheel",
      // A trackpad swipe Back can still be sending sideways momentum.
      ({ deltaX, deltaY }) => {
        if (Math.abs(deltaY) > Math.abs(deltaX)) stop.abort();
      },
      listen,
    );
    window.addEventListener(
      "keydown",
      ({ key }) => {
        if (!["Alt", "Control", "Meta", "Shift"].includes(key)) stop.abort();
      },
      listen,
    );
    window.addEventListener("touchstart", () => stop.abort(), listen);
    window.addEventListener("pointerdown", () => stop.abort(), listen);
    const timer = window.setTimeout(() => stop.abort(), 2_000);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      stop.abort();
    };
  }, []);

  // Re-scan removes the button that started it. Keep keyboard focus on the
  // band's heading: it reads "Checking" while the scan runs, and the same
  // node becomes the verdict when the result lands.
  const [bandFocusRequest, setBandFocusRequest] = useState(0);
  useEffect(() => {
    if (bandFocusRequest === 0) return;
    document.getElementById(VERDICT_HEADING_ID)?.focus({ preventScroll: true });
  }, [bandFocusRequest]);
  /** Any control that starts a scan of the shown link and then unmounts. */
  const rescanFromBand = (url: string) => {
    setBandFocusRequest((previous) => previous + 1);
    void rescanUrl(url);
  };

  const { cancelScan } = scan;
  const cancelFromReport = useCallback(() => {
    // The band unmounts and the editor reopens before focus returns.
    flushSync(cancelScan);
    document.getElementById("sx-url-input")?.focus();
  }, [cancelScan]);

  // Only handle Escape inside the running report. The editor and Batch
  // have their own shortcuts, including when the editor is reopened.
  useEffect(() => {
    if (activeTab !== "single" || !scan.state.isStreaming || active) return;
    const report = document.getElementById("sx-report");
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
        return;
      event.preventDefault();
      cancelFromReport();
    }
    report?.addEventListener("keydown", escape);
    return () => report?.removeEventListener("keydown", escape);
  }, [activeTab, scan.state.isStreaming, active, cancelFromReport]);

  // The editor folds on submission. Keep keyboard focus in the report,
  // including while a slow check can still be cancelled.
  useEffect(() => {
    if (reportOnly && scan.state.isStreaming && !active)
      document
        .getElementById(VERDICT_HEADING_ID)
        ?.focus({ preventScroll: true });
  }, [reportOnly, scan.state.isStreaming, active]);

  // If the focused control vanished, return to the answer (or the
  // editor on failure). Leave focus and scroll alone if the reader
  // moved elsewhere while waiting.
  const scanStartScroll = useRef<number | null>(null);
  useEffect(() => {
    // Wheel and touch scrolling can leave focus on the verdict heading.
    // Remember the position once, before any streamed updates arrive.
    if (scan.state.isStreaming) {
      scanStartScroll.current ??= window.scrollY;
      return;
    }
    const start = scanStartScroll.current;
    scanStartScroll.current = null;
    if (start === null) return;
    const lost =
      document.activeElement === document.body ||
      document.activeElement === null;
    const heading = document.getElementById(VERDICT_HEADING_ID);
    if (scan.state.result && heading && !folded) {
      if (!lost && document.activeElement !== heading) return;
      if (lost) heading.focus({ preventScroll: true });
      // Only when the band shows this scan: if the person opened a history
      // or batch result while it ran, a background finish must not pull the
      // page away from what they are reading.
      if (active === scan.state.result && window.scrollY === start)
        bringVerdictIntoView(heading);
      return;
    }
    if (lost) document.getElementById("sx-url-input")?.focus();
  }, [active, folded, scan.state.isStreaming, scan.state.result]);

  // A strip cell leads to its evidence: in Summary, the question citing
  // its check; in Full, its row, opened. Focus moves there.
  const signalListRef = useRef<HTMLUListElement>(null);
  const [revealRequest, setRevealRequest] = useState<{
    name: SignalName;
    at: number;
  } | null>(null);
  useEffect(() => {
    if (!revealRequest) return;
    const row = signalListRef.current?.querySelector<HTMLElement>(
      `li[data-signal="${revealRequest.name}"]`,
    );
    const target =
      row ??
      document.getElementById(
        questionHeadingId(questionCiting(revealRequest.name)),
      );
    if (!target) return;
    const details = row?.querySelector("details");
    if (details) details.open = true;
    (row?.querySelector<HTMLElement>("summary") ?? target).focus({
      preventScroll: true,
    });
    target.scrollIntoView?.({
      block: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    setRevealRequest(null);
  }, [revealRequest]);

  const activateSignal = (name: SignalName) => {
    setRevealRequest({ name, at: Date.now() });
  };

  // Saved before per-check results were kept: no strip, no rows to show.
  const legacyRecord = active !== null && isLegacySignalRecord(active.signals);
  // A cancelled or failed stream can still hold partial readings. They
  // never belong to a shared link that comes back into view underneath.
  const hasSignalActivity = active ? !legacyRecord : scan.state.isStreaming;
  // When every check has returned the same failure, show the group as
  // soon as the last check arrives. Waiting for the verdict would flash
  // five empty answers and then move the rest of the page.
  const firstError = signals[signalNames[0]].error;
  const sharedFailure =
    (active ? active.verdict === "error" : scan.state.isStreaming) &&
    firstError &&
    signalNames.every(
      (name) =>
        signals[name].status === "error" &&
        !signals[name].data &&
        signals[name].error === firstError,
    )
      ? firstError
      : null;
  // Different failures keep their own reasons. Either way there is only
  // one view. Preserve the person's choice for their next result.
  const hasSummary = active?.verdict !== "error" && !sharedFailure;
  const shownView = hasSummary ? viewMode : "full";
  const showQuestions = hasSignalActivity && shownView === "summary";
  // One clock for every relative age, in Summary and Full: a finished
  // result's own check time, or the server's start time while a scan
  // streams, so ages don't jump when the verdict lands.
  const evidenceTime = active
    ? evidenceTimeOf(active.metadata)
    : scan.state.isStreaming && scan.state.startedAt
      ? evidenceTimeOf({ checkedAt: scan.state.startedAt })
      : undefined;
  const parser = getLoadedLinkParser();
  const questions =
    showQuestions && linkUrl
      ? getSummaryQuestions({
          url: linkUrl,
          signals,
          now: evidenceTime,
          registeredDomainOf: parser
            ? (host) => parser.registrableDomainOf(parser.parse, host)
            : null,
        })
      : null;
  // A shared link with nothing else on screen: its band (verified snapshot
  // or the neutral "check it yourself") and Scrutinix's own anatomy.
  const showShared = !active && !scan.state.isStreaming && shared !== null;

  const signature = hasSignalActivity
    ? getSignalSignature(signals, scored)
    : null;
  const score = active ? (
    <VerdictScore
      result={active}
      impersonates={impersonates}
      mismatch={mismatch}
      addressCheck={addressCheck}
    />
  ) : null;
  const details = active ? (
    <div className="mt-2">
      <VerdictDetails
        result={active}
        impersonates={impersonates}
        mismatch={mismatch}
        addressCheck={addressCheck}
      />
    </div>
  ) : scan.state.isStreaming ? (
    // Keep saved scans in place when the reasoning becomes available.
    <div className="mt-2 min-h-11" aria-hidden="true" />
  ) : null;

  return (
    <section aria-label="Results" className="flex flex-col">
      <LiveStatus
        text={
          reannouncing || (activeTab === "single" && folded)
            ? ""
            : getLiveStatus({
                activeTab,
                active,
                scanStreaming: scan.state.isStreaming,
                batchStreaming: batch.state.isStreaming,
                batchDone: batch.state.results.length,
                batchTotal: batch.state.items.length,
                impersonates,
                mismatch,
                addressUnchecked: addressCheck === "failed",
                registeredDomain: anatomy?.registeredDomain ?? null,
              })
        }
      />

      {activeTab === "batch" ? (
        <BatchTable
          items={batch.state.items}
          isStreaming={batch.state.isStreaming}
          results={batch.state.results}
          draftEdited={batchEdited}
          error={batch.state.error?.message}
          onSelectResult={openStoredResult}
          onReturn={(button, index) => {
            // The batch may still be filling in. Address the original
            // row by position, even when several rows have the same URL.
            if (button && batchReturn.current === index) {
              batchReturn.current = null;
              button.focus();
            }
          }}
        />
      ) : (
        <>
          {differentDraft && active ? (
            <div className="sx-previous">
              <p className="min-w-0">
                <span className="text-meta block font-medium">
                  Previous report
                </span>
                <LinkAnatomyCompact url={active.url} anatomy={anatomy} />
              </p>
              <button
                type="button"
                className="sx-link text-meta min-h-11"
                aria-expanded={!folded}
                aria-controls="sx-report"
                onClick={() => setShowPrevious(folded)}
              >
                {folded ? "Show report" : "Hide report"}
              </button>
            </div>
          ) : null}
          <div
            id="sx-report"
            hidden={folded}
            className={folded ? undefined : "contents"}
          >
            {active || scan.state.isStreaming ? (
              <div className="sx-actions">
                {!shared ? (
                  <button
                    type="button"
                    className="sx-edit-link"
                    aria-controls="scan-console"
                    aria-expanded={!reportOnly}
                    onClick={() => {
                      const url = active?.url ?? scan.state.url;
                      const editor = document.getElementById("sx-url-input");
                      if (!(editor instanceof HTMLInputElement)) return;
                      const draft = normalizeUrlInput(editor.value);
                      const sameLink =
                        editor.value === url ||
                        (draft.ok && draft.value.normalizedUrl === url);
                      if (!reportOnly && !inputEditedSinceResult) {
                        setEditingReport(false);
                        return;
                      }
                      flushSync(() => setEditingReport(true));
                      editor.focus({ preventScroll: true });
                      if (sameLink) editor.select();
                      editor.scrollIntoView?.({ block: "center" });
                    }}
                  >
                    <ArrowLeft />
                    {reportOnly || inputEditedSinceResult
                      ? "Check another link"
                      : "Close editor"}
                  </button>
                ) : null}
                {/* Reserve the action row while checking, including when
                    larger text puts it on a second line. */}
                <div
                  className={active ? "sx-tools" : "sx-tools invisible"}
                  inert={!active}
                  aria-hidden={!active}
                >
                  <Button
                    type="button"
                    size="sm"
                    id="sx-download"
                    showTooltip
                    aria-label="Download result (JSON)"
                    onClick={async () => {
                      if (!active) return;
                      downloadTextFile(
                        "scan.json",
                        JSON.stringify(active, null, 2),
                        "application/json",
                      );
                      (await getToast()).success("Downloaded scan.json");
                    }}
                  >
                    <FileDown />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    showTooltip
                    aria-label="Share"
                    onClick={() => active && void shareResult(active)}
                  >
                    <Share />
                  </Button>
                  {active?.verdict !== "error" ? (
                    <Button
                      type="button"
                      size="sm"
                      showTooltip
                      aria-label="Re-scan"
                      onClick={() => active && rescanFromBand(active.url)}
                    >
                      <Repeat />
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
            {selection ? (
              <ReportSource
                result={selection.result}
                batchIndex={selection.batchIndex}
                total={batch.state.items.length}
                onBack={(index) => {
                  batchReturn.current = index;
                  setActiveTab("batch");
                }}
              />
            ) : null}
            <VerdictBand
              result={active}
              isStreaming={scan.state.isStreaming}
              sharedSnapshot={sharedSnapshot}
              sharedUrl={shared?.url}
              unverifiedShare={shared !== null && sharedSnapshot === null}
              expiredShare={shared?.expired ?? false}
              completedSignals={done}
              impersonates={impersonates}
              mismatch={mismatch}
              addressCheck={addressCheck}
              evidenceShown={hasSignalActivity && checksOpen}
              onCancelScan={cancelFromReport}
              onRetry={active ? () => rescanFromBand(active.url) : undefined}
              onRunSharedScan={
                shared ? () => rescanFromBand(shared.url) : undefined
              }
            />

            {linkUrl ? (
              // A plain block under its own heading: the pasted link's
              // breakdown is the region named "The link, taken apart".
              <div className="sx-link-breakdown">
                <h3
                  id="sx-link-anatomy-heading"
                  tabIndex={-1}
                  className="sr-only scroll-mt-5"
                >
                  The link, taken apart
                </h3>
                <LinkAnatomyView url={linkUrl} anatomy={anatomy} />
              </div>
            ) : null}

            {showShared && sharedSnapshot?.signature ? (
              <Checks
                signature={sharedSnapshot.signature}
                open={checksOpen}
                onChange={setChecksOpen}
                shared
              >
                <div className="sx-strip-index">
                  <SignatureStrip signature={sharedSnapshot.signature} />
                </div>
              </Checks>
            ) : null}

            {legacyRecord ? (
              <p className="text-body mt-10 max-w-[65ch] text-[var(--sx-text-muted)]">
                This scan was saved before per-check results were kept, so its
                eight checks can&apos;t be shown. Re-scan for a fresh result.
              </p>
            ) : null}

            {signature ? (
              <Checks
                signature={signature}
                open={checksOpen}
                onChange={setChecksOpen}
                streaming={scan.state.isStreaming}
              >
                <div className="sx-check-options">
                  {score}
                  {hasSummary ? (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={viewMode === "full"}
                      onClick={(event) => {
                        // Each label selects its own view. The centre and
                        // keyboard activation toggle the switch.
                        const mode = (event.target as HTMLElement).dataset.mode;
                        setViewMode(
                          mode === "summary" || mode === "full"
                            ? mode
                            : viewMode === "summary"
                              ? "full"
                              : "summary",
                        );
                      }}
                      className="sx-view"
                    >
                      <ViewLabels full={viewMode === "full"} />
                      <span className="sr-only">{" signal list"}</span>
                    </button>
                  ) : (
                    <span className="relative inline-grid max-w-full">
                      <span className="sx-view invisible" aria-hidden="true">
                        <ViewLabels full />
                      </span>
                      {sharedFailure ? (
                        <span className="absolute inset-0 flex items-center justify-end">
                          All failed
                        </span>
                      ) : null}
                    </span>
                  )}
                </div>

                {/* The strip heads the evidence as its index: each numbered
                  cell leads to the question citing it (or its row in Full,
                  and on an Error result, whose rows hold no evidence). */}
                <div className="sx-strip-index">
                  <SignalStrip
                    signals={signals}
                    signature={signature}
                    streaming={scan.state.isStreaming && !active}
                    leadsTo={
                      questions ? "question" : hasSummary ? "row" : "status-row"
                    }
                    onActivate={activateSignal}
                  />
                </div>

                {questions ? (
                  <SummaryQuestionList
                    key={linkUrl}
                    questions={questions}
                    scored={scored}
                  />
                ) : sharedFailure ? (
                  <>
                    <ul
                      ref={signalListRef}
                      role="list"
                      aria-label="Signals"
                      className="text-meta grid gap-x-5 gap-y-3 border-b border-[var(--sx-border)] py-4 min-[25rem]:grid-cols-2 lg:grid-cols-4"
                    >
                      {signalNames.map((name) => (
                        <li
                          key={name}
                          data-signal={name}
                          tabIndex={-1}
                          className="flex scroll-mt-6 items-center gap-2 outline-offset-2"
                        >
                          <span className="sr-only select-none">{`${signalLabels[name]}: ${sharedFailure}`}</span>
                          <span
                            aria-hidden="true"
                            className="sx-tag"
                            data-n={cellNumber(name)}
                          />
                          <span aria-hidden="true" className="wrap-anywhere">
                            {signalLabels[name]}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {sharedFailure !== CHECK_FAILURE ? (
                      <p className="mt-3 wrap-anywhere">{sharedFailure}</p>
                    ) : null}
                  </>
                ) : (
                  <ul
                    ref={signalListRef}
                    role="list"
                    aria-label="Signals"
                    className="divide-y divide-[var(--sx-border)] border-b border-[var(--sx-border)]"
                  >
                    {signalNames.map((signalName, index) => (
                      <RuntimeSignalRow
                        key={signalName}
                        name={signalName}
                        signals={signals}
                        scored={scored.has(signalName)}
                        index={index}
                        evidenceTime={evidenceTime}
                      />
                    ))}
                  </ul>
                )}
                {details}
              </Checks>
            ) : legacyRecord ? (
              <>
                {score}
                {details}
              </>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
});

/** Shared results carry only the signed readings. A live report also
 * has a score, interactive checks and the evidence behind them. */
function Checks({
  signature,
  open,
  onChange,
  streaming = false,
  shared = false,
  children,
}: {
  signature: SignalSignature;
  open: boolean;
  onChange: (open: boolean) => void;
  streaming?: boolean;
  shared?: boolean;
  children: ReactNode;
}) {
  // Keep opened questions and Full rows intact when the reader folds
  // the report. A scan whose checks were never opened needs neither.
  const [opened, setOpened] = useState(open);
  return (
    <section aria-labelledby="sx-evidence-heading" className="sx-evidence">
      <h3
        id="sx-evidence-heading"
        aria-label={shared ? "Shared checks" : "Evidence"}
        tabIndex={-1}
      >
        <button
          type="button"
          className="sx-checks-toggle"
          aria-expanded={open}
          aria-controls="sx-check-index"
          onClick={() => {
            setOpened(true);
            onChange(!open);
          }}
        >
          {SIGNAL_COUNT} checks
          <span className="sx-check-marks" aria-hidden="true">
            {signature.map((severity, index) => (
              <SignalCell
                key={signalNames[index]}
                severity={severity}
                live={streaming}
                settled={shared}
              />
            ))}
          </span>
          <Chevron />
        </button>
      </h3>
      <div id="sx-check-index" hidden={!open}>
        {opened || open ? children : null}
      </div>
    </section>
  );
}

/** A saved result has a time and a way back to the list it came from. */
function ReportSource({
  result,
  batchIndex,
  total,
  onBack,
}: {
  result: AnalysisResult;
  batchIndex?: number;
  total: number;
  onBack: (index: number) => void;
}) {
  const checked = result.metadata?.checkedAt || result.metadata?.completedAt;
  return (
    <div className="sx-report-source text-meta flex flex-wrap items-center justify-between gap-x-4 text-[var(--sx-text-muted)]">
      <button
        type="button"
        className="sx-link inline-flex min-h-11 items-center gap-2"
        onClick={() => {
          if (batchIndex !== undefined) return onBack(batchIndex);
          // The entry could have aged off the page or been cleared while
          // this report stayed open. Prefer the list, then the scanner.
          (
            document.getElementById(`sx-history-entry-${result.id}`) ??
            document.getElementById("sx-history-heading") ??
            document.getElementById("sx-url-input")
          )?.focus();
        }}
      >
        <ArrowLeft className="size-4 shrink-0" />
        {batchIndex !== undefined ? "Back to batch results" : "Back to history"}
      </button>
      <span className="tabular-nums">
        {batchIndex !== undefined
          ? `Link ${batchIndex + 1} of ${total}`
          : checked
            ? `Checked ${formatSnapshotTime(checked)}`
            : "Saved scan"}
      </span>
    </div>
  );
}

/** Visible text stays first in the switch's name (WCAG 2.5.3). */
function ViewLabels({ full }: { full: boolean }) {
  return (
    <>
      <span className="sx-segment" data-mode="summary" data-selected={!full}>
        Summary
      </span>{" "}
      <span className="sx-segment" data-mode="full" data-selected={full}>
        Full
      </span>
    </>
  );
}

/**
 * The polite live region. It stays mounted (a region inserted with its
 * message is announced unreliably) and holds each message only long enough
 * to be spoken: it sits before the band, so a reader moving through the
 * page would otherwise hear the result twice. A message that comes back
 * (the same result reopened, after a blank) is shown, and spoken, again.
 */
function LiveStatus({ text }: { text: string }) {
  const [spoken, setSpoken] = useState({ text, cleared: false });
  if (spoken.text !== text) setSpoken({ text, cleared: false });
  const cleared = spoken.text === text && spoken.cleared;
  useEffect(() => {
    if (!text || cleared) return;
    const timer = window.setTimeout(
      () => setSpoken({ text, cleared: true }),
      ANNOUNCEMENT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [text, cleared]);
  return (
    <p className="sr-only" aria-live="polite">
      {cleared ? "" : text}
    </p>
  );
}

/**
 * Polite live-region text: that the scan (or batch) started, then the
 * shown verdict (or how the batch ended). Progress in between is the
 * band's visible count, not a message per finished check.
 */
function getLiveStatus({
  activeTab,
  active,
  scanStreaming,
  batchStreaming,
  batchDone,
  batchTotal,
  impersonates,
  mismatch,
  addressUnchecked,
  registeredDomain,
}: {
  activeTab: "single" | "batch";
  active: AnalysisResult | null;
  scanStreaming: boolean;
  batchStreaming: boolean;
  batchDone: number;
  batchTotal: number;
  impersonates: string | null;
  mismatch: string | null;
  addressUnchecked: boolean;
  registeredDomain: string | null;
}): string {
  if (activeTab === "batch") {
    if (batchStreaming) return `Checking ${countOf(batchTotal, "link")}.`;
    if (batchTotal === 0) return "";
    // Error, rate limit, or cancel: nothing completed the rest.
    return batchDone < batchTotal
      ? `Batch stopped: ${batchDone} of ${batchTotal} links scanned.`
      : `Batch complete: ${batchDone} of ${batchTotal} links scanned.`;
  }

  // A displayed result outranks progress, matching the verdict band: an
  // opened saved result is announced even while a scan streams behind it.
  if (scanStreaming && !active) {
    return `Checking the link: ${SIGNAL_COUNT} checks running.`;
  }

  return active
    ? getVerdictAnnouncement({
        ...active,
        mismatch,
        impersonates,
        addressUnchecked,
        registeredDomain,
      })
    : "";
}
