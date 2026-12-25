import Link from "next/link";
import type { ReactNode } from "react";

import { SectionLink } from "@/components/scrutinix/section-link";
import { AppFooter } from "@/components/scrutinix/app-footer";
import { ReadingIndex } from "@/components/scrutinix/reading-index";
import { AppHeader } from "@/components/scrutinix/app-header";

/** Around 70 characters in the reading face. Tables get the full column. */
export const PROSE_MEASURE = "max-w-[35rem]";
export const TERMS =
  "sx-terms grid max-w-[46rem] grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2 wrap-break-word sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-y-5";
export const DT = "font-semibold text-[var(--sx-text)]";
export const DD = "text-[var(--sx-text-muted)]";
export const PROSE = `${PROSE_MEASURE} text-pretty text-[var(--sx-text-muted)]`;

export interface ReadingSection {
  id: string;
  title: string;
  body: ReactNode;
}

/** Each entry and its destination come from the same section. The short
 * view uses a native disclosure and keeps every jump usable without JS. */
export function PublicPageShell({
  title,
  lead,
  sections,
}: {
  title: string;
  lead: string;
  sections: readonly ReadingSection[];
}) {
  return (
    <div className="sx-reading-page flex min-h-svh flex-col">
      <AppHeader />

      <main
        id="main-content"
        tabIndex={-1}
        className="sx-public sx-gutter mx-auto w-full max-w-[71rem] flex-1"
      >
        <header className="sx-reading-head">
          <h1 className="font-serif font-semibold text-balance">{title}</h1>
          <p>{lead}</p>
        </header>
        <div className="sx-reading-layout">
          <ReadingIndex
            entries={sections.map(({ id, title }) => ({ id, title }))}
          />
          <div className="sx-reading-body">
            {sections.map((section) => (
              <section key={section.id}>
                <h2
                  id={section.id}
                  tabIndex={-1}
                  className="sx-section-title text-balance"
                >
                  {section.title}
                </h2>
                {section.body}
              </section>
            ))}
            <div className="flex flex-wrap justify-between gap-4">
              <Link
                prefetch={false}
                href="/#scan-console"
                className="sx-link inline-flex min-h-11 items-center"
              >
                Check a link
              </Link>
              <SectionLink
                targetId="main-content"
                updateHash
                className="sx-link inline-flex min-h-11 items-center"
              >
                Back to top
              </SectionLink>
            </div>
          </div>
        </div>
      </main>

      <AppFooter />
    </div>
  );
}
