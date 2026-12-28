import type { Metadata } from "next";
import { parse } from "tldts";

import { splitLinkAnatomy, type LinkAnatomy } from "@/lib/domain/link-anatomy";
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
  /**
   * The shared link's anatomy, computed with the Public Suffix List on the
   * server so the first render (and hydration) of a shared view already
   * knows the owner and any look-alike, before the browser loads tldts.
   */
  anatomy: LinkAnatomy;
  /** The registered domain that owns the shared link. */
  domain: string;
  impersonates: string | null;
  imperative: string;
  /** Band tone and instruction for the card. */
  guidance: VerdictGuidance;
}

/**
 * A `?shared=` value as the server signed it. Base64 never contains a
 * space, so a space can only be a "+" that query decoding turned into one
 * (a chat client or shortener left it raw instead of %2B). Restoring it
 * changes nothing the signature covers: the HMAC is still checked against
 * the exact canonical string.
 */
export function normalizeSharedPayload(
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
  const link = normalizeUrlInput(snapshot.url);
  if (!link.ok) return null;
  // Anyone can write an unsigned payload. Show the link a scan would check,
  // not a spelling that each browser may read differently.
  const url = link.value.normalizedUrl;
  const anatomy = splitLinkAnatomy(parse, url);
  if (!anatomy) return null;

  // `capturedAt` is inside the signed payload, so its age is only read
  // once the signature holds.
  const age = verifySharePayload(payload, sig)
    ? sharedSnapshotAge(snapshot.capturedAt, now)
    : null;
  return {
    url,
    anatomy,
    snapshot: age === "fresh" ? snapshot : null,
    expired: age === "expired",
  };
}

/**
 * Everything a share preview states, derived from a verified snapshot.
 * Null when the payload is unsigned, tampered, expired, or fails
 * validation, or its link is not an http(s) URL: a preview never states a
 * verdict (or prints any payload text, the domain included) that
 * Scrutinix did not sign within `SHARE_MAX_AGE` of `now`.
 */
export function describeSharedSnapshot(
  payload: string | null | undefined,
  sig: string | null | undefined,
  now: number,
): SharedCard | null {
  const view = resolveSharedView(payload, sig, now);
  const snapshot = view?.snapshot;
  if (!view || !snapshot) return null;

  const anatomy = view.anatomy;
  const impersonates = anatomy.impersonates;
  // The shared band's own call, so the page, its metadata, and the card
  // state one instruction.
  const guidance = getSharedGuidance(snapshot, impersonates);
  return {
    snapshot,
    anatomy,
    domain: anatomy.registeredDomain,
    impersonates,
    imperative: guidance.imperative,
    guidance,
  };
}

/**
 * Metadata for a `/?shared=` page: the title and description state the
 * result, and og:image / twitter:image point at the per-result card. Null
 * (the site defaults apply) unless the payload is signed by this server,
 * within `SHARE_MAX_AGE` of `now`, valid, and its link is an http(s) URL.
 */
export function getSharedMetadata(
  payload: string | null | undefined,
  sig: string | null | undefined,
  now: number,
): Metadata | null {
  payload = normalizeSharedPayload(payload);
  const card = describeSharedSnapshot(payload, sig, now);
  if (!card || !payload || !sig) return null;

  // A Safe look-alike never leads with "Safe": many chat clients show
  // only the title and image, so the hedge cannot live in the description.
  const headline = shareHeadline({
    verdict: card.snapshot.verdict,
    impersonates: card.impersonates,
  });
  const title = `${headline}: ${card.domain} — Scrutinix`;
  // The title names the domain; a look-alike's description states the
  // owner instead of repeating it.
  const description = card.impersonates
    ? `${card.imperative} ${ownershipSentence(card.domain, card.impersonates)}`
    : `${card.imperative} A shared Scrutinix result for ${card.domain}.`;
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

/** The per-result image for a signed payload. */
function shareImagePath(payload: string, sig: string): string {
  const params = new URLSearchParams({ shared: payload, sig });
  return `${SHARE_IMAGE_PATH}?${params.toString()}`;
}
