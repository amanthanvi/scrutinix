"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { HistorySnapshot } from "@/lib/client/scan-history";
import type { AnalysisResult, ApiError } from "@/lib/domain/types";
import type { BatchItem } from "@/hooks/use-batch-stream";
import type { Tab } from "@/components/scrutinix/analyzer-runtime";

export interface ScannerVisit {
  activeTab: Tab;
  single: { value: string; draft: boolean };
  comparison: { open: boolean; value: string };
  submittedSite: { url: string; site: string } | null;
  showPrevious: boolean;
  batchInput: string;
  submittedBatch: string;
  items: BatchItem[];
  batchError: ApiError | null;
  result: AnalysisResult | null;
  selection: { result: AnalysisResult; batchIndex?: number } | null;
  checksOpen: boolean;
  viewMode: "summary" | "full";
  history: ReturnType<typeof createHistoryPosition>;
}

/** The list loads independently of the report. Keep its place while it
 * unmounts, without sending each typed filter through the scanner. */
export function createHistoryPosition() {
  const values = { query: "", page: 0, expanded: false };
  type Position = typeof values;
  return {
    read: <K extends keyof Position>(key: K) => values[key],
    write<K extends keyof Position>(key: K, value: Position[K]) {
      values[key] = value;
    },
  };
}
export const HistoryPositionContext = createContext<
  ScannerVisit["history"] | null
>(null);

export function useHistoryPosition<K extends "query" | "page" | "expanded">(
  key: K,
) {
  const position = useContext(HistoryPositionContext);
  const [value, setValue] = useState(() =>
    (position ?? createHistoryPosition()).read(key),
  );
  useEffect(() => {
    position?.write(key, value);
  }, [position, key, value]);
  return [value, setValue] as const;
}

// Undo belongs to the history of this tab, even if the reader returns by
// a new link to the scanner. Only a new save or a reload discards it.
type Undo = [HistorySnapshot | null, (next: HistorySnapshot | null) => void];
const HistoryUndoContext = createContext<Undo | null>(null);

export function useHistoryUndo() {
  const [cleared, setCleared] = useState<HistorySnapshot | null>(null);
  return useContext(HistoryUndoContext) ?? ([cleared, setCleared] as const);
}

/** One visit in the current document. Never put a draft or report in a
 * URL, a history.state entry, browser storage or a server-side singleton.
 * A fresh navigation has a new route key. Back restores the original one. */
function createVisitSlot() {
  let last: { key: string; visit: ScannerVisit } | undefined;
  return {
    read: (key: string) => (last?.key === key ? last.visit : undefined),
    write(key: string, visit: ScannerVisit) {
      last = { key, visit };
    },
  };
}

export const ScannerVisitContext = createContext<ReturnType<
  typeof createVisitSlot
> | null>(null);

export function ScannerVisitScope({ children }: { children: ReactNode }) {
  const [slot] = useState(createVisitSlot);
  const [cleared, setCleared] = useState<HistorySnapshot | null>(null);
  return (
    <ScannerVisitContext.Provider value={slot}>
      <HistoryUndoContext.Provider value={[cleared, setCleared]}>
        {children}
      </HistoryUndoContext.Provider>
    </ScannerVisitContext.Provider>
  );
}
