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

function shorten(value: string, limit = PATH_LIMIT): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

/**
 * A look-alike's one sentence, with its two domains set apart. They are
 * inline boxes a screen reader would read as four stops, so it hears the
 * sentence as one string. That copy can't be selected, so a copy gives the
 * sentence once.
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
  return (
    <p className="sx-owner">
      <span className="sr-only select-none">{sentence}</span>
      <span aria-hidden="true">
        {"This link belongs to "}
        <WholeDomain
          domain={registeredDomain}
          className="font-mono text-[0.86em] font-bold"
          trail=","
        />
        {" not "}
        <WholeDomain
          domain={impersonates}
          className="font-mono text-[0.86em]"
          trail="."
        />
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
 * The link, taken apart. `anatomy` is null until the Public Suffix List has
 * loaded; the plain URL shows meanwhile, never a naive split.
 *
 * No `title` on the link: Chrome on Android reads a title as the line's
 * whole text, so TalkBack spoke the bare URL and never the part names.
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
  size?: "result" | "form";
}) {
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const expanded = expandedFor === url;
  const [labelledUrl, setLabelledUrl] = useState<string | null>(null);
  const labelled = labelledUrl === url;
  const sizeClass = size === "form" ? "sx-link-form" : "sx-link-result";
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
            className={sizeClass}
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
            sizeClass,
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
 * for a whole word in the form preview, even with wider fonts.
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
 * One named part. Its caption never widens it, so the link stays one line
 * of text. Screen readers hear one string per part, since the drawn text is
 * split into boxes. It opens with a comma and a no-break space: TalkBack
 * ran the parts together ("…safe.Registered domain"), and an ordinary space
 * at the edge of the `sr-only` box is dropped.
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
      {/* The full link on hover. Each drawn part hides itself too: WebKit
          ignores aria-hidden on this `display: contents` wrapper. */}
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
 * A row's link as spoken. Of a long path, only its start, with a run of one
 * symbol said once, then how much is left: TalkBack spent 13 s on 40
 * characters that were mostly slashes. The host is always said exactly.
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
