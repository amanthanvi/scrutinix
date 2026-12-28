"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getToast } from "@/components/ui/lazy-toaster";
import {
  createHistoryPosition,
  HistoryPositionContext,
  ScannerVisitContext,
  type ScannerVisit,
} from "@/components/scrutinix/scanner-visit";

import { useBatchStream } from "@/hooks/use-batch-stream";
import { getLoadedLinkParser, warmLinkParser } from "@/hooks/use-link-anatomy";
import { useScanStream } from "@/hooks/use-scan-stream";
import {
  SHARE_MAX_AGE_WORDS,
  buildSharedSnapshot,
  encodeSharedSnapshot,
  sharedSnapshotAge,
  type SharedView,
} from "@/lib/domain/signal-signature";
import type { AnalysisResult } from "@/lib/domain/types";
import {
  normalizeUrlInput,
  type NormalizedUrl,
  type UrlValidationResult,
} from "@/lib/domain/url";
import { NO_LINK_PARAM, PREFILL_PARAM } from "@/lib/domain/share-launch";

/** Query parameters that describe what the page opened on. */
const LAUNCH_PARAMS = ["shared", "sig", PREFILL_PARAM, NO_LINK_PARAM] as const;

/**
 * Drop the link the page opened on from the address bar once something
 * else replaced it, so a reload doesn't reopen a stale share or prefill.
 * Other parameters stay.
 */
function clearLaunchParams() {
  const url = new URL(window.location.href);
  if (!LAUNCH_PARAMS.some((name) => url.searchParams.has(name))) return;
  for (const name of LAUNCH_PARAMS) url.searchParams.delete(name);
  window.history.replaceState(window.history.state, "", url);
}

export type Tab = "single" | "batch";

/** The share link, read-only and selected on focus, when copying failed. */
function ShareLinkField({ link }: { link: string }) {
  return (
    <input
      readOnly
      value={link}
      aria-label="Share link"
      onFocus={(event) => event.currentTarget.select()}
      className="text-caption mt-1 w-full rounded-md border border-[var(--sx-control)] bg-[var(--sx-surface)] px-2 py-1.5 font-mono text-[var(--sx-text)]"
    />
  );
}

/** The toast for a share link without a Scrutinix signature. */
export const UNVERIFIED_SHARE_TITLE = "Link copied, but it isn't verified";
const UNVERIFIED_SHARE_NOTE =
  "Whoever opens it is asked to check the link themselves; it won't show this result.";

/** The toast for a signed result already past `SHARE_MAX_AGE`. */
export const EXPIRED_SHARE_TITLE = "Link copied, but this result has expired";
const EXPIRED_SHARE_NOTE = `Shared results show for ${SHARE_MAX_AGE_WORDS} after the check, so whoever opens it is asked to check the link themselves.`;

/** The one line a sender needs about a verified link. */
export const VERIFIED_SHARE_NOTE = `It shows this result for ${SHARE_MAX_AGE_WORDS} after the check.`;

