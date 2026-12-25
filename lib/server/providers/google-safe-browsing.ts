import { getEnv } from "@/lib/config/env";
import { PublicError } from "@/lib/domain/public-error";
import { googleSafeBrowsingDataSchema } from "@/lib/domain/schemas";
import type { GoogleSafeBrowsingData } from "@/lib/domain/types";
import { asRecord, assertOk, fetchWithTimeout } from "@/lib/server/http";
import packageJson from "@/package.json";

export async function runGoogleSafeBrowsingProvider(
  url: string,
  signal?: AbortSignal,
): Promise<GoogleSafeBrowsingData> {
  const env = getEnv();
  const apiKey = env.GOOGLE_SAFE_BROWSING_API_KEY;

  if (!apiKey) {
    throw new PublicError(
      "not_configured",
      "Google Safe Browsing API key is not configured.",
    );
  }

  const response = await fetchWithTimeout(
    "https://safebrowsing.googleapis.com/v4/threatMatches:find",
    {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        // Header keeps the key out of proxy/CDN access logs.
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        client: {
          clientId: "scrutinix",
          clientVersion: packageJson.version,
        },
        threatInfo: {
          threatTypes: [
            "MALWARE",
            "SOCIAL_ENGINEERING",
            "UNWANTED_SOFTWARE",
            "POTENTIALLY_HARMFUL_APPLICATION",
          ],
          platformTypes: ["ANY_PLATFORM"],
          threatEntryTypes: ["URL"],
          threatEntries: [{ url }],
        },
      }),
    },
    8_000,
  );

  assertOk(response, "Google Safe Browsing lookup");

  const payload = asRecord(await response.json());
  return googleSafeBrowsingDataSchema.parse({
    checkedAt: new Date().toISOString(),
    matches: payload?.matches,
  });
}
