import path from "node:path";

import { IMPERSONATED_BRANDS } from "@/lib/domain/impersonated-brands";
import { HIGH_RISK_KEYWORDS } from "@/lib/domain/lure-words";
import type { ClassificationFinding } from "@/lib/domain/types";
import { withTimeout } from "@/lib/server/http";
import tokenizerModel from "@/lib/server/ml/model/tokenizer.json";

/**
 * Bundled URL classifier: CrabInHoney/urlbert-tiny-v4-phishing-classifier
 * (Apache-2.0, 3.69M params), exported to int8 ONNX in-repo - see
 * lib/server/ml/model/README.md for provenance and verification. Runs fully
 * offline with ONNX Runtime and Hugging Face tokenizers. No API key or
 * network access is needed.
 */
const MODEL_PATH = "lib/server/ml/model/onnx/model_quantized.onnx";
const MODEL_NAME = "urlbert-tiny-v4-phishing-q8";

const INIT_TIMEOUT_MS = 10_000;
const INFERENCE_TIMEOUT_MS = 2_000;

/**
 * The log-odds of phishing over benign, averaged over the two writings, at
 * which a link reads as phishing. A new bar needs a new evaluation (README,
 * "Reading and bar") and new /about figures (PATTERN_MODEL_EVALUATION).
 */
export const PATTERN_MODEL_BAR = 6.44;

type UrlClassifier = (text: string) => Promise<number>;

declare global {
  var __sxUrlClassifier: Promise<UrlClassifier> | null | undefined;
}

async function initClassifier(): Promise<UrlClassifier> {
  const [{ InferenceSession, Tensor }, { Tokenizer }] = await Promise.all([
    import("onnxruntime-node"),
    import("@huggingface/tokenizers"),
  ]);
  const tokenizer = new Tokenizer(tokenizerModel, {});
  const session = await InferenceSession.create(
    path.join(process.cwd(), MODEL_PATH),
    {
      // A session-wide pool wastes CPU on this small, single-link model.
      intraOpNumThreads: 1,
    },
  );

  // Match the original text-classification pipeline. Encode a single writing
  // with special tokens, truncate on the right, and never pad to a fixed size.
  function tensor(values: number[]) {
    const data = BigInt64Array.from(
      values.slice(0, tokenizerModel.truncation.max_length),
      BigInt,
    );
    return new Tensor("int64", data, [1, data.length]);
  }
  return async (text) => {
    const encoded = tokenizer.encode(text, {
      add_special_tokens: true,
      return_token_type_ids: true,
    });
    const { logits } = await session.run({
      input_ids: tensor(encoded.ids),
      attention_mask: tensor(encoded.attention_mask),
      token_type_ids: tensor(encoded.token_type_ids),
    });
    return phishingLogOdds(logits?.data);
  };
}

/**
 * A run of letters and digits that is an ID rather than a word: six or more
 * characters that switch between letters and digits at least twice
 * (jNQXAC9IVRw, B0C4X2LMQZ), or lowercase with two or more capitals after
 * the first letter (camel-cased random ids). Words, numbers, and a word
 * with a number on one end ("login", "WordPress", "2026", "office365",
 * "oauth2") stay.
 */
function isIdLike(token: string): boolean {
  if (token.length < 6) {
    return false;
  }
  // Runs of letters and of digits: "jNQXAC9IVRw" is three, "office365" two.
  const runs = token.replace(/[A-Za-z]+/g, "a").replace(/\d+/g, "0").length;
  if (runs >= 3) {
    return true;
  }
  return (
    /[a-z]/.test(token) && (token.slice(1).match(/[A-Z]/g)?.length ?? 0) >= 2
  );
}

/**
 * What an ID-like run is kept for: a listed brand or a lure word, five
 * letters or more (shorter ones, "hsbc" or "auth", turn up inside random
 * ids). The README says why these words.
 */
const KEPT_WORDS: readonly string[] = [
  ...IMPERSONATED_BRANDS,
  ...HIGH_RISK_KEYWORDS,
  "signin",
  "signon",
  "logon",
  "account",
  "confirm",
  "validate",
  "verif",
  "secur",
  "billing",
  "suspend",
  "upgrade",
  "webmail",
  "mailbox",
  "docusign",
  "sharepoint",
  "onedrive",
  "wetransfer",
].filter((word) => /^[a-z\d]{5,}$/.test(word));

/**
 * The digit that stands in for a letter ("P4yPa1" spells paypal). The
 * digits missing here are the noise `spellsKeptWord` names (`[2689]`): keep
 * the two in step.
 */
const LETTER_DIGITS: Record<string, string> = {
  a: "4",
  e: "3",
  i: "1",
  l: "1",
  o: "0",
  s: "5",
  t: "7",
};

