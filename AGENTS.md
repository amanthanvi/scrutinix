# AGENTS.md

Operating notes for agents working in this repository. Keep this file aligned with the live codebase.

## Purpose

- Build and ship Scrutinix, a FOSS public URL threat analyzer with streamed multi-signal results, batch analysis, local history, and production-grade UX.
- Treat `SPEC.md` as the product and architecture source of truth.
- Treat `PLAN.md` as the execution source of truth. Update it whenever scope, order, or status changes.

## Current Architecture

- Read `CLAUDE.md` first for the directory map and the invariants. Only Claude Code loads it for you.
- `SPEC.md` holds the provider, stream, cache, history and CSP decisions ("Current Implementation Notes", sections 4, 5 and 8).
- Read `lib/server/ml/model/README.md` before you touch the classifier's writings, ID rule or bar.

## Proven Commands

- `CLAUDE.md` lists them under "Commands". `npm run build` also typechecks `tests/`.
- CI's dependency gate is `npm run audit:ci`, not `npm audit`. After its build CI also runs `check:trace` and `check:bundle`.
- `npm run check` runs CI's Verify checks side by side, except Lighthouse, and prints output only for those that fail. Prefer it to running them in turn. Allow five minutes, and wait for the command itself instead of polling a log.
- `npm run lint` skips files that passed and whose imports are unchanged. Don't use `eslint --cache`: it misses a floating promise caused by a change in another file.
- `npm run format:check` keeps its cache in the Tailwind plugin's folder, because Prettier doesn't notice when a plugin is upgraded.

## Verification

`npm run test:e2e` checks the running app. It builds, starts its own server on the offline fixtures, runs `tests/e2e` and stops that server. Several checkouts share this machine, so give each run a free port: `E2E_PORT=<port>`, or `LIGHTHOUSE_PORT=<port>` for `npm run lighthouse`. Both refuse a port that something else is serving. Narrow a run with `-- tests/e2e/<file>.spec.ts` or `-- -g "<title>"`. When a change needs a browser to prove it, add the assertion there instead of building a second harness.

To look at the app by hand, run the dev server on the same fixtures:

```bash
SCRUTINIX_TEST_FIXTURES=1 UPSTASH_REDIS_REST_URL= KV_REST_API_URL= npm run dev -- --hostname 127.0.0.1 --port <free port>
```

`lib/server/test-fixtures.ts` lists the hostnames and the result each one gives. The blank variables keep fixture verdicts out of a Redis named in `.env.local`. Share links are unsigned in this mode, so they open as not verified. Stop only the server you started, by its own handle, never by name, pattern or port. `next dev` rewrites `next-env.d.ts`, so run `git restore next-env.d.ts` before you commit.

### Proof before merge

Every pull request, Dependabot's included, needs a `### Proof` section in its body before it merges, written for the head that will merge. The `Proof` check (`.github/workflows/proof.yml`, `scripts/check-pr-proof.mjs`) fails until the section under a heading that starts with `Proof` quotes the current head SHA in full. Text in an HTML comment doesn't count. The check reads nothing else, so whoever merges confirms the rest:

- **Head**: the 40-character SHA from `gh pr view <n> --json headRefOid`. A new commit or rebase makes the Proof stale. Replace it.
- **Audit and Verify**: a link to each job for that head, finished with `success`. A skipped job is not a pass.
- **Review**: what Greptile found on that head and how each finding was settled, or that it was skipped and why. A green bot check that says skipped, rate limited or no files to review is not a review.
- **Commands**: each command you ran and its result, plus what you saw if you used the app by hand.
- **`INCONCLUSIVE`**: anything that could not run, and why. Live provider calls belong here when you used fixtures. A dependency bump with no product change can say so and rest on Verify.

Leave out raw logs, Playwright reports and traces. For Dependabot, the merging agent adds the Proof once Audit and Verify pass, and again after any rebase, which changes the head. After a squash merge, confirm the push run on the new `main` commit. Repo auto-merge is off, and no workflow merges anything.

A pull request runs its own copy of `proof.yml` and `check-pr-proof.mjs`, so review any diff to them as a change to the gate (`.github/CODEOWNERS`).

### Engine-portable e2e tests

`tests/e2e` runs in Chromium, Firefox, and WebKit (projects in `playwright.config.ts`). `npm run test:e2e` and the required Verify job run Chromium; the `E2E (firefox)` and `E2E (webkit)` CI jobs run the other two on every PR and push to `main` (not required checks). Write each new test to pass in all three, and run it with `npm run test:e2e:engines` (or `npm run test:e2e -- --project=<engine>`) before pushing:

