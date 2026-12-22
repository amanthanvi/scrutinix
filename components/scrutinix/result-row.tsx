"use client";

import { LinkAnatomyCompact } from "@/components/scrutinix/link-anatomy";
import { verdictFg } from "@/components/shared/scrutinix-types";
import {
  useLinkAnatomy,
  type LinkAnatomyState,
  type LinkParserStatus,
} from "@/hooks/use-link-anatomy";
import type { LinkAnatomy } from "@/lib/domain/link-anatomy";
import type { Verdict } from "@/lib/domain/types";
import {
  isLookAlikeSafe,
  isUncheckedSafe,
  verdictWord,
} from "@/lib/domain/verdict-guidance";
import { cn } from "@/lib/utils";

/**
 * Shared parts of a history or batch row, so both lists state a result
 * the same way: the verdict word (a look-alike takes the warning tone, an
 * unconfirmed address stays neutral) and the
 * compact link anatomy.
 *
 * Row layout: below `sm` the row wraps to two lines - verdict and
 * the trailing item on the first; the link alone on the full-width second
 * line - so a phone never squeezes the owner out. From `sm` up it is one
 * line with a verdict column at least 7rem wide, wider only when a wide
 * system font needs it for "Unconfirmed", so the word never runs out of it.
 */
export const ROW_LAYOUT =
  "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-0.5 sm:flex-nowrap sm:gap-x-4";

/** The link's second line on phones, the flexible column from `sm` up. */
export const ROW_LINK =
  "order-last basis-full sm:order-none sm:basis-auto sm:flex-1";

/** The trailing item (time or chevron) sits right on the phone's first line. */
export const ROW_TRAILING = "ml-auto shrink-0 sm:ml-0";

/**
 * The anatomy of a row's link (null until the parser loads), and whether
 * that answer is final: a row cannot tell a Safe look-alike from a Safe
 * link until its status is "ready".
 */
export function useRowAnatomy(url: string): LinkAnatomyState {
  return useLinkAnatomy(url);
}

export function RowVerdict({
  verdict,
  impersonates,
  anatomyStatus = "ready",
  label,
}: {
  verdict: Verdict | null;
  impersonates: string | null;
  /**
   * "pending" while the link parser loads: a Safe row waits rather than
   * flash a reassuring "Safe" that turns into "Look-alike". "failed": the
   * row says "Unconfirmed", as the band does.
   */
  anatomyStatus?: LinkParserStatus;
  /** Shown instead of a verdict while there is none ("Checking"). */
  label?: string;
}) {
  if (verdict === "safe" && anatomyStatus === "pending") {
    return (
      <span className="text-body w-auto shrink-0 font-semibold text-[var(--sx-text-soft)] sm:min-w-28">
        <span aria-hidden="true">—</span>
      </span>
    );
  }
  const addressUnchecked = anatomyStatus === "failed";
  const tone =
    verdict && isLookAlikeSafe({ verdict, impersonates })
      ? "suspicious"
      : verdict && isUncheckedSafe({ verdict, impersonates, addressUnchecked })
        ? "unknown"
        : verdict;
  return (
    <span
      className={cn(
        "text-body w-auto shrink-0 font-semibold sm:min-w-28",
        !verdict && "font-medium",
      )}
      style={{
        color: tone ? verdictFg(tone) : "var(--sx-text-soft)",
      }}
    >
      {verdict
        ? verdictWord({ verdict, impersonates, addressUnchecked })
        : label}
    </span>
  );
}

export function RowLink({
  url,
  anatomy,
}: {
  url: string;
  anatomy: LinkAnatomy | null;
}) {
  return (
    <LinkAnatomyCompact url={url} anatomy={anatomy} className={ROW_LINK} />
  );
}
