import type { Metadata } from "next";
import { parse } from "tldts";

import { ScannerRuntime } from "@/components/scrutinix/analyzer-runtime";
import { AppFooter } from "@/components/scrutinix/app-footer";
import { AppHeader } from "@/components/scrutinix/app-header";
import { ScrutinixErrorBoundary } from "@/components/scrutinix/error-boundary";
import { HistorySection } from "@/components/scrutinix/history-section";
import { NoLinkNote } from "@/components/scrutinix/no-link-note";
import { ResultsSection } from "@/components/scrutinix/results-section";
import { ScanForm } from "@/components/scrutinix/scan-form";
import { SharedScanner } from "@/components/scrutinix/shared-scanner";
import { splitLinkAnatomy } from "@/lib/domain/link-anatomy";
import {
  NO_LINK_NOTE,
  NO_LINK_PARAM,
  PREFILL_PARAM,
  resolvePrefill,
} from "@/lib/domain/share-launch";
import {
  getSharedMetadata,
  resolveSharedView,
} from "@/lib/server/share-metadata";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function paramOf(
  params: Awaited<SearchParams>,
  name: "shared" | "sig" | typeof PREFILL_PARAM | typeof NO_LINK_PARAM,
): string | null {
  const value = params[name];
  return typeof value === "string" && value ? value : null;
}

/**
 * A shared result link Scrutinix signed previews as that result: its
 * title, instruction, and a per-result image (verdict, registered domain,
 * eight cells) for `SHARE_MAX_AGE` after the check. Anything unsigned or
 * older keeps the site defaults.
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<Metadata> {
  const params = await searchParams;
  return (
    getSharedMetadata(
      paramOf(params, "shared"),
      paramOf(params, "sig"),
      Date.now(),
    ) ?? {}
  );
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  // Verified here, so the browser only ever receives a snapshot Scrutinix
  // signed. The Public Suffix List is already on the server too: the shared
  // link's anatomy goes down with it so a look-alike hedges from the first
  // paint.
  const shared = resolveSharedView(
    paramOf(params, "shared"),
    paramOf(params, "sig"),
    // A server component renders once per request and never re-renders on
    // the client: this is the request's clock, which the share's age is
    // judged against.
    // eslint-disable-next-line react-hooks/purity -- request time, see above
    Date.now(),
  );

  // `?url=` (a bookmarklet, the iOS Shortcut, another site, or the share
  // target's redirect) fills in the Single field and waits for a tap on
  // Analyze; nothing scans on its own. A shared result outranks it.
  const prefill = shared
    ? null
    : resolvePrefill(paramOf(params, PREFILL_PARAM));
  // Show the owner with the link, before hydration and the browser's
  // Public Suffix List download. This does not start a scan.
  const prefillAnatomy = prefill
    ? splitLinkAnatomy(parse, prefill.normalizedUrl)
    : null;
  // The share target found no link to fill in (`/?nolink=1`): say so under
  // the form. Anything the page did open on outranks it.
  const noLink = !shared && !prefill && paramOf(params, NO_LINK_PARAM) === "1";

  return (
    <ScannerRuntime shared={shared} prefill={prefill}>
      <div className="sx-page flex min-h-svh flex-col">
        <AppHeader />

        <main
          id="main-content"
          tabIndex={-1}
          className="sx-home sx-gutter mx-auto w-full max-w-[71rem] flex-1"
        >
          {shared ? (
            // Recipient-first: whoever opened a shared link sees it (the
            // band, its anatomy, the strip when verified) before anything
            // asks them for a link of their own. A fresh scan of that
            // link replaces the band in place.
            <>
              <h1 className="sr-only">A link shared with you</h1>
              <ScrutinixErrorBoundary>
                <SharedScanner />
              </ScrutinixErrorBoundary>
            </>
          ) : (
            <>
              {/* Both images fill the opening viewport. Start them alongside
                  the stylesheet, only on visits that show the harbor. */}
              <link
                rel="preload"
                href="/sky.svg"
                as="image"
                fetchPriority="high"
                media="(forced-colors: none)"
              />
              <link
                rel="preload"
                href="/harbor.svg"
                as="image"
                fetchPriority="high"
                media="(forced-colors: none)"
              />
              <h1 className="sx-hero-title text-display font-serif font-semibold text-balance">
                Is this link <span>what it says it is?</span>
              </h1>

              <div className="sx-hero-form">
                <ScrutinixErrorBoundary>
                  <div className="sx-scan-stack flex flex-col">
                    <div className="sx-measure">
                      <ScanForm prefillAnatomy={prefillAnatomy} />
                      {noLink ? <NoLinkNote note={NO_LINK_NOTE} /> : null}
                    </div>
                    <ResultsSection />
                  </div>
                </ScrutinixErrorBoundary>
              </div>
            </>
          )}

          {/* No gap when history is empty: its region draws nothing. */}
          <div className="sx-measure sx-history">
            <ScrutinixErrorBoundary>
              <HistorySection />
            </ScrutinixErrorBoundary>
          </div>
        </main>

        {/* The illustration occupies its own space, never the controls. */}
        {!shared ? <div className="sx-coast" aria-hidden="true" /> : null}
        <AppFooter />
      </div>
    </ScannerRuntime>
  );
}
