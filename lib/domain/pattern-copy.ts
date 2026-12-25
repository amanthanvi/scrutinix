import type { MLSignalData } from "@/lib/domain/types";

/**
 * Which of the Link Pattern Model's two members flagged the link by its own
 * reading, by the names every surface uses. The verdict's summary and the
 * Summary questions both word it from here, so neither credits the model
 * with what only the structure checks saw. Empty when neither did: their
 * combined reading can still flag a link.
 */
export function patternFlaggedBy({
  transformerModel,
  lexicalModel,
}: Pick<MLSignalData, "transformerModel" | "lexicalModel">): string[] {
  return [
    ...(transformerModel && transformerModel.label !== "benign"
      ? ["the link pattern model"]
      : []),
    ...(lexicalModel.label !== "benign" ? ["the structure checks"] : []),
  ];
}
