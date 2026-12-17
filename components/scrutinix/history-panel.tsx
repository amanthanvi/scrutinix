"use client";

import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { downloadTextFile } from "@/lib/client/export";
import { resultsToCsv, resultsToJson } from "@/lib/client/export-formats";
import { announce } from "@/components/ui/announcer";
import { countOf } from "@/lib/domain/copy";
import type { HistoryEntry } from "@/lib/domain/types";
import {
  ROW_LAYOUT,
  ROW_TRAILING,
  RowLink,
  RowVerdict,
  useRowAnatomy,
} from "@/components/scrutinix/result-row";
import { SignalGlyph } from "@/components/scrutinix/signal-strip";
import { loadLinkParser } from "@/hooks/use-link-anatomy";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";

interface HistoryListProps {
  entries: HistoryEntry[];
  totalCount: number;
  historyQuery: string;
  onHistoryQueryChange: (value: string) => void;
  onSelect: (entry: HistoryEntry) => void;
}

interface HistoryPanelProps extends HistoryListProps {
  onClear: () => void;
  canUndoClear: boolean;
  onUndoClear: () => void;
}

// One page fits a full batch. Filtering and exports use the whole list.
const PAGE_SIZE = 10;
const CLEARED = "History was cleared. Undo restores the previous list.";

function localDay() {
  return new Date().toDateString();
}

// One clock for the whole list. Recheck when a suspended tab becomes visible.
function watchLocalDay(onChange: () => void) {
  function schedule() {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    return setTimeout(refresh, midnight.getTime() - Date.now());
  }
  function refresh() {
    clearTimeout(timer);
    timer = schedule();
    onChange();
  }
  let timer = schedule();
  document.addEventListener("visibilitychange", refresh);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}

function formatTimestamp(iso: string, today: string): string {
  const d = new Date(iso);
  if (d.toDateString() === today) {
    return d.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const HistoryRow = memo(function HistoryRow({
  entry,
  onSelect,
  today,
}: {
  entry: HistoryEntry;
  onSelect: (entry: HistoryEntry) => void;
  today: string;
}) {
  const { anatomy, status: anatomyStatus } = useRowAnatomy(entry.url);
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(entry)}
        className={cn(
          ROW_LAYOUT,
          "-mx-[12px] w-[calc(100%+24px)] rounded-[3px] px-[12px] py-3 text-left transition-colors hover:bg-[var(--sx-subtle)]",
        )}
      >
        <SignalGlyph result={entry} />
        <RowVerdict
          verdict={entry.verdict}
          impersonates={anatomy?.impersonates ?? null}
          anatomyStatus={anatomyStatus}
        />
        <RowLink url={entry.url} anatomy={anatomy} />
        <span
          className={cn(
            ROW_TRAILING,
            "text-caption font-mono text-[var(--sx-text-soft)]",
          )}
        >
          {entry.savedAt ? (
            <>
              {/* The space outside the hidden words keeps the time separate
                  in the button name, as in ", scanned 15:44". */}
              <span className="sr-only">, scanned</span>{" "}
              {formatTimestamp(entry.savedAt, today)}
            </>
          ) : (
            "Undated"
          )}
        </span>
      </button>
    </li>
  );
});

function HistoryList({
  entries,
  onSelect,
  totalCount,
  historyQuery,
  onHistoryQueryChange,
}: HistoryListProps) {
  const [page, setPage] = useState(0);
  const today = useSyncExternalStore(watchLocalDay, localDay, () => "");
  const lastPage = Math.max(0, Math.ceil(entries.length / PAGE_SIZE) - 1);
  const current = Math.min(page, lastPage);
  const start = current * PAGE_SIZE;
  const range = (offset: number) => {
    const first = offset + 1;
    const last = Math.min(offset + PAGE_SIZE, entries.length);
    return first === last
      ? `${first} of ${entries.length}`
      : `${first} to ${last} of ${entries.length}`;
  };
  const changePage = (next: number) => {
    if (next < 0 || next > lastPage) return;
    setPage(next);
    const offset = next * PAGE_SIZE;
    const noun = entries.length - offset === 1 ? "scan" : "scans";
    announce(`Showing ${noun} ${range(offset)}.`);
  };

  return (
    <>
      {totalCount > 3 ? (
        <Input
          id="sx-history-filter"
          name="history-filter"
          type="search"
          value={historyQuery}
          onChange={(event) => {
            setPage(0);
            onHistoryQueryChange(event.target.value);
          }}
          placeholder="Link or verdict"
          aria-label="Filter scan history"
          className="mt-4 h-11"
        />
      ) : null}

      {lastPage > 0 ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
          <span className="text-meta text-[var(--sx-text-muted)] tabular-nums">
            {range(start)}
          </span>
          <div className="-mr-[10px] ml-auto flex flex-wrap gap-1">
            <Button
              type="button"
              size="sm"
              aria-label="Newer scans"
              aria-disabled={current === 0}
              onClick={() => changePage(current - 1)}
            >
              Newer
            </Button>
            <Button
              type="button"
              size="sm"
              aria-label="Older scans"
              aria-disabled={current === lastPage}
              onClick={() => changePage(current + 1)}
            >
              Older
            </Button>
          </div>
        </div>
      ) : null}
      {entries.length === 0 ? (
        <p className="text-body mt-3 text-[var(--sx-text-soft)]">
          No scans match this filter.
        </p>
      ) : (
        <>
          <ul
            role="list"
            className={cn(
              "divide-y divide-[var(--sx-border)] border-b border-[var(--sx-border)]",
              totalCount > 3 && "border-t",
              totalCount > 3 && !lastPage && "mt-3",
            )}
          >
            {entries.slice(start, start + PAGE_SIZE).map((entry) => (
              <HistoryRow
                key={entry.id}
                entry={entry}
                onSelect={onSelect}
                today={today}
              />
            ))}
          </ul>
          <HistoryExport
            entries={entries}
            filtered={Boolean(historyQuery.trim())}
          />
        </>
      )}
    </>
  );
}