function useCreateAnalyzerRuntime(
  shared: SharedView | null,
  prefill: NormalizedUrl | null,
  visitKey?: string,
) {
  const slot = useContext(ScannerVisitContext);
  const [previous] = useState(() =>
    visitKey ? slot?.read(visitKey) : undefined,
  );
  const [historyPosition] = useState(
    () => previous?.history ?? createHistoryPosition(),
  );
  const [activeTab, setActiveTab] = useState<Tab>(
    previous?.activeTab ?? "single",
  );
  const [single, setSingle] = useState(
    previous?.single ?? {
      value: prefill?.normalizedUrl ?? "",
      draft: Boolean(prefill),
    },
  );
  const { value: singleUrl, draft: inputEditedSinceResult } = single;
  const [comparison, setComparison] = useState(
    previous?.comparison ?? { open: false, value: "" },
  );
  // Keep the comparison separate from the result. History, exports and
  // signed shares carry only what the scan found.
  const [submittedSite, setSubmittedSite] = useState<
    ScannerVisit["submittedSite"]
  >(previous?.submittedSite ?? null);
  const [showPrevious, setShowPrevious] = useState(
    previous?.showPrevious ?? false,
  );
  const [batchInput, setBatchInput] = useState(previous?.batchInput ?? "");
  const [checksOpen, setChecksOpen] = useState(previous?.checksOpen ?? false);
  const [viewMode, setViewMode] = useState<ScannerVisit["viewMode"]>(
    previous?.viewMode ?? "summary",
  );
  // A completed row may carry a normalized address different from the one
  // that was pasted. Compare the draft with the actual submitted text.
  const [submittedBatch, setSubmittedBatch] = useState(
    previous?.submittedBatch ?? "",
  );
  const batchEdited = batchInput !== submittedBatch;
  const [editingReport, setEditingReport] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // A stored result takes precedence until the next valid submission.
  // Finishing a background scan updates history without changing this choice.
  const [selection, setSelection] = useState<ScannerVisit["selection"]>(
    previous?.selection ?? null,
  );
  // The server already accepted the link the page arrived with. While the
  // field holds exactly that link, don't judge it again here: a browser can
  // re-spell it past the length limit or refuse its host, and the page
  // would lose what the server rendered.
  const typed = useMemo<UrlValidationResult>(
    () =>
      prefill?.normalizedUrl === singleUrl
        ? { ok: true, value: prefill }
        : normalizeUrlInput(singleUrl),
    [prefill, singleUrl],
  );
  // A shared report leads the page, above a separately titled editor.
  // An ordinary report sits directly under the field. Don't let its
  // verdict look like an answer about a new address, even on the same site.
  const differentDraft = (url: string | undefined) =>
    !shared &&
    !!url &&
    inputEditedSinceResult &&
    (!typed.ok || typed.value.normalizedUrl !== url);
  // A reopened result, including browser Back from the scoring guide,
  // puts the reader at the verdict instead of the top of the document.
  const [verdictFocusRequest, setVerdictFocusRequest] = useState(() =>
    previous?.activeTab === "single" &&
    (previous.result || previous.selection) &&
    (showPrevious ||
      !differentDraft((previous.selection?.result ?? previous.result)?.url))
      ? 1
      : 0,
  );
  // React can batch several url_complete events into one render. Keep every
  // result so a fast batch cannot silently drop history entries.
  const [historyQueue, setHistoryQueue] = useState<AnalysisResult[]>([]);

  const pushHistoryEvent = useCallback((result: AnalysisResult) => {
    setHistoryQueue((previous) => [...previous, result]);
  }, []);

  const drainHistoryQueue = useCallback((count: number) => {
    setHistoryQueue((queue) => queue.slice(count));
  }, []);

  const scan = useScanStream(pushHistoryEvent, previous?.result);
  const batch = useBatchStream(
    pushHistoryEvent,
    previous?.items,
    previous?.batchError,
  );

  // Restore only inputs and data already received. Navigating away stops
  // in-flight requests. A return never replays a scan or a history write.
  useEffect(() => {
    if (visitKey)
      slot?.write(visitKey, {
        activeTab,
        single,
        comparison,
        submittedSite,
        showPrevious,
        batchInput,
        submittedBatch,
        selection,
        checksOpen,
        viewMode,
        history: historyPosition,
        items: batch.state.items,
        batchError: batch.state.error,
        result: scan.state.result,
      });
  }, [
    activeTab,
    single,
    comparison,
    submittedSite,
    showPrevious,
    batchInput,
    submittedBatch,
    selection,
    checksOpen,
    viewMode,
    historyPosition,
    batch.state.items,
    batch.state.error,
    scan.state.result,
    visitKey,
    slot,
  ]);

  const active = selection?.result ?? scan.state.result;
  const live = scan.state.isStreaming || batch.state.isStreaming;

  const updateSingleUrl = useCallback((value: string) => {
    setSingle({ value, draft: true });
    setShowPrevious(false);
    if (!value.trim()) setComparison({ open: false, value: "" });
  }, []);

  // Reading or re-checking a report isn't an instruction to discard the
  // link being edited. Fill an untouched or empty field as usual.
  const showReportUrl = useCallback((url: string) => {
    setEditingReport(false);
    setShowPrevious(true);
    setSingle((field) =>
      field.draft && field.value.trim() ? field : { value: url, draft: false },
    );
  }, []);

  const startSingleScan = useCallback(async () => {
    setFormError(null);
    if (!typed.ok) {
      setFormError(typed.error);
      return;
    }
    setSelection(null);
    const url = typed.value.normalizedUrl;
    // The comparison field is available only after the parser loads.
    const parser = getLoadedLinkParser();
    const site =
      comparison.open && parser
        ? parser.expectedAddress(parser.parse, comparison.value)
        : null;
    setSubmittedSite((last) =>
      site
        ? { url, site }
        : !inputEditedSinceResult && last?.url === url
          ? last
          : null,
    );
    setEditingReport(false);
    setSingle({ value: singleUrl, draft: false });
    setComparison({ open: false, value: "" });
    setShowPrevious(false);
    warmLinkParser();
    await scan.startScan(url);
  }, [comparison, inputEditedSinceResult, scan, singleUrl, typed]);

  const startBatchScan = (urls: string[]) => {
    setSubmittedBatch(batchInput);
    // A row index only belongs to the batch it came from.
    if (selection?.batchIndex !== undefined) {
      setSelection({ result: selection.result });
    }
    void batch.startBatch(urls);
  };

  const rescanUrl = useCallback(
    async (url: string) => {
      setFormError(null);
      setSelection(null);
      setSubmittedSite((last) => (last?.url === url ? last : null));
      showReportUrl(url);
      setActiveTab("single");
      warmLinkParser();
      await scan.startScan(url);
    },
    [scan, showReportUrl],
  );

  // A result (a fresh scan, or one opened from history or a batch) has
  // replaced what the page opened on.
  const hasActive = active !== null;
  useEffect(() => {
    if (hasActive) clearLaunchParams();
  }, [hasActive]);

  const shareResult = useCallback(
    async (result: AnalysisResult) => {
      // The snapshot (verdict, link, summary, and the eight-cell signature)
      // travels in the link itself; the server keeps no share database. The
      // server issued the payload and its signature with the result, and
      // only a signed link opens as a Scrutinix result. Without one (saved
      // before signing, or signing off) the link still carries the
      // snapshot, opens as "check this shared link yourself", and the
      // sender is told so.
      const targetUrl = new URL(window.location.origin);
      targetUrl.searchParams.set(
        "shared",
        result.share?.payload ??
          encodeSharedSnapshot(buildSharedSnapshot(result)),
      );
      const signed = Boolean(result.share?.sig);
      if (result.share?.sig) {
        targetUrl.searchParams.set("sig", result.share.sig);
      }
      // A signed result shows for SHARE_MAX_AGE after its check; sharing an
      // older one (from history) opens the neutral view, so say so.
      const expired =
        signed &&
        sharedSnapshotAge(
          buildSharedSnapshot(result).capturedAt,
          Date.now(),
        ) === "expired";

      const link = targetUrl.toString();
      // Only a result saved before the server issued shares, or one past its
      // window, gains a current signature by scanning again; a current
      // result without one means signing is off, and a rescan would not
      // change that.
      const scanAgain =
        result.share && !expired
          ? undefined
          : {
              label: "Scan again",
              onClick: () => void rescanUrl(result.url),
            };
      const notice =
        signed && !expired
          ? null
          : expired
            ? {
                title: EXPIRED_SHARE_TITLE,
                lead: "This result has expired.",
                note: EXPIRED_SHARE_NOTE,
              }
            : {
                title: UNVERIFIED_SHARE_TITLE,
                lead: "It isn't verified.",
                note: UNVERIFIED_SHARE_NOTE,
              };
      const tellNotice = async () => {
        if (!notice) return;
        (await getToast())(notice.title, {
          description: notice.note,
          ...(scanAgain ? { action: scanAgain } : {}),
        });
      };

      try {
        await navigator.clipboard.writeText(link);
        if (notice) {
          await tellNotice();
        } else {
          (await getToast()).success("Link copied to clipboard", {
            description: VERIFIED_SHARE_NOTE,
          });
        }
      } catch {
        // Never drop the link: hand it to the system share sheet, or keep
        // it on screen to copy by hand.
        if (typeof navigator.share === "function") {
          try {
            await navigator.share({ url: link });
            await tellNotice();
            return;
          } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
              return;
            }
          }
        }
        (await getToast()).error(
          "Couldn't copy the link — select it below and copy it yourself.",
          {
            duration: Infinity,
            closeButton: true,
            description: (
              <>
                {notice ? (
                  <span className="block">
                    {notice.lead} {notice.note}
                  </span>
                ) : null}
                <ShareLinkField link={link} />
              </>
            ),
          },
        );
      }
    },
    [rescanUrl],
  );

  /** Show a stored result (history entry or batch row) as the active one. */
  const openStoredResult = useCallback(
    (result: AnalysisResult, batchIndex?: number) => {
      setFormError(null);
      setSubmittedSite(null);
      setSelection({ result, batchIndex });
      showReportUrl(result.url);
      setActiveTab("single");
      setVerdictFocusRequest((previous) => previous + 1);
    },
    [showReportUrl],
  );

  // A submitted address already appears in the report. A new draft, a
  // shared link's separate editor and a failed request always keep the form.
  const reportOnly =
    activeTab === "single" &&
    !shared &&
    !!(active || scan.state.isStreaming) &&
    !inputEditedSinceResult &&
    !editingReport;

  // Group the props each section consumes. Editing a draft changes no
  // result or history prop, so both can keep their rendered content.
  return {
    form: {
      reportOnly,
      active,
      activeTab,
      batch,
      batchEdited,
      batchInput,
      formError,
      comparison,
      setComparison,
      typed,
      inputEditedSinceResult,
      live,
      prefill: previous?.result || previous?.selection ? null : prefill,
      scan,
      setActiveTab,
      setBatchInput,
      setFormError,
      shared,
      singleUrl,
      startBatchScan,
      startSingleScan,
      updateSingleUrl,
    },
    results: {
      reportOnly,
      inputEditedSinceResult,
      setEditingReport,
      active,
      activeTab,
      batch,
      batchEdited,
      selection,
      submittedSite,
      differentDraft: differentDraft(active?.url),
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
    },
    history: {
      position: historyPosition,
      afterReport:
        activeTab === "batch"
          ? batch.state.items.length > 0
          : !!(active || scan.state.isStreaming) &&
            !selection &&
            !differentDraft(active?.url),
      drainHistoryQueue,
      historyQueue,
      openStoredResult,
    },
  };
}

