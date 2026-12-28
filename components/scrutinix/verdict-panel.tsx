"use client";

import Link from "next/link";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

import { SIGNAL_COUNT } from "@/components/shared/scrutinix-types";
import type { LinkParserStatus } from "@/hooks/use-link-anatomy";
import { warmResultValidators } from "@/lib/client/result-validators";
import { ScanNotice, linkWarning } from "@/components/scrutinix/input-panels";
import { capitalize } from "@/lib/domain/copy";
import { SHARE_MAX_AGE_WORDS } from "@/lib/domain/signal-signature";
import type {
  AnalysisResult,
  SharedSnapshot,
  Verdict,
} from "@/lib/domain/types";
import {
  ADDRESS_CHECK_PENDING,
  bandSays,
  clampScore,
  type BandOutcomes,
  destinationNotice,
  NOTHING_FLAGGED_SUMMARY,
  getConfidenceReasons,
  getCoverageCaveat,
  getScoreBandText,
  getSharedGuidance,
  expectedSiteNote,
  getUnderlyingVerdictNote,
  getVerdictGuidance,
  getVerdictRecommendations,
  shouldShowSharedSummary,
  shouldShowVerdictSummary,
  verdictWord,
} from "@/lib/domain/verdict-guidance";
import { cn } from "@/lib/utils";

/** Details section headings: secondary, but clearly headings. */
const DETAIL_HEADING = "text-body font-semibold text-[var(--sx-text)]";

/** Focus target when a stored result replaces the view or a scan lands. */
export const VERDICT_HEADING_ID = "sx-verdict-heading";

/**
 * The headline and its qualifications use the verdict's ink.
 */
function bandStyle(verdict: Verdict | "pending"): CSSProperties {
  return {
    "--sx-band-fg": `var(--sx-${verdict}-fg)`,
    "--sx-band-edge": `var(--sx-${verdict}-edge)`,
    "--sx-band-ink": `var(--sx-${verdict}-ink)`,
  } as CSSProperties;
}

/** Cancel while checking: a quiet button in the score's place. */
const CANCEL_BUTTON =
  "sx-btn-press text-body inline-flex min-h-11 items-center rounded-md px-[12px] font-medium";

/** The shared scan and failed scan retry use the same space as their stand-ins. */
const BAND_BUTTON =
  "sx-btn-press text-body inline-flex min-h-12 items-center rounded-md px-5 font-semibold";

/** Secondary text on the band: tinted from its hue, never plain gray. */
const BAND_INK = "text-[var(--sx-band-ink)]";

/** The neutral band's line for a link Scrutinix did not sign. */
const UNVERIFIED_SHARE_LINE =
  "We can't confirm the result in this link came from Scrutinix. It may be old or edited, so we're not showing it.";

/** The neutral band's line for a signed result past `SHARE_MAX_AGE`. */
const EXPIRED_SHARE_LINE = `This shared result is more than ${SHARE_MAX_AGE_WORDS} old, so we're not showing it.`;

/**
 * A shared snapshot's time, fixed to UTC: shared views render on the
 * server, so a viewer-local time would differ from the server's and break
 * hydration for nearly every viewer. Not `toLocaleString`: Safari joins the
 * date and time with "at" where Node writes a comma.
 */
export function formatSnapshotTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  // "Thu, 01 Jan 2026 09:00:00 GMT", the same in every engine.
  const [, day, month, year, time = ""] = date.toUTCString().split(" ");
  const hour = date.getUTCHours();
  const clock = String(hour % 12 || 12).padStart(2, "0") + time.slice(2, 5);
  return `${month} ${Number(day)}, ${year}, ${clock} ${hour < 12 ? "AM" : "PM"} UTC`;
}

/** Viewer-local time, for client-only metadata (a scan's finish time). */
function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Every state renders the same element tree, so the heading node
 * survives the switch from "Checking" to the verdict and a focused heading
 * keeps focus when the result lands.
 *
 * The address directly below the verdict carries the registered domain.
 *
 * `room` marks a scan's band (Checking, the address check, and the verdict
 * it lands as). It holds the room the tallest verdict that can still land
 * takes (`BandRoom`), so Checking and that verdict are one height and
 * the link and checks keep their positions when the verdict arrives.
 * A shared band holds nothing: only a tap replaces it.
 */
