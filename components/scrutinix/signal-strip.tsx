"use client";

import { useRef, useState, type KeyboardEvent } from "react";

import {
  SignalCell,
  cellNames,
  checkReadings,
} from "@/components/scrutinix/signal-cell";
import { getSignalFinding } from "@/components/shared/signal-utils";
import {
  signalLabels,
  signalNames,
  type SignalName,
  type SignalResults,
} from "@/lib/domain/types";
import type { Severity } from "@/lib/domain/signal-severity";
import type { SignalSignature } from "@/lib/domain/schemas";
import { severityWords } from "@/lib/domain/signal-signature";

/**
 * A cell's number, 1-8 in `signalNames` order: the Summary cites it. Kept
 * here, not with the server-safe atoms, so the header's mark never pulls
 * the signal schemas into its chunk.
 */
export function cellNumber(name: SignalName): number {
  return signalNames.indexOf(name) + 1;
}

/** The cell has one accessible name. Its two printed lines are visual. */
function CheckLabel({
  name,
  severity,
  streaming,
}: {
  name: SignalName;
  severity: Severity;
  streaming?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-reserve={checkReadings.suspicious}
      title={`${signalLabels[name]}: ${severityWords[severity]}`}
      className="sx-check-label"
    >
      <span className="sx-tag" aria-hidden="true" data-n={cellNumber(name)} />
      <span className="sx-cell-name">{cellNames[name]}</span>{" "}
      <SignalCell
        severity={severity}
        live={streaming}
        settled={streaming === undefined}
        className="sx-cell-bar"
      />
      <span className="sx-check-state">{checkReadings[severity]}</span>
    </span>
  );
}

interface SignalStripProps {
  signals: SignalResults;
  signature: SignalSignature;
  streaming: boolean;
  /**
   * What a cell leads to: the Summary question that cites the check, or
   * the check's evidence row (Full). An Error result's rows hold no
   * evidence ("This check could not be completed."), so a cell only moves
   * to its row: `"status-row"`.
   */
  leadsTo?: "question" | "row" | "status-row";
  onActivate: (name: SignalName) => void;
}

/** Streaming progress and the evidence's index, as one roving tab stop. */
export function SignalStrip({
  signals,
  signature,
  streaming,
  leadsTo = "row",
  onActivate,
}: SignalStripProps) {
  const [focusIndex, setFocusIndex] = useState(0);
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    // Left and Right step through the cells in order, as in any toolbar,
    // wrapping at the ends. Up and Down follow the layout: on phones the
    // cells run down two columns, so they step in order too; wider, they
    // move a row and stop at the edge.
    const count = signalNames.length;
    const previous = (index + count - 1) % count;
    const next = (index + 1) % count;
    const wide = window.matchMedia?.("(min-width: 40rem)").matches;
    const targets: Record<string, number> = {
      Home: 0,
      End: count - 1,
      ArrowLeft: previous,
      ArrowRight: next,
      ArrowUp: wide ? index - 4 : previous,
      ArrowDown: wide ? index + 4 : next,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    cellRefs.current[target]?.focus();
  };

  // One hint per mode, each with its own id, kept out of the toolbar (it
  // holds only the eight cells): Safari kept the first hint's words when
  // one element's text changed, and counted the hint as a ninth item.
  const hintId = `sx-strip-hint-${leadsTo}`;
  return (
    <>
      <span id={hintId} hidden>
        {STRIP_HINTS[leadsTo]}
      </span>
      <div
        role="toolbar"
        aria-label="Checks"
        aria-describedby={hintId}
        className="sx-strip"
      >
        {signalNames.map((name, index) => {
          const severity = signature[index] ?? "pending";
          const finding = getSignalFinding(name, signals[name]);
          const detailId = `sx-check-${name}-${severity}`;
          return (
            <button
              key={name}
              ref={(node) => {
                cellRefs.current[index] = node;
              }}
              type="button"
              data-signal={name}
              tabIndex={index === focusIndex ? 0 : -1}
              // Voice control needs both visible lines in the name.
              // Keep the full finding available as the description.
              aria-label={`${cellNames[name]}: ${checkReadings[severity]}`}
              aria-describedby={detailId}
              onClick={() => {
                setFocusIndex(index);
                onActivate(name);
              }}
              onFocus={() => setFocusIndex(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className="sx-strip-cell"
            >
              <CheckLabel
                name={name}
                severity={severity}
                streaming={streaming}
              />
              <span id={detailId} hidden>
                {finding}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

const STRIP_HINTS = {
  question: "Each check moves to the question it answers below.",
  row: "Each check opens its evidence below.",
  "status-row": "Each check moves to its row below.",
} as const;

/** A settled strip drawn from a stored signature (shared snapshots). */
export function SignatureStrip({ signature }: { signature: SignalSignature }) {
  return (
    <ul role="list" aria-label="Checks" className="sx-strip">
      {signalNames.map((name, index) => {
        const severity = signature[index] ?? "pending";
        return (
          // Real text, not aria-label on the item: browse modes read it.
          <li key={name} className="sx-strip-item">
            <CheckLabel name={name} severity={severity} />
            <span className="sr-only">
              {`${signalLabels[name]}: ${severityWords[severity]}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
