"use client";

import { LinkAnatomyCompact } from "@/components/scrutinix/link-anatomy";
import { verdictFg } from "@/components/shared/scrutinix-types";
import type { LinkParserStatus } from "@/hooks/use-link-anatomy";
import type { LinkAnatomy } from "@/lib/domain/link-anatomy";
import type { Verdict } from "@/lib/domain/types";
import {
  isLookAlikeSafe,
  isUncheckedSafe,
  verdictWord,
} from "@/lib/domain/verdict-guidance";
import { cn } from "@/lib/utils";

/**
 * Below `sm` a row wraps to two lines, the link alone on the second, so a
 * phone never squeezes the owner out. From `sm` up it is one line with a
 * verdict column at least 7rem wide, wider when a wide system font needs
 * it for "Unconfirmed".
 */
export const ROW_LAYOUT =
  "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-0.5 sm:flex-nowrap sm:gap-x-4";

/** The link's second line on phones, the flexible column from `sm` up. */
export const ROW_LINK =
  "order-last basis-full sm:order-none sm:basis-auto sm:flex-1";

export function RowVerdict({
  verdict,
  impersonates,
  anatomyStatus = "ready",
  label,
}: {
  verdict: Verdict | null;
  impersonates: string | null;
  /** While "pending" a Safe row waits: it may turn into "Look-alike". */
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
