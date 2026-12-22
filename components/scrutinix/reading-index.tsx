"use client";

import { SectionLink } from "@/components/scrutinix/section-link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type Entry = { id: string; title: string };

/** Ordinary anchors work before hydration. The index then tracks the
 * section being read, including when an expandable scoring table changes
 * the page height. On a wide screen it stays beside the text. On a narrow
 * one its disclosure keeps to the top of the screen, names that section
 * and opens over the text, so opening it never moves the reader. */
export function ReadingIndex({ entries }: { entries: Entry[] }) {
  const [current, setCurrent] = useState(entries[0]?.id);
  // Keep the plain list without JS. Apply sticky positioning before taking
  // the first measurement. On a deep link the page may already be scrolled
  // and there may be no further scroll or resize to correct a stale reading.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [stuck, setStuck] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);

  const close = () => {
    if (disclosure.current) disclosure.current.open = false;
  };

  useEffect(() => {
    if (!mounted) return;
    const headings = entries.flatMap(({ id }) => {
      const heading = document.getElementById(id);
      return heading ? [heading] : [];
    });
    // A client-side jump from a report can leave focus on the document
    // body. Treat it like choosing that place from this page's links.
    // pushState changes location.hash without necessarily updating :target.
    const destination = () => {
      const place = document.getElementById(window.location.hash.slice(1));
      return place?.closest(".sx-reading-body") ? place : undefined;
    };
    const arrival = requestAnimationFrame(() => {
      const linked = destination();
      if (linked && document.activeElement === document.body) {
        linked.focus({ preventScroll: true });
        linked.scrollIntoView({ block: "start" });
      }
    });
    let frame = 0;
    const readPosition = () => {
      frame = 0;
      // A jump stops short of the top, below the narrow index. Count that
      // heading as reached however short the screen or large the text.
      const landing = headings[0]
        ? parseFloat(getComputedStyle(headings[0]).scrollMarginTop)
        : 0;
      const edge = Math.max(
        Math.min(160, window.innerHeight * 0.25),
        landing + 1,
      );
      const last = headings.at(-1);
      const atEnd =
        window.scrollY + window.innerHeight >=
        document.documentElement.scrollHeight - 1;
      const place = destination();
      const target = headings.find((heading) => heading === place);
      const linked = target?.getBoundingClientRect().top;
      // Near the foot the browser cannot always align an anchor to the top.
      if (
        target &&
        linked !== undefined &&
        linked >= 0 &&
        linked < window.innerHeight &&
        atEnd
      ) {
        setCurrent(target.id);
      } else {
        const visible = headings.findLast(
          (heading) => heading.getBoundingClientRect().top <= edge,
        );
        setCurrent((atEnd ? last : (visible ?? headings[0]))?.id);
      }
      setStuck(
        Math.abs(nav.current?.getBoundingClientRect().top ?? Infinity) < 1,
      );
    };
    const update = () => {
      if (!frame) frame = requestAnimationFrame(readPosition);
    };
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    window.addEventListener("hashchange", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("hashchange", update);
      cancelAnimationFrame(arrival);
      cancelAnimationFrame(frame);
    };
  }, [entries, mounted]);

  // The open list covers the text, so it goes once the reader leaves it.
  useEffect(() => {
    const leave = ({ target, type }: Event) => {
      if (!(target instanceof Node) || nav.current?.contains(target)) return;
      // Safari focuses the page around a pressed link, not the link. Closing
      // then would take the link away before the click.
      if (type === "focusin" && target.contains(nav.current)) return;
      close();
    };
    const escape = ({ key }: KeyboardEvent) => {
      if (key !== "Escape" || !disclosure.current?.open) return;
      close();
      disclosure.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", leave);
    document.addEventListener("focusin", leave);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", leave);
      document.removeEventListener("focusin", leave);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  const links = (
    <ul role="list">
      {entries.map(({ id, title }) => (
        <li key={id}>
          <SectionLink
            targetId={id}
            className=""
            updateHash
            current={current === id}
            onJump={() => {
              setCurrent(id);
              close();
            }}
          >
            {title}
          </SectionLink>
        </li>
      ))}
    </ul>
  );

  return (
    <nav
      ref={nav}
      aria-label="On this page"
      className="sx-contents"
      data-stuck={mounted ? stuck : undefined}
    >
      <div className="hidden lg:block">
        <p className="font-semibold">On this page</p>
        {links}
      </div>
      <details ref={disclosure} className="lg:hidden">
        <summary>
          <span>On this page</span>{" "}
          {stuck ? (
            <span className="sx-contents-here">
              {entries.find(({ id }) => id === current)?.title}
            </span>
          ) : null}
        </summary>
        {links}
      </details>
    </nav>
  );
}
