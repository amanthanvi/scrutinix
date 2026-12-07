import { signalNames, type Verdict } from "@/lib/domain/types";

export { getSignalSeverity, type Severity } from "@/lib/domain/signal-severity";

export const SIGNAL_COUNT = signalNames.length;

/** AA-contrast text color for a stated verdict. */
export function verdictFg(verdict: Verdict | string): string {
  switch (verdict) {
    case "safe":
      return "var(--sx-safe-fg)";
    case "suspicious":
      return "var(--sx-suspicious-fg)";
    case "malicious":
      return "var(--sx-malicious-fg)";
    case "critical":
      return "var(--sx-critical-fg)";
    case "unknown":
      return "var(--sx-unknown-fg)";
    case "error":
      return "var(--sx-error-fg)";
    default:
      return "var(--sx-error-fg)";
  }
}