function Band({
  label,
  tone,
  heading,
  headingClassName = "text-[var(--sx-band-fg)]",
  aside,
  imperative,
  room,
  children,
}: {
  label: string;
  tone: Verdict | "pending";
  heading: ReactNode;
  headingClassName?: string;
  /** Cancel while checking, or Try again after a failure. */
  aside?: ReactNode;
  imperative: ReactNode;
  room?: BandOutcomes;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="sx-band sx-band-frame scroll-mt-4"
      data-tone={tone}
      style={bandStyle(tone)}
    >
      <div className="sx-band-body">
        {/* First, so a selection from the word to the last line never
            crosses it. */}
        {room ? <BandRoom outcomes={room} /> : null}
        <div className="sx-band-head">
          <div className="sx-slot sx-band-word">
            {room ? (
              <StandIns
                texts={wordsOf(room)}
                className="sx-band-heading font-serif font-semibold"
              />
            ) : null}
            <h2
              id={VERDICT_HEADING_ID}
              tabIndex={-1}
              className={cn(
                "sx-band-heading font-serif font-semibold",
                headingClassName,
              )}
            >
              {heading}
            </h2>
          </div>
        </div>
        <p className="sx-band-imperative">{imperative}</p>
        {aside}
        {children ? <div className="sx-band-tail">{children}</div> : null}
      </div>
    </section>
  );
}

/** The two progress states that can precede a verdict. */
const HELD = {
  words: ["Checking"],
  lines: [
    `${SIGNAL_COUNT} of ${SIGNAL_COUNT} checks finished`,
    ADDRESS_CHECK_PENDING,
  ],
};

/**
 * Every word a scan's band can show. At a larger text size on a narrow
 * phone one word can wrap where another doesn't ("Checking" onto two lines,
 * "Safe" on one), so the band's own word slot holds the tallest of them
 * (`.sx-band-word`): the word and the instruction under it never move when
 * the verdict replaces "Checking".
 */
function wordsOf(outcomes: BandOutcomes): string[] {
  const { beside, across } = bandSays(outcomes);
  return [...beside.words, ...HELD.words, ...across.words];
}

/** Reserve the instruction and the space for a reason or action. The
 * headline already sizes itself to the longest possible word. */
function BandRoom({ outcomes }: { outcomes: BandOutcomes }) {
  const { beside, across } = bandSays(outcomes);
  return (
    <div aria-hidden="true" className="sx-band-room sx-stand-in">
      <p className="sx-band-imperative sx-slot">
        <StandIns
          texts={[...beside.imperatives, ...across.imperatives, ...HELD.lines]}
        />
      </p>
      <div className="sx-slot sx-note-room">
        <span data-stand-in="Cancel scan" className={CANCEL_BUTTON} />
        <span data-stand-in="Try again" className={BAND_BUTTON} />
        <StandIns texts={across.notes} className="sx-band-line" />
      </div>
    </div>
  );
}

/**
 * Invisible text holding the room `texts` take: generated content (never
 * text to select, find, or hear) stacked in the slot's one cell.
 */
function StandIns({
  texts,
  className,
}: {
  texts: readonly string[];
  className?: string;
}) {
  return texts.map((text) => (
    <span
      key={text}
      aria-hidden="true"
      data-stand-in={text}
      className={cn("sx-stand-in", className)}
    />
  ));
}

/** Name the scale alongside the
 * number and keep it with the checks. Never expose a reassuring score
 * before the address check or beside an overridden verdict. */
export function VerdictScore({
  result,
  impersonates,
  mismatch,
  addressCheck = "ready",
}: Pick<
  VerdictBandProps,
  "result" | "impersonates" | "mismatch" | "addressCheck"
>) {
  const labelId = useId();
  if (
    !result?.threatInfo ||
    (result.verdict === "safe" && addressCheck === "pending")
  )
    return null;
  const guidance = getVerdictGuidance({
    ...result,
    impersonates,
    mismatch,
    addressUnchecked: addressCheck === "failed",
  });
  if (!guidance.showScore) return null;
  const score = clampScore(result.threatInfo.score);
  return (
    <div className="sx-score">
      <span>
        <span id={labelId} aria-hidden="true">
          Threat score{" "}
        </span>
        <span
          role="meter"
          title={getScoreBandText(score)}
          aria-labelledby={labelId}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={score}
          aria-valuetext={`${score} out of 100`}
          className="sx-score-value font-serif tabular-nums"
        >
          {score}
          <span>/100</span>
        </span>
      </span>
      <span>{capitalize(result.threatInfo.confidenceLabel)} confidence</span>
    </div>
  );
}

