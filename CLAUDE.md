# CLAUDE.md

## Project Overview

**Scrutinix** — a FOSS multi-signal URL threat analyzer, live at
https://www.scrutinix.net. It streams 8 separate security signals
(VirusTotal, ML ensemble, Google Safe Browsing, threat feeds, SSL, WHOIS,
DNS, redirect chain) over NDJSON. The opening view pairs a compact scanner
with a day or night harbor. The report centers the verdict, instruction
and main finding above one highlighted address. Open 8 checks to see
the evidence behind the verdict.

Operating conventions and learned gotchas live in [`AGENTS.md`](./AGENTS.md).
`SPEC.md` is the product record; `DESIGN.md` is the design constraint of
record (tokens in its frontmatter, extensions in `.impeccable/design.json`,
direction contract in `.impeccable/surfaces/app-page-tsx.md`); `PLAN.md` is
the live execution record.

## Commands

```bash
npm run check                      # Lint, types, format, tests, build and Chromium side by side (-- --fast: no build or browser)
npm run dev                        # Dev server on :3000
npm run build                      # Production build
npm run lint                       # ESLint on files whose code or imports changed (CI: every file)
npm run typecheck                  # tsc --noEmit
npm run format:check               # Prettier
npm run test:unit -- --run         # Vitest, node
npm run test:integration -- --run  # Vitest, node + MSW
npm run test:dom -- --run          # Vitest, jsdom + fake-indexeddb
npm run test:e2e                   # Playwright with offline fixtures, Chromium (E2E_PORT, default 3000)
npm run test:e2e:engines           # The same suite in Chromium, Firefox, and WebKit
npm run lighthouse                 # Lighthouse audit (LIGHTHOUSE_PORT, default 3000)
npm run check:contrast             # WCAG token-pair guard, both themes
npm run icons                      # Regenerate favicons/app icons from lib/brand-mark.ts
npm run verify:launch              # Fixture dev server under a supervisor
npm run verify:doctor              # Read-only health check
npm run verify:smoke               # One safe scan in Playwright
npm run verify:drive               # Feature-map sweep
npm run verify:cleanup             # Ask the supervisor to stop only what it started
npm run verify:check               # The verify skill's own tests
```

Before running a browser suite or setting up a worktree, read "Keep browser
runs cheap" in [`AGENTS.md`](./AGENTS.md).

## Architecture