- No DevTools (`newCDPSession`) in specs. For a reader's larger default text size, use `pageAtDefaultTextSize` from `tests/e2e/helpers.ts`, never a root `font-size`, which leaves rem media queries at the initial size. The fixture skips WebKit, which has no such setting, so check the default size in its own test on `page`.
- Move focus with `pressTab(page)` and `pressShiftTab(page)`, never `keyboard.press("Tab")`: in WebKit on macOS, as in Safari, Tab reaches only text fields, selects, and elements with an explicit `tabindex` (it skips links, buttons, and checkboxes), and Option+Tab (`Alt+Tab`) reaches every control. WebKit on Linux tabs to every control, so a plain Tab passes CI and fails on a Mac.
- Firefox with `isMobile` (the phone describes): Playwright 1.64 honours the meta viewport, `tap`, and the `(pointer: coarse)` and `(hover: none)` queries there, but `navigator.maxTouchPoints` stays 0 (Chromium reports 1, WebKit 0, and WebKit's `tap` clicks with `pointerType` `mouse`), so detect touch with those media queries, never with `maxTouchPoints` or a click's `pointerType`. `page.setViewportSize` before the page's first `goto` never returns there, and the test times out. Give the size in the context options (`test.use({ viewport })`, or `pageAtDefaultTextSize`'s options), or resize after navigating.
- `layout-shift` entries exist only in Chromium. Firefox and WebKit accept the observer and record nothing, so a sum of zero there proves nothing: measure positions at every frame (`watchLayout` in `landing.fixture.spec.ts`). Clipboard permission grants differ too, so stub `navigator.clipboard` with `addInitScript`.
- Where an engine truly cannot run a check, skip that test in code with the reason (`testInfo.skip(browserName === "webkit", "<why>")`); never weaken the assertion for every engine.
- CI's Linux fonts (DejaVu) are wider than macOS's: assert fit with `scrollWidth`/`clientWidth`, not pixel widths. A Docker run on the Playwright noble image matching `@playwright/test`, with `fonts-dejavu-core` installed, reproduces CI.

## Conventions

- Prefer small, reviewable diffs. Replace subsystems cleanly rather than layering temporary compatibility code unless `PLAN.md` says otherwise.
- Keep server-side logic in reusable modules under `lib/` so route handlers stay thin and testable.
- Keep external provider adapters behind stable interfaces. No provider-specific response shapes should leak into UI components.
- Sanitize and normalize URLs once, centrally. Never duplicate validation logic in route handlers and UI.
- Never log raw URLs server-side. Log hashes, scan IDs, and result classes only. `/privacy` says what a log line keeps, so a new field needs a sentence there too.
- Default to deterministic test fixtures and mocked provider responses. Do not depend on live third-party services in automated tests. The e2e suite runs fully offline: `SCRUTINIX_TEST_FIXTURES=1` (set by `scripts/run-e2e.mjs`) swaps the analyze orchestrator's providers for the per-hostname scenarios in `lib/server/test-fixtures.ts`.

## Patterns To Follow

- Route handlers should return structured non-stream errors for request validation and rate limiting, then stream scan events for accepted work.
- Keep cache and rate-limit policy explicit in code comments and docs when behavior changes.
- Keep browser automation stable by binding local debug and audit servers to `127.0.0.1` when a tool depends on a fixed host.
- Vercel preview deployments are protected in this project; use `vercel inspect` for deploy verification when anonymous HTTP requests return `401`.

## Anti-Patterns To Avoid

- No new broad state-management layer unless a concrete need appears in `PLAN.md`.
- No silent fallback from provider outage to a malicious verdict.
- No stale documentation drift: if a command, env var, endpoint, or signal contract changes, update `PLAN.md`, `SPEC.md`, `CLAUDE.md`, and user-facing docs in the same workstream.
- No broad shadcnization of branded components; preserve Scrutinix-specific hero, signal, and motion components unless there is a concrete accessibility or maintainability reason to replace them.

## Coordination

- If you spawn subagents, point them to this file plus `PLAN.md` and `SPEC.md` first.

## Learned User Preferences

- `DESIGN.md` and `PRODUCT.md` hold the layout, copy and control rules.
- Leave out redundant captions, eyebrow text and decorative panels.
- Separate adjacent words in the DOM even when CSS lays them out in a grid.
- Keep method/caveat reference content on `/about` (compact definition list or grouped notes), not as a support card grid under the home scanner.
- Prefer non-verbal affordances for common actions when copy would repeat (for example an Enter-style icon on Analyze instead of a separate line saying Press Enter to scan).

## Self-Correction Log

