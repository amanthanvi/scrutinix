"use client";

import { Fragment, useState, type ReactNode } from "react";

import { ButtonTooltip } from "@/components/ui/button";
import { Chevron } from "@/components/ui/icons";
import { countOf } from "@/lib/domain/copy";
import type { LinkAnatomy } from "@/lib/domain/link-anatomy";
import { formatDisplayUrl } from "@/lib/domain/url";
import { ownershipSentence } from "@/lib/domain/verdict-guidance";
import { cn } from "@/lib/utils";

/** Longest quiet tail shown before "Show full link". */
const PATH_LIMIT = 48;

/** A registered domain longer than this may wrap or truncate. */
const LONG_DOMAIN = 26;

/**
 * A domain kept whole where it fits: it moves to the next line as a unit,
 * never breaking at its hyphen, and breaks only on a line too narrow for
 * it (a larger text size) rather than run off the page. `trail` is the
 * punctuation that must stay with it. A longer domain breaks anywhere.
 */
function WholeDomain({
  domain,
  className,
  trail = "",
}: {
  domain: string;
  className?: string;
  trail?: string;
}) {
  if (domain.length > LONG_DOMAIN) {
    return (
      <>
        <span className={cn(className, "break-all")}>{domain}</span>
        {trail}
      </>
    );
  }
  return (
    <span className="inline-block max-w-full wrap-anywhere">
      <span className={className}>{domain}</span>
      {trail}
    </span>
  );
}

/** Punctuation that opens `text`, kept with the domain before it. */
function leadingPunctuation(text: string): string {
  return /^[.,;:!?]*/.exec(text)?.[0] ?? "";
}

function shorten(value: string, limit = PATH_LIMIT): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

/**
 * The link line's size (app/scrutinix.css): reading size on a result, a
 * step down in the form.
 */
const LINK_SIZE = {
  result: "sx-link-result",
  form: "sx-link-form",
} as const;

/**
 * "This link belongs to secure-login.xyz, not paypal.com." built from the
 * shared `ownershipSentence`, set in the serif with the two domains in
 * mono and the owner emphasised. Each domain is its own inline box (kept
 * whole where it fits), which screen readers would read as four stops
 * ("This link belongs to", "secure-login.xyz,", "not", "paypal.com."), so
 * they hear the sentence as one string and the styled one is for the eye.
 * The spoken copy can't be selected, so a copy gives the sentence once.
 */
function OwnershipSentence({
  registeredDomain,
  impersonates,
  preview,
}: {
  registeredDomain: string;
  impersonates: string;
  preview: boolean;
}) {
  const sentence = ownershipSentence(registeredDomain, impersonates);
  if (preview) {
    return (
      <p className="sx-owner">
        <span className="sr-only select-none">{sentence}</span>
        <span aria-hidden="true" className="sx-compare">
          <span>
            Belongs to <bdi>{registeredDomain}</bdi>
          </span>{" "}
          <span>
            Looks like <bdi>{impersonates}</bdi>
          </span>
        </span>
      </p>
    );
  }
  const ownerAt = sentence.indexOf(registeredDomain);
  const brandAt = sentence.lastIndexOf(impersonates);
  const between = sentence.slice(ownerAt + registeredDomain.length, brandAt);
  const end = sentence.slice(brandAt + impersonates.length);
  const ownerTrail = leadingPunctuation(between);
  const brandTrail = leadingPunctuation(end);
  return (
    <p className="sx-owner">
      <span className="sr-only select-none">{sentence}</span>
      <span aria-hidden="true">
        {sentence.slice(0, ownerAt)}
        <WholeDomain
          domain={registeredDomain}
          className="font-mono text-[0.86em] font-bold"
          trail={ownerTrail}
        />
        {between.slice(ownerTrail.length)}
        <WholeDomain
          domain={impersonates}
          className="font-mono text-[0.86em]"
          trail={brandTrail}
        />
        {end.slice(brandTrail.length)}
      </span>
    </p>
  );
}

/**
 * A path that wraps between its segments before it breaks inside one (the
 * part wraps anywhere only when a segment alone is wider than the line):
 * a line may end after the "/" (or run of them) that follows a name, so
 * "/verify////…" never splits as "/verif" and "y////", and the leading
 * "/" never stands alone.
 */
function breakablePath(path: string): ReactNode {
  return path.split(/(?<=[^/]\/+)(?=[^/])/).map((segment, index) => (
    <Fragment key={index}>
      {index > 0 ? <wbr /> : null}
      {segment}
    </Fragment>
  ));
}

/**
 * The link, taken apart: scheme, subdomain, the registered domain (the
 * real owner, emphasised), and the quiet path. A look-alike gets one plain
 * sentence, said once here (the verdict's instruction stays action-only).
 *
 * `anatomy` is null until the Public Suffix List has loaded (a shared link
 * gets it from the server); the mono URL shows meanwhile, never a naive
 * split.
 *
 * No `title` on the link: Chrome on Android reads a title as the line's
 * whole text, so TalkBack spoke the bare URL and never the part names.
 * "Show full link" shows the rest of a long one.
 */
