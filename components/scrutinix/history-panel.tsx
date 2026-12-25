"use client";

import {
  memo,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";

import { announce } from "@/components/ui/announcer";
import { useHistoryPosition } from "@/components/scrutinix/scanner-visit";
import { ResultExports } from "@/components/scrutinix/result-exports";
import { countOf } from "@/lib/domain/copy";
import type { HistoryEntry } from "@/lib/domain/types";
import {
  ROW_LAYOUT,
  ROW_TRAILING,
  RowLink,
  RowVerdict,
  useRowAnatomy,
} from "@/components/scrutinix/result-row";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Search } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";

interface HistoryListProps {
  entries: HistoryEntry[];
  totalCount: number;
  historyQuery: string;
  onHistoryQueryChange: (value: string) => void;
  onSelect: (entry: HistoryEntry) => void;
  exportingJson: boolean;
  onExportingJsonChange: (pending: boolean) => void;
}

interface HistoryPanelProps extends HistoryListProps {
  afterReport?: boolean;
  onClear: () => void | Promise<void>;
  canUndoClear: boolean;
  onUndoClear: () => void | Promise<void>;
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
      // Not `hour12: false`: Chrome 111 to 113 print midnight as 24:15.
      hourCycle: "h23",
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
        id={`sx-history-entry-${entry.id}`}
        type="button"
        onClick={() => onSelect(entry)}
        className={cn(
          ROW_LAYOUT,
          "-mx-[12px] w-[calc(100%+24px)] rounded-md px-[12px] py-3.5 text-left transition-colors hover:bg-[var(--sx-subtle)]",
        )}
      >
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
  exportingJson,
  onExportingJsonChange,
}: HistoryListProps) {
  const [page, setPage] = useHistoryPosition("page");
  const today = useSyncExternalStore(watchLocalDay, localDay, () => "");
  const lastPage = Math.max(0, Math.ceil(entries.length / PAGE_SIZE) - 1);
  const current = Math.min(page, lastPage);
  // Another tab can remove rows while this visit is on a reading page.
  // A restored search should always be possible to edit or clear.
  const showFilter = totalCount > 3 || historyQuery.length > 0;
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
      {showFilter ? (
        <div className="relative mt-4">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-[var(--sx-text-soft)]" />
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
            className="min-h-12 pl-12"
          />
        </div>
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
              showFilter && "border-t",
              showFilter && !lastPage && "mt-3",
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
          <ResultExports
            results={entries}
            exportingJson={exportingJson}
            onExportingJsonChange={onExportingJsonChange}
            source={historyQuery.trim() ? "filtered history" : "history"}
            label={
              historyQuery.trim()
                ? `Export ${countOf(entries.length, "match", "matches")}`
                : entries.length > PAGE_SIZE
                  ? `Export all ${countOf(entries.length, "scan")}`
                  : "Export history"
            }
          />
        </>
      )}
    </>
  );
}

// Typing in the scanner and streaming signal updates change the runtime
// context, but neither changes a saved row.
export const HistoryPanel = memo(function HistoryPanel({
  afterReport,
  onClear,
  canUndoClear,
  onUndoClear,
  ...list
}: HistoryPanelProps) {
  const { totalCount } = list;
  // The newest history rows repeat the report or batch. Leave the list
  // mounted so closing it never resets a filter, page, or pending Undo.
  const [expanded, setExpanded] = useHistoryPosition("expanded");
  const collapsible = afterReport && !canUndoClear;
  const showList = !collapsible || expanded;
  const [confirmClear, setConfirmClear] = useState(false);
  // A second Clear queued before the first finishes would replace the
  // Undo snapshot with an empty one. Keep focus while the write settles.
  const [updating, startUpdate] = useTransition();
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

  // A successful write removes the button that triggered it. A failed
  // write leaves it in place and must not announce a later scan as Undo.
  const pressedRef = useRef<{
    action: "clear" | "undo";
    focus: Element | null;
  } | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (updating || !pressedRef.current) return;
    const { action, focus } = pressedRef.current;
    pressedRef.current = null;
    if ((action === "clear") !== canUndoClear) return;
    announce(canUndoClear ? CLEARED : "History restored.");
    // A pointer click in Safari can leave focus on the surrounding main.
    // Respect a move to another control while the write was pending.
    const active = document.activeElement;
    if (!active || active === document.body || active === focus) {
      // After a scan the restored list may be folded, hiding Clear.
      const next = canUndoClear
        ? undoRef.current
        : (clearRef.current ?? toggleRef.current);
      next?.focus();
    }
  }, [canUndoClear, updating]);

  const handleClear = () => {
    if (updating) return;
    if (confirmClear) {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      pressedRef.current = { action: "clear", focus: document.activeElement };
      startUpdate(onClear);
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

  const title =
    totalCount > 0 ? `History (${countOf(totalCount, "scan")})` : "History";
  const label = (
    <>
      History{" "}
      {totalCount > 0 ? (
        <span
          aria-hidden="true"
          className="text-meta ml-2 font-sans font-normal tracking-normal text-[var(--sx-text-muted)] tabular-nums"
        >
          {countOf(totalCount, "scan")}
        </span>
      ) : null}
    </>
  );

  return (
    <section aria-label="Scan history">
      <div className="sx-history-head flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--sx-border)] pb-2">
        <div className="flex flex-col items-start gap-x-3 sm:flex-row sm:items-baseline">
          {/* One name, "History (2 scans)": the heading's own text would
            read as "History2" and its parts as a group of items. */}
          <h2
            id="sx-history-heading"
            tabIndex={-1}
            className="sx-section-title"
            aria-label={title}
          >
            {collapsible ? (
              <button
                ref={toggleRef}
                type="button"
                className="sx-history-toggle inline-flex min-h-11 items-center"
                onClick={() => setExpanded(!expanded)}
                aria-label={`History ${countOf(totalCount, "scan")}`}
                aria-expanded={expanded}
                aria-controls="sx-saved-scans"
              >
                {label}
              </button>
            ) : (
              label
            )}
          </h2>
        </div>
        <div className="sx-history-actions -mr-[10px] ml-auto flex items-center gap-1">
          {canUndoClear ? (
            <Button
              ref={undoRef}
              type="button"
              aria-busy={updating || undefined}
              aria-disabled={updating || undefined}
              onClick={() => {
                if (updating) return;
                pressedRef.current = {
                  action: "undo",
                  focus: document.activeElement,
                };
                startUpdate(onUndoClear);
              }}
              variant="ghost"
              size="sm"
              aria-label="Undo clear history"
            >
              Undo clear
            </Button>
          ) : null}
          {totalCount > 0 && showList ? (
            <Button
              ref={clearRef}
              type="button"
              aria-busy={updating || undefined}
              aria-disabled={updating || undefined}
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

      <div id="sx-saved-scans" hidden={!showList}>
        {totalCount > 0 ? <HistoryList {...list} /> : null}
      </div>
    </section>
  );
});
