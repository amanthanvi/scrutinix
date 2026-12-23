import Link from "next/link";
import { AppFooter } from "@/components/scrutinix/app-footer";
import { AppHeader } from "@/components/scrutinix/app-header";

export default function NotFound() {
  return (
    <div className="sx-page flex min-h-svh flex-col">
      <AppHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="sx-home sx-gutter mx-auto w-full max-w-[60rem] flex-1 text-center"
      >
        <h1 className="sx-hero-title font-serif text-[3.75rem] leading-tight font-semibold tracking-tight text-balance">
          This page could not be found.
        </h1>
        <Link
          prefetch={false}
          className="sx-link text-lead mt-4 inline-flex min-h-11 items-center font-medium"
          href="/"
        >
          Go to the scanner
        </Link>
      </main>
      <div className="sx-coast" aria-hidden="true" />
      <AppFooter />
    </div>
  );
}
