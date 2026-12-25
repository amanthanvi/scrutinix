"use client";

import { useEffect, type CSSProperties } from "react";
import { toasterReady } from "@/components/ui/lazy-toaster";
import { Toaster } from "sonner";
export { toast } from "sonner";
import { useTheme } from "next-themes";

/**
 * Sonner's region announces each toast as it is added; the page's own
 * status region already says it (`getToast`), so this one is muted rather
 * than spoken twice. React leaves the attribute alone afterwards: Sonner
 * renders the same value every time.
 */
function muteLiveRegion(region: HTMLElement | null) {
  region?.removeAttribute("aria-live");
}

/**
 * Sonner adds its own unlayered stylesheet when it loads, so it beats plain
 * utilities. Its variables carry the site's surface into every part it
 * draws. Without `richColors` a finished download is never painted in the
 * green of a Safe verdict.
 */
const surface = {
  "--normal-bg": "var(--sx-surface)",
  "--normal-text": "var(--sx-text)",
  "--normal-border": "var(--sx-control)",
  "--border-radius": "var(--radius)",
  // The close button under the pointer, by day (gray) and by night (hover).
  "--gray2": "var(--sx-subtle)",
  "--gray5": "var(--sx-control-hover)",
  "--normal-bg-hover": "var(--sx-subtle)",
  "--normal-border-hover": "var(--sx-control-hover)",
} as CSSProperties;

/** Sonner's own rings are translucent black, invisible on the night sky. */
const FOCUS =
  "focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-solid! focus-visible:outline-[var(--sx-focus-ring)]!";

export default function AppToaster() {
  const { resolvedTheme } = useTheme();
  useEffect(toasterReady, []);

  return (
    <Toaster
      ref={muteLiveRegion}
      theme={resolvedTheme === "light" ? "light" : "dark"}
      position="bottom-center"
      closeButton
      style={surface}
      toastOptions={{
        // Sonner has no variable for these, so they are marked important.
        classNames: {
          toast: FOCUS,
          error: "[&_[data-icon]]:text-[var(--sx-danger-fg)]",
          title: "text-meta",
          description: "text-[var(--sx-text-muted)]!",
          actionButton: `h-auto! min-h-11 rounded-md! px-3! text-meta! font-semibold! bg-[var(--sx-button)]! text-[var(--sx-button-fg)]! hover:bg-[var(--sx-button-hover)]! ${FOCUS}`,
          closeButton: FOCUS,
        },
      }}
    />
  );
}
