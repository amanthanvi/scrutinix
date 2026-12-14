"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { announce, retract } from "@/components/ui/announcer";

import {
  type Tab,
  useAnalyzerRuntime,
} from "@/components/scrutinix/analyzer-runtime";
import { InputAnatomy } from "@/components/scrutinix/input-anatomy";
import { retryableChunk } from "@/components/scrutinix/retryable-chunk";
import { SingleInput } from "@/components/scrutinix/input-panels";
import { useLinkAnatomy } from "@/hooks/use-link-anatomy";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { warmResultValidators } from "@/lib/client/result-validators";
import { displayUrlOf, normalizeUrlInput } from "@/lib/domain/url";
import { ownershipSentence } from "@/lib/domain/verdict-guidance";

// A failed chunk stays inside the Batch panel: Single and any result on
// screen keep working.
const loadBatchInput = retryableChunk(
  () =>
    import("@/components/scrutinix/batch-input").then(
      (module) => module.BatchInput,
    ),
  "Batch didn't load. Check your connection and try again.",
);

const BatchInput = dynamic(() => loadBatchInput(), {
  loading: () => (
    <div aria-busy="true" className="flex flex-col gap-3">
      <Textarea
        rows={5}
        aria-hidden="true"
        tabIndex={-1}
        disabled
        className="text-body invisible resize-y font-mono"
      />
      <p aria-hidden="true" className="text-meta invisible">
        One link per line, up to 10. Cmd/Ctrl+Enter starts the batch.
      </p>
      <div
        aria-hidden="true"
        className="invisible flex flex-wrap items-center gap-2"
      >
        <Button tabIndex={-1} disabled className="h-12 px-6">
          Start batch
        </Button>
      </div>
    </div>
  ),
});

const PRESS_ANALYZE = "Press Analyze to check it.";

function StreamError({ message }: { message: string }) {
  return (
    <p role="alert" className="text-body mt-4 text-[var(--sx-danger-fg)]">
      {message}
    </p>
  );
}

export function ScanForm() {
  const {
    active,
    activeTab,
    batch,
    batchInput,
    formError,
    inputEditedSinceResult,
    prefill,
    scan,
    setActiveTab,
    setBatchInput,
    setFormError,
    shared,
    singleUrl,
    startBatchScan,
    startSingleScan,
    updateSingleUrl,
  } = useAnalyzerRuntime().form;

  // Arrived through `?url=`: the link is in the field and taken apart
  // below it, and Analyze holds focus for the tap (or Enter) that scans it.
  // Not the field: on a phone that would raise the keyboard over the link.
  useEffect(() => {
    if (prefill) document.getElementById("sx-analyze")?.focus();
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
  const arrival = useLinkAnatomy(prefill);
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
  const owner = arrival.anatomy?.impersonates
    ? ` ${ownershipSentence(arrival.anatomy.registeredDomain, arrival.anatomy.impersonates)}`
    : "";
  const arrivalMessage = `${filledIn}${owner} ${PRESS_ANALYZE}`;
  useEffect(() => {
    if (!filledIn || arrivalSaid.current !== null) return;
    if (!arrivalWaits) {
      arrivalSaid.current = "";
      return;
    }
    if (arrival.status === "pending") return;
    arrivalSaid.current = arrivalMessage;
    announce(arrivalMessage);
  }, [filledIn, arrivalWaits, arrival.status, arrivalMessage]);
  useEffect(() => {
    if (!arrivalWaits && arrivalSaid.current) retract(arrivalSaid.current);
  }, [arrivalWaits]);

  // The link in the field, taken apart before a scan: only while it is a
  // valid web link that isn't already the one on screen.
  const typed = normalizeUrlInput(singleUrl);
  // Shown with its fragment ("#/login"), which the scan itself never sees,
  // so a fragment alone doesn't make it a different link.
  const pasteUrl =
    typed.ok && typed.value.normalizedUrl !== shownUrl
      ? displayUrlOf(typed.value)
      : null;

  return (
    <section
      id="scan-console"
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
      {/* Manual activation: arrows move focus, Enter or Space switches.
          A screen reader moves focus as it reads (VoiceOver's VO-Right),
          and a tab that switched on focus swapped Single and its result
          for an empty Batch under the reader. */}
      <Tabs
        value={activeTab}
        activationMode="manual"
        onValueChange={(value) => {
          setActiveTab(value as Tab);
          setFormError(null);
        }}
        className="gap-5"
      >
        <TabsList aria-label="Scan mode">
          <TabsTrigger value="single">Single</TabsTrigger>
          {/* The hint says what Batch is without joining the tab's name.
              (Safari still reads it with the name, "Batch up to 10 links";
              an aria-label "Batch" would hide visible text from the name,
              which voice control needs.) */}
          <TabsTrigger
            value="batch"
            aria-describedby="sx-batch-tab-hint"
            className="flex-wrap gap-x-1.5"
          >
            Batch
            <span
              id="sx-batch-tab-hint"
              aria-hidden="true"
              className="font-normal text-[var(--sx-text-soft)]"
            >
              up to 10 links
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="single" className="mt-0">
          <SingleInput
            url={singleUrl}
            onUrlChange={(value) => {
              setFormError(null);
              updateSingleUrl(value);
            }}
            error={activeTab === "single" ? formError : null}
            streaming={scan.state.isStreaming}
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
            <div className="mt-7 sm:mt-9">
              <InputAnatomy url={pasteUrl} />
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="batch" className="mt-0">
          <BatchInput
            value={batchInput}
            onChange={(value) => {
              setFormError(null);
              setBatchInput(value);
            }}
            error={activeTab === "batch" ? formError : null}
            streaming={batch.state.isStreaming}
            onSubmit={() => void startBatchScan()}
            onCancel={batch.cancelBatch}
            results={batch.state.results}
          />
        </TabsContent>
      </Tabs>

      {scan.state.error ? (
        <StreamError message={scan.state.error.message} />
      ) : null}
      {batch.state.error ? (
        <StreamError message={batch.state.error.message} />
      ) : null}
    </section>
  );
}
