"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { announce } from "@/components/ui/announcer";

type NoticeOptions = {
  description?: ReactNode;
  action?: { label: ReactNode; onClick: () => void };
  duration?: number;
  closeButton?: boolean;
};
type NoticeId = string | number;
let notices = 0;
let fallbackNotice: {
  id: NoticeId;
  title: ReactNode;
  options?: NoticeOptions;
} | null = null;
function showFallback(title: ReactNode, options?: NoticeOptions): NoticeId {
  fallbackNotice = { id: ++notices, title, options };
  listeners.forEach((listener) => listener());
  return notices;
}
/** Take down that notice, never a newer one that replaced it. */
function dismissFallback(id: NoticeId) {
  if (fallbackNotice?.id !== id) return;
  fallbackNotice = null;
  listeners.forEach((listener) => listener());
}
const fallbackToast = Object.assign(showFallback, {
  success: showFallback,
  error: showFallback,
  dismiss: dismissFallback,
});
let loaded: ReturnType<typeof loadToaster> | undefined;
function loadToaster() {
  return import("@/components/ui/sonner").catch(() => ({
    default: FallbackToaster,
    toast: fallbackToast,
  }));
}
const load = () => (loaded ??= loadToaster());
// Publish the component when its chunk arrives. Suspending on the first
// notification delays both the toast and its announcement by up to 300 ms.
let toaster: ReactNode = null;
let mounted = false;
const listeners = new Set<() => void>();
let ready: Promise<void> | undefined;
let markReady: (() => void) | undefined;

/**
 * A notification is spoken by the page's own status region (`announce`):
 * its title and a plain-text description, once, as sentences ("Link copied
 * to clipboard. It shows…": run together, the title had no pause). Sonner's
 * region is muted (`components/ui/sonner.tsx`), since VoiceOver ignored it
 * and TalkBack read it twice.
 */
function spoken(show: (title: ReactNode, options?: NoticeOptions) => NoticeId) {
  return (title: ReactNode, options?: NoticeOptions) => {
    announce(
      [title, options?.description]
        .filter((part): part is string => typeof part === "string")
        .map((part) => part.replace(/(?<![.!?])$/, "."))
        .join(" "),
    );
    return show(title, options);
  };
}

// Wait for Sonner's subscription before publishing the first notification.
export async function getToast() {
  ready ??= new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const { default: Toaster, toast } = await load();
  if (!toaster) {
    toaster = <Toaster />;
    listeners.forEach((listener) => listener());
  }
  if (!mounted) await ready;
  return Object.assign(spoken(toast), {
    success: spoken(toast.success),
    error: spoken(toast.error),
    dismiss: (id: NoticeId) => void toast.dismiss(id),
  });
}

export function toasterReady() {
  mounted = true;
  markReady?.();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function LazyToaster() {
  const notificationRegion = useSyncExternalStore(
    subscribe,
    () => toaster,
    () => null,
  );
  useEffect(
    () => () => {
      mounted = false;
      ready = undefined;
    },
    [],
  );
  return notificationRegion;
}

// Keep critical copy/share fallbacks usable even when the optional chunk fails.
function FallbackToaster() {
  const notice = useSyncExternalStore(
    subscribe,
    () => fallbackNotice,
    () => null,
  );
  useEffect(toasterReady, []);
  if (!notice) return null;
  const { id, title, options } = notice;
  // Spoken by the status region, like every notification.
  return (
    <div
      data-notice=""
      className="text-meta fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-md border border-[var(--sx-control)] bg-[var(--sx-surface)] p-4 text-[var(--sx-text)] shadow-[0_6px_20px_-8px_rgb(0_0_0/0.25)]"
    >
      <p className="font-medium">{title}</p>
      <div className="mt-2">{options?.description}</div>
      <div className="mt-2 flex gap-3">
        {options?.action ? (
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => {
              // Acted on, the message no longer holds. Sonner closes its own.
              dismissFallback(id);
              options.action?.onClick();
            }}
          >
            {options.action.label}
          </button>
        ) : null}
        <button
          type="button"
          className="min-h-11 underline"
          onClick={() => dismissFallback(id)}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
