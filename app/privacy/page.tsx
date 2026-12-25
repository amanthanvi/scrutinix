import type { Metadata } from "next";

import {
  DD,
  DT,
  PROSE,
  PublicPageShell,
  TERMS,
  type ReadingSection,
} from "@/components/scrutinix/public-page-shell";
import { SHARE_MAX_AGE_WORDS } from "@/lib/domain/signal-signature";

export const metadata: Metadata = {
  title: "Scrutinix Privacy",
  description:
    "What Scrutinix keeps in your browser, which services check your link, and how shared links work.",
};

const sections: ReadingSection[] = [
  {
    id: "history",
    title: "What stays local",
    body: (
      <>
        <p className={PROSE}>
          Each new scan replaces the previous result for that link. You can undo
          Clear all until you reload or save another scan. We keep no scan
          history on our server.
        </p>
        <p className={PROSE}>
          This tab keeps your draft when you open About or Privacy. Unsent edits
          stay out of history.
        </p>
        <p className={PROSE}>
          Single extracts links from pasted messages in your browser. Site
          comparisons stay in this tab and never appear in history, downloads or
          shared results.
        </p>
      </>
    ),
  },
  {
    id: "private-links",
    title: "Private and one-time links",
    body: (
      <p className={PROSE}>
        Keep private documents out of scans. Visiting a link can use up a
        password reset or one-time sign-in. If VirusTotal has never seen a link,
        we submit it for analysis. The link may then become visible to
        VirusTotal users.
      </p>
    ),
  },
  {
    id: "server",
    title: "What the server does",
    body: (
      <>
        <p className={PROSE}>
          Our server visits the site to check its certificate and follow
          redirects. It also looks up DNS records. Each outside service handles
          the information it receives under its own privacy policy.
        </p>
        <dl className={TERMS}>
          <dt className={DT}>Full link</dt>
          <dd className={DD}>
            VirusTotal, Google Safe Browsing and the abuse.ch URLhaus feed.
          </dd>
          <dt className={DT}>Hostname</dt>
          <dd className={DD}>The abuse.ch ThreatFox and URLhaus feeds.</dd>
          <dt className={DT}>Registered domain</dt>
          <dd className={DD}>
            The Spamhaus and SURBL blocklists, plus rdap.org, which forwards the
            registration lookup to the domain&apos;s registry.
          </dd>
          <dt className={DT}>Server IP address</dt>
          <dd className={DD}>
            Team Cymru receives only the address to identify the network.
          </dd>
        </dl>
        <p className={PROSE}>
          We download the OpenPhish list and match links on our server.
          OpenPhish never receives your link.
        </p>
      </>
    ),
  },
  {
    id: "cache",
    title: "Cached results",
    body: (
      <>
        <p className={PROSE}>
          We reuse complete results for 15 minutes. Failed, incomplete or
          stopped scans always run again.
        </p>
        <p className={PROSE}>
          The shared cache deletes its copy after 15 minutes. An expired copy
          can remain in server memory until the next scan of that link, a newer
          entry replaces it or the server restarts.
        </p>
        <p className={PROSE}>
          We also reuse the OpenPhish list for up to 15 minutes and network
          names for up to a day.
        </p>
      </>
    ),
  },
  {
    id: "logging",
    title: "Logging",
    body: (
      <>
        <p className={PROSE}>
          When a new scan finishes, our logs keep its verdict, its reference
          number, whether any check failed and a scrambled fingerprint of the
          link. If something goes wrong, they also keep the error with the link
          removed. They never include the link itself. Reusing a cached result
          adds no entry.
        </p>
        <p className={PROSE}>
          Our hosting provider adds the time to each entry and records page
          requests separately. Links in a page address, such as a shared result
          or a link filled in with{" "}
          <code className="whitespace-nowrap">?url=</code>, can appear in those
          logs for a limited time under the provider&apos;s policy.
        </p>
      </>
    ),
  },
  {
    id: "rate-limits",
    title: "Rate limits",
    body: (
      <p className={PROSE}>
        To limit scans from a single connection, we count requests by IP
        address. When we use a shared rate limiter, it stores that address with
        each count. The per-minute count expires after a minute and the daily
        count after a day. Otherwise the counts stay in server memory.
      </p>
    ),
  },
  {
    id: "shared-results",
    title: "Shared links",
    body: (
      <>
        <p className={PROSE}>
          A shared result travels inside the link itself. Anyone with the link
          can read the scanned address, verdict, check time, summary and eight
          check results. It also carries the facts behind the advice, including
          confidence, warnings, unfinished checks and confirmation from threat
          reports. We have no database of shared links.
        </p>
        <p className={PROSE}>
          When you open a shared link, our server checks its signature. A valid
          signature lets us show the result for {SHARE_MAX_AGE_WORDS} after the
          check. An expired, unsigned or edited link opens without a verdict or
          a result preview. We scan the address inside only if you ask us to.
        </p>
        <p className={PROSE}>
          When a chat app requests a preview, our server draws it from the
          signed link. The image may stay in a cache for up to an hour.
        </p>
      </>
    ),
  },
  {
    id: "share-to",
    title: "Sharing to Scrutinix",
    body: (
      <p className={PROSE}>
        When you share something from your phone to Scrutinix, your phone sends
        it to our server. We take the first web link, discard the rest and log
        none of it. Scrutinix fills in the link and shows its parts. You choose
        when to tap Analyze. A link filled in by a bookmarklet, a Shortcut or
        another site works the same way.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <PublicPageShell
      title="Your history stays in your browser."
      lead="Only scan public links. Our server and outside services receive the link you check."
      sections={sections}
    />
  );
}
