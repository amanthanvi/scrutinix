import type { ClassificationFinding } from "@/lib/domain/types";

/**
 * Combines the link pattern model (`transformer`) and the structure checks
 * (`lexical`). People read the notes, so they use those two names. The model
 * weighs more, but structure sets a floor: phishing links often look clean
 * to a text model, and a flag just past the model's bar scores low.
 */
export function classifyConsensus(
  transformer: ClassificationFinding | null,
  lexical: ClassificationFinding,
): ClassificationFinding {
  if (!transformer) {
    return lexical;
  }

  const combinedRisk =
    transformerRisk(transformer) * labelRiskWeight(transformer.label) * 0.7 +
    lexical.score * labelRiskWeight(lexical.label) * 0.3;

  const structureFloor =
    lexical.label === "malicious"
      ? Math.min(0.95, lexical.score * 0.97)
      : lexical.label === "risky"
        ? lexical.score * 0.78
        : 0;
  const effectiveRisk = Math.max(combinedRisk, structureFloor);

  // When only the structure checks flag the link, they set the label, so
  // their reasons lead (the verdict states the first one).
  const structureLed =
    transformer.label === "benign" && lexical.label !== "benign";
  const note = structureLed
    ? "The link pattern model read this link as normal, but its structure looked risky, so the risk was raised to match the structure."
    : transformer.label === lexical.label
      ? "The link pattern model and the structure checks agreed."
      : "The link pattern model and the structure checks disagreed, so this result is less certain.";

  return {
    label:
      lexical.label === "malicious" ||
      (transformer.label === "malicious" &&
        lexical.label !== "benign" &&
        effectiveRisk >= 0.55)
        ? "malicious"
        : effectiveRisk >= 0.38
          ? "risky"
          : "benign",
    score: Number(effectiveRisk.toFixed(2)),
    reasons: structureLed
      ? [...lexical.reasons, note, ...transformer.reasons]
      : [...transformer.reasons, ...lexical.reasons, note],
    model: "ensemble",
  } satisfies ClassificationFinding;
}

/**
 * The transformer's score is its distance from its bar on either side, so
 * a benign score near 1 is far from phishing, not close to it.
 */
function transformerRisk({ label, score }: ClassificationFinding) {
  return label === "benign" ? 1 - score : score;
}

function labelRiskWeight(label: ClassificationFinding["label"]) {
  switch (label) {
    case "malicious":
      return 1;
    case "risky":
      return 0.6;
    default:
      return 0.08;
  }
}