```
app/
  layout.tsx              # Root layout (ThemeProvider + lazy Sonner + Newsreader via next/font/local)
  page.tsx                # Single-column home: header, headline, ScanForm, ResultsSection, history; ?shared= metadata;
                          #   ?url= prefill (waits for Analyze); a shared link opens recipient-first
  scrutinix.css           # CSS-only motion/effects + static sx-* component layout (band, anatomy, strip, questions, reading pages)
  globals.css             # Tailwind v4 + semantic --sx-* theme tokens
  api/analyze/            # POST NDJSON stream (single + batch routes)
  opengraph-image.tsx     # Default OG card (local harbor.svg, Newsreader and Geist)
  not-found.tsx           # Branded 404 with a direct route back to the scanner
  og/result/route.tsx     # Verified share image with the local waterline.svg, capped payload
  share/route.ts          # Web Share Target (POST /share): first link -> /?url= (prefill only; no cookie)
proxy.ts                  # Rate limiting (scan tier for /api/analyze, image tier for /og/result) + CSP nonces

components/
  ui/                     # Minimal primitives: button, input, textarea, sonner; icons.tsx (inline SVG)
  theme-provider.tsx      # next-themes wrapper (system default)
  theme-toggle.tsx        # Mount-safe light/dark toggle in the header
  scrutinix/
    analyzer-runtime.tsx  # Form, result and history props, active scan, share and re-scan
    scanner-visit.tsx     # Current document's last scanner visit, for browser Back
    shared-scanner.tsx    # Shared report first in Single, editor before rows in Batch
    app-header.tsx        # Header: lighthouse + wordmark, About/Privacy nav, theme toggle
    app-footer.tsx        # Footer links
    scan-form.tsx         # Single/Batch inputs, paste routing and draft notices (id="scan-console")
    scan-modes.tsx        # Manually activated tablist with one keyboard stop
    input-panels.tsx      # Single input, Paste, Clear, example, public-link disclosure and BatchFrame
    batch-input.tsx       # Batch textarea, original line validation and compact submitted list
    input-anatomy.tsx     # The typed link taken apart before a scan (optional labels) + "Expecting a particular site?"
    no-link-note.tsx      # /?nolink=1: one muted line under the form, said once via the announcer; goes once the visitor moves on
    results-section.tsx   # Actions → verdict → address → 8 checks (score, index, Summary / Full, details)
    verdict-panel.tsx     # VerdictBand, VerdictScore and VerdictDetails
    link-anatomy.tsx      # Registered domain emphasised, look-alike sentence, full-link toggle
    signal-strip.tsx      # SignalStrip (numbered roving toolbar), SignatureStrip, cellNumber
    signal-cell.tsx       # Server-safe atoms: SignalCell, cellNames, checkReadings, BrandMark
    signal-row.tsx        # Typed per-signal disclosure row (<li>, strip cell as marker)
    summary-questions.tsx # Summary: the five questions (h4 each), placeholder while pending, QuestionSources
    batch-table.tsx       # Submitted rows, return focus and scoped downloads
    result-exports.tsx    # CSV and JSON controls shared by batch results and local history
    result-row.tsx        # Shared history/batch row parts: verdict word (look-alike tone), compact anatomy
    history-section.tsx   # Dynamic-import wrapper; drains completed-result queue
    history-panel.tsx     # Ten rows per page, filter, export across pages, clear and undo
    public-page-shell.tsx # Focusable section headings on /about and /privacy
    reading-index.tsx     # Anchor navigation and current section on both reading pages
    section-link.tsx      # Focus and scroll to sections, update the hash for the reading index
    error-boundary.tsx    # Class-based error boundary
    retryable-chunk.tsx   # Batch and history panels retry failed imports in place
  shared/
    scrutinix-types.ts    # Verdict/severity presentation helpers ("clear" = found nothing)
    signal-utils.ts       # Signal findings, summaries + detail entries

hooks/
  use-ndjson-request.ts   # Shared stream core
  use-scan-stream.ts      # NDJSON consumer for one scan
  use-batch-stream.ts     # NDJSON consumer for batch scans
  use-scan-history.ts     # Serialized history operations and search across all saved links
  use-link-anatomy.ts     # Lazy parser chunk (preloadLinkParser, getLoadedLinkParser) + memoized anatomy and ready flag

lib/
  brand-mark.ts           # Mark geometry: header, OG cards, scripts/generate-icons.mjs
  domain/                 # Zod schemas, URL validation, verdict logic
    verdict-guidance.ts   # Imperative line, showScore, announcement, coverage caveat; getSharedGuidance
    verdict-basis.ts      # The four facts the imperative is worded from (signed into shares)
    summary-questions.ts  # Summary's five questions: fixed mapping, answers, why clauses, disagreements
    feed-copy.ts          # Feed display names, feed-match + Google threat-type wording
    reputation.ts         # Client-safe reputation thresholds + hasConfirmedReputationHit
    signal-severity.ts    # Per-signal severity ("clear" = found nothing; scored => warning; a feed is "flagged" only for a high-quality listing)
    certificate.ts        # describeCertificateProblem: a certificate's problem in plain words, never the raw code (probe stores it as ssl.problem for the row/Summary; the lazy engine words its reason)
    signal-signature.ts   # Eight-cell signature, legacy-record check, share snapshot encode/decode
    link-anatomy.ts       # Isomorphic URL anatomy + look-alike detection (tldts passed in)
    expected-site.ts      # "Were you expecting…?": compare an expected domain (or IP) with the link's registered domain (names never confirmed or denied)
    impersonated-brands.ts # Shared brand list (look-alike ccTLD runs, structure-risk scoring)
    lure-words.ts         # Structure checks' lure words; the model keeps an ID-like run that spells one
    registrable-domain.ts # Server wrapper over link-anatomy's registrableDomainOf
    copy.ts               # countOf / formatList / capitalize / formatAge for user-facing copy
    share-launch.ts       # Share-target link extraction (extractSharedLink) and ?url= prefill (resolvePrefill)
    methodology.ts        # /about's scoring tables, rules, bands, confidence caps (engine-checked by tests/unit/methodology.test.ts)
  og/                     # Share-card renderers (cards.tsx) and font loader (fonts.ts: Newsreader TTF + Geist)
    card-layout.ts        # Fits the registered domain / look-alike sentence to the card (font-measured; middle ellipsis keeps the end)
  server/                 # Orchestrator, providers, signals, cache, local ONNX ML
    share-metadata.ts     # ?shared= verify + validate → SharedView, page metadata, image cap
    share-signing.ts      # HMAC sign/verify for share links; attaches result.share to streamed results
    rate-limit.ts         # Upstash/in-memory limiter with "scan" and "image" tiers
  client/                 # NDJSON parser, downloads (export.ts), export formats (export-formats.ts: Batch/history only)
    result-validators.ts  # Load stream and storage validators on demand
    scan-history.ts       # IndexedDB migration, indexed batch writes, clear and restore
    link-parser.ts        # The lazy parser chunk: tldts parse + link anatomy + expected-site (nothing eager imports these)
  config/                 # Environment validation

scripts/
  build-display-fonts.sh  # Rebuild fonts/newsreader/ from the pinned Fontsource tarball (needs fontTools)
  check.mjs               # `npm run check`: Verify's checks side by side, output only for failures
  check-contrast.mjs      # WCAG token-pair guard for both themes (also run by the unit suite)
  check-pr-proof.mjs      # Proof workflow: PR body needs a Proof section quoting the current head SHA
  find-tested-tree.mjs    # CI on main: which checks already passed on exactly these files
  lint.mjs                # `npm run lint`: skips files that passed and whose imports are unchanged
  generate-icons.mjs      # `npm run icons`: favicons/app icons from lib/brand-mark.ts (sharp; embeds provenance)
  run-e2e.mjs             # Build + start + Playwright on E2E_PORT

tests/
  unit/                   # Vitest unit coverage
  integration/            # Route/provider integration coverage
  dom/                    # Client state and IndexedDB coverage
  e2e/                    # Playwright smoke/accessibility coverage
```