Record a gotcha as a comment beside the code it concerns. Add an entry here only when it has no such place.

- 2026-10-06: Vercel env vars apply only to deployments built after they change; connecting a store (for example Upstash) does nothing until the next deploy. Shared Redis is easiest to prove behaviourally: `x-ratelimit-remaining` keeps counting across a production and a preview request within one minute.
- 2026-10-06: `vercel link` silently pulls the project's env values into a new `.env.local`; delete it afterwards, or use `vercel curl --deployment <url>` without linking to reach protected previews.
- 2026-12-22: Use `import * as z from "zod/mini"` for `lib/domain/schemas.ts`. The first scan waits for these validators. Compare compressed bytes through the first scan as well as the empty page when changing schema imports. Keep eager browser imports of the schemas type-only.
- 2026-10-06: `toBeInViewport()` passes on a one-pixel sliver. A bring-into-view test must start with the target well off-screen after any layout shrink (re-scan from the bottom of a long page) and assert `{ ratio: 1 }`; confirm it fails with the scroll removed.
- 2026-10-24: Presentation that explains a score must be checked against every scorer branch, not the cases someone remembered. The Summary review found two scored findings never mentioned (a chain that timed out after answering, three visible frames); walking every branch (`getScoredFindings` in `tests/unit/summary-questions.test.ts`) found four more. Related traps from the same round: an aggregate label (the ML consensus) says nothing about each member's own reading; a relative age ("issued 2 hours ago") must count from the same moment as the stored ages beside it (`metadata.checkedAt`), not render time; a placeholder sized by character count wraps differently from the text that replaces it, so draw a representative string as invisible generated content; and Chromium drops a trailing space inside an `sr-only` span when copying a selection, so keep separator spaces outside it.
- 2026-10-24: Turbopack splits a shared chunk once it outgrows its size threshold, and two half-chunks gzip worse than one: an identity change added ~2.4 KB of Tailwind class strings to the header/anatomy/strip chunk (45,296 bytes), which split into 17.8 + 29.9 KB and cost +2.0 KB gzip first-load. Pair `npm run check:bundle -- --measure` script lists against the base branch's (a throwaway `git worktree` with an APFS-cloned `node_modules`, `cp -c`) before trimming anything; moving static component layout into `app/scrutinix.css` (`.sx-*`) put the chunk back under the split.
- 2026-10-25: Setting `openGraph.images`/`twitter.images` in the root layout overrides the `app/opengraph-image.tsx` file convention: `twitter:image` on every page, and `og:image` on `/about` and `/privacy`, were the bare `/opengraph-image` with no alt text (only the home's `og:image` got the hashed URL and alt). The layout sets no `images`, so every site preview gets both, and Next copies them to twitter. The `?hash` comes from `app/opengraph-image.tsx`'s own source, not `lib/og/cards.tsx` (a card-only change kept it under Turbopack), and crawlers cache cards by URL. `tests/unit/og-default-card.test.ts` holds the alt to the card's words, so a change of words changes the URL; a purely visual card change does not.
- 2026-10-25: Live scans are the only test of what a provider really answers. Offline tests mocked every TLS probe, so nobody saw that an http:// link's probe opened TLS on port 80, got `ERR_SSL_WRONG_VERSION_NUMBER`, and marked every plain-HTTP scan partial (never cached, a Reference line, "We couldn't check the certificate" under a site that upgrades to valid HTTPS). The TLS check now follows the scan's one shared redirect-chain run to the first HTTPS address; a chain that stays on HTTP asks the link's own 443 (Chrome's HTTPS-Upgrades, on by default, go there first and fall back to HTTP within 3 s), and with no certificate a browser accepts there it is an answer (`ssl.noHttps`), not lost coverage. The same round found copy that only real data shows: raw OpenSSL codes in reasons, rdap.org's own "No RDAP service" 404 read as "no record", a dual-stack 4 A + 4 AAAA answer scored as unusual, and Spamhaus's renamed 127.0.1.2 ("low-reputation domain"). Keep the integration test that drives the real `runSslSignal` (`tests/integration/plain-http-scan.test.ts`), and re-check provider wording against their current docs when touching it.
- 2026-12-25: A project skill for driving the app grew to 8,000 lines: a supervisor for `next dev`, tests of that supervisor, and a second Playwright suite that no pull request check ran. It repeated `tests/e2e` and UI changes kept needing matching edits to it (#107, #110, #112, #127), so it was removed and its few unique assertions moved to `tests/e2e`. Extend that suite before you build another harness. A runner that owns its server for one process needs a free-port check, not locks and ownership proofs.
