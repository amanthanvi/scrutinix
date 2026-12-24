"use client";

import { useEffect, useState, useTransition } from "react";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { retryableChunk } from "@/components/scrutinix/retryable-chunk";
import { Button } from "@/components/ui/button";
import { warmLinkParser } from "@/hooks/use-link-anatomy";
import { useScanHistory } from "@/hooks/use-scan-history";

function loadHistoryPanel() {
  return import("@/components/scrutinix/history-panel").then(
    (module) => module.HistoryPanel,
  );
}

const HistoryPanel = retryableChunk(
  loadHistoryPanel,
  "History didn't load. Check your connection and try again.",
  () => (
    // Nothing visible while history loads: most visits have none.
    <div role="region" aria-label="Scan history" aria-busy="true" />
  ),
);

// Once IndexedDB finds rows, fetch the panel and link parser alongside
// the validators. An empty history still needs none of these downloads.
function prepareHistory() {
  // The panel still imports on mount, so a failed preload is retried.
  void loadHistoryPanel().catch(() => {});
  warmLinkParser();
}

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
  } = useScanHistory(prepareHistory);
  const [retrying, startRetry] = useTransition();
  // Another tab can empty the store and unmount the panel during export.
  const [exportingJson, setExportingJson] = useState(false);

  // A first scan can add rows without a read. This also retries a parser
  // preload that failed before validation finished.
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
      exportingJson={exportingJson}
      onExportingJsonChange={setExportingJson}
      onClear={clearHistory}
      canUndoClear={canUndoClear}
      onUndoClear={undoClearHistory}
    />
  );
}
