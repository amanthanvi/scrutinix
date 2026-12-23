"use client";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { ResultsSection } from "@/components/scrutinix/results-section";
import { ScanForm } from "@/components/scrutinix/scan-form";

/**
 * Single leads with the shared report. A batch belongs to the recipient:
 * put its editor before its rows in both visual and keyboard order. Keep
 * the keyed results mounted so a report can return focus to its own row.
 */
export function SharedScanner() {
  const { activeTab, batch } = useAnalyzerRuntime().form;
  const list = activeTab === "batch";
  const compact = list && batch.state.items.length > 0;
  const report = <ResultsSection key="results" />;
  return (
    <div
      className={
        list ? "sx-scan-stack flex flex-col" : "flex flex-col gap-16 sm:gap-20"
      }
    >
      {!list && report}
      <section aria-labelledby="sx-check-another" className="sx-measure">
        <h2
          id="sx-check-another"
          className={
            compact
              ? "sr-only"
              : "sm:text-headline mb-5 text-center font-serif text-[2rem] leading-[1.05] font-semibold tracking-[-0.02em] text-balance text-[var(--sx-text)]"
          }
        >
          {list ? "Check a list of links" : "Check another link"}
        </h2>
        <ScanForm />
      </section>
      {list && report}
    </div>
  );
}