## Key Patterns

- `lib/domain/schemas.ts` uses `zod/mini` to define the schemas and infer both
  event types. `lib/domain/runtime-safety.ts` validates history, cache entries, stream
  events and shared snapshots. Keep eager client imports of schemas type-only.
  The ordered signal names and missing-data message live in `lib/domain/types.ts`.
- `use-ndjson-request.ts` loads the validators before the POST. Cancelling or
  leaving during that import sends nothing. The reader cancels the body after
  the first terminal event, even if the server keeps the connection open.
- The batch hook requests `?results=stream` and keeps each `url_complete` by
  input index once. Its `batch_complete` has an empty `results` array. Keep the
  default full array for other clients. Use it to fill missing results and
  history entries when an older server sends it.
  A gap after that fallback leaves the other results usable and shows an alert.
- `lib/client/scan-history.ts` upgrades `scrutinix-v2` to version 2. It keeps
  the original spelling in the result and uses `by-url` to replace older
  spellings in one transaction per group of completions. A delayed write
  keeps a newer scan from another tab. For the same link, compare server
  completion times first, then save times if either completion is unknown
  or both are equal. The `by-saved-at` index preserves batch order across
  writes in the same millisecond. Neither storage key is exported. Search and
  export take all matches. Only the displayed list is paged.
  A rollback must retain version 2 reads and writes. See `SPEC.md` section 8.
- The local cache entry must be visible before a completed scan returns.
  Next.js `after` tracks the optional shared write so a slow Redis response
  does not delay the verdict. Outside a request, await the bounded write.
- **Abort plumbing**: request abort, stream cancel, and scan budget signals
  reach network-bound providers. Local ML and Node DNS use internal timeouts.
- **Local ML**: `lib/server/ml/` runs a bundled quantized ONNX classifier via
  `onnxruntime-node` and `@huggingface/tokenizers`. Each writing gets its own
  unpadded inference on one CPU thread. Lexical heuristics are the second
  ensemble member. No hosted inference call is required. User-facing copy names the
  two members "link pattern model" and "structure checks" everywhere
  (details rows, consensus notes, verdict reasons). The model reads only
  the host and path (no query; no fragment, which scans drop anyway,
  unless a `#/` route; UUIDs and IDs left out, but an ID-like run that
  spells a listed brand or lure word stays, so most listed lures can't
  hide as an ID; a mostly-digit spelling with inserted digits can), with and without scheme and `www.`, and flags only past
  `PATTERN_MODEL_BAR`, set by an offline evaluation to 2% of ordinary
  links, sign-in and account links included
  (`lib/server/ml/model/README.md`). Its own score is a
  distance from that bar, so no copy states it as a percentage; the
  Combined result's "risk N of 100" and /about's points rows use the
  ensemble's combined score of that distance and the structure checks. A
  model flag never scores below the structure checks alone, and a
  structure-led result leads with the structure checks' reasons. A new bar
  needs a new evaluation and new /about figures (`PATTERN_MODEL_EVALUATION`,
  whose `bar` a test holds equal to `PATTERN_MODEL_BAR`).
- **Verdict engine**: confirmed sources can convict; unreachable hosts produce
  an honest `unknown`; exculpatory evidence never erases confirmed hits.
- **Client errors**: only `PublicError` messages are shown as written;
  other exception text is logged with URL redaction and never forwarded
  (`lib/server/client-error.ts`). The reference is the scan's own id:
  terminal errors say "… Reference: <scanId>." (`exposeClientError`),
  failed checks keep a plain sentence (`checkFailureMessage`, logged under
  the scan id), and `VerdictDetails` states the reference once for a failed
  or partial result. The stream backstop names its route ("scan"/"batch").