type AnalyzerRuntimeValue = ReturnType<typeof useCreateAnalyzerRuntime>;

const AnalyzerRuntimeContext = createContext<AnalyzerRuntimeValue | null>(null);

export function useAnalyzerRuntime() {
  const context = useContext(AnalyzerRuntimeContext);
  if (!context) {
    throw new Error("Analyzer runtime context is unavailable.");
  }
  return context;
}

interface RuntimeProps {
  children: ReactNode;
  /**
   * The page's `?shared=` link, resolved on the server: the link and its
   * anatomy (so a shared look-alike hedges before the browser parser
   * loads), and the snapshot only when Scrutinix signed it.
   */
  shared?: SharedView | null;
  /**
   * The link `?url=` fills in, normalized on the server. It waits for the
   * person to tap Analyze; nothing scans it on arrival.
   */
  prefill?: NormalizedUrl | null;
}

/** Only the App Router entry needs the history key. */
export function ScannerRuntime(props: RuntimeProps) {
  const { bfcacheId } = useRouter();
  // A search-only navigation can reuse the same segment. Distinguish
  // arrivals by the server's input too. After clearLaunchParams, Back
  // can still carry the original props alongside the clean address.
  const visitKey = JSON.stringify([
    bfcacheId,
    props.prefill?.normalizedUrl,
    props.shared?.url,
    props.shared?.snapshot?.capturedAt,
  ]);
  return (
    <AnalyzerRuntimeProvider {...props} key={visitKey} visitKey={visitKey} />
  );
}

export function AnalyzerRuntimeProvider({
  children,
  shared = null,
  prefill = null,
  visitKey,
}: RuntimeProps & { visitKey?: string }) {
  const value = useCreateAnalyzerRuntime(shared, prefill, visitKey);
  return (
    <AnalyzerRuntimeContext.Provider value={value}>
      <HistoryPositionContext.Provider value={value.history.position}>
        {children}
      </HistoryPositionContext.Provider>
    </AnalyzerRuntimeContext.Provider>
  );
}
