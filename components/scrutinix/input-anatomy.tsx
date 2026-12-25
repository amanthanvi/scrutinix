"use client";

import { useEffect, useId, useRef } from "react";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { LinkAnatomyView } from "@/components/scrutinix/link-anatomy";
import { announce, retract } from "@/components/ui/announcer";
import { Button } from "@/components/ui/button";
import { Close } from "@/components/ui/icons";
import { Input, isComposing } from "@/components/ui/input";
import { getLoadedLinkParser, useLinkAnatomy } from "@/hooks/use-link-anatomy";
import type { LinkAnatomy } from "@/lib/domain/link-anatomy";
import { cn } from "@/lib/utils";

/**
 * The link in the field, taken apart before any scan: which site it
 * belongs to, with each part named, and a look-alike stated plainly. It
 * appears as soon as the field holds a valid web link and steps aside once
 * that link's result (or scan) is on screen, where the result's own
 * anatomy says the same thing.
 */
export function InputAnatomy({
  url,
  initial,
}: {
  url: string;
  initial?: LinkAnatomy | null;
}) {
  const parsed = useLinkAnatomy(url);
  const anatomy = initial ?? parsed.anatomy;
  const preview = useRef<HTMLElement>(null);
  // CSS draws the light behind the preview. Only the position of the
  // highlighted text depends on the address, fonts and wrapping.
  useEffect(() => {
    const section = preview.current;
    const owner = section?.querySelector(".sx-anat-owner .sx-anat-text > span");
    const home = section?.closest(".sx-home");
    const coast = home?.nextElementSibling;
    if (
      !section ||
      !owner ||
      !home ||
      !(coast instanceof HTMLElement) ||
      !coast.matches(".sx-coast") ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const update = () => {
      const bounds = owner.getBoundingClientRect();
      const shore = coast.getBoundingClientRect();
      const reach = shore.top - bounds.bottom;
      coast.toggleAttribute(
        "data-lit",
        reach > 0 && bounds.width > 0 && shore.height > 0,
      );
      coast.style.setProperty("--reach", `${reach}px`);
      coast.style.setProperty("--start", `${bounds.left - shore.left}px`);
      coast.style.setProperty("--end", `${bounds.right - shore.left}px`);
    };
    const observer = new ResizeObserver(update);
    for (const target of [home, section, owner, coast])
      observer.observe(target);
    return () => {
      observer.disconnect();
      coast.removeAttribute("data-lit");
    };
  }, [anatomy]);

  // An example or incoming link parks focus on Analyze. When the address
  // is ready, expose the owner too, as long as the action stays in view.
  // Never move the page under a person typing in the field.
  useEffect(() => {
    const button = document.getElementById("sx-analyze");
    const section = preview.current;
    if (!button || !section || document.activeElement !== button) return;
    const room = button.getBoundingClientRect().top + window.innerHeight;
    // A long address can be taller than the entire screen. In that case
    // bring just the ownership sentence into view with the action.
    const target =
      section.getBoundingClientRect().bottom + 16 <= room
        ? section
        : section.querySelector(".sx-owner");
    if (!target) return;
    const bottom = target.getBoundingClientRect().bottom;
    if (bottom > window.innerHeight && bottom <= room) {
      target.scrollIntoView?.({ block: "nearest" });
    }
  }, [anatomy]);

  if (!anatomy && parsed.status === "failed") {
    return (
      <p className="text-body text-[var(--sx-text-muted)]">
        We couldn&apos;t show the parts of this link. Select the link field to
        try again.
      </p>
    );
  }
  if (!anatomy) return null;

  return (
    <section
      ref={preview}
      aria-label="The link, taken apart"
      className="flex flex-col gap-4"
    >
      <LinkAnatomyView
        id="sx-input-anatomy"
        url={url}
        anatomy={anatomy}
        size="form"
      />
      {parsed.status === "ready" ? <ExpectedSite anatomy={anatomy} /> : null}
    </section>
  );
}

/**
 * How long typing pauses before the expected-site answer is spoken. At
 * 700 ms a screen-reader typist (about a key a second) heard an answer for
 * every partial name; Enter or leaving the field says it at once.
 */
export const ANSWER_PAUSE_MS = 2_000;

/** Say `text` unless it is what this field said last. */
function sayOnce(said: { current: string }, text: string) {
  if (text && text !== said.current) announce(text);
  said.current = text;
}

/**
 * "Expecting a particular site?": one optional field, answered instantly
 * in the browser ("Matches paypal.com." / "This link belongs to
 * secure-login.xyz, not paypal.com.").
 */
function ExpectedSite({ anatomy }: { anatomy: LinkAnatomy }) {
  const { comparison: draft, setComparison } = useAnalyzerRuntime().form;
  const { open, value: expected } = draft;
  const fieldId = useId();
  const answerId = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Restoring an open comparison on Back or on a tab change shouldn't
  // take focus from the person who is navigating.
  const focusOnToggle = useRef(false);
  const setOpen = (open: boolean) => {
    focusOnToggle.current = true;
    setComparison({ ...draft, open });
  };
  useEffect(() => {
    if (!focusOnToggle.current) return;
    focusOnToggle.current = false;
    if (open) fieldRef.current?.focus();
    else trigger.current?.focus();
  }, [open]);
  const parser = getLoadedLinkParser();
  const comparison =
    open && parser
      ? parser.compareExpectedSite(parser.parse, anatomy, expected)
      : null;
  // The answer shows as you type; it is spoken once typing pauses, on
  // Enter, or on leaving the field, not for every partial name
  // ("paypal.c", "paypal.co", …), and not twice in a row.
  const answer = comparison?.sentence ?? "";
  const said = useRef(answer);
  const close = () => {
    if (said.current) retract(said.current);
    said.current = "";
    setOpen(false);
  };
  useEffect(() => {
    const timer = window.setTimeout(
      () => sayOnce(said, answer),
      ANSWER_PAUSE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [answer]);

  if (!open) {
    return (
      <button
        ref={trigger}
        type="button"
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className="text-meta sx-link -my-2.5 inline-flex min-h-11 items-center self-start"
      >
        Expecting a particular site?
      </button>
    );
  }

  return (
    <div className="sx-comparison flex flex-col gap-2">
      <label
        htmlFor={fieldId}
        className="text-body font-medium text-[var(--sx-text)]"
      >
        Which site were you expecting?
      </label>
      <div className="flex items-center gap-2">
        <Input
          id={fieldId}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          ref={fieldRef}
          value={expected}
          onChange={(event) =>
            setComparison({ open, value: event.target.value })
          }
          onKeyDown={(event) => {
            if (isComposing(event)) return;
            if (event.key === "Enter") sayOnce(said, answer);
            if (event.key === "Escape") close();
          }}
          onBlur={() => sayOnce(said, answer)}
          placeholder="paypal.com"
          aria-describedby={answerId}
          className="h-12 max-w-sm min-w-0"
        />
        <Button
          type="button"
          size="icon"
          onClick={close}
          aria-label="Close site comparison"
        >
          <Close />
        </Button>
      </div>
      <p
        id={answerId}
        className={cn(
          // A long typed domain or name breaks rather than widen a phone.
          "text-body min-h-6 wrap-anywhere",
          comparison?.outcome === "mismatch"
            ? "font-medium text-[var(--sx-text)]"
            : "text-[var(--sx-text-muted)]",
        )}
      >
        {answer}
      </p>
    </div>
  );
}
