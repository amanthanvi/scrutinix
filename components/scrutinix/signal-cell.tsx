import { LIGHTHOUSE_PATH, MARK_SIZE } from "@/lib/brand-mark";
import type { Severity } from "@/lib/domain/signal-severity";
import type { SignalName } from "@/lib/domain/types";
import { cn } from "@/lib/utils";

/**
 * The strip's atoms, server-safe (no hooks, no client directive) so the
 * public pages can draw cells and the mark without a client boundary.
 * `data-severity` selects the fill in `app/scrutinix.css`.
 */

/** The name of each check above its reading. */
export const cellNames: Record<SignalName, string> = {
  virusTotal: "VirusTotal",
  mlEnsemble: "Link pattern",
  googleSafeBrowsing: "Safe Browsing",
  threatFeeds: "Threat feeds",
  ssl: "Certificate",
  whois: "Registration",
  dns: "DNS",
  redirectChain: "Redirects",
};

/**
 * The mark and its reading travel together, even on a shared report.
 * The short readings fit under the check names. A clean check is never
 * a claim that the link is safe.
 */
export const checkReadings: Record<Severity, string> = {
  malicious: "Flagged",
  suspicious: "Warning sign",
  neutral: "Partial",
  clear: "No flags",
  error: "Couldn't run",
  skipped: "Didn't apply",
  pending: "Checking",
};

export function SignalCell({
  severity,
  live = false,
  settled = false,
  className,
}: {
  severity: Severity;
  /** Pending cells breathe while their check runs. */
  live?: boolean;
  /** Drawn already settled: no fill transition (a shared strip, /about). */
  settled?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-severity={severity}
      className={cn(
        "sx-cell",
        live && "sx-cell-live",
        settled && "sx-cell-static",
        className,
      )}
    />
  );
}

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${MARK_SIZE} ${MARK_SIZE}`}
      width={MARK_SIZE}
      height={MARK_SIZE}
      className={cn("shrink-0", className)}
      fill="currentColor"
    >
      <path d={LIGHTHOUSE_PATH} />
    </svg>
  );
}
