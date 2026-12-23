"use client";

import dynamic from "next/dynamic";
import { useEffect, useTransition } from "react";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { retryableChunk } from "@/components/scrutinix/retryable-chunk";
import { Button } from "@/components/ui/button";
import { warmLinkParser } from "@/hooks/use-link-anatomy";
import { useScanHistory } from "@/hooks/use-scan-history";

const loadHistoryPanel = retryableChunk(
  () =>
    import("@/components/scrutinix/history-panel").then(
      (module) => module.HistoryPanel,
    ),
  "History didn't load. Check your connection and try again.",
);

const HistoryPanel = dynamic(() => loadHistoryPanel(), {
  loading: () => (
    // Nothing visible while history loads: most visits have none.
    <div role="region" aria-label="Scan history" aria-busy="true" />
  ),
});

export function HistorySection() {
  const {
    afterReport,
    drainHistoryQueue,
    historyQueue,
    openStoredResult,
    position,
  } = useAnalyzerRuntime().history;
  const {
    addResults,
    canUndoClear,
    clearHistory,
    entries,
    filteredEntries,
    historyQuery,
    historyUnavailable,
    retryHistory,
    setHistoryQuery,
    undoClearHistory,
  } = useScanHistory();
  const [retrying, startRetry] = useTransition();

  // An opened entry shows its link anatomy (and any look-alike hedge) at
  // once only if the parser is already here: load it as soon as there is
  // history to open, not on the click.
  const hasEntries = entries.length > 0;
  useEffect(() => {
    if (hasEntries) warmLinkParser();
  }, [hasEntries]);

  useEffect(() => {
    if (!historyQueue.length) return;
    void addResults(...historyQueue);
    drainHistoryQueue(historyQueue.length);
  }, [addResults, drainHistoryQueue, historyQueue]);

  // Keep Clear and Export off a partial list until the original rows load.
  if (historyUnavailable) {
    return (
      <section
        aria-label="Scan history"
        className="flex flex-wrap items-center gap-3"
      >
        <p role="alert" className="text-body text-[var(--sx-danger-fg)]">
          Couldn&apos;t load scan history on this device.
        </p>
        <Button
          variant="outline"
          size="sm"
          aria-busy={retrying || undefined}
          onClick={() => {
            if (retrying) return;
            // Retry is an explicit request to see the saved rows. The
            // list reads this when it remounts after a successful load.
            if (afterReport) position.write("expanded", true);
            startRetry(retryHistory);
          }}
        >
          {retrying ? "Loading history…" : "Retry history"}
        </Button>
      </section>
    );
  }

  if (!hasEntries && !canUndoClear)
    return <section aria-label="Scan history" />;

  return (
    <HistoryPanel
      afterReport={afterReport}
      entries={filteredEntries}
      totalCount={entries.length}
      historyQuery={historyQuery}
      onHistoryQueryChange={setHistoryQuery}
      onSelect={openStoredResult}
      onClear={clearHistory}
      canUndoClear={canUndoClear}
      onUndoClear={undoClearHistory}
    />
  );
}