/**
 * The band before there is a verdict to state: "Checking" in soft ink on
 * the neutral surface and a progress line, in a band holding the room the
 * verdict will take (`room`), so the verdict changes the band's tone in
 * place rather than growing it. Called as a function, not rendered as a
 * component, so the root stays a `Band` and the heading node (and its
 * focus) survives.
 */
function heldBand({
  label,
  line,
  aside,
  room,
}: {
  label: string;
  line: ReactNode;
  aside?: ReactNode;
  room: BandOutcomes;
}) {
  return (
    <Band
      label={label}
      tone="pending"
      heading={<span>Checking</span>}
      headingClassName="text-[var(--sx-text-soft)]"
      aside={aside}
      imperative={
        <span
          key={label}
          className="block text-[var(--sx-text-muted)] tabular-nums"
        >
          {line}
        </span>
      }
      room={room}
    />
  );
}

/** The primary action for a shared link or a failed scan. */
function BandButton({
  onClick,
  label,
  className,
  describedBy,
}: {
  onClick: () => void;
  label: string;
  className?: string;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={warmResultValidators}
      onFocus={warmResultValidators}
      aria-describedby={describedBy}
      className={cn(
        BAND_BUTTON,
        "bg-[var(--sx-button)] text-[var(--sx-button-fg)] hover:bg-[var(--sx-button-hover)]",
        className,
      )}
    >
      {label}
    </button>
  );
}

function SharedScan({
  onClick,
  label,
  url,
}: {
  onClick: () => void;
  label: string;
  url?: string;
}) {
  return (
    <div className="sx-shared-scan">
      <BandButton
        label={label}
        onClick={onClick}
        describedBy="sx-shared-notice"
      />
      <ScanNotice
        id="sx-shared-notice"
        className={cn("text-meta", BAND_INK)}
        warning={url ? linkWarning(url) : undefined}
      />
    </div>
  );
}

/** Stands for the band phase a `room` belongs to (see `useRoom`). */
const CHECKING = "checking";

/** Keep space for every verdict still possible at the start of this
 * scan, even if the address check finishes before the final result. */
function useRoom(phase: string | null, known: BandOutcomes): BandOutcomes {
  const [held, setHeld] = useState({ phase, room: known });
  const fresh =
    held.phase !== phase && (phase === CHECKING || held.phase !== CHECKING);
  const room = fresh
    ? known
    : {
        mismatch: known.mismatch,
        lookAlike: held.room.lookAlike || known.lookAlike,
        unconfirmed: held.room.unconfirmed || known.unconfirmed,
      };
  if (
    held.phase !== phase ||
    held.room.mismatch !== room.mismatch ||
    held.room.lookAlike !== room.lookAlike ||
    held.room.unconfirmed !== room.unconfirmed
  ) {
    setHeld({ phase, room });
  }
  return room;
}

interface VerdictBandProps {
  result: AnalysisResult | null;
  isStreaming: boolean;
  /** A shared snapshot Scrutinix signed (verified on the server). */
  sharedSnapshot: SharedSnapshot | null;
  /** A recipient can scan the address even without a verified snapshot. */
  sharedUrl?: string;
  /**
   * The page was opened from a shared link without a valid Scrutinix
   * signature: show the neutral "check it yourself" band, nothing from it.
   */
  unverifiedShare?: boolean;
  /**
   * With `unverifiedShare`: the signature was Scrutinix's, but the check
   * is older than `SHARE_MAX_AGE`, so the band says that instead.
   */
  expiredShare?: boolean;
  completedSignals?: number;
  /** Look-alike domain from the link anatomy; hedges Safe and Unknown. */
  impersonates?: string | null;
  mismatch?: string | null;
  /**
   * Whether `impersonates` is final. A Safe result holds in the Checking
   * state while it is "pending" and reads "Unconfirmed" if it "failed";
   * every other verdict shows at once.
   */
  addressCheck?: LinkParserStatus;
  /**
   * The questions or rows below state the evidence, so the "because" line
   * yields to them.
   */
  evidenceShown?: boolean;
  onRunSharedScan?: () => void;
  /** Stops a running scan; shown inside the band so nothing reflows. */
  onCancelScan?: () => void;
  /** Scans the shown link again; a failed scan's band offers it. */
  onRetry?: () => void;
}