function HistoryExport({
  entries,
  filtered,
}: {
  entries: HistoryEntry[];
  filtered: boolean;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-1">
      <span className="text-meta mr-2 text-[var(--sx-text-muted)]">
        {filtered
          ? `Export ${countOf(entries.length, "match", "matches")}`
          : entries.length > PAGE_SIZE
            ? `Export all ${countOf(entries.length, "scan")}`
            : "Export history"}
      </span>
      <Button
        type="button"
        onClick={async () => {
          // Waits for the address parser, so a cold visit's export
          // still names every look-alike.
          const parser = await loadLinkParser();
          downloadTextFile("scan-history.csv", resultsToCsv(entries, parser));
        }}
        variant="ghost"
        size="sm"
        aria-label={
          filtered ? "Export filtered history CSV" : "Export history CSV"
        }
      >
        CSV
      </Button>
      <Button
        type="button"
        onClick={() =>
          downloadTextFile(
            "scan-history.json",
            resultsToJson(entries),
            "application/json",
          )
        }
        variant="ghost"
        size="sm"
        aria-label={
          filtered ? "Export filtered history JSON" : "Export history JSON"
        }
      >
        JSON
      </Button>
    </div>
  );
}

// Typing in the scanner and streaming signal updates change the runtime
// context, but neither changes a saved row.
export const HistoryPanel = memo(function HistoryPanel({
  onClear,
  canUndoClear,
  onUndoClear,
  ...list
}: HistoryPanelProps) {
  const { totalCount } = list;
  const [confirmClear, setConfirmClear] = useState(false);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

  // Confirm clear and Undo each remove the button pressed. Once the change
  // lands, say what happened and put focus on the button that reverses it,
  // rather than let it fall to the page.
  const pressedRef = useRef(false);
  const undoRef = useRef<HTMLButtonElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!pressedRef.current) return;
    pressedRef.current = false;
    announce(canUndoClear ? CLEARED : "History restored.");
    (canUndoClear ? undoRef : clearRef).current?.focus();
  }, [canUndoClear]);

  const handleClear = () => {
    if (confirmClear) {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      pressedRef.current = true;
      onClear();
      setConfirmClear(false);
      return;
    }

    setConfirmClear(true);
    clearTimerRef.current = setTimeout(() => {
      setConfirmClear(false);
      clearTimerRef.current = null;
    }, 3000);
  };

  // Absence is the empty state: with nothing saved and nothing to undo, the
  // region stays in the page (landmark and tests) but draws nothing.
  if (totalCount === 0 && !canUndoClear) {
    return <section aria-label="Scan history" />;
  }

  return (
    <section aria-label="Scan history">
      <div className="flex min-h-11 flex-wrap items-end justify-between gap-x-3 gap-y-1 border-b border-[var(--sx-text)] pb-2">
        {/* One name, "History (2 scans)": the heading's own text would
            read as "History2" and its parts as a group of items. */}
        <h2
          className="sx-section-title"
          aria-label={
            totalCount > 0
              ? `History (${countOf(totalCount, "scan")})`
              : undefined
          }
        >
          History
          {totalCount > 0 ? (
            <span
              aria-hidden="true"
              className="text-meta ml-2 font-mono font-normal text-[var(--sx-text-soft)]"
            >
              {totalCount}
            </span>
          ) : null}
        </h2>

        <div className="-mr-[10px] ml-auto flex items-center gap-1">
          {canUndoClear ? (
            <Button
              ref={undoRef}
              type="button"
              onClick={() => {
                pressedRef.current = true;
                onUndoClear();
              }}
              variant="ghost"
              size="sm"
              aria-label="Undo clear history"
            >
              Undo clear
            </Button>
          ) : null}
          {totalCount > 0 ? (
            <Button
              ref={clearRef}
              type="button"
              onClick={handleClear}
              variant="ghost"
              size="sm"
              className={
                confirmClear
                  ? "text-[var(--sx-danger-fg)] hover:text-[var(--sx-danger-fg)]"
                  : undefined
              }
              aria-label={
                confirmClear ? "Confirm clear all history" : "Clear all history"
              }
            >
              {confirmClear ? "Confirm clear all" : "Clear all"}
            </Button>
          ) : null}
        </div>
      </div>

      {canUndoClear ? (
        <p className="text-meta mt-3 text-[var(--sx-text-muted)]">{CLEARED}</p>
      ) : null}

      {totalCount > 0 ? <HistoryList {...list} /> : null}
    </section>
  );
});
