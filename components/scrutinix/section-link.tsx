"use client";

/**
 * Keep native anchors for the first paint. Once hydrated, use the App
 * Router's history integration for linkable sections. A native fragment
 * entry can otherwise leave the next page mounted on Back. A report
 * section exists in this visit only, so it never changes the address.
 */
export function SectionLink({
  targetId,
  children,
  className = "sx-link",
  updateHash = false,
  current,
  onJump,
}: {
  targetId: string;
  children: string;
  className?: string;
  updateHash?: boolean;
  current?: boolean;
  onJump?: () => void;
}) {
  const hash = `#${targetId}`;
  return (
    <a
      href={hash}
      className={className}
      aria-current={current ? "location" : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        const section = document.getElementById(targetId);
        if (!section) return;
        event.preventDefault();
        if (updateHash && window.location.hash !== hash)
          window.history.pushState(null, "", hash);
        section.focus({ preventScroll: true });
        section.scrollIntoView({ block: "start" });
        onJump?.();
      }}
    >
      {children}
    </a>
  );
}
