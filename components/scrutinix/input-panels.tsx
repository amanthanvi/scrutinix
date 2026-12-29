"use client";

import {
  Chain,
  ClipboardPaste,
  Close,
  CornerDownLeft,
  Info,
} from "@/components/ui/icons";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { announce, retract } from "@/components/ui/announcer";
import { getToast } from "@/components/ui/lazy-toaster";

import { Button, ButtonTooltip } from "@/components/ui/button";
import { warmLinkParser } from "@/hooks/use-link-anatomy";
import { Input } from "@/components/ui/input";
import { linkFromMessage } from "@/lib/domain/share-launch";
import { mayBeOneTimeLink } from "@/lib/domain/url";
import { SCAN_NOTICE } from "@/lib/domain/copy";

/** Whether this browser lets a page read the clipboard on a click. */
function useCanReadClipboard(): boolean {
  return useSyncExternalStore(
    () => () => {},
    () => typeof navigator.clipboard?.readText === "function",
    () => false,
  );
}

// A reserved example domain. Fill the normal field, so people can use
// the real address breakdown without a request to the scan endpoint.
const EXAMPLE = "https://paypal.com.example.org/login";
const EXAMPLE_NOTICE =
  "Example link filled in. Review the address below or press Analyze to check it.";

/** `url` is normalized (see `mayBeOneTimeLink`). */
export function linkWarning(url: string) {
  return mayBeOneTimeLink(url) ? "This may be a one-time link." : undefined;
}

export function ScanNotice({
  hidden,
  warning,
  children,
  id = "sx-scan-notice",
  className = "sx-public-explanation",
}: {
  id?: string;
  className?: string;
  hidden?: boolean;
  warning?: string;
  children?: ReactNode;
}) {
  return (
    <p hidden={hidden} id={id} className={className}>
      {warning ? (
        <strong role="status" className="sx-private-warning">
          {warning} A scan could use it up.
        </strong>
      ) : null}
      {SCAN_NOTICE}
      {children}
    </p>
  );
}

