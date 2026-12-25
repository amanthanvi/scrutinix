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
direction contract in `.impeccable/surfaces/app-page-tsx.md`); `PLAN.md` has
the open work.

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
npm run audit:ci                   # CI's dependency gate, not plain `npm audit`
npm run check:contrast             # WCAG token-pair guard, both themes
npm run check:bundle               # After a build: first-load JavaScript and font budget
npm run check:trace                # After a build: files the deployed functions need
npm run icons                      # Regenerate favicons/app icons from lib/brand-mark.ts
```

## Architecture

```
app/                    # Routes: page.tsx (the scanner and ?shared= reports), about, privacy,
                        #   api/analyze (single and batch NDJSON), og/result (share image), share (POST /share)
  globals.css           # --sx-* tokens. scrutinix.css has the sx-* layout, cell shapes and motion
proxy.ts                # Rate limits (/api/analyze, /og/result) and CSP nonces
components/
  scrutinix/            # Scanner, report, batch and history. signal-cell.tsx stays server-safe
  ui/                   # Primitives. announcer.tsx speaks what isn't the scan's own progress
  shared/               # signal-utils.ts: each check's findings and detail rows
hooks/                  # NDJSON stream readers, IndexedDB history, the lazy link parser
lib/
  domain/               # Schemas, URL rules, scoring and all result copy. verdict.ts is the engine and
                        #   pulls in the suffix list, so client code imports thresholds from reputation.ts
  server/               # analyze.ts runs the checks: providers/, signals/, ml/ (the bundled model)
  client/               # Storage, downloads, validators. link-parser.ts is how components reach
                        #   link-anatomy.ts. export-formats.ts loads with Batch and history only
  og/                   # Share cards
  config/env.ts         # Environment validation
  brand-mark.ts         # Lighthouse geometry for the header, cards and icons
scripts/                # CI checks, and the browser-test and Lighthouse runners (next-server.mjs)
tests/                  # unit, integration, dom, e2e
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
- **Local ML**: `lib/server/ml/` runs a bundled ONNX classifier offline, one
  unpadded inference per writing of the link. Lexical heuristics are the
  second member. User-facing copy names the two "link pattern model" and
  "structure checks" everywhere (details rows, consensus notes, verdict
  reasons). The model's score is a distance from `PATTERN_MODEL_BAR`, so no
  copy states it as a percentage. To change the writings, the ID rule or the
  bar, rerun the evaluation in `lib/server/ml/model/README.md` and update
  `PATTERN_MODEL_EVALUATION`, which `/about` prints.
- **Verdict engine**: confirmed sources can convict; unreachable hosts produce
  an honest `unknown`; exculpatory evidence never erases confirmed hits.
- **Client errors**: only `PublicError` messages are shown as written;
  other exception text is logged with URL redaction and never forwarded
  (`lib/server/client-error.ts`). The reference is the scan's own id:
  terminal errors say "… Reference: <scanId>." (`exposeClientError`),
  failed checks keep a plain sentence (`checkFailureMessage`, logged under
  the scan id), and `VerdictDetails` states the reference once for a failed
  or partial result.
- **One encoding per fact**: threat score renders once; severity renders once
  per signal. Verdict text uses AA-safe `--sx-<verdict>-fg` tokens. A source
  that found nothing is `clear` (gray `--sx-cell-clear`), never green; Unknown has
  its own slate ink (`--sx-unknown-fg`).
- **Verdict copy is pure**: `lib/domain/verdict-guidance.ts` (imperative,
  score visibility, live announcement, caveat) and `lib/domain/verdict.ts`
  (summary naming the evidence, reasons) own every verdict string; counts go
  through `countOf`. `threatInfo.scoredSignals` (from `getScoredSignals`) is
  the single source of truth for which checks drove the verdict (the strip
  and Full rows never draw them as "found nothing"). Feed-match `detail` is a clause that follows the feed's
  display name ("lists this link as phishing"); `describeFeedMatch` adds it.
