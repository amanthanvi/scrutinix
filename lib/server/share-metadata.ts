import type { Metadata } from "next";
import { parse } from "tldts";

import { splitLinkAnatomy } from "@/lib/domain/link-anatomy";
import { decodeSharedSnapshot } from "@/lib/domain/runtime-safety";
import {
  sharedSnapshotAge,
  type SharedView,
} from "@/lib/domain/signal-signature";
import type { SharedSnapshot } from "@/lib/domain/types";
import { normalizeUrlInput } from "@/lib/domain/url";
import { verifySharePayload } from "@/lib/server/share-signing";
import {
  getSharedGuidance,
  ownershipSentence,
  shareHeadline,
  type VerdictGuidance,
} from "@/lib/domain/verdict-guidance";

/** Route of the per-result share image (`app/og/result/route.tsx`). */
export const SHARE_IMAGE_PATH = "/og/result";

/**
 * Longest `?shared=` value the image route renders. Real snapshots are a
 * few KB; the page itself accepts up to 12k (`decodeSharedSnapshot`), but
 * a rendered PNG is the expensive part, so oversize payloads get the
 * static default card instead (and their pages advertise no per-result
 * image).
 */
export const SHARE_IMAGE_MAX_PAYLOAD = 6_000;

export interface SharedCard {
  snapshot: SharedSnapshot;
  /** The registered domain that owns the shared link. */
  domain: string;
  impersonates: string | null;
  guidance: VerdictGuidance;
}

/**
 * A `?shared=` value as the server signed it. Base64 never contains a
 * space, so a space can only be a "+" that query decoding turned into one
 * (a chat client or shortener left it raw instead of %2B). Restoring it
 * changes nothing the signature covers: the HMAC is still checked against
 * the exact canonical string.
 */
function normalizeSharedPayload(
  payload: string | null | undefined,
): string | null {
  return payload ? payload.replace(/ /g, "+") : null;
}

/**
 * What the page shows for a `?shared=` link at `now` (epoch ms). Null when
 * the payload fails validation or its link is not one Scrutinix could
 * check (`normalizeUrlInput`: http(s), public host).
 * Otherwise the link and its anatomy (Scrutinix's own computation), plus
 * the snapshot only when `sig` is this server's signature of the payload
 * and its check is within `SHARE_MAX_AGE` (and not in the future): an
 * unsigned or tampered payload is someone's claim, and an old one is no
 * longer Scrutinix's statement about the link.
 */
export function resolveSharedView(
  payload: string | null | undefined,
  sig: string | null | undefined,
  now: number,
): SharedView | null {
  payload = normalizeSharedPayload(payload);
  const snapshot = decodeSharedSnapshot(payload);
  if (!snapshot) return null;

  // The same check a typed link gets: a private, local, or otherwise
  // unscannable host opens nothing, rather than a band whose "Scan this
  // link" can only fail.
  if (!normalizeUrlInput(snapshot.url).ok) return null;
  const anatomy = splitLinkAnatomy(parse, snapshot.url);
  if (!anatomy) return null;

  // `capturedAt` is inside the signed payload, so its age is only read
  // once the signature holds.
  const age = verifySharePayload(payload, sig)
    ? sharedSnapshotAge(snapshot.capturedAt, now)
    : null;
  return {
    url: snapshot.url,
    anatomy,
    snapshot: age === "fresh" ? snapshot : null,
    expired: age === "expired",
  };
}

/**
 * Everything a share preview states. Null unless `resolveSharedView` hands
 * over a signed, fresh snapshot, so a preview never prints payload text (the
 * domain included) that Scrutinix did not sign.
 */
export function describeSharedSnapshot(
  payload: string | null | undefined,
  sig: string | null | undefined,
  now: number,
): SharedCard | null {
  const view = resolveSharedView(payload, sig, now);
  const snapshot = view?.snapshot;
  if (!view || !snapshot) return null;

  const { registeredDomain, impersonates } = view.anatomy;
  return {
    snapshot,
    domain: registeredDomain,
    impersonates,
    guidance: getSharedGuidance(snapshot, impersonates),
  };
}

/**
 * Metadata for a `/?shared=` page, or null (the site defaults) when
 * `describeSharedSnapshot` has nothing to state.
 */
export function getSharedMetadata(
  payload: string | null | undefined,
  sig: string | null | undefined,
  now: number,
): Metadata | null {
  payload = normalizeSharedPayload(payload);
  const card = describeSharedSnapshot(payload, sig, now);
  if (!card || !payload || !sig) return null;

  const headline = shareHeadline({
    verdict: card.snapshot.verdict,
    impersonates: card.impersonates,
  });
  const title = `${headline}: ${card.domain} — Scrutinix`;
  // The title names the domain; a look-alike's description states the
  // owner instead of repeating it.
  const description = card.impersonates
    ? `${card.guidance.imperative} ${ownershipSentence(card.domain, card.impersonates)}`
    : `${card.guidance.imperative} A shared Scrutinix result for ${card.domain}.`;
  const alt = `Scrutinix result for ${card.domain}: ${headline}.`;
  // Oversize payloads fall back to the default card (no `images` key).
  const images =
    payload.length <= SHARE_IMAGE_MAX_PAYLOAD
      ? [
          {
            url: shareImagePath(payload, sig),
            width: 1200,
            height: 630,
            alt,
          },
        ]
      : undefined;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      siteName: "Scrutinix",
      type: "website",
      ...(images ? { images } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      ...(images ? { images } : {}),
    },
  };
}

function shareImagePath(payload: string, sig: string): string {
  const params = new URLSearchParams({ shared: payload, sig });
  return `${SHARE_IMAGE_PATH}?${params.toString()}`;
}
