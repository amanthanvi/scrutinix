import { beforeEach, describe, expect, it, vi } from "vitest";

import { classifyUrlLocally } from "@/lib/server/ml/local-classifier";

// Keep the real tokenizer and tensor construction. Inspect only what crosses
// the native session boundary, and supply exact logits around the model bar.
const run = vi.fn();
let modelLoads = 0;
vi.mock("onnxruntime-node", async (importOriginal) => {
  const { Tensor } = await importOriginal<typeof import("onnxruntime-node")>();
  const create = async () => {
    modelLoads += 1;
    return { run };
  };
  return { Tensor, InferenceSession: { create } };
});

function result(benign: number, phishing: number) {
  return { logits: { data: new Float32Array([benign, phishing]) } };
}

describe("the bundled classifier's native inputs and outputs", () => {
  beforeEach(() => {
    run.mockReset().mockResolvedValue(result(0, 6.45));
  });

  it.each([
    [51, 63, 3n],
    [52, 64, 3n],
    [53, 64, 61n],
  ] as const)(
    "truncates after special tokens for a %i-character path",
    async (length, tokens, last) => {
      const path = "a/".repeat(27).slice(0, length);
      await classifyUrlLocally(`https://example.com/${path}`);

      // Quantization depends on the actual input. Never pad or combine the
      // two writings. The bare writing ends in [SEP] only when it fits.
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[0]![0].input_ids.dims).toEqual([1, 64]);
      const { input_ids, attention_mask, token_type_ids } =
        run.mock.calls[1]![0];
      expect(input_ids.dims).toEqual([1, tokens]);
      expect(input_ids.data[0]).toBe(2n);
      expect(input_ids.data.at(-1)).toBe(last);
      expect(attention_mask.data).toEqual(new BigInt64Array(tokens).fill(1n));
      expect(token_type_ids.data).toEqual(new BigInt64Array(tokens));
    },
  );

  it("averages both readings before applying the phishing bar", async () => {
    const url = "https://example.org/";
    expect(await classifyUrlLocally(url)).toMatchObject({
      label: "malicious",
      score: 0.5,
    });
    run.mockResolvedValueOnce(result(0, 6.41));
    expect(await classifyUrlLocally(url)).toMatchObject({
      label: "benign",
      score: 0.5,
    });
    // One loaded model serves every scan in this file.
    expect(modelLoads).toBe(1);
  });

  it("rejects unusable output so the ensemble can mark coverage partial", async () => {
    run.mockResolvedValueOnce(result(0, NaN));
    await expect(classifyUrlLocally("https://example.org/")).rejects.toThrow(
      "returned no predictions",
    );
  });
});
