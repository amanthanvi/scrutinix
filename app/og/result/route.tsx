import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";

import { CARD_SIZE, ResultCard } from "@/lib/og/cards";
import { loadOgFonts } from "@/lib/og/fonts";
import { SHARE_MAX_AGE } from "@/lib/domain/signal-signature";
import {
  SHARE_IMAGE_MAX_PAYLOAD,
  describeSharedSnapshot,
} from "@/lib/server/share-metadata";

/**
 * Per-result share image for `/?shared=` links: rendered, and never stored.
 * A payload `describeSharedSnapshot` refuses, or an oversize one, redirects
 * to the static default card. `proxy.ts` meters it on its own tier.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const payload = params.get("shared");
  const now = Date.now();
  const card =
    payload && payload.length <= SHARE_IMAGE_MAX_PAYLOAD
      ? describeSharedSnapshot(payload, params.get("sig"), now)
      : null;

  if (!card) {
    // Relative, as in app/share/route.ts: under a self-hosted `next start`
    // `request.url` names localhost, which no chat app can reach.
    return new Response(null, {
      status: 302,
      headers: { location: "/opengraph-image" },
    });
  }

  // Never cached past the snapshot's own three days, so no browser or CDN
  // serves the verdict after the page itself stops showing it.
  const expiresAt = Date.parse(card.snapshot.capturedAt) + SHARE_MAX_AGE;
  const maxAge = Math.min(3600, Math.floor((expiresAt - now) / 1000));

  const [fonts, waterline] = await Promise.all([
    loadOgFonts(),
    readFile(path.join(process.cwd(), "public/waterline.svg"), "utf8"),
  ]);

  return new ImageResponse(
    <ResultCard
      waterline={waterline}
      verdict={card.snapshot.verdict}
      tone={card.guidance.tone}
      imperative={card.guidance.imperative}
      domain={card.domain}
      impersonates={card.impersonates}
      signature={card.snapshot.signature}
      capturedAt={card.snapshot.capturedAt}
    />,
    {
      ...CARD_SIZE,
      fonts,
      headers: {
        // Short and revalidating, never immutable: after a leaked key is
        // revoked, images already drawn for forged links must age out
        // within the hour. No stale-while-revalidate for the same reason.
        "Cache-Control":
          maxAge >= 1
            ? `public, max-age=${maxAge}, s-maxage=${maxAge}`
            : "no-store",
      },
    },
  );
}
