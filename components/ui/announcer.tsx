"use client";

import { useSyncExternalStore } from "react";

/*
 * One polite status region, in the page from the first paint (the root
 * layout renders it), for what isn't the scan's own progress or verdict:
 * notifications, a link arriving from outside, the expected-site answer.
 * A live region inserted with its message is announced unreliably
 * (VoiceOver said nothing when Sonner's mounted with the first toast), so
 * this one is always there and only its text changes.
 */

/** Long enough to be read, then cleared so a reading cursor never meets it. */
export const ANNOUNCEMENT_MS = 7_000;

let message = "";
/** The last text asked for, said or about to be. */
let latest = "";
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function show(text: string) {
  message = text;
  listeners.forEach((listener) => listener());
}

/**
 * Say `text` once, politely. The region is emptied first, so the same
 * words again (a second Share) are still a change and are spoken again.
 */
export function announce(text: string) {
  clearTimeout(timer);
  show("");
  latest = text;
  if (text) {
    timer = setTimeout(() => {
      show(text);
      timer = setTimeout(show, ANNOUNCEMENT_MS, "");
    }, 100);
  }
}

/**
 * Take back `text` (it no longer holds), said alone or inside a longer
 * message, unless something else replaced it.
 */
export function retract(text: string) {
  if (latest.includes(text)) announce("");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function Announcer() {
  const text = useSyncExternalStore(
    subscribe,
    () => message,
    () => "",
  );
  return (
    <p role="status" className="sr-only">
      {text}
    </p>
  );
}
