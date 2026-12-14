import { PublicError } from "@/lib/domain/public-error";

/**
 * The scanner and saved history use the same validators. A fresh visit
 * with no saved results needs neither the schemas nor Zod.
 */
export function loadResultValidators() {
  return import("@/lib/domain/runtime-safety").catch(() => {
    throw new PublicError(
      "validators_unavailable",
      "Couldn't prepare the scanner. Check your connection and try again.",
      { retryable: true },
    );
  });
}

export function warmResultValidators() {
  // A failed preload should not interrupt someone typing. Submit retries.
  void loadResultValidators().catch(() => {});
}