- **Scanner flows**: `SPEC.md` owns them (2.2, 2.3 and "Current
  Implementation Notes") and `DESIGN.md` owns the layout. Nothing submits
  without a tap. A paste may extract one link from a message but never
  submits. Read the clipboard only on a click, and drop that read once the
  field is edited or cleared. Warn about a possible one-time link before every
  scan action. Opening or re-checking a result keeps the Single draft. Batch
  restores focus by row position, because a list can repeat a link. Drafts and
  the expected-site comparison live only in the tab's memory
  (`scanner-visit.tsx`, keyed by `bfcacheId`), never in URLs, storage,
  requests, saved results or shares. An incoming share or prefill beats a
  restored visit. Coverage caveats and a destination on another host stay
  visible beside the verdict. `useRoom` holds space for every address warning
  that can still arrive; `tests/e2e/landing.fixture.spec.ts` checks that.
- **Links from outside**: `/?url=` and `POST /share` only fill in the field
  (`SPEC.md`, "`?url=` contract" and "Share-target contract"). `?shared=`
  outranks `?url=`. The 2,048 limit holds on the normalized link, so every
  boundary agrees. `/share` counts bytes as they stream and sets no cookie.
  `clearLaunchParams` drops `shared`, `sig`, `url` and `nolink` once a result
  replaces what the page opened on.
- **Summary questions**: `lib/domain/summary-questions.ts` holds every Summary
  string and `SPEC.md` 2.5 is the contract. Each check is cited by exactly one
  question. Read the signals, never `scoredSignals`, and change no verdict or
  score. A new scorer branch needs a question that names it, or
  `tests/unit/summary-questions.test.ts` fails. Describe the link pattern model
  and the structure checks each from its own label. The HTTPS answer starts
  "No." Hosting is "registered in", never "located in". Ages count from
  `evidenceTimeOf`; an expiry still ahead counts from now. Whether a VirusTotal
  analysis is current is judged at the same check time
  (`buildThreatAssessment(signals, asOf)`). A redirect chain that stopped
  partway leaves the destination unconfirmed and is warned about beside the
  verdict. Only the anatomy states the owner and any look-alike. Error and
  shared results get no questions.
- **Eight-cell strip**: severities come from `lib/domain/signal-signature.ts`
  in `signalNames` order. Every state differs by shape, never by hue alone, and
  `lib/og/cards.tsx` mirrors the shapes. The feeds cell is flagged only for a
  listing `feedMatchWeight` rates high; a listing of other links on the site is
  a warning sign. The strip, the citations and the Full rows share one
  numbering (`cellNumber`). Arrow keys follow the columns on screen.
  `DESIGN.md` has the drawing rules.
- **Link anatomy**: `lib/domain/link-anatomy.ts` takes tldts as an argument.
  Components reach it through the lazy parser chunk
  (`lib/client/link-parser.ts`, by `getLoadedLinkParser()` or
  `loadLinkParser()`), so eager client imports of it stay type-only. Server and
  page code may import it. `hostOf`, which the page
  needs before that chunk, lives in `url.ts`. A two-letter country-code run
  counts only for a listed brand, and a one- or two-letter name only before
  `com` or `co`, so `acme.us.auth0.com` never reads as a look-alike. Look-alikes
  never change the stored verdict or score: render `verdictWord` and the
  guidance `tone`, never the raw verdict. `ownershipSentence` states the owner
  once. Missing anatomy is "pending" or "failed", never "not a look-alike". On
  every surface a Safe result is held while pending and reads "Unconfirmed"
  after a failure (`SPEC.md`, "Current Implementation Notes").
- **Signed shares**: anyone can write a `?shared=` payload, so state its
  verdict only when `sig` verifies (`lib/server/share-signing.ts`) and the check
  is under `SHARE_MAX_AGE` (72h) old. Every other link keeps the site's default
  metadata and card and opens the neutral band with Scrutinix's own link
  anatomy. The browser receives a `SharedView`, never the payload to decode. A
  signed Safe look-alike never previews as "Safe" (`shareHeadline`). Sign facts
  (`basis`), never wording; both sides word the instruction through
  `getSharedGuidance` (`tests/unit/share-parity.test.ts`). The signed time is
  `metadata.checkedAt`, not a cache hit's. Pass `now` in. `share-signing.ts`
  and `env.ts` stay `server-only`. Full contract: `SPEC.md` section 5 and its
  "Shared result links" note.
- **Evidence is not a score**: `dns.hosting` (Team Cymru, asked by server IP
  only) and feed `listedAt` are shown, never scored. A failed hosting lookup
  leaves the field unset and never makes a scan partial. Never print raw TXT
  values.
- **Speech**: every message a screen reader should hear goes through a
  region already on the page: the results live region (scan start and
  result) or the root layout's `role="status"` `Announcer`
  (`components/ui/announcer.tsx`: toasts via `getToast`, a `?url=`
  arrival, the expected-site answer, history Clear/Undo). Both empty a few
  seconds after speaking. Text drawn in several inline boxes gets one
  `sr-only` string with the drawn copy `aria-hidden` (so `getByText` finds
  it twice; tests locate `p.sx-owner`, toasts in `[data-sonner-toast]`);
  no `title` beside an `aria-label`; unstyled lists carry `role="list"`.
  `aria-hidden` goes on the drawn parts themselves, generated numbers
  included, never only on a parent (WebKit ignores it on a
  `display: contents` wrapper, Chrome read a hidden tag's `::before`). Give
  each `aria-describedby` state its own element and id: Safari keeps reading
  the old text. axe and Chromium can't show any of this. Assert it in the DOM
  (`tests/dom/helpers/speech.ts`) and prove a change with a real VoiceOver or
  TalkBack run.
- **UI danger is not a verdict**: form/stream errors and destructive
  confirms use `--sx-danger-fg` / `--sx-danger-border`, never
  `--sx-malicious-*`.
- **Display face**: two static Newsreader cuts and no more; a third trips
  `bundleBudget.fontBytes`. `DESIGN.md` says which face sets what.
- **Type scale**: custom `text-*` steps live in `@theme`; `lib/utils.ts`
  teaches them to tailwind-merge or `cn()` silently drops them.
- **Open methodology**: `/about` prints every weight and rule from
  `lib/domain/methodology.ts`. Point rows are copy:
  `tests/unit/methodology.test.ts` runs each through
  `buildThreatAssessment` (both sides of each threshold), checks every
  number a row prints, and checks which rows are weak signs
  (`collectContributions`), so change a weight and its row together. Confidence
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
- **CSS layering**: `app/scrutinix.css` is unlayered, so its rules beat
  utilities on the same element, except the `.sx-button` variants in
  `@layer components`. Keep transitions under 300ms and honor reduced motion.
- **Artwork**: keep `public/harbor.svg` and `public/waterline.svg` traced in
  `next.config.ts`, and look at the rendered share card after editing either.
  No illustration behind a report.
- **First-load budget**: `npm run check:bundle` enforces `bundleBudget` in
  `package.json`. Load new client code on demand; `SPEC.md` section 4.5 says
  what loads when.

## Env

Optional keys treat empty strings as unset; the app degrades honestly without
them. See `.env.example` for the full annotated list.

Set `SHARE_SIGNING_SECRET` and `SHARE_SIGNING_SECRET_PREVIOUS` in the Vercel
**Production** environment only.
Preview and Development leave them unset (shared links open neutral) or
use a separate key that is never valid in production: any deployment
holding the production key, including an unreviewed preview branch, can
mint links production accepts as "Verified Scrutinix result". Never reuse
the committed e2e key (`scripts/run-e2e.mjs`; `env.ts` ignores it unless
`SCRUTINIX_TEST_FIXTURES=1`, and ignores every other key when fixtures are
on). Rotate the production key if it was ever set for Preview/Development
or pulled with `vercel env pull`.