- **One encoding per fact**: threat score renders once; severity renders once
  per signal. Verdict text uses AA-safe `--sx-<verdict>-fg` tokens. A source
  that found nothing is `clear` (gray `--sx-cell-clear`), never green; Unknown has
  its own slate `--sx-unknown` pair.
- **Verdict copy is pure**: `lib/domain/verdict-guidance.ts` (imperative,
  score visibility, live announcement, caveat) and `lib/domain/verdict.ts`
  (summary naming the evidence, reasons) own every verdict string; counts go
  through `countOf`. `threatInfo.scoredSignals` (from `getScoredSignals`) is
  the single source of truth for which checks drove the verdict (the strip
  and Full rows never draw them as "found nothing"). Feed-match `detail` is a clause that follows the feed's
  display name ("lists this link as phishing"); `describeFeedMatch` adds it.
- **Scanner**. A clipboard read requires a click. A user paste can supply
  one explicit link inside a message. Extract it locally, preserve lists for
  Batch and never auto-submit. Unencoded whitespace fails URL validation.
  A possible one-time link gets a warning before either scan action. An edit or clear invalidates
  outstanding reads. The example uses the same local address breakdown as
  pasted links and focuses Analyze. Both modes show the notice about visits and outside
  services when there is input or the visitor opens Public links only.
  Batch keeps it visible beside Check again. Selecting a completed row
  opens its report without following the link. Preserve
  the Single draft when opening or re-checking a result. Restore Batch focus
  by row position so duplicate links return to the right row.
  The submitted editor folds under Check another link. Open 8 checks for the
  score and evidence, a question for numbered sources and verdict details for Scoring.
  Editing a different link folds the previous report until the visitor
  asks for it. Keep the submitted expected domain in the visit only, bound
  to the normalized link. A Safe mismatch without a look-alike reads
  “Different site” and leaves the underlying verdict in details. Never add
  that comparison to the scan record or the shared payload.
- **Back from a reading page**. A layout-scoped slot holds one visit in
  memory. The App Router's `bfcacheId` distinguishes Back from a fresh visit.
  Incoming shares and prefills always take precedence. Leave drafts out of
  URLs, history state, browser storage and server requests. Reuse completed
  data without submitting again, and leave interrupted rows stopped.
- **Verdict**. Give the word the corresponding `--sx-<verdict>-fg` on
  the open sky. Download, Share and Re-scan sit above the answer. The
  link anatomy highlights the registered domain once and supplies the
  ownership sentence. Keep coverage caveats and cross-host destinations
  visible. Omit a redundant summary when the evidence is open.
  `BandRoom` reserves space for the instruction and finding or action.
  The word has its own slot. `useRoom` keeps potential address warnings
  in the set of outcomes until the next scan. Test the transition with
  checks both closed and open in `tests/e2e/landing.fixture.spec.ts`.
  When a scan fails, Try again replaces Cancel. Inside 8 checks, pair
  the labeled score meter with confidence where applicable. Keep the
  scoring link inside How we reached this verdict.