function PublicLinksNote({
  filled,
  warning,
}: {
  filled: boolean;
  warning?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const noteId = useId();
  return (
    <>
      <button
        type="button"
        className="sx-public-note relative"
        aria-label="Public links only"
        aria-expanded={expanded}
        aria-controls={noteId}
        onClick={() => setExpanded(!expanded)}
      >
        {filled ? (
          <>
            <Info />
            <ButtonTooltip text="Public links only" />
          </>
        ) : (
          "Public links only"
        )}
      </button>
      <ScanNotice hidden={!filled && !expanded} warning={warning}>
        <span id={noteId} hidden={!expanded}>
          {expanded
            ? " Keep password resets, sign-in links and private documents out of scans."
            : null}
        </span>
      </ScanNotice>
    </>
  );
}

/** The real editor and its loading stand-in share the same geometry. */
export function BatchFrame({
  children,
  actions,
  editAction,
  error,
  count = 0,
  warning,
  loading,
}: {
  children: ReactNode;
  actions: ReactNode;
  editAction?: ReactNode;
  error?: string | null;
  count?: number;
  warning?: string;
  loading?: boolean;
}) {
  return (
    <div className="sx-batch" aria-busy={loading}>
      <div aria-hidden={loading} inert={loading}>
        <div
          className={editAction ? "sx-composer sx-compact-list" : "sx-composer"}
        >
          {children}
          <div className="sx-batch-bar">
            {editAction ??
              (error ? (
                <p
                  id="sx-batch-error"
                  role="alert"
                  className="text-meta text-[var(--sx-danger-fg)]"
                >
                  {error}
                </p>
              ) : (
                <p
                  id="sx-batch-hint"
                  aria-hidden="true"
                  className="text-meta text-[var(--sx-text-muted)]"
                >
                  {count > 0 ? (
                    <span
                      className={
                        count > 10
                          ? "font-semibold text-[var(--sx-danger-fg)]"
                          : "tabular-nums"
                      }
                    >
                      {count} / 10
                    </span>
                  ) : (
                    "One link per line, up to 10."
                  )}
                </p>
              ))}
            <div className="flex flex-wrap items-center gap-2">{actions}</div>
          </div>
        </div>
        <div className="sx-field-help">
          {editAction ? (
            <ScanNotice warning={warning} />
          ) : (
            <PublicLinksNote filled={count > 0} warning={warning} />
          )}
        </div>
      </div>
    </div>
  );
}

interface SingleInputProps {
  url: string;
  onUrlChange: (v: string) => void;
  onPasteList: (list: string) => void;
  error?: string | null;
  /** What to know about the link in the field before scanning it. */
  warning?: string;
  streaming: boolean;
  offerExample: boolean;
  /** A result for this input is on screen: Analyze steps back to outline. */
  showingResult?: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export function SingleInput({
  url,
  onUrlChange,
  onPasteList,
  error,
  warning,
  streaming,
  showingResult = false,
  offerExample,
  onSubmit,
  onCancel,
}: SingleInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const analyzeRef = useRef<HTMLButtonElement>(null);
  const canPaste = useCanReadClipboard();
  const showHelp = !showingResult && !streaming;
  const pasteRequest = useRef(0);
  const edit = (value: string) => {
    pasteRequest.current++;
    onUrlChange(value);
  };

  // A text input would silently join the lines into one different URL.
  // Catch them before either paste path can put them in the field.
  const paste = (text: string) => {
    const field = inputRef.current;
    if (
      !url ||
      (field?.selectionStart === 0 && field.selectionEnd === url.length)
    ) {
      const link = linkFromMessage(text);
      if (link) {
        edit(link);
        analyzeRef.current?.focus();
        announce("One link found in your message. Review it before scanning.");
        return true;
      }
    }
    const list = text.trim();
    if (!/[\r\n]/.test(list)) return false;
    pasteRequest.current++;
    onPasteList(list.replace(/\r\n?/g, "\n"));
    return true;
  };

  // A paste on an untouched page is an explicit action. Never read the
  // clipboard in the background, intercept another editor or erase a draft.
  const pasteOnPage = useEffectEvent((event: ClipboardEvent) => {
    if (
      !offerExample ||
      streaming ||
      event.defaultPrevented ||
      event.target !== document.body
    )
      return;
    const text = event.clipboardData?.getData("text/plain").trim();
    if (!text) return;
    event.preventDefault();
    if (!paste(text)) {
      inputRef.current?.focus();
      edit(text);
    }
  });
  useEffect(() => {
    const handler = (event: ClipboardEvent) => pasteOnPage(event);
    document.addEventListener("paste", handler);
    return () => document.removeEventListener("paste", handler);
  }, []);

  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  useEffect(() => {
    // Return to the start of the address when the editor compacts. Do
    // not change the person's selection, or interrupt a newer edit.
    if (showingResult && inputRef.current) inputRef.current.scrollLeft = 0;
  }, [showingResult, url]);

  useEffect(() => {
    if (url === EXAMPLE && !streaming) return () => retract(EXAMPLE_NOTICE);
  }, [url, streaming]);

  const fillExample = () => {
    warmLinkParser();
    edit(EXAMPLE);
    analyzeRef.current?.focus();
    announce(EXAMPLE_NOTICE);
  };

  const pasteFromClipboard = async () => {
    // A permission prompt may resolve after a new edit, even a clear.
    const request = ++pasteRequest.current;
    let text: string;
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {
      if (request !== pasteRequest.current || !inputRef.current) return;
      inputRef.current.focus();
      (await getToast()).error(
        "Clipboard access was blocked. Paste into the field instead.",
      );
      return;
    }
    if (
      request !== pasteRequest.current ||
      !inputRef.current ||
      inputRef.current.value
    )
      return;
    if (paste(text)) return;
    inputRef.current.focus();
    if (text) edit(text);
    else (await getToast()).error("The clipboard is empty. Copy a link first.");
  };

  return (
    <div className="sx-single">
      {/* Named by aria-label alone: a hidden <label> was a reading stop
          of its own, then the field said the same words. */}
      <div className="sx-input-row">
        <div className="sx-field">
          <Chain className="sx-chain" />
          <Input
            ref={inputRef}
            id="sx-url-input"
            type="text"
            inputMode="url"
            enterKeyHint="go"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={url}
            onChange={(e) => edit(e.target.value)}
            onPaste={(event) => {
              if (paste(event.clipboardData.getData("text/plain")))
                event.preventDefault();
            }}
            // Load the link parser before the scan, so the anatomy (and any
            // look-alike sentence) is in place before the strip appears.
            onFocus={warmLinkParser}
            onKeyDown={(e) => {
              if (e.key === "Escape" && streaming) {
                onCancel();
                return;
              }
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !streaming)
                onSubmit();
            }}
            placeholder="Paste a link or message"
            aria-label="URL to analyze"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "sx-url-error" : undefined}
            className="min-w-0 flex-1 border-0 bg-transparent px-2"
          />
          {url ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Clear link"
              className="sx-clear"
              onClick={() => {
                edit("");
                inputRef.current?.focus();
              }}
            >
              <Close />
            </Button>
          ) : canPaste ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Paste"
              showTooltip
              onClick={() => void pasteFromClipboard()}
              className="sx-paste"
            >
              <ClipboardPaste aria-hidden="true" />
            </Button>
          ) : null}
        </div>

        {/* Never disabled at rest: an empty submit explains itself inline.
            While a scan runs it is aria-disabled, not disabled, so keyboard
            focus stays here instead of falling to <body>. */}
        <Button
          ref={analyzeRef}
          id="sx-analyze"
          type="button"
          aria-label="Analyze URL"
          aria-describedby={showHelp ? "sx-scan-notice" : undefined}
          onClick={() => {
            if (!streaming) onSubmit();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && streaming) onCancel();
          }}
          aria-disabled={streaming || undefined}
          variant={showingResult && !streaming ? "outline" : "primary"}
          className="min-h-[3.25rem] px-6 sm:min-w-36"
        >
          {/* The label is semibold on blue and medium on outline. It holds
              the semibold width in both and starts at the same place, so
              neither the label, the button, nor the field beside it moves
              when a verdict lands. */}
          <span className="sx-slot text-left">
            <span>Analyze</span>
            <span
              aria-hidden="true"
              data-stand-in="Analyze"
              className="sx-stand-in font-semibold"
            />
          </span>
          <CornerDownLeft aria-hidden="true" className="opacity-70" />
        </Button>
      </div>

      {error ? (
        <p
          id="sx-url-error"
          role="alert"
          className="text-meta mt-2 text-[var(--sx-danger-fg)]"
        >
          {error}
        </p>
      ) : null}

      {showHelp ? (
        <div className="sx-field-help">
          {offerExample ? (
            <button type="button" onClick={fillExample} className="sx-link">
              Try an example
            </button>
          ) : null}
          <PublicLinksNote filled={Boolean(url.trim())} warning={warning} />
        </div>
      ) : null}
    </div>
  );
}
