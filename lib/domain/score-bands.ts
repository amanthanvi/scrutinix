import type { Verdict } from "@/lib/domain/types";

export function threatScoreToVerdict(score: number): Verdict {
  if (score >= 80) {
    return "critical";
  }

  if (score >= 55) {
    return "malicious";
  }

  if (score >= 25) {
    return "suspicious";
  }

  return "safe";
}