- **Summary questions**: Summary answers five plain questions
  (`lib/domain/summary-questions.ts`, which holds every Summary string), in
  fixed order with a fixed mapping so each check is cited by exactly one:
  "Has it been reported?" (VirusTotal, Safe Browsing, threat feeds),
  "Where does it lead?" (redirects and the final page), "Any other warnings?"
  (link pattern model, registration), "Does HTTPS make it safe?"
  (certificate), "What does DNS show?" (DNS, hosting network).
  Keep the answer visible. Opening a question reveals numbered sources,
  supporting facts, an explanation and an optional disagreement sentence
  when checks conflict in a way a reader would notice (lists clean on a
  brand-new domain, a list hit VirusTotal hasn't caught, the pattern model
  flagging what every list passed, naming whichever member flagged it, a
  VirusTotal conviction no list shares).
  The HTTPS answer always starts "No." (a valid certificate is encryption,
  not trust) and dates the leaf certificate it read ("This certificate was
  issued 2 hours ago"), never "first". Hosting is "network AS… , registered
  in NL", never "located/hosted in". Listing dates, certificate age, and
  hosting add no score contribution (the one existing certificate-age rule,
  a days-old certificate on a brand-new domain, predates them, and the
  HTTPS why names it unless a certificate error takes the why); nothing
  here changes a verdict or score, and the
  questions read signals only (not `scoredSignals`), so a weak scored hit
  under Safe never reads as a "threat report". Every scored finding is
  named by its question: `tests/unit/summary-questions.test.ts` walks
  every scorer branch via `getScoredFindings`, and the thresholds it names
  are shared from `signal-severity.ts`. The link pattern model and
  structure checks are each described from their own label (agreement
  only when the labels match; the combined reading is its own sentence).
  A redirect chain that stopped partway keeps the hops it saw and leaves
  the destination unconfirmed. Show this warning beside the verdict
  even after a timeout. A page forwarding elsewhere also triggers it.
  A reload of the same URL does not.
  Unscored page findings (one hard-to-read sign, under three frames) are
  not raised. Ages of what was seen, in Summary and Full rows alike, count
  from the result's check time (`evidenceTimeOf`: `checkedAt`, else
  `completedAt`; the stream's start while scanning), never from when it is
  reopened; certificate expiry counts from now. The same clock judges a
  VirusTotal analysis current: `buildThreatAssessment(signals, asOf)` (a
  cache hit passes the original check time), the coverage caveat, the
  verdict basis's "known threat", and Summary's reported/DNS whys. A plain
  HTTP link that moves to HTTPS says so and still gives the certificate. A
  name with no public address says so ("We found no address", or "only
  private or reserved addresses"), never "points nowhere". A question is pending
  until every check it cites lands; its placeholder holds room shaped like
  a typical clean answer (`PLACEHOLDER_SHAPE`, invisible generated content,
  never text), so later headings hold still in the common case (findings
  and long hosts still grow a question; "couldn't check" answers shrink). Question
  text wraps anywhere (long hosts break, never truncate). The sources line
  has two parts: an `sr-only` plain list ("Sources: VirusTotal, Safe
  Browsing"), which is what assistive technology hears and what a copy
  gives, and the corresponding numbers with visible names,
  which is `aria-hidden` and `select-none`. The
  owner and look-alike are stated by the anatomy, never by a question; the
  evidence below states all eight checks. Legacy records, Error results, and
  shared snapshots get no questions. An Error result has one view, its
  eight rows, so it draws no Summary/Full switch (a switch must never claim
  a view that isn't shown); the stored choice carries to the next result.
  Identical failures share one visible reason above or below the eight
  numbered names. Each focused row retains its spoken reason. Distinct
  reasons stay with their checks.
  Full keeps the eight rows. A strip cell focuses its question in Summary
  and its row in Full or on an Error result, opening the row when it has
  evidence (an Error's rows have none, so its strip hint says "Each check
  moves to its row below."). The PSL lookup is passed in (`registeredDomainOf`);
  without it a different host is named but never called "a different
  site".
- **Eight-cell strip**: severities from `lib/domain/signal-signature.ts` in
  fixed `signalNames` order. Every state has its own shape, so no two differ
  by hue alone: flagged solid, caution hatched, found-nothing a short centred dash,
  partial a centred short block, failed an outline, didn't-apply dashed,
  running the empty track. `tests/unit/contrast.test.ts` checks the shapes stay
  distinct and each mark stands 3:1 off the track. One grammar for
  progress, evidence rows and signed result images
  (`lib/og/cards.tsx` mirrors the shapes). Entries saved before signals were
  kept (`isLegacySignalRecord`: every check carries the sanitizer's
  `MISSING_SIGNAL_DATA`) show a plain note, never
  eight "failed" cells; a real all-failed scan still draws them. The feeds
  cell is flagged only for a listing `feedMatchWeight` rates high (the one
  the confidence math counts as the feeds flagging it); a listing of other
  links on the site is a warning sign. A plain-HTTP link whose redirects
  never reach HTTPS has its own host's 443 read, as browsers that try
  HTTPS first do (a link naming its port is not); only a certificate a
  browser accepts there is stated, else it has none (`ssl.noHttps`): its
  cell didn't apply, it counts as skipped in confidence, and it is not
  partial. The live
  strip heads Evidence as its index: cells numbered 1-8 (`cellNumber`, in
  `signalNames` order, `aria-hidden` tags), and each question's citation
  (`QuestionSources`) cites the same numbers while assistive technology
  hears "Sources: <names>". A check has a visible short reading and its
  accessible description gives the finding. Reserve the widest reading to
  avoid a jump when a check finishes. Phones get two columns of four rows, so
  the roving keys follow the layout (`stripColumns`): Left/Right always step
  in order; Up/Down step in order on phones and move a row from 40rem, stopping at the edge. Scored citations stand out in Summary. Full rows link to the associated check in the points tables on About.
- **Link anatomy**: `lib/domain/link-anatomy.ts` is isomorphic (tldts passed
  in). In the browser it ships only in the lazy parser chunk
  (`lib/client/link-parser.ts`, reached through `getLoadedLinkParser()` or
  `loadLinkParser()`); `hostOf`, which the page
  needs before that chunk, lives in `url.ts`.
  Every contiguous run of 2+ subdomain labels is tested; a two-letter
  country-code run counts only for a listed brand (`amazon.de`), so
  regional/tenant hosts (`acme.us.auth0.com`) never read as look-alikes.
  Look-alikes change presentation only; the stored verdict and score never
  change. A Safe look-alike is shown as "Look-alike" (`verdictWord`) on the
  band, history/batch rows, the live region, and the share card; its band
  shows no score, and the details state the checks' own verdict and score
  (`getUnderlyingVerdictNote`). `getVerdictGuidance` returns the
  action-only imperative, `tone: "suspicious"` (the band, rows, and OG card
  use it, never the raw verdict), and a `confidenceNote` in place of "High
  confidence". The owner fact is
  stated once, by `ownershipSentence` (anatomy, live region, share
  description, OG card). History/batch rows use `LinkAnatomyCompact`
  (`result-row.tsx`): the subdomain truncates from its left so the owner
  never gets cut. Shared
  links get their anatomy from the server (`SharedView.anatomy`) so the
  hedge is in the first paint. Elsewhere absent anatomy never means "not a
  look-alike": `useLinkAnatomy` reports a `status` of `"pending"`,
  `"ready"`, or `"failed"` (a failed import retries once after 1s, and
  stays "failed" until a later load succeeds). While pending, a Safe band
  holds in its Checking state ("Checking the link's address", no word,
  tint, score, or confidence), rows hold "—", and its announcement waits;
  other verdicts show and are announced at once. If it failed, a Safe
  result reads "Unconfirmed" (`addressUnchecked`): neutral tone, no score,
  "Check the link's address before you open it.", and a note that we
  couldn't check the address, on
  the band, rows, live region, and history search (which re-runs on each
  status change, `useLinkParserStatus`). CSV export waits for the parser
  (`loadLinkParser`) and says "Not checked" only if it still can't load.
- **Signed shares**: a `?shared=` payload is plain base64 anyone can write,
  so Scrutinix states a shared verdict only when `&sig=` is its own HMAC
  (`lib/server/share-signing.ts`, `SHARE_SIGNING_SECRET`). The server builds
  and signs the payload for every streamed result (`result.share`, kept in
  history); `app/page.tsx` and `/og/result` verify it. Unverified links
  (unsigned, tampered, secret unset, or shared before signing) keep the
  site's default title, description, and card, and open a neutral "Check
  this shared link yourself" band with Scrutinix's own link anatomy and
  "Scan this link": no verdict, tint, score, summary, or strip from the
  payload. The browser never decodes the payload; it receives a
  `SharedView` whose `snapshot` is null unless verified. A signed Safe
  look-alike's preview leads with "Look-alike of <brand>", never "Safe"
  (`shareHeadline`). The payload signs `basis` too: the four facts the
  instruction is worded from (`getVerdictBasis`,
  `lib/domain/verdict-basis.ts`: confidence label, nothing scored, partial
  coverage or an unchecked redirect, a confirmed reputation hit), never
  the wording, so
  `getSharedGuidance` gives the band, metadata, and card the instruction
  the sender's band showed ("Looks safe to open.", "… it's a known
  threat."; `tests/unit/share-parity.test.ts` checks every verdict). A
  payload signed before it (or with a malformed basis), including a
  history entry saved before it and shared again, keeps the hedged forms.
  One deliberate difference: a sender whose link parser failed saw
  "Unconfirmed"; the recipient gets the server's own anatomy instead. The
  shared band drops a summary that only repeats its instruction
  (`shouldShowSharedSummary`: "No check flagged this link." under "Looks
  safe to open."). The signed check time is `metadata.checkedAt`, which a
  cache hit keeps from the original scan. Spaces in `?shared=` are restored
  to "+" before verifying (`normalizeSharedPayload`). Share with no `sig`
  copies the link with a distinct "isn't verified" toast. A signed result
  expires: past `SHARE_MAX_AGE` (72h, `lib/domain/signal-signature.ts`)
  after `capturedAt`, or more than 5 minutes in the future, it is treated
  exactly like an unverified link (neutral band saying it is more than 3
  days old, default metadata, `/og/result` redirect). `resolveSharedView`,
  `describeSharedSnapshot`, and `getSharedMetadata` take `now` explicitly;
  tests pass fixed times. The share toast tells the sender the 3-day
  window, and sharing an expired history entry says so with "Scan again".
  `share-signing.ts` and `env.ts` import `server-only` (vitest aliases it).
- **Evidence is not a score**: `dns.hosting` (Team Cymru IP-to-ASN over
  DNS, `lib/server/providers/team-cymru.ts`) and feed `listedAt` are
  evidence only; no scoring path reads them. Hosting looks up the first
  public address (IPv4 preferred; IPv6 only inside global unicast
  2000::/3), never a private one, with a 2 s abort-aware resolver; only
  the IP leaves the server. NXDOMAIN is recorded as `asn: null` ("no
  network routes this address"); a timeout or malformed answer leaves
  `hosting` unset and never fails the DNS signal, and a stored record with
  a missing or invalid ASN is dropped, never read as `null`. The country
  is the AS record's registration ("registered in NL", never "located
  in"); the origin prefix's country is never a stand-in. Full-view rows come from `getSignalDetailEntries` (one
  fact per row, explicit `now`); TXT values are counted and named by
  kind, never dumped.

- **Links from outside**: nothing starts a scan on its own. `/?url=`
  fills in the Single field. The server normalizes it with `resolvePrefill`
  and renders the link's anatomy. While the field holds that link the
  browser takes it as sent (`typed` in `analyzer-runtime.tsx`), since
  engines re-spell or refuse some links Node accepts. A shared link is
  normalized on the server too. `linkParts` (`url.ts`) reads a normalized
  link's host in every browser; `new URL` throws on some in Firefox. Edits and expected-site comparisons use
  the lazy browser parser. Analyze takes focus (not the field, so a phone's keyboard doesn't cover
  the link); it scans only when the person taps Analyze. An invalid or
  unscannable value prefills nothing, silently. The installed app's
  share target (`share_target` in `public/site.webmanifest` →
  `POST /share`) takes the first http(s) link from `url` (whole), `text`,
  then `title` (`extractSharedLink`; only a link inside prose is trimmed)
  and redirects (303, relative, `no-store`) to `/?url=`, so it behaves
  exactly like the bookmarklet and the iOS Shortcut; the body is counted
  as it streams (`readBoundedBody`, 16 KiB), and it sets no cookie for
  any poster. `normalizeUrlInput` holds the 2,048 limit on the normalized
  link, so every boundary agrees on a link that grows when
  percent-encoded. `?shared=` outranks `?url=`. No service worker (not
  needed to install), and the site never mentions installing; the README
  documents Android, the iOS Shortcut steps, and the bookmarklet.
- **Recipient-first shared view**: when the page opens on a shared link
  (verified, unverified, or expired), `app/page.tsx` renders the results
  section first (verdict, anatomy, folded checks when verified) and the form under
  "Check another link", with an `sr-only` h1; the order holds for the
  visit, so a fresh scan replaces the band in place. Once any result
  replaces what the page opened on, `clearLaunchParams` drops `shared`,
  `sig`, and `url` from the address. `resolveSharedView` returns null for
  a link `normalizeUrlInput` rejects (private/local hosts), signed or not.
- **Speech**: every message a screen reader should hear goes through a
  region already on the page: the results live region (scan start and
  result) or the root layout's `role="status"` `Announcer`
  (`components/ui/announcer.tsx`: toasts via `getToast`, a `?url=`
  arrival, the expected-site answer, history Clear/Undo). Both empty a few
  seconds after speaking. Text drawn in several inline boxes gets one
  `sr-only` string with the drawn copy `aria-hidden` (so `getByText` finds
  it twice; tests locate `p.sx-owner`, toasts in `[data-sonner-toast]`);
  no `title` beside an `aria-label`; unstyled lists carry `role="list"`.
  `aria-hidden` goes on the drawn parts themselves, never only on a
  `display: contents` wrapper (WebKit ignores it there).
- **UI danger is not a verdict**: form/stream errors and destructive
  confirms use `--sx-danger-fg` / `--sx-danger-border`, never
  `--sx-malicious-*`.
- **Display face**: Newsreader, exactly two static latin cuts (400/opsz 16,
  600/opsz 60, 46,864 bytes) in `fonts/newsreader/` (OFL), loaded by
  `next/font/local` on `<html>`; `--font-display` reads its variable and
  Tailwind's `font-serif` points at it. It sets the headline, verdict word,
  score, owner sentence, Summary questions, section
  titles and wordmark. The system sans handles controls, instructions and
  answers. System mono distinguishes URLs and data. `bundleBudget.fontBytes`
  is 48,000: a third cut or face trips it. Share cards read the same cuts as
  TTF.
- **Type scale**: custom `text-*` steps live in `@theme`; `lib/utils.ts`
  teaches them to tailwind-merge or `cn()` silently drops them.
- **Open methodology**: `/about` prints every weight and rule from
  `lib/domain/methodology.ts`. Point rows are copy:
  `tests/unit/methodology.test.ts` runs each through
  `buildThreatAssessment` (both sides of each threshold), checks every
  number a row prints, and checks which rows are weak signs
  (`scoredFindings`), so change a weight and its row together. Confidence
  prints the engine's own `CONFIDENCE_POLICY`; provider thresholds the
  page names are exported (`THREATFOX_HIGH_CONFIDENCE`,
  `MANY_ADDRESS_RECORDS`).
- **Contrast guard**: `scripts/check-contrast.mjs` (unit suite) asserts every
  token pair in both themes; extend its `PAIRS` when adding a token.
- **Action colors**. Filled actions use `--sx-button*` (cobalt by day,
  sky blue by night). Use `--sx-accent` for links and selection,
  `--sx-focus-ring` for keyboard focus and `--sx-lamp` for the registered
  domain highlight. Verdict colors belong to results and their evidence.
- **E2E fixtures**: `SCRUTINIX_TEST_FIXTURES=1` provides deterministic offline
  scenarios under `npm run test:e2e`. Fixtures score unknown hosts Safe, so
  fixture mode signs shares only with the published e2e key, and that key
  signs nothing outside fixture mode (`shareSecretProblem` in `env.ts`).
- **CSS layering**. `app/globals.css` owns semantic tokens. `app/scrutinix.css`
  owns the component layouts, cell shapes and CSS-only motion. Rules there
  take precedence over utilities except for shared `.sx-button` variants in
  `@layer components`, which allow local spacing and size utilities. Keep
  transitions below 300ms and respect `prefers-reduced-motion`.
- **Artwork**. `public/harbor.svg` responds to the page's color scheme.
  The default share card reads its daylight palette on the server. Keep
  the explicit trace in `next.config.ts` and check the rendered image
  after editing the SVG. `public/waterline.svg` appears on result share cards.
  Keep illustrations off the report itself. `npm run icons` rebuilds the lighthouse
  icons from `lib/brand-mark.ts`.

## Stack

- Node 24 LTS, Next.js 16, React 19, TypeScript 5.9 (strict + noUncheckedIndexedAccess)
- Tailwind CSS v4, Newsreader (self-hosted display serif) + system sans/mono (bundled Geist only for server OG cards), native mode buttons, inline SVG icons, Zod 4, idb, sonner,
  next-themes, local `onnxruntime-node` and `@huggingface/tokenizers`
- ESLint 10 with direct Next.js, React, hooks, TypeScript, and JSX accessibility plugins
- Vitest, MSW, fake-indexeddb, Playwright, axe-core, Lighthouse

## Env

Optional keys treat empty strings as unset; the app degrades honestly without
them. See `.env.example` for the full annotated list.

```
VIRUSTOTAL_API_KEY=...
GOOGLE_SAFE_BROWSING_API_KEY=...  # optional
URLHAUS_AUTH_KEY=...              # optional; also authenticates ThreatFox
SPAMHAUS_DQS_KEY=...              # optional; DBL via DQS (public mirror blocks cloud DNS)
UPSTASH_REDIS_REST_URL/TOKEN=...  # optional (rate limiting + shared cache)
KV_REST_API_URL/TOKEN=...         # optional Vercel KV aliases
OPENPHISH_FEED_URL=https://openphish.com/feed.txt
NEXT_PUBLIC_APP_URL=https://www.scrutinix.net
SHARE_SIGNING_SECRET=...          # optional; >= 32 chars (openssl rand -base64 48); unset = shared links open neutral
SHARE_SIGNING_SECRET_PREVIOUS=... # optional; verifies (never signs) during key rotation
```

Set both share-signing keys in the Vercel **Production** environment only.
Preview and Development leave them unset (shared links open neutral) or
use a separate key that is never valid in production: any deployment
holding the production key, including an unreviewed preview branch, can
mint links production accepts as "Verified Scrutinix result". Never reuse
the committed e2e key (`scripts/run-e2e.mjs`; `env.ts` ignores it unless
`SCRUTINIX_TEST_FIXTURES=1`, and ignores every other key when fixtures are
on). Rotate the production key if it was ever set for Preview/Development
or pulled with `vercel env pull`.

### First-load performance

`npm run check:bundle` measures browser requests after a production build.
The limits in `package.json` are 200,000 gzip bytes of JavaScript and 48,000
font bytes. The two Newsreader cuts total 46,864 bytes. History opens storage
on arrival. The scanner loads result validators on focus or submission.
Hovering over or focusing a shared scan or retry button also starts that
download. Only activation can send a link. Saved scans need the validators
to read history. Batch panels, the history list and notifications load when
needed. Focusing the Batch field loads the site parser.
