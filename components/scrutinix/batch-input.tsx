"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BatchFrame } from "@/components/scrutinix/input-panels";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { warmLinkParser } from "@/hooks/use-link-anatomy";
import { countOf } from "@/lib/domain/copy";
import { mayBeOneTimeLink, normalizeUrlInput } from "@/lib/domain/url";

interface BatchInputProps {
  value: string;
  onReady: (field: HTMLTextAreaElement) => void;
  onChange: (v: string) => void;
  streaming: boolean;
  onSubmit: (urls: string[]) => void;
  onCancel: () => void;
  submitted: boolean;
}

/** Keep the original line and selection even when blank lines are skipped. */
function batchLines(value: string) {
  let start = 0;
  return value.split("\n").flatMap((line, index) => {
    const url = line.trim();
    const end = start + line.length;
    const entry = { url, number: index + 1, start, end };
    start = end + 1;
    return url ? [entry] : [];
  });
}

export function BatchInput({
  value,
  onReady,
  onChange,
  streaming,
  onSubmit,
  onCancel,
  submitted,
}: BatchInputProps) {
  const field = useRef<HTMLTextAreaElement | null>(null);
  const start = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const compact = submitted && !editing && !error;
  const lines = useMemo(() => batchLines(value), [value]);

  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);

  const sensitive = lines.slice(0, 10).find((line) => {
    const link = normalizeUrlInput(line.url);
    return link.ok && mayBeOneTimeLink(link.value.normalizedUrl);
  });

  const submit = () => {
    if (streaming) return;
    const flag = (message: string, line?: (typeof lines)[number]) => {
      setError(message);
      field.current?.focus();
      if (line) field.current?.setSelectionRange(line.start, line.end);
    };

    if (!lines.length) return flag("Paste at least one link to check.");
    const extra = lines[10];
    if (extra) {
      return flag(
        `That's ${lines.length} links. A batch checks up to 10. Remove the extra links starting on line ${extra.number}.`,
        extra,
      );
    }

    for (const line of lines) {
      const result = normalizeUrlInput(line.url);
      if (!result.ok) return flag(`Line ${line.number}: ${result.error}`, line);
    }
    setError(null);
    // Cmd/Ctrl+Enter can hide the editor. Keep focus in the form.
    if (field.current === document.activeElement) start.current?.focus();
    setEditing(false);
    onSubmit(lines.map((line) => line.url));
  };

  return (
    <BatchFrame
      count={lines.length}
      warning={
        sensitive
          ? `Line ${sensitive.number} may contain a one-time link.`
          : undefined
      }
      error={error}
      editAction={
        compact ? (
          <button
            type="button"
            aria-controls="sx-batch-input"
            aria-expanded={false}
            className="sx-edit-list sx-link inline-flex min-h-11 items-center text-left font-medium"
            onClick={() => setEditing(true)}
          >
            Edit {countOf(lines.length, "link")}
          </button>
        ) : null
      }
      actions={
        <>
          <Button
            ref={start}
            type="button"
            onClick={submit}
            onKeyDown={(e) => {
              if (e.key === "Escape" && streaming) onCancel();
            }}
            aria-disabled={streaming || undefined}
            aria-describedby="sx-scan-notice"
            variant={submitted ? "outline" : "primary"}
            className="h-12 px-6"
          >
            {compact && !streaming ? "Check again" : "Start batch"}
          </Button>
          {streaming ? (
            <Button
              type="button"
              onClick={() => {
                onCancel();
                start.current?.focus();
              }}
              variant="ghost"
              size="sm"
            >
              Cancel batch
            </Button>
          ) : null}
        </>
      }
    >
      <Textarea
        ref={(node) => {
          field.current = node;
          if (node) onReady(node);
        }}
        id="sx-batch-input"
        onFocus={warmLinkParser}
        hidden={compact}
        value={value}
        onChange={(e) => {
          setError(null);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && streaming) onCancel();
          if (
            e.key === "Enter" &&
            (e.metaKey || e.ctrlKey) &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            submit();
          }
        }}
        rows={4}
        spellCheck={false}
        autoCapitalize="none"
        placeholder={"https://example.com\nhttps://example.org/news"}
        aria-label="URLs to analyze, one per line"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        aria-invalid={Boolean(error)}
        aria-describedby={
          compact ? undefined : error ? "sx-batch-error" : "sx-batch-hint"
        }
        className="text-body resize-y font-mono leading-7"
      />
    </BatchFrame>
  );
}
