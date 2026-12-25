"use client";

import { useEffect, useState } from "react";

import { useAnalyzerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { announce, retract } from "@/components/ui/announcer";

/**
 * Past the page's own load: a polite message queued while a screen reader
 * is still announcing the new page can be dropped.
 */
const ANNOUNCE_AFTER_MS = 500;

/**
 * Shown at `/?nolink=1` until the visitor moves on. Announced once and also
 * left in reading order, since a screen reader's own reading of the new page
 * can talk over the announcement.
 */
export function NoLinkNote({ note }: { note: string }) {
  const { singleUrl, batchInput, formError, active, live } =
    useAnalyzerRuntime().form;
  const [settled, setSettled] = useState(false);
  // Once the person moves on, the note has said its piece for good.
  if (!settled && (singleUrl || batchInput || formError || active || live)) {
    setSettled(true);
  }

  useEffect(() => {
    if (settled) {
      retract(note);
      return;
    }
    const timer = window.setTimeout(() => announce(note), ANNOUNCE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [note, settled]);

  if (settled) return null;
  return (
    <p className="sx-no-link text-meta mt-3 text-[var(--sx-text-muted)]">
      {note}
    </p>
  );
}
