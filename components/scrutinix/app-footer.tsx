import Link from "next/link";

const LINK =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm transition-colors hover:underline underline-offset-4";

export function AppFooter() {
  return (
    <footer className="sx-footer">
      <div className="sx-gutter flex justify-center py-2 text-sm">
        <nav
          aria-label="Footer"
          className="flex flex-wrap items-center gap-x-5"
        >
          <Link prefetch={false} href="/about" className={LINK}>
            About
          </Link>
          <Link prefetch={false} href="/privacy" className={LINK}>
            Privacy
          </Link>
          <a
            href="https://github.com/amanthanvi/scrutinix"
            className={LINK}
            rel="noreferrer"
          >
            Source
          </a>
        </nav>
      </div>
    </footer>
  );
}
