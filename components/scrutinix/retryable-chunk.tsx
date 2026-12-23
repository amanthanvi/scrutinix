"use client";

import { useEffect, useState, type ComponentType } from "react";

import { Button } from "@/components/ui/button";

/**
 * These panels only open on the client. Reveal the control as soon as its
 * module arrives, without Suspense holding the placeholder for ~300 ms.
 * A failed import stays in the panel, so the scanner remains usable.
 */
export function retryableChunk<P extends object>(
  load: () => Promise<ComponentType<P>>,
  failure: string,
  Loading: ComponentType,
) {
  type Outcome = ComponentType<P> | "failed";
  let loaded: Outcome | null = null;
  let pending: Promise<Outcome> | null = null;
  const attempt = () =>
    (pending ??= load().then(
      (component) => (loaded = component),
      () => (loaded = "failed" as const),
    ));

  return function Panel(props: P) {
    const [Loaded, setLoaded] = useState(() => loaded);
    const [retrying, setRetrying] = useState(false);
    useEffect(() => {
      if (Loaded) return;
      void attempt().then((component) => setLoaded(() => component));
    }, [Loaded]);
    if (!Loaded) return <Loading />;
    if (Loaded !== "failed") return <Loaded {...props} />;

    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-meta text-[var(--sx-danger-fg)]">
          {failure}
        </p>
        <Button
          type="button"
          variant="outline"
          aria-busy={retrying || undefined}
          onClick={() => {
            if (retrying) return;
            setRetrying(true);
            pending = null;
            loaded = null;
            void attempt().then((component) => {
              setLoaded(() => component);
              setRetrying(false);
            });
          }}
        >
          Try again
        </Button>
      </div>
    );
  };
}