/**
 * Whether a run spells a brand or lure word, in any case, each digit in it
 * either standing for a letter ("L0g1n") or sitting between letters
 * ("paypal2verify"), in any mix ("P4y7P4l"): a phishing path written to
 * look like an ID still reaches the model. A run of hex digits never does:
 * it is a hash, and with digits read as letters, hashes spell "adobe"
 * ("ad0be").
 *
 * Mixing the two needs at least two of the word's characters written as
 * themselves ("10g1ns": g and n). Otherwise a long number with a letter in
 * it spells a word by chance: "w" with 4, 1, 1, 3 and 7 somewhere in the
 * digits after it is "wallet". With fewer, every look-alike digit must
 * stand for a letter, and only the others (2, 6, 8, 9) may sit between
 * ("5734m" and "52734m" are "steam").
 */
function spellsKeptWord(token: string): boolean {
  if (/^[\da-f]+$/i.test(token)) {
    return false;
  }
  const lower = token.toLowerCase();
  return KEPT_WORDS.some(
    (word) =>
      mostAsWritten(lower, word, /\d/) >= 2 ||
      mostAsWritten(lower, word, /[2689]/) >= 0,
  );
}

/**
 * The most of `word`'s characters written as themselves in any stretch of
 * `run` that spells it with `noise` characters between, or -1 when none
 * does. One pass: a regular expression with digits allowed between letters
 * (`[s5]\d*[t7]\d*[e3]\d*[a4]\d*m`) backtracks badly on a long run of
 * look-alike digits, and a path can be 2,000 characters.
 */
function mostAsWritten(run: string, word: string, noise: RegExp): number {
  // best[k]: the same count for a stretch ending here that spells the
  // word's first k characters. A word can start anywhere: best[0] is 0.
  const best = [0, ...Array<number>(word.length).fill(-1)];
  let most = -1;
  for (const char of run) {
    const between = noise.test(char);
    for (let k = word.length; k > 0; k -= 1) {
      const letter = word[k - 1]!;
      const before = best[k - 1]!;
      const itself = letter === char;
      const spells = before >= 0 && (itself || LETTER_DIGITS[letter] === char);
      best[k] = Math.max(
        spells ? before + Number(itself) : -1,
        between ? best[k]! : -1,
      );
    }
    most = Math.max(most, best[word.length]!);
  }
  return most;
}

/** A UUID, removed whole: split on "-" its pieces read as stray fragments. */
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

/**
 * The two writings of a link the model reads: its host and path, once as
 * written and once without its scheme and a leading "www.". The query and
 * fragment are left out; so are, in the path, UUIDs and ID-like runs that
 * spell no brand or lure word (`spellsKeptWord`).
 *
 * Its training links taught the model to read a bare "https://site/", any
 * id and any long query as phishing (README, "Reading and bar"). The
 * structure checks still read the whole link.
 */
export function modelWritings(url: string): [string, string] {
  const link = url.replace(/[?#].*$/, "");
  const pathStart = link.indexOf("/", link.indexOf("//") + 2);
  const written =
    pathStart === -1
      ? link
      : link.slice(0, pathStart) +
        link
          .slice(pathStart)
          .replace(UUID, "")
          .replace(/[A-Za-z0-9]+/g, (token) =>
            isIdLike(token) && !spellsKeptWord(token) ? "" : token,
          );
  return [written, written.replace(/^https?:\/\//, "").replace(/^www\./, "")];
}

/** The model's log-odds of phishing over benign for one writing. */
function phishingLogOdds(logits: unknown): number {
  if (
    !(logits instanceof Float32Array) ||
    logits.length !== 2 ||
    !logits.every(Number.isFinite)
  ) {
    throw new Error("The local URL classifier returned no predictions.");
  }

  // The softmax log-odds are the difference of the logits; the README has
  // the class ids.
  return logits[1]! - logits[0]!;
}

/**
 * Classify a URL with the bundled transformer. Initialization and inference
 * errors throw so the ensemble caller can degrade to lexical-only in its catch.
 */
export async function classifyUrlLocally(
  url: string,
): Promise<ClassificationFinding> {
  // Lazy shared init: the first scan per instance pays model load once; a
  // failed init resets so a later scan can retry.
  const pending = (globalThis.__sxUrlClassifier ??= initClassifier().catch(
    (error: unknown) => {
      globalThis.__sxUrlClassifier = null;
      throw error;
    },
  ));

  const classifier = await withTimeout(
    pending,
    INIT_TIMEOUT_MS,
    "Local URL classifier initialization",
  );

  const [written, bare] = modelWritings(url);
  const reading = await withTimeout(
    (async () =>
      ((await classifier(written)) + (await classifier(bare))) / 2)(),
    INFERENCE_TIMEOUT_MS,
    "Local URL classifier inference",
  );

  // The score is the reading's distance from the bar on a logistic scale
  // (0.5 on it), not a probability, so the copy states no percentage.
  const fromBar = reading - PATTERN_MODEL_BAR;
  const phishing = fromBar >= 0;

  return {
    label: phishing ? "malicious" : "benign",
    score: Number((1 / (1 + Math.exp(-Math.abs(fromBar)))).toFixed(2)),
    reasons: [
      `The link pattern model read this link as ${phishing ? "phishing" : "normal"}.`,
    ],
    model: MODEL_NAME,
  };
}
