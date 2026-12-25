"use client";

import {
  ROW_LAYOUT,
  RowLink,
  RowVerdict,
} from "@/components/scrutinix/result-row";
import { spokenLink } from "@/components/scrutinix/link-anatomy";
import { Chevron } from "@/components/ui/icons";
import type { BatchItem } from "@/hooks/use-batch-stream";
import { useLinkAnatomy } from "@/hooks/use-link-anatomy";
import { ResultExports } from "@/components/scrutinix/result-exports";
import { countOf } from "@/lib/domain/copy";
import { formatDisplayUrl } from "@/lib/domain/url";
import type { AnalysisResult } from "@/lib/domain/types";
import { isLookAlikeSafe } from "@/lib/domain/verdict-guidance";
import { cn } from "@/lib/utils";

interface BatchTableProps {
  items: BatchItem[];
  isStreaming: boolean;
  results: AnalysisResult[];
  draftEdited: boolean;
  error?: string;
  onSelectResult: (result: AnalysisResult, index: number) => void;
  onReturn?: (node: HTMLButtonElement | null, index: number) => void;
}

/**
 * Batch results. A row without a result is "Checking" only while the batch
 * runs; once it stops (finished, cancelled, rate-limited, or failed) such a
 * row is "Not checked" after cancellation or "No result" on an error. The header says the batch
 * stopped rather than claiming results.
 */
export function BatchTable({
  items,
  isStreaming,
  results,
  draftEdited,
  error,
  onSelectResult,
  onReturn,
}: BatchTableProps) {
  if (items.length === 0) {
    return null;
  }

  const stopped = !isStreaming && results.length < items.length;

  return (
    <section
      aria-label="Batch scan results"
      className="sx-enter sx-measure sx-batch-results"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pb-3">
        <h2 className="sx-section-title">
          {isStreaming
            ? "Checking links"
            : stopped
              ? "Batch stopped"
              : "Batch results"}
        </h2>
        <p className="text-meta font-medium text-[var(--sx-text-muted)] tabular-nums">
          {results.length}/{items.length}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-body mb-3 text-[var(--sx-danger-fg)]">
          {error}
        </p>
      ) : null}
      {draftEdited ? (
        <p className="text-meta mb-3 font-medium text-[var(--sx-text-muted)]">
          These results are for the submitted list. Your edits haven’t been
          checked.
        </p>
      ) : null}

      <ul
        role="list"
        className="divide-y divide-[var(--sx-border)] border-y border-[var(--sx-border)]"
      >
        {items.map((item) => (
          <BatchRow
            key={`${item.index}-${item.url}`}
            item={item}
            pendingLabel={
              isStreaming ? "Checking" : error ? "No result" : "Not checked"
            }
            onSelectResult={onSelectResult}
            onReturn={onReturn}
          />
        ))}
      </ul>
      {results.length > 0 ? (
        <ResultExports
          results={results}
          source="batch"
          label={`Export ${countOf(results.length, "result")}`}
        />
      ) : null}
    </section>
  );
}

function BatchRow({
  item,
  pendingLabel,
  onSelectResult,
  onReturn,
}: {
  item: BatchItem;
  pendingLabel: string;
  onSelectResult: BatchTableProps["onSelectResult"];
  onReturn: BatchTableProps["onReturn"];
}) {
  const { anatomy, status: anatomyStatus } = useLinkAnatomy(item.url);
  const impersonates = anatomy?.impersonates ?? null;
  const lookAlike = item.result
    ? isLookAlikeSafe({ verdict: item.result.verdict, impersonates })
    : false;

  return (
    <li
      className={cn(
        ROW_LAYOUT,
        "relative py-3.5 pr-9 has-[button:hover]:bg-[var(--sx-subtle)]",
      )}
    >
      <span className="text-caption hidden w-6 shrink-0 font-mono text-[var(--sx-text-soft)] sm:inline">
        {item.index + 1}
      </span>
      <RowVerdict
        verdict={item.result?.verdict ?? null}
        impersonates={impersonates}
        anatomyStatus={anatomyStatus}
        label={pendingLabel}
      />
      <RowLink url={item.url} anatomy={anatomy} />

      {item.result ? (
        <button
          ref={(button) => onReturn?.(button, item.index)}
          type="button"
          onClick={() => {
            if (item.result) onSelectResult(item.result, item.index);
          }}
          className="absolute inset-0 flex items-center justify-end rounded-md text-[var(--sx-accent)]"
          aria-label={`View report for ${spokenLink(formatDisplayUrl(item.url))}${lookAlike ? " (look-alike link)" : ""}`}
        >
          <Chevron className="size-5 -rotate-90" />
        </button>
      ) : null}
    </li>
  );
}
