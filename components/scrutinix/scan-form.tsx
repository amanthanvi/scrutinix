"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { announce, retract } from "@/components/ui/announcer";
import { getToast } from "@/components/ui/lazy-toaster";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { InputAnatomy } from "@/components/scrutinix/input-anatomy";
import { retryableChunk } from "@/components/scrutinix/retryable-chunk";
import {
  BatchFrame,
  listWarning,
  SingleInput,
} from "@/components/scrutinix/input-panels";
import { useLinkAnatomy } from "@/hooks/use-link-anatomy";
import { ScanModes } from "@/components/scrutinix/scan-modes";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { warmResultValidators } from "@/lib/client/result-validators";
import type { LinkAnatomy } from "@/lib/domain/link-anatomy";
import { displayUrlOf } from "@/lib/domain/url";
import { ownershipSentence } from "@/lib/domain/verdict-guidance";

// A failed chunk stays inside the Batch panel: Single and any result on
// screen keep working.
const BatchInput = retryableChunk(
  () =>
    import("@/components/scrutinix/batch-input").then(
      (module) => module.BatchInput,
    ),
  "Batch didn't load. Check your connection and try again.",
  () => (
    <BatchFrame
      loading
      actions={
        <Button tabIndex={-1} disabled className="h-12 px-6" variant="primary">
          Start batch
        </Button>
      }
    >
      <Textarea
        rows={4}
        tabIndex={-1}
        disabled
        placeholder="Loading batch editor…"
        className="text-body resize-y font-mono leading-7"
      />
    </BatchFrame>
  ),
);

const PRESS_ANALYZE = "Press Analyze to check it.";

