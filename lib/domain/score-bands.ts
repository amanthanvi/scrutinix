/** The whole scoring scale: the engine, the meter and /about all read it. */
export const SCORE_BANDS = [
  { min: 0, max: 24, verdict: "safe", label: "Safe" },
  { min: 25, max: 54, verdict: "suspicious", label: "Suspicious" },
  { min: 55, max: 79, verdict: "malicious", label: "Malicious" },
  { min: 80, max: 100, verdict: "critical", label: "Critical" },
] as const;

export function scoreBand(score: number) {
  return SCORE_BANDS.findLast((band) => score >= band.min) ?? SCORE_BANDS[0];
}
