"use client";

import { useId, useRef, useState, type ReactNode } from "react";

import type { Tab } from "@/components/scrutinix/analyzer-runtime";

const modes = ["single", "batch"] as const;

/**
 * A manual tablist. Reading past a tab with VoiceOver or the arrow keys
 * must never replace the current report. Tab enters on the selected mode
 * and leaves the group in one step, including after an arrow-key move.
 */
export function ScanModes({
  active,
  onChoose,
  single,
  batch,
}: {
  active: Tab;
  onChoose: (tab: Tab) => void;
  single: ReactNode;
  batch: ReactNode;
}) {
  const id = useId();
  const tabs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const [focused, setFocused] = useState<Tab | null>(null);

  return (
    <div className="sx-scan-modes flex flex-col gap-4">
      <div
        role="tablist"
        aria-label="Scan mode"
        className="sx-modes"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocused(null);
        }}
      >
        {modes.map((mode) => (
          <button
            key={mode}
            id={`${id}-tab-${mode}`}
            ref={(node) => {
              tabs.current[mode] = node;
            }}
            type="button"
            role="tab"
            tabIndex={(focused ?? active) === mode ? 0 : -1}
            aria-selected={active === mode}
            aria-controls={`${id}-panel-${mode}`}
            aria-describedby={mode === "batch" ? `${id}-hint` : undefined}
            className="sx-mode"
            onFocus={() => setFocused(mode)}
            onClick={() => onChoose(mode)}
            onKeyDown={(event) => {
              if (event.altKey || event.metaKey || event.ctrlKey) return;
              const key = event.key;
              if (key === "Enter" || key === " ") {
                event.preventDefault();
                onChoose(mode);
                return;
              }
              let target: Tab;
              if (key === "Home") target = "single";
              else if (key === "End") target = "batch";
              else if (key === "ArrowLeft" || key === "ArrowRight")
                target = mode === "single" ? "batch" : "single";
              else return;
              event.preventDefault();
              tabs.current[target]?.focus();
            }}
          >
            {mode === "single" ? "Single" : "Batch"}
          </button>
        ))}
      </div>
      <span id={`${id}-hint`} hidden>
        up to 10 links
      </span>
      {modes.map((mode) => (
        <div
          key={mode}
          id={`${id}-panel-${mode}`}
          aria-labelledby={`${id}-tab-${mode}`}
          role="tabpanel"
          hidden={mode !== active}
          tabIndex={0}
          className="min-w-0"
        >
          {mode === active && (mode === "single" ? single : batch)}
        </div>
      ))}
    </div>
  );
}