export function ScanForm({
  prefillAnatomy,
}: {
  prefillAnatomy?: LinkAnatomy | null;
}) {
  const {
    active,
    activeTab,
    batch,
    batchEdited,
    batchInput,
    formError,
    inputEditedSinceResult,
    prefill,
    reportOnly,
    scan,
    setActiveTab,
    setBatchInput,
    setFormError,
    shared,
    singleUrl,
    typed,
    startBatchScan,
    startSingleScan,
    updateSingleUrl,
  } = useAnalyzerRuntime().form;
  const focusPastedList = useRef(false);

  // Arrived through `?url=`: the link is in the field and taken apart
  // below it, and Analyze holds focus for the tap (or Enter) that scans it.
  // Not the field: on a phone that would raise the keyboard over the link.
  // The owner may already be rendered. Focus before the preview's
  // effect checks how much of the link fits beside the action.
  useLayoutEffect(() => {
    if (prefill) {
      document.getElementById("sx-analyze")?.focus();
      return;
    }
    // "Check a link" at the end of a reading page asks for the editor.
    // Leave every ordinary arrival, shared report and restored visit alone.
    if (window.location.hash !== "#scan-console") return;
    const frame = requestAnimationFrame(() => {
      const field = document.getElementById("sx-url-input");
      if (
        field instanceof HTMLInputElement &&
        !field.value &&
        document.activeElement === document.body &&
        !document.getElementById("sx-verdict-heading")
      )
        field.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [prefill]);

  // The link on screen already (a result, a running scan, or a shared
  // link), whose own anatomy shows below.
  const shownUrl =
    active?.url ??
    (scan.state.isStreaming ? scan.state.url : null) ??
    shared?.url ??
    null;

  // And it is said once, with the site the link really belongs to when it
  // spells out another, so the arrival doesn't depend on focus: TalkBack
  // said only "Analyze URL, button", and VoiceOver's own reading of a new
  // page moves focus away from Analyze. Only while the link still waits
  // untouched: once the visitor edits it, scans, or switches to Batch, an
  // arrival not yet said never is, and one already said is taken back.
  const arrival = useLinkAnatomy(prefillAnatomy ? null : prefill);
  const original = prefillAnatomy ?? arrival.anatomy;
  // What was said, exactly: a parser that recovers later changes
  // `arrivalMessage`, but only the words said can be taken back.
  const arrivalSaid = useRef<string | null>(null);
  const filledIn = prefill
    ? `Link filled in: ${new URL(prefill).hostname}.`
    : "";
  const arrivalWaits =
    filledIn !== "" &&
    activeTab === "single" &&
    singleUrl === prefill &&
    !shownUrl;
  const owner = original?.impersonates
    ? ` ${ownershipSentence(original.registeredDomain, original.impersonates)}`
    : "";
  const arrivalMessage = `${filledIn}${owner} ${PRESS_ANALYZE}`;
  useEffect(() => {
    if (!filledIn || arrivalSaid.current !== null) return;
    if (!arrivalWaits) {
      arrivalSaid.current = "";
      return;
    }
    if (!original && arrival.status === "pending") return;
    arrivalSaid.current = arrivalMessage;
    announce(arrivalMessage);
  }, [filledIn, arrivalWaits, original, arrival.status, arrivalMessage]);
  useEffect(() => {
    if (!arrivalWaits && arrivalSaid.current) retract(arrivalSaid.current);
  }, [arrivalWaits]);

  // The link in the field, taken apart before a scan: only while it is a
  // valid web link that isn't already the one on screen.
  // Shown with its fragment ("#/login"), which the scan itself never sees,
  // so a fragment alone doesn't make it a different link.
  const pasteUrl =
    typed.ok && typed.value.normalizedUrl !== shownUrl
      ? // The browser can encode an arrived link differently from the
        // server. Hydrate with the spelling the server rendered.
        singleUrl === prefill
        ? prefill
        : displayUrlOf(typed.value)
      : null;

  return (
    <section
      id="scan-console"
      hidden={reportOnly}
      aria-label="Scan console"
      onFocusCapture={warmResultValidators}
    >
      {/* The arrival in reading order too, from the first paint, while the
          link waits untouched: VoiceOver's own reading of a new page talked
          over the announcement in Safari. Before the tabs, not in the
          panel: TalkBack reads a focusable panel's text with its name, so
          there it was said twice. The owner sentence follows in the link's
          anatomy, after the field. */}
      {arrivalWaits ? (
        <p className="sr-only">{`${filledIn} ${PRESS_ANALYZE}`}</p>
      ) : null}
      <ScanModes
        active={activeTab}
        onChoose={(mode) => {
          if (mode === activeTab) return;
          focusPastedList.current = false;
          setActiveTab(mode);
          setFormError(null);
        }}
        single={
          <>
            <SingleInput
              url={singleUrl}
              onPasteList={(list) => {
                // Never change the submitted list, another draft or the
                // single link that was in the field before this paste.
                if (batchInput.trim() || batch.state.isStreaming) {
                  void getToast().then((toast) =>
                    toast(
                      "You copied more than one link. Paste into Batch to add to your existing list.",
                    ),
                  );
                  return;
                }
                setFormError(null);
                setBatchInput(list);
                focusPastedList.current = true;
                setActiveTab("batch");
                announce(
                  [
                    "Links pasted into Batch.",
                    listWarning(list),
                    "Review the list before starting.",
                  ]
                    .filter(Boolean)
                    .join(" "),
                );
              }}
              onUrlChange={(value) => {
                setFormError(null);
                updateSingleUrl(value);
              }}
              error={activeTab === "single" ? formError : null}
              streaming={scan.state.isStreaming}
              offerExample={!shownUrl && !singleUrl && !formError}
              // A shared link's band (verified or not) counts as a result on
              // screen: its scan button ("Run a fresh scan", or "Scan this
              // link" when unverified) is then the one primary action.
              showingResult={
                (Boolean(active) ||
                  (Boolean(shared) && !scan.state.isStreaming)) &&
                !inputEditedSinceResult
              }
              onSubmit={() => void startSingleScan()}
              onCancel={scan.cancelScan}
            />
            {pasteUrl ? (
              <div className="sx-address-preview">
                <InputAnatomy
                  url={pasteUrl}
                  initial={pasteUrl === prefill ? prefillAnatomy : null}
                />
              </div>
            ) : null}
          </>
        }
        batch={
          <BatchInput
            value={batchInput}
            onReady={(field) => {
              if (focusPastedList.current) {
                focusPastedList.current = false;
                field.focus();
              }
            }}
            onChange={setBatchInput}
            streaming={batch.state.isStreaming}
            onSubmit={startBatchScan}
            onCancel={batch.cancelBatch}
            submitted={
              !batchEdited &&
              !batch.state.error &&
              (batch.state.isStreaming ||
                (batch.state.results.length > 0 &&
                  batch.state.items.length === batch.state.results.length))
            }
          />
        }
      />

      {activeTab === "single" && !active && !formError && scan.state.error ? (
        <p role="alert" className="text-body mt-4 text-[var(--sx-danger-fg)]">
          {scan.state.error.message}
        </p>
      ) : null}
    </section>
  );
}