export function LinkAnatomyView({
  url,
  anatomy,
  id = "sx-link-anatomy",
  size = "result",
}: {
  url: string;
  anatomy: LinkAnatomy | null;
  /** Element id of the link line (the form's own breakdown needs its own). */
  id?: string;
  /** The result's link at reading size, or the form's a step down. */
  size?: keyof typeof LINK_SIZE;
}) {
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const expanded = expandedFor === url;
  const [labelledUrl, setLabelledUrl] = useState<string | null>(null);
  const labelled = labelledUrl === url;
  const truncates = Boolean(anatomy && anatomy.path.length > PATH_LIMIT);

  return (
    <div className="flex flex-col gap-4">
      {anatomy?.impersonates ? (
        <OwnershipSentence
          registeredDomain={anatomy.registeredDomain}
          impersonates={anatomy.impersonates}
          preview={size === "form"}
        />
      ) : null}

      {anatomy ? (
        <div className="sx-address-line">
          <CaptionedLink
            labelled={labelled}
            id={id}
            anatomy={anatomy}
            path={expanded ? anatomy.path : shorten(anatomy.path)}
            className={LINK_SIZE[size]}
          />
          <button
            type="button"
            className="sx-parts-toggle relative"
            aria-label="Link parts"
            aria-controls={id}
            aria-expanded={labelled}
            onClick={() => setLabelledUrl(labelled ? null : url)}
          >
            <Chevron />
            <ButtonTooltip
              text={labelled ? "Hide link parts" : "Show link parts"}
            />
          </button>
        </div>
      ) : (
        <p
          id={id}
          className={cn(
            LINK_SIZE[size],
            "font-mono break-words text-[var(--sx-text-soft)]",
          )}
        >
          <span className="break-all text-[var(--sx-text-muted)]">{url}</span>
        </p>
      )}

      {truncates ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpandedFor(expanded ? null : url)}
          className="text-meta sx-link -my-2.5 inline-flex min-h-11 items-center self-start"
        >
          {expanded ? "Shorten link" : "Show full link"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The link with each part named beneath it. Parts wrap as units, so a
 * caption always stays under the text it names; long parts break inside
 * their own column. Assistive technology hears each part after its name
 * ("Registered domain: secure-login.xyz"), in the link's own order, so the
 * breakdown isn't only visual.
 */
function CaptionedLink({
  labelled,
  id,
  anatomy,
  path,
  className,
}: {
  labelled: boolean;
  id: string;
  anatomy: LinkAnatomy;
  path: string;
  className?: string;
}) {
  const userinfo = `${anatomy.userinfo}@`;
  const subdomain = `${anatomy.subdomain}.`;
  return (
    <p
      id={id}
      className={cn(
        labelled ? "sx-anat" : "sx-anat-inline",
        labelled && hasShortMiddlePart(anatomy, path) && "sx-anat-stacked",
        className,
      )}
    >
      {/* Phones stack the named parts; the bare scheme steps out of sight
          there (the certificate check below still speaks for it). */}
      <span
        className={labelled ? "max-sm:sr-only" : undefined}
      >{`${anatomy.scheme}://`}</span>
      {anatomy.userinfo ? (
        <LinkPart caption="Ignored by browsers" spoken={userinfo}>
          <span className="break-all line-through">{userinfo}</span>
        </LinkPart>
      ) : null}
      {anatomy.subdomain ? (
        <LinkPart caption="Subdomain" spoken={subdomain}>
          <span className="break-all text-[var(--sx-text-muted)]">
            {subdomain}
          </span>
        </LinkPart>
      ) : null}
      <LinkPart
        caption="Registered domain"
        spoken={anatomy.registeredDomain}
        owner
      >
        <WholeDomain
          domain={anatomy.registeredDomain}
          className="font-bold text-[var(--sx-text)]"
        />
      </LinkPart>
      {anatomy.port ? <span>{anatomy.port}</span> : null}
      {path ? (
        <LinkPart caption="A page on that domain" spoken={path}>
          <span className="wrap-anywhere">{breakablePath(path)}</span>
        </LinkPart>
      ) : null}
    </p>
  );
}

/**
 * Whether a captioned part with another after it is too short to carry its
 * caption inline. The first caption can also use the space beneath
 * "https://". Elsewhere, allow room for the gap between captions and
 * for a whole word in the smaller form preview, even with wider fonts.
 */
function hasShortMiddlePart(anatomy: LinkAnatomy, path: string): boolean {
  const middle: [string | null, number][] = [
    [anatomy.userinfo ? `${anatomy.userinfo}@` : null, 5],
    [
      anatomy.subdomain ? `${anatomy.subdomain}.` : null,
      anatomy.userinfo ? 10 : 4,
    ],
    [
      path || anatomy.port ? anatomy.registeredDomain : null,
      anatomy.userinfo || anatomy.subdomain ? 9 : 5,
    ],
  ];
  return middle.some(([part, min]) => part !== null && part.length < min);
}

/**
 * One named part: its text over a hairline bracket carrying the caption
 * (heavy for the registered domain). The caption never widens its part,
 * so the link stays one continuous line of text. Screen readers hear the
 * part as one string after its name (`spoken`): the drawn text is split
 * into boxes (a domain kept whole, a path's break points) that would read
 * as separate stops. The spoken copy can't be selected, so a copy gives
 * the link as drawn. It opens with a comma and a no-break space: TalkBack
 * reads the line as one string and ran the parts together ("…safe.Registered
 * domain: scrutinix.testA page…"), and an ordinary space at the edge of
 * the `sr-only` box is dropped.
 */
function LinkPart({
  caption,
  spoken,
  owner = false,
  children,
}: {
  caption: string;
  spoken: string;
  owner?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={cn("sx-anat-part", owner && "sx-anat-owner")}>
      <span className="sr-only select-none">{`,\u00a0${caption}: ${spoken}`}</span>
      <span aria-hidden="true" className="sx-anat-text">
        {children}
      </span>
      <span aria-hidden="true" className="sx-anat-caption">
        <span>{caption}</span>
      </span>
    </span>
  );
}

/**
 * One line for history and batch rows: the subdomain truncates from its
 * left, the registered domain never truncates (unless it alone is very
 * long), and the path gives way first. So a look-alike row reads
 * "…com.secure-login.xyz/verify", never "paypal.com.se…". The scheme is
 * omitted. Until the parser loads (or for non-http links) the plain URL
 * shows muted, never a naive split at full emphasis.
 */
export function LinkAnatomyCompact({
  url,
  anatomy,
  className,
}: {
  url: string;
  anatomy: LinkAnatomy | null;
  className?: string;
}) {
  if (!anatomy) {
    return (
      <span
        className={cn(
          "text-meta block min-w-0 truncate font-mono text-[var(--sx-text-muted)]",
          className,
        )}
      >
        {formatDisplayUrl(url)}
      </span>
    );
  }

  const longOwner = anatomy.registeredDomain.length > LONG_DOMAIN;
  return (
    <span
      className={cn(
        "text-meta flex min-w-0 items-baseline font-mono",
        className,
      )}
    >
      {/* Flex parts would read as separate words ("malicious. scrutinix.test
          /login"): assistive tech gets the link as one string instead. */}
      <span className="sr-only">
        {spokenLink(formatDisplayUrl(url))}
        {anatomy.impersonates
          ? `, belongs to ${anatomy.registeredDomain}, not ${anatomy.impersonates}`
          : ""}
      </span>
      {/* The full link on hover, where the row truncates it; hidden from
          assistive technology, which hears the string above. Each drawn
          part hides itself too: WebKit ignores aria-hidden on this
          `display: contents` wrapper, and Safari read the drawn link after
          the spoken one. */}
      <span aria-hidden="true" title={anatomy.href} className="contents">
        {anatomy.subdomain ? (
          <span
            dir="rtl"
            aria-hidden="true"
            data-part="subdomain"
            className="min-w-0 shrink truncate text-[var(--sx-text-soft)]"
          >
            <bdi dir="ltr">{anatomy.subdomain}.</bdi>
          </span>
        ) : null}
        <span
          aria-hidden="true"
          data-part="owner"
          className={cn(
            "max-w-[calc(100%-2.5ch)] font-semibold wrap-anywhere text-[var(--sx-text)]",
            longOwner ? "min-w-0 shrink-[0.01] truncate" : "shrink-0",
          )}
        >
          {anatomy.registeredDomain}
          {anatomy.port}
        </span>
        {anatomy.path ? (
          <span
            aria-hidden="true"
            data-part="path"
            className="min-w-[min(2.5ch,12%)] shrink-[100] truncate text-[var(--sx-text-soft)]"
          >
            {anatomy.path}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/** Path characters a row speaks before it says how many more there are. */
const SPOKEN_PATH = 40;

/** Four or more of one symbol in a row ("////"): a reader says each one. */
const SYMBOL_RUN = /([^\p{L}\p{N}])\1{3,}/gu;

/**
 * A row's link as spoken: a path up to 48 characters exactly as it is;
 * a longer one as its first 40 characters, any run of one symbol in them
 * said once, then how much is left ("…/verify/, and 1471 more
 * characters"). So a very long link costs seconds of speech (TalkBack
 * spent 13 s on 40 characters that were mostly slashes). The host is
 * always said exactly.
 */
export function spokenLink(display: string): string {
  const pathAt = display.indexOf("/");
  if (pathAt < 0 || display.length - pathAt <= PATH_LIMIT) return display;
  const shown = pathAt + SPOKEN_PATH;
  return `${display.slice(0, pathAt)}${display
    .slice(pathAt, shown)
    .replace(
      SYMBOL_RUN,
      "$1",
    )}, and ${countOf(display.length - shown, "more character")}`;
}
