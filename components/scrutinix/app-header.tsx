"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { BrandMark } from "@/components/scrutinix/signal-cell";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

// These routes are dynamic. Next prefetches their tree and metadata but
// still needs the page on click. Skip those background requests.
const NAV = [
  { href: "/about", label: "About" },
  { href: "/privacy", label: "Privacy" },
] as const;

export function AppHeader() {
  const pathname = usePathname();
  const isHome = pathname === "/";

  const wordmark = (
    <span className="sx-wordmark">
      <BrandMark className="text-[var(--sx-accent)]" />
      Scrutinix
    </span>
  );

  return (
    <header className="sx-topbar">
      <div className="sx-gutter mx-auto flex min-h-16 w-full max-w-[77rem] flex-wrap items-center justify-between sm:min-h-[5.5rem]">
        {isHome ? (
          wordmark
        ) : (
          <Link
            prefetch={false}
            href="/"
            aria-label="Scrutinix home"
            className="-mx-[6px] flex min-h-11 items-center rounded-md px-[6px]"
          >
            {wordmark}
          </Link>
        )}

        <nav
          aria-label="Primary"
          className="flex flex-wrap items-center gap-0.5 sm:gap-3"
        >
          {NAV.map(({ href, label }) => (
            <Link
              key={href}
              prefetch={false}
              href={href}
              aria-current={pathname === href ? "page" : undefined}
              className={cn(
                "text-meta inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-2 font-medium transition-colors sm:px-3",
                pathname === href
                  ? "bg-[var(--sx-selection)] text-[var(--sx-accent)]"
                  : "text-[var(--sx-text)] hover:text-[var(--sx-accent)]",
              )}
            >
              {label}
            </Link>
          ))}
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