/**
 * The verdict sets the headline color. Only scored results show a number.
 */
export function VerdictBand({
  result,
  isStreaming,
  sharedSnapshot,
  sharedUrl,
  unverifiedShare = false,
  expiredShare = false,
  completedSignals = 0,
  impersonates = null,
  mismatch = null,
  addressCheck = "ready",
  evidenceShown = false,
  onRunSharedScan,
  onCancelScan,
  onRetry,
}: VerdictBandProps) {
  const checking = isStreaming && !result;
  const room = useRoom(checking ? CHECKING : (result?.id ?? null), {
    mismatch,
    lookAlike: impersonates !== null || addressCheck === "pending",
    unconfirmed: addressCheck !== "ready",
  });

  if (checking) {
    return heldBand({
      label: "Scanning URL",
      room,
      aside: onCancelScan ? (
        <button
          type="button"
          onClick={onCancelScan}
          className={cn(
            "sx-band-aside",
            CANCEL_BUTTON,
            "text-[var(--sx-text-muted)] hover:bg-[var(--sx-subtle)] hover:text-[var(--sx-text)]",
          )}
        >
          Cancel scan
        </button>
      ) : null,
      line: `${completedSignals} of ${SIGNAL_COUNT} checks finished`,
    });
  }

  if (!result && sharedSnapshot) {
    // Snapshots carry no score, so no meter is shown. The instruction is
    // worded from the basis the server signed with the verdict, as the
    // sender's band was; a snapshot without one keeps the hedged forms.
    const guidance = getSharedGuidance(sharedSnapshot, impersonates);
    const word = verdictWord({ verdict: sharedSnapshot.verdict, impersonates });
    return (
      <Band
        label={`Scan result: ${word}`}
        tone={guidance.tone}
        heading={
          <span
            key={`shared-${sharedSnapshot.verdict}`}
            className="sx-band-arrive"
          >
            {word}
          </span>
        }
        imperative={guidance.imperative}
      >
        {guidance.confidenceNote ? (
          <p className="text-body mt-4 max-w-[65ch] text-[var(--sx-text)]">
            {guidance.confidenceNote}
          </p>
        ) : null}
        {shouldShowSharedSummary(sharedSnapshot, impersonates) &&
        !(
          guidance.confidenceNote &&
          sharedSnapshot.summary === NOTHING_FLAGGED_SUMMARY
        ) ? (
          <p className="text-body mt-4 max-w-[65ch] text-[var(--sx-text)]">
            {sharedSnapshot.summary}
          </p>
        ) : null}
        {/* Keep verification and time together as one reading stop. */}
        <div className="sx-band-line sx-verified">
          <p className={cn("text-meta", BAND_INK)}>
            {`Verified Scrutinix result · checked ${formatSnapshotTime(sharedSnapshot.capturedAt)}. It may be out of date.`}
          </p>
          {onRunSharedScan ? (
            <SharedScan
              url={sharedSnapshot.url}
              onClick={onRunSharedScan}
              label="Run a fresh scan"
            />
          ) : null}
        </div>
      </Band>
    );
  }

  if (!result && unverifiedShare) {
    // Someone's claim, or our own that has expired: no verdict word, tint,
    // score, summary, or strip from the payload. The link's anatomy below
    // is Scrutinix's own.
    return (
      <Band
        label={
          expiredShare ? "Shared result, expired" : "Shared link, not verified"
        }
        tone="pending"
        heading={<span>Check this shared link yourself</span>}
        headingClassName="sx-band-heading-claim text-[var(--sx-text)]"
        imperative={expiredShare ? EXPIRED_SHARE_LINE : UNVERIFIED_SHARE_LINE}
      >
        {onRunSharedScan ? (
          <SharedScan
            url={sharedUrl}
            onClick={onRunSharedScan}
            label="Scan this link"
          />
        ) : null}
      </Band>
    );
  }

  if (!result) return null;

  // Safe is the one verdict a look-alike changes: until the address check
  // settles, state nothing rather than a "Safe" that may turn into
  // "Look-alike".
  if (result.verdict === "safe" && addressCheck === "pending") {
    return heldBand({
      label: ADDRESS_CHECK_PENDING,
      line: ADDRESS_CHECK_PENDING,
      room,
    });
  }

  const threatInfo = result.threatInfo;
  const addressUnchecked = addressCheck === "failed";
  const guidance = getVerdictGuidance({
    ...result,
    impersonates,
    mismatch,
    addressUnchecked,
  });
  const word = verdictWord({
    verdict: result.verdict,
    impersonates,
    mismatch,
    addressUnchecked,
  });
  const [route, host, tail] = destinationNotice(result) ?? [];
  const caveat = getCoverageCaveat(result, Boolean(route));
  // A specific coverage or redirect warning beats a generic Safe
  // summary. The individual findings take over when checks are open.
  const explained =
    result.verdict === "safe" &&
    (guidance.confidenceNote ||
      (caveat && !threatInfo?.hasPositiveEvidence) ||
      (route &&
        threatInfo?.scoredSignals?.every((name) => name === "redirectChain")));
  const because =
    !explained &&
    result.verdict !== "error" &&
    shouldShowVerdictSummary(result, evidenceShown)
      ? threatInfo?.summary
      : null;

  return (
    <Band
      label={`Scan result: ${word}`}
      tone={guidance.tone}
      heading={
        // Keyed so the word remounts and arrives when a result lands.
        <span key={result.id} className="sx-band-arrive">
          {word}
        </span>
      }
      imperative={guidance.imperative}
      room={room}
      aside={
        result.verdict === "error" && onRetry ? (
          <BandButton
            onClick={onRetry}
            label="Try again"
            className="sx-band-aside"
          />
        ) : null
      }
    >
      {mismatch && (result.verdict !== "safe" || impersonates) ? (
        <p className="sx-destination">
          {expectedSiteNote(mismatch)} Your comparison stays in this tab.
        </p>
      ) : null}
      {route ? (
        <p className="sx-band-line sx-destination sx-route">
          {route}
          {host ? <bdi>{host}</bdi> : null}
          {tail}
        </p>
      ) : null}
      {because ? <p className="sx-band-line sx-reason">{because}</p> : null}
      {caveat ? (
        <p className={cn("text-body mt-4 max-w-[65ch]", BAND_INK)}>{caveat}</p>
      ) : null}
      {guidance.confidenceNote ? (
        <p className="sx-band-line">{guidance.confidenceNote}</p>
      ) : null}
    </Band>
  );
}

