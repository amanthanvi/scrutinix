"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { getToast } from "@/components/ui/lazy-toaster";

import { useBatchStream } from "@/hooks/use-batch-stream";
import { warmLinkParser } from "@/hooks/use-link-anatomy";
import { useScanStream } from "@/hooks/use-scan-stream";
import {
  SHARE_MAX_AGE_WORDS,
  buildSharedSnapshot,
  encodeSharedSnapshot,
  sharedSnapshotAge,
  type SharedView,
} from "@/lib/domain/signal-signature";
import type { AnalysisResult } from "@/lib/domain/types";
import { normalizeUrlInput } from "@/lib/domain/url";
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
  prefill: string | null,
) {
  const [activeTab, setActiveTab] = useState<Tab>("single");
  const [singleUrl, setSingleUrl] = useState(prefill ?? "");
  const [batchInput, setBatchInput] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  // A stored result takes precedence until the next valid submission.
  // Finishing a background scan updates history without changing this choice.
  const [selectedResult, setSelectedResult] = useState<AnalysisResult | null>(
    null,
  );
  // True once the person edits the URL after a result is shown; Analyze then
  // returns to the primary style. Until then the verdict owns the color.
  const [inputEditedSinceResult, setInputEditedSinceResult] = useState(false);
  // Bumped when a stored result (history, batch "Open") replaces the view,
  // so the results section can move focus to the verdict heading.
  const [verdictFocusRequest, setVerdictFocusRequest] = useState(0);
  // React can batch several url_complete events into one render. Keep every
  // result so a fast batch cannot silently drop history entries.
  const [historyQueue, setHistoryQueue] = useState<AnalysisResult[]>([]);

  const pushHistoryEvent = useCallback((result: AnalysisResult) => {
    setHistoryQueue((previous) => [...previous, result]);
  }, []);

  const drainHistoryQueue = useCallback((count: number) => {
    setHistoryQueue((queue) => queue.slice(count));
  }, []);

  const scan = useScanStream(pushHistoryEvent);
  const batch = useBatchStream(pushHistoryEvent);

  const active = selectedResult ?? scan.state.result;
  const live = scan.state.isStreaming || batch.state.isStreaming;

  const updateSingleUrl = useCallback((value: string) => {
    setSingleUrl(value);
    setInputEditedSinceResult(true);
  }, []);

  const startSingleScan = useCallback(async () => {
    setFormError(null);
    const value = normalizeUrlInput(singleUrl);
    if (!value.ok) {
      setFormError(value.error);
      return;
    }
    setSelectedResult(null);
    setInputEditedSinceResult(false);
    warmLinkParser();
    await scan.startScan(value.value.normalizedUrl);
  }, [scan, singleUrl]);

  const startBatchScan = useCallback(async () => {
    setFormError(null);
    const urls = batchInput
      .split("\n")
      .map((segment) => segment.trim())
      .filter(Boolean);

    if (!urls.length) {
      setFormError("Paste at least one link to check.");
      return;
    }
    if (urls.length > 10) {
      setFormError(
        `That's ${urls.length} links. A batch checks up to 10 — remove some and try again.`,
      );
      return;
    }

    const invalid = urls
      .map((url) => normalizeUrlInput(url))
      .find((result) => !result.ok);
    if (invalid && !invalid.ok) {
      setFormError(invalid.error);
      return;
    }

    await batch.startBatch(urls);
  }, [batch, batchInput]);

  const rescanUrl = useCallback(
    async (url: string) => {
      setFormError(null);
      setSelectedResult(null);
      setSingleUrl(url);
      setInputEditedSinceResult(false);
      setActiveTab("single");
      warmLinkParser();
      await scan.startScan(url);
    },
    [scan],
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
  const openStoredResult = useCallback((result: AnalysisResult) => {
    setSelectedResult(result);
    setSingleUrl(result.url);
    setInputEditedSinceResult(false);
    setActiveTab("single");
    setVerdictFocusRequest((previous) => previous + 1);
  }, []);

  // Group the props each section consumes. Editing a draft changes no
  // result or history prop, so both can keep their rendered content.
  return {
    form: {
      active,
      activeTab,
      batch,
      batchInput,
      formError,
      inputEditedSinceResult,
      live,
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
    },
    results: {
      active,
      activeTab,
      batch,
      openStoredResult,
      rescanUrl,
      scan,
      shareResult,
      shared,
      verdictFocusRequest,
    },
    history: { drainHistoryQueue, historyQueue, openStoredResult },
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

export function AnalyzerRuntimeProvider({
  children,
  shared = null,
  prefill = null,
}: {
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
  prefill?: string | null;
}) {
  const value = useCreateAnalyzerRuntime(shared, prefill);
  return (
    <AnalyzerRuntimeContext.Provider value={value}>
      {children}
    </AnalyzerRuntimeContext.Provider>
  );
}