/**
 * The full reasoning, closed by default: what we found, what to do,
 * caveats, why this confidence, and scan metadata.
 */
export function VerdictDetails({
  result,
  impersonates = null,
  mismatch = null,
  addressCheck = "ready",
}: {
  result: AnalysisResult;
  /** Look-alike domain from the link anatomy; hedges "What to do". */
  impersonates?: string | null;
  mismatch?: string | null;
  /** As on the band: "failed" states the checks' own verdict and score. */
  addressCheck?: LinkParserStatus;
}) {
  const addressUnchecked = addressCheck === "failed";
  const threatInfo = result.threatInfo;
  const confidenceLabel = threatInfo?.confidenceLabel ?? "low";
  const reasons = threatInfo?.hasPositiveEvidence
    ? (threatInfo?.reasons ?? [])
    : [];
  const recommendations = getVerdictRecommendations({
    ...result,
    impersonates,
    mismatch,
  });
  const limitations = threatInfo?.limitations ?? [];
  const confidenceReasons = getConfidenceReasons({
    ...result,
    impersonates,
    mismatch,
    addressUnchecked,
  });
  // A Safe look-alike's band says "Look-alike" with no score (an unchecked
  // one "Unconfirmed"); its own verdict and score are stated here.
  const underlying = getUnderlyingVerdictNote({
    ...result,
    impersonates,
    mismatch,
    addressUnchecked,
  });
  const metadata = result.metadata;
  const evidenceAt = metadata?.checkedAt || metadata?.completedAt;
  const completed = Object.values(result.signals).filter(
    (signal) => signal.status !== "pending",
  ).length;
  // "8/8 checks" alone reads as eight answers when all eight failed.
  const failed = Object.values(result.signals).filter(
    (signal) => signal.status === "error",
  ).length;
  // Failed checks keep a plain sentence; the scan id is the one reference
  // for every server log line behind them, so it is stated once, here.
  const reference =
    result.verdict === "error" || metadata?.partialFailure
      ? metadata?.scanId || result.id
      : null;

  if (
    !underlying &&
    reasons.length === 0 &&
    recommendations.length === 0 &&
    limitations.length === 0 &&
    confidenceReasons.length === 0 &&
    !reference
  ) {
    return null;
  }

  return (
    <details className="sx-disclosure">
      <summary className="text-body inline-flex min-h-11 items-center gap-2.5 font-medium text-[var(--sx-text-muted)] hover:text-[var(--sx-text)]">
        <svg
          aria-hidden="true"
          viewBox="0 0 8 8"
          className="sx-chevron size-2 fill-current"
        >
          <path d="M2 0l4 4-4 4z" />
        </svg>
        How we reached this verdict
      </summary>
      <div className="text-body mt-2 max-w-[65ch] space-y-5 pb-1">
        {underlying ? (
          <p className="text-[var(--sx-text)]">{underlying}</p>
        ) : null}

        {reasons.length > 0 ? (
          <div>
            <h3 className={DETAIL_HEADING}>What we found</h3>
            <ul role="list" className="mt-1.5 space-y-1 text-[var(--sx-text)]">
              {reasons.slice(0, 6).map((reason, index) => (
                <li key={`${index}-${reason}`}>{reason}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {recommendations.length > 0 ? (
          <div>
            <h3 className={DETAIL_HEADING}>What to do</h3>
            <ul role="list" className="mt-1.5 space-y-1 text-[var(--sx-text)]">
              {recommendations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {limitations.length > 0 ? (
          <div>
            <h3 className={DETAIL_HEADING}>Caveats</h3>
            <ul
              role="list"
              className="mt-1.5 space-y-1 text-[var(--sx-text-muted)]"
            >
              {limitations.slice(0, 4).map((item, index) => (
                <li key={`${index}-${item}`}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {confidenceReasons.length > 0 ? (
          <div>
            <h3 className={DETAIL_HEADING}>
              {/* A look-alike's (or unconfirmed) band claims no confidence;
                  this is the checks' own. */}
              {underlying
                ? `Why the checks have ${confidenceLabel} confidence`
                : `Why ${confidenceLabel} confidence`}
            </h3>
            <ul
              role="list"
              className="mt-1.5 space-y-1 text-[var(--sx-text-muted)]"
            >
              {confidenceReasons.slice(0, 4).map((item, index) => (
                <li key={`${index}-${item}`}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {result.verdict !== "error" ? (
          <Link
            prefetch={false}
            href="/about#scoring"
            className="sx-link inline-flex min-h-11 items-center"
          >
            Scoring
          </Link>
        ) : null}
        <p className="text-caption font-mono text-[var(--sx-text-soft)]">
          {completed}/{SIGNAL_COUNT} checks
          {failed > 0 ? ` · ${failed} failed` : ""}
          {/* A cache hit replays an earlier scan: say when its evidence was
              checked, not this request's time or its 1 ms. */}
          {metadata?.cacheHit
            ? `${evidenceAt ? ` · checked ${formatTimestamp(evidenceAt)}` : ""} · cached`
            : `${metadata?.durationMs ? ` · ${metadata.durationMs} ms` : ""}${
                metadata?.completedAt
                  ? ` · finished ${formatTimestamp(metadata.completedAt)}`
                  : ""
              }`}
        </p>
        {reference ? (
          <p className="text-caption font-mono break-all text-[var(--sx-text-soft)]">
            Reference: {reference}
          </p>
        ) : null}
      </div>
    </details>
  );
}
