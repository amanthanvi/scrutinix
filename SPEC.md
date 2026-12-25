# SPEC.md — Scrutinix

## Current Implementation Notes

- The scanner uses offline fixtures for local verification. Section 8 covers deployment and the storage requirements for rollback.
- Rationale: the audit confirmed meaningful drift between docs and code, including missing batch API support, no test harness, vulnerable production dependencies, missing metadata assets, and misleading error-to-threat behavior.
- Toolchain decision: the current implementation targets `next@16.5.3`, `react@19.3.1`, and Node `24.x` for local development, CI, and Vercel deployment; `@types/node` stays on the same major and a unit guard enforces the contract.
- Native-runtime decision: `package.json` denies `onnxruntime-node`'s install script (`allowScripts`). The npm package already contains the CPU binding and library the classifier loads. On Linux x64 the script only adds about 250 MB of GPU libraries.
- Linting decision: use ESLint 10 directly with peer-compatible Next.js, React, hooks, TypeScript, and JSX accessibility plugins; do not use `next lint` or the ESLint 9-only `eslint-config-next` dependency graph.
- Streaming decision: API responses stream `application/x-ndjson` over `fetch`, not SSE.
- Framework decision: Next.js 16 deprecates `middleware.ts`, so request gating is implemented in `proxy.ts`.
- Provider decision:
  - Keep the public `whois` signal name, but back it with RDAP-style domain registration data where raw WHOIS is unreliable.
  - Treat OpenPhish as a cached community feed, not a per-request live lookup.
  - Run the ML classifier locally: a quantized ONNX transformer bundled under `lib/server/ml/` (urlbert-tiny-v4, Apache-2.0) via `onnxruntime-node` and `@huggingface/tokenizers`, paired with the lexical heuristic scorer. Run the two writings separately, with one CPU thread per inference. Keep the original variable-length inputs and Float32 softmax so the evaluation bar retains its meaning. The earlier hosted Hugging Face inference path was removed after the router endpoint proved unreliable in production.
  - Prefer Upstash-backed rate limiting when configured, but degrade to process-local in-memory limits rather than fail closed when Redis credentials are absent.
  - Accept either `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` or Vercel KV `KV_REST_API_URL` / `KV_REST_API_TOKEN` for shared Redis configuration.
  - URLhaus authorization must use the documented `Auth-Key` header.
  - Use the free OpenPhish community TXT feed for phishing-feed coverage instead of the removed PhishTank path.
  - Extend feed coverage with ThreatFox (reusing the URLhaus `Auth-Key`) and Spamhaus DBL / SURBL DNSBL lookups over plain DNS, treating sentinel/blocked-resolver responses as unavailable rather than clean. With `SPAMHAUS_DQS_KEY` set, query DBL through the Spamhaus Data Query Service (`<domain>.<key>.dbl.dq.spamhaus.net`); every 127.255.255.0/24 answer, including disabled-key codes, is unavailable, never a listing, and so is SURBL's 127.0.0.1 ("access blocked"). A feed that refuses a query with a 200 answer counts as unanswered too, never as no listing. The one refusal that is not lost coverage is ThreatFox's `illegal_search_term` (very short names such as t.co): no rescan can change it, so it is an observation saying the name wasn't checked there. It still isn't an answer when deciding whether every feed failed.
- Runtime decision:
  - Redirect tracing should not fail on invalid certificate chains that are already reported by the SSL signal; trace redirects through Node HTTP(S) GET requests with relaxed certificate validation. Read only the headers of a redirect or a non-HTML response. Read at most 64 KiB, within 3 seconds, of a final HTML page for the page checks.
  - The TLS check reads an https:// link's own host and port. For an http:// link it shares the scan's one redirect-chain run and reads the certificate at the first HTTPS address the chain reaches (http://github.com → github.com:443), the one a visitor's browser checks. A chain that answers and never reaches HTTPS still has the link's own host on 443 in a visitor's path when the link names no port: browsers that try HTTPS first (Chrome's HTTPS-Upgrades, on by default since Chrome 115) ask there and fall back to HTTP when that fails, within 3 seconds. So the check asks too, within the same 3 seconds: a certificate a browser accepts (trusted, or one whose chain couldn't be fully verified) is stated with a note that the link itself stays on HTTP, and the HTTPS question says the site also answers over HTTPS (not that a browser will use it: a site whose HTTPS sends visitors back to HTTP, like http.badssl.com, makes Chrome fall back). Anything else (refused, no TLS, a certificate error, no answer in time), or a link that names its port, has no certificate in its path: the check reports `noHttps` ("This link never moves to HTTPS, so there's no certificate to check."), draws its cell as didn't apply, counts as a check that didn't apply in confidence, and is not lost coverage, so the result stays complete and cacheable. A certificate error there is not scored: the browser falls back to plain HTTP and never meets it. A chain that answered on HTTP and then stopped short reads nothing (it never showed where a visitor ends up); only a chain that never answered falls back to the link's own host on its named port, else 443. A certificate read on another registered domain carries `otherSite` (and a note naming it, never a limitation), its problem and the HTTPS answer name it ("The certificate at landing.example has expired."), and its age is never paired with the link's domain age for the fresh-setup rule. Port 80 is never probed for TLS; a host that answers a TLS hello in plain HTTP (`ERR_SSL_WRONG_VERSION_NUMBER`) is a finding ("The host answered on port N without TLS."), not a probe failure.
  - Resolve registrable domains with the Public Suffix List and private suffixes enabled so reputation, DNSBL, and redirect comparisons preserve tenant boundaries on shared hosting platforms; keep ThreatFox IOC scoring bound to the exact scanned hostname so sibling tenants cannot contaminate one another, and let a ThreatFox URL IOC convict only that exact URL - elsewhere on the host it corroborates at host-level weight, so path tenants on shared hosts (github.com) cannot contaminate one another either. On known path-tenanted platforms (`lib/domain/shared-platforms.ts`) host-level listings from any feed are recorded as observations and only exact-URL evidence scores; such hosts also get no registration-age discount and no clean-feed confidence credit. Transient DNSBL self-test failures are retried after a minute rather than cached for six hours.
  - Treat Public Suffix List updates as security-sensitive data changes: every private rule changed by the adopted `tldts` release must have an explicit registrable-domain regression case.
- Testing decision: harness-first is required; Vitest, MSW, Playwright, and Lighthouse land before large feature clusters.
- Tooling decision:
  - Replace `@lhci/cli` with a direct `lighthouse` + `chrome-launcher` script so the verification path does not carry stale vulnerable transitive dependencies.
- UI decision:
  - Preserve the custom Scrutinix visual identity, but standardize reusable controls on selective shadcn/ui primitives with Tailwind v4 CSS variables, `next-themes`, and `sonner`.
  - Treat the pulled shadcn preset `b1D24VYe` as the actual public-site baseline: neutral `radix-mira` tokens, compact controls, and small radii adapted into Scrutinix-specific layouts instead of a loose visual interpretation.
  - Restore dark/light theme support through the shared semantic token layer in `app/globals.css` while keeping `app/scrutinix.css` for the branded motion/effects layer.
  - When a theme toggle sits inside a server-rendered header, gate any `resolvedTheme`-dependent icon or label behind a mount-safe client snapshot to avoid hydration mismatches.
  - The header carries the lighthouse, wordmark, About and Privacy links, and theme switch. The opening view offers Single and Batch modes. Show the outside-service notice when the visitor opens Public links only or enters a link. Keep the notice in the accessible description of the submit action. The visitor can review the address and expand the private-link examples. Never show a threat level for an unchecked link.
  - Keep the scanner in one centered column. The question “Is this link what it says it is?” leads into a `47.5rem` form. Batch and initial history share this measure. The first scan folds the submitted field and puts Check another link beside Download, Share and Re-scan. Keep unsent drafts visible. A `52rem` report leads with the verdict, instruction and useful finding, followed by one highlighted address. Keep warnings visible. Open 8 checks for the labeled threat score and confidence where applicable, numbered index, five Summary answers or eight Full rows, and verdict details. Open a question for numbered sources and explanation. Fold history below fresh reports.
  - The harbor illustration and high clouds or stars follow the day or night theme and leave open sky behind the report. Use Newsreader for the question, verdict and section headings, system sans for instructions and answers, and system mono for URLs and data. Mark the registered domain in gold. Use color on the verdict word. A Safe look-alike uses caution ink. Honor reduced motion and forced colors. About and Privacy highlight the current section in a sticky index on wide screens and a sticky “On this page” disclosure on narrow ones. Expanded Full rows link directly to their scoring rules. Summary emphasizes citations that contributed to the score.
  - Shared result links (`/?shared=…&sig=…`) carry an optional eight-severity signature and preview through a per-result image (`/og/result`), rendered from the link's own payload and never stored. The server builds the payload for every streamed result and signs it (HMAC-SHA256 over `"scrutinix-share-v1\n" + payload` with `SHARE_SIGNING_SECRET`, base64url); the page, its metadata, and the image state a verdict only for a payload that verifies. Unsigned, tampered, or unverifiable links (including links shared before signing, which change behaviour and now open neutral) keep the site's default title, description, and card, and open a neutral "Check this shared link yourself" view with Scrutinix's own link anatomy and "Scan this link". A signed Safe look-alike previews as "Look-alike of <brand>: <domain> — Scrutinix", never "Safe". The payload also signs the verdict's `basis` (`lib/domain/verdict-basis.ts`: the confidence label, whether the engine scored nothing, partial coverage, and a confirmed reputation hit), the facts the instruction is worded from, never the wording itself, so the shared band, the page description, and the card state the instruction the sender's band showed ("Looks safe to open.", "Don't open this link — it's a known threat."); a payload signed before the basis existed, or with a malformed one, keeps the hedged instruction ("Probably safe — still check who sent it.", a plain "Don't open this link."). Shared results omit any comparison the sender entered. When the sender's browser couldn't load its look-alike check ("Unconfirmed", "Check the link's address before you open it."), the recipient gets Scrutinix's own server-side check of the address instead. The shared band leaves out a summary that only repeats its instruction ("No check flagged this link." under "Looks safe to open."), as the sender's band does. The basis adds about 170 characters to a link. A signed result is shown for 72 hours after its check (`SHARE_MAX_AGE`); older ones open the same neutral view, saying the shared result is more than 3 days old. The image route has its own rate-limit tier (30/min, 600/day per IP) and renders payloads up to 6,000 characters; larger, invalid, or unverified payloads redirect to the default card.
  - Each numbered check prints its state beside the mark. The control name includes both visible lines and the accessible description supplies the detailed finding. Strip states are distinguished by shape as well as colour (flagged solid, caution hatched, found-nothing a thin dash, partial a short centered block, failed outline, didn't-apply dashed, running empty). Empty history draws nothing; the `Scan history` region stays as an empty landmark.
  - Anatomy on paste: as soon as the Single field holds a valid web link that isn't already on screen, the form shows the address with the registered domain highlighted and the parts labelled on request using Link parts. Keep any look-alike warning visible before submission, plus a quiet "Expecting a particular site?" field that compares a typed domain or link with the registered domain in the browser (an IP link's typed address is compared with its address directly) ("Matches paypal.com." / "This link belongs to secure-login.xyz, not paypal.com."; on a look-alike, whose anatomy already states the owner, the typed domain it spells out gets "No. The link only spells out paypal.com." and any other "No. This link doesn't belong to google.com.", so the owner is stated once); a brand name, in any script ("Сбербанк"), is never confirmed or denied (we don't know which domains a brand owns: live.com is Microsoft's), only answered with whose site it is and a request for the address; nothing is sent. Screen readers hear each part after its caption ("Registered domain: secure-login.xyz"), and a typed fragment ("#/login") shows in the page part though it is never scanned. Once that link's scan or result is on screen, the result's own anatomy takes over.
  - A paste into an empty or selected Single field can extract one explicit HTTP(S) link from up to 16,384 characters of prose locally. An untouched page also accepts a paste. Never auto-submit. Preserve multiline lists for Batch review and reject internal whitespace in submitted URLs. Encoded spaces still work. Warn about possible one-time links before Single, Batch or shared scans.
  - Keep the comparison across mode changes and Back. A submitted comparison is bound to the exact normalized URL in this visit. When the site differs, a Safe result without a look-alike reads “Different site” with the expected address and a caution. If a look-alike imitates a different site from the one the visitor expected, retain both warnings. Keep the score in the details. A name alone cannot establish a mismatch, even one with a dot in it (E.ON): an address typed without `https://` needs an ending sites really use. Exclude the comparison from requests, stored results, downloads and shares.
  - Editing a different link folds the old report behind its address and Show report. A late finish must leave the draft and focus alone. Explicit report selection and Re-scan still open it. If the visitor scrolls to the checks while waiting, preserve their position on completion. When the redirect check finishes on another host, state the destination and which link the threat lists check. If a redirect times out or points to an unchecked address, including an automatic page forward, warn beside the verdict and keep Safe advice provisional in the report and newly signed shares. A page reloading its own URL adds no destination. This uses the existing partial basis flag without changing the scan score or cache policy.
  - Each shared scan action shows the notice about visits and outside services and refers to it with `aria-describedby`. Show the signed evidence time before the fresh scan action.
  - A shared result opens recipient-first: the verdict or neutral message, its link anatomy and (when signed readings are available) the 8 checks disclosure come first, then the scan form under a "Check another link" heading (an `sr-only` h1 "A link shared with you" replaces the hero headline). In Single a fresh scan replaces the band in place above the form. Batch places its editor above the rows. Once a result (a fresh scan, or one opened from history or a batch) replaces what the page opened on, `history.replaceState` drops `shared`, `sig`, and `url` from the address (other parameters stay), so a reload never reopens the stale share. A `?shared=` link whose URL fails `normalizeUrlInput` (private, local, or otherwise unscannable host) opens nothing, signed or not.
  - **`?url=` contract:** `/?url=<link>` fills the Single field with the link as `normalizeUrlInput` normalizes it (on the server) and focuses Analyze (not the field, so a phone keyboard never covers the link taken apart below it); it never starts a scan. The server includes the prefilled link's anatomy in the first render. Edits and expected-site comparisons use the browser's parser. The page's status region says once that a link was filled in ("Link filled in: <host>. Press Analyze to check it.", with the ownership sentence before "Press Analyze" when the link spells out another site), since a screen reader's own reading of a new page can move focus away from Analyze (VoiceOver in Safari does), and the same words sit in reading order before the tabs while the link waits untouched, since that page read can also talk over the announcement. A missing, invalid, or unscannable value prefills nothing and shows no message. A `?shared=` link outranks it. This is what bookmarklets, the iOS Shortcut, and the share target's redirect use, so every way a link reaches Scrutinix behaves the same: filled in, focused, taken apart (anatomy on paste), and checked only when the visitor taps Analyze.
  - **Share-target contract:** `public/site.webmanifest` declares `share_target` → `POST /share`, `application/x-www-form-urlencoded`, params `title`, `text`, `url`. `app/share/route.ts` reads at most 16 KiB, counted as the body streams (a declared `Content-Length` over the limit is refused unread, a missing one is fine, and a body that runs past the limit is cancelled and dropped whole whatever its header claimed), parsing urlencoded or multipart from those bounded bytes only. It takes the first http(s) link: the whole `url` field (normalized as written, punctuation included), then `text`, then `title` (Android usually leaves `url` empty and puts the link in `text`); a `text`/`title` that is one link and nothing else is taken whole, and only a link inside prose is extracted (`'` allowed inside it) ending at Chinese or Japanese punctuation, which no space follows (an ideographic full stop inside the site name stays, since browsers read it as a dot), with trailing sentence punctuation and unpaired closers trimmed (in one linear pass: each kind's spare closers are counted once, so a 16 KiB run of `)` costs microseconds, not a rescan per closer). The link is normalized centrally (the 2,048-character limit holds for the normalized link, so a link of non-ASCII characters that grows past it when percent-encoded is refused here, not dropped later by the page) (a first link that can't be checked yields none), and answers `303` to `/?url=<link>`. With no link it can fill in (none in the text, a first link that can't be checked, or a body over the limit) it answers `303` to `/?nolink=1`, a flag that carries nothing from the shared text: the home page draws one quiet line under the form, "We didn't find a link to check in what you shared." (Muted Ink, not an error; worded so it stays true when there was a link that can't be checked), says it once through the page's polite status region (the line itself stays in reading order), fills in nothing, moves no focus, and starts nothing. The line goes for good once the visitor types or pastes (Single or Batch), scans, or taps Analyze on an empty field (whose own error then says it, so the page never says it twice), and the flag leaves the address with the other launch parameters when a result lands (until then a reload shows the line again, as a reload of `?url=` fills the field again); a `?shared=` or `?url=` that resolves outranks it, and a plain `/` (or `GET /share`) never shows it. It keeps nothing else from the shared text and logs nothing. It sets no cookie and starts nothing, whoever posts: the share sheet's own POST (`Sec-Fetch-Site: none`), a form another site posts, and a request without the header all get the same redirect, which only prefills (the `?url=` contract). Every `/share` response is `Cache-Control: no-store`. `/share` has no rate-limit tier: it reads at most 16 KiB, makes no outbound call, and stores nothing; the scan a visitor then starts is metered by the scan tier. No service worker: Chrome has not required one for installing from the menu since 108 on Android and 112 on desktop.
  - Look-alike detection tests every contiguous run of two or more subdomain labels; a two-letter country-code run counts only for a listed brand, so regional and tenant hosts (`acme.us.auth0.com`) are not called impersonations, and a one- or two-letter name counts only under `.com`, `.co.uk` and their like (`x.com`, `hp.com`, not `qa.net`). The login name before `@` is read the same way on any host, an IP address included, whatever surrounds the domain in it (`www.paypal.com%2Fsignin@…` counts; an email address used as a login doesn't). Presentation only: the stored verdict and score are unchanged, but a Safe look-alike is shown as "Look-alike" on the band, history and batch rows, announcements, and share cards, with its own verdict and score stated in the verdict details. Detection runs in the browser on a lazily loaded Public Suffix List parser (the server's anatomy for shared links). Until it loads, a Safe result is not stated: the band holds in its Checking state, rows show "—", and the announcement waits; other verdicts show at once. If it fails to load (after one retry), a Safe result reads "Unconfirmed" everywhere the word appears, with no score, "Check the link's address before you open it.", and a note that the address couldn't be checked.
  - Sans-serif typography is the default reading mode; mono is reserved for telemetry, timings, hashes, and other code-like labels.
  - The header, share cards and icons use the lighthouse from `lib/brand-mark.ts`. Regenerate the favicon and manifest icons with `npm run icons`. The opening scanner preloads the sky and harbor alongside the stylesheet when forced colors are off. Shared visits skip these assets. The default preview reads `public/harbor.svg` and the verified result image reads `public/waterline.svg`. The eight-cell strip remains an evidence key on reports, saved rows and verified result images.
- Verdict decision:
  - Clean verdict confidence must be capped when a primary reputation source such as VirusTotal, Google Safe Browsing, or threat feeds does not complete, even if the remaining signals stay clean.
- Provider decision: an uncached VirusTotal report lookup uses the primary URL report endpoint only; domain enrichment is not fetched (it would spend two of the free tier's four requests per minute), and its never-filled schema field and scoring path were removed. Per-engine evidence lists engines that flagged the link first (malicious, then suspicious); engines that found nothing are dropped from both report and fresh-analysis results.
- Evidence decision (P29.2a): the Full view surfaces data the checks already collect (DNS CNAME targets, nameservers, a TXT count naming recognised kinds, certificate expiry/TLS version/self-signed/shortened SHA-256, iframes and password-receiving hosts, feed listing times, a VirusTotal engine breakdown). Two cheap facts are kept that providers used to drop: the hosting network (Team Cymru IP-to-ASN over DNS, `dns.hosting`) and feed listing dates (`threatFeeds.matches[].listedAt`). Both are evidence only: no scoring path reads them.
- Redirect decision: once the five-response redirect budget is exhausted, retain the last probed URL as the final URL and report the unprobed next location only as hop metadata.
- Security decision: generate per-request nonce CSP in `proxy.ts` via `lib/server/csp.ts`; keep the remaining browser-hardening headers in `next.config.ts`.
- Verification note: the shipped baseline passed lint, format, typecheck, unit, integration, E2E smoke, production build, audit, and Lighthouse; current P21 revalidation and review status are tracked in `PLAN.md`.
- Documentation decision: `PLAN.md` is the live execution source of truth; keep it aligned with `SPEC.md`, `CLAUDE.md`, and `AGENTS.md` whenever architecture or delivery status changes.

## 0) Metadata

- **Title:** Scrutinix
- **Owner (DRI):** Aman Thanvi (@amanthanvi)
- **Stakeholders:** Aman Thanvi
- **Status:** Deployed on Vercel preview and production
- **Last updated:** 2026-10-06
- **Shipping model:** Continuous delivery
- **Links:** [GitHub](https://github.com/amanthanvi/scrutinix)

## 1) Executive Summary

### 1.1 What we're building

A modern web-based URL threat analyzer that evaluates URLs against multiple security signals — VirusTotal engines, ML model ensemble, threat intelligence feeds, SSL/WHOIS/DNS enrichment, redirect chain analysis, and Google Safe Browsing — and presents results in a polished, progressive-detail interface.

### 1.2 Problem statement / why now

Users routinely get dropped between disconnected reputation checks, browser
warnings, and raw infrastructure lookups when they need to judge a suspicious
link quickly. Scrutinix exists to turn that fragmented workflow into one
streamed, evidence-first analysis surface with clear verdicts, explicit caveats,
and privacy-aware defaults.

### 1.3 Success metrics (measurable)

- **Primary KPIs:**
  - Time to first streamed evidence stays under 10 seconds for standard scans
  - GitHub stars > 50 within 6 months of launch
  - Clean Lighthouse score (Performance > 90, Accessibility > 95)
- **Guardrails:**
  - API quota usage stays within free-tier limits under normal usage
  - Zero known security vulnerabilities in dependencies on the default branch
  - Full test pyramid passing in CI
- **"Done means":**
  - A user can paste any URL, see a streaming multi-signal threat report within
    10 seconds for first evidence, toggle between summary and full report
    views, run batch scans concurrently, and export history without needing an
    account

### 1.4 Non-goals / out of scope

- **No accounts/auth** — anonymous, stateless on the server
- **No real-time monitoring** — point-in-time analysis only, no alerting or continuous scanning
- **No browser extension** — web app only
- **No CLI tool** — no standalone CLI or third-party API access
- **No native mobile app** — a responsive, installable web app. The phone share sheet is in scope: the installed app is a Web Share Target on Android (and ChromeOS), and on iOS a Shortcut anyone can build from the README's steps opens `/?url=` (the site itself never mentions installing)
- **No paid tiers** — fully free, open-source

## 2) Users & UX

### 2.1 Personas / segments

| Persona         | Description                                                        | Needs                                                                      |
| --------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **Casual user** | Non-technical person who received a suspicious link via email/text | Quick, clear verdict: "Is this safe?" with plain-language explanation      |
| **Power user**  | Developer, security enthusiast, or IT professional                 | Full signal breakdown, raw engine results, batch scanning, exportable data |

Both personas use the same tool. A **view mode toggle** (Summary / Full Report) adapts information density without requiring separate interfaces or authentication.

### 2.2 Primary flows

**Flow 1: Single URL Scan**

1. The first screen shows the question, Single and Batch tabs, the field and Analyze.
2. Type, paste or try the example. Review the highlighted domain and public-link notice. Choose Analyze to submit.
3. The submitted editor folds. Open **8 checks** to follow each reading as it arrives. The verdict replaces Checking in place. Cancelling or losing the stream removes unfinished readings, including on a shared page.
4. The result shows the instruction and a concise finding when useful. Open **8 checks** for the score where applicable and the evidence. Summary answers five questions. Open one for numbered sources or choose Full for detailed findings. Download, Share and Re-scan sit above the verdict. **How we reached this verdict** includes Scoring.
5. Check another link opens the field with the submitted link selected. Opening a saved report or re-scanning preserves any unsent draft. Keep that draft distinct from the link the report describes.
6. Browser Back from About or Privacy restores the last scanner visit in this document, including a report that replaced an incoming share or prefilled link. Keep one visit in tab memory. Restore results, drafts, whether checks are open, the evidence view and the history filter and page without replaying requests or saving history again. Leaving a running batch stops unfinished checks. A reload, fresh navigation or incoming shared link starts independently. The reading pages’ Check a link action focuses a fresh editor. Undo for cleared history remains available in this tab until a reload or a new save.

**Flow 2: Batch Scan**

1. Choose Batch or paste multiple links into Single. Fill only an empty batch draft automatically and wait for submission. Each line can hold a web link, up to 10 links in total.
2. Select the first invalid line or the first excess link and name its line number, including any blank lines. Run valid submissions with the existing concurrency limit.
3. A submitted list folds into an Edit control. Each row shows its own progress and verdict. A failed URL leaves the other checks running. Cancellation returns focus to Start batch.
4. Select a completed row to open its report in Single. **Back to batch results** focuses the originating row by position, including duplicate URLs. Preserve edits and distinguish the submitted list from an unsent draft.
5. Export the completed rows as CSV or JSON beside the results. The public-link notice stays visible for the next batch. Local history folds beneath the list and keeps its filter and page.

**Flow 3: History & Export**

1. IndexedDB keeps the latest result for each normalized URL on this device.
2. History folds below a fresh report. When open it shows ten scans per page, newest first. If a saved time is missing or invalid, use the scan's completion time. If neither time is usable, show "Undated" and place the scan after dated entries. Newer and Older appear when there is more than one page. Changing the filter returns to the first page of matches.
3. Open a saved result to see its evidence time, when available. Back to history restores the original row when it is still present. Choose Re-scan to check the link again.
4. Export all matching scans as CSV or JSON, including matches on other pages. Clear all asks for confirmation and clears the whole history, even with a filter. Undo lasts until a new result is saved in this tab or the page reloads.

### 2.3 UX states checklist

- **Loading/streaming:** The folded 8 checks control shows live state marks. Opening it reveals the numbered checks and their readings. Reserve space for the verdict, instruction and action or finding through the transition from Checking. Allow room for extra warnings and long destinations. Test the closed and open views in `tests/e2e/landing.fixture.spec.ts`. A transform-only progress line shows aggregate completion; the polite live region says once that the scan started ("Checking the link: 8 checks running.", not each finished check) and, on completion, the host, verdict, score, and instruction ("Result for evil.example: Malicious, 73 out of 100. Don't open this link."), and empties a few seconds after each message so a reader moving down the page doesn't meet it before the band; reopening a stored result re-announces it
- **Verdict:** every verdict shows one imperative line under the verdict word (Malicious/Critical "Don't open this link.", Suspicious "Don't sign in or enter payment details here.", Critical adds "— it's a known threat" only when a reputation source confirmed it, Safe "Looks safe to open." or, when confidence is below high, coverage was partial, or minor warning signs turned up, "Probably safe — still check who sent it.", Unknown "We couldn't check this link — treat it as unsafe.", Error "The scan failed — try again."). Unknown and Error show no score. Use the summary to give the main finding once. Omit it when it repeats the instruction, a qualification, the destination or the open evidence. It stays in the data for shares, exports, and history search. Reasons live under Details ("What we found"); Caveats lists only real limitations, and "Why {level} confidence" names shortfalls by check rather than restating the check count. Unknown says its cause once: "The site didn't respond, so we couldn't look at the page itself."
- **Empty:** Analyze stays enabled. An empty submit shows “Paste a link to check.” **Try an example** fills a reserved example address, focuses Analyze and highlights `example.org` locally. It sends no scan request. **Paste** appears when clipboard reads are available. An empty or blocked read explains what happened. A late read cannot replace an edit. **Clear link** returns focus to the input. The visible note says a scan visits links and may send them to outside services. **Public links only** expands the examples of links to keep private.
- **Error (partial):** Failed or non-applicable sources show their reason as the row's finding. Verdict is computed from available data, safe-result confidence is capped when primary reputation coverage is missing, one caveat line names the checks that limited coverage ("VirusTotal didn't finish."; absent when every check ran in full), and the user can rerun the full scan from the primary controls
- **Error (total):** The band reads "Error" with "The scan failed — try again." and offers "Try again" where Cancel stood. Open 8 checks for the failure details. The rows show distinct reasons with each check. If every check failed for the same reason, show "All failed" once above their numbered names and give any specific reason once. Each focused row still announces its reason. The scan reference appears in the verdict details.
- **Offline/degraded:** N/A (server-side tool, requires network). Client-side history remains accessible offline via IndexedDB
- **Accessibility:** WCAG 2.1 AA compliance. Semantic HTML, ARIA labels on interactive elements, skip-to-content navigation, 44x44 touch targets, sufficient color contrast, stable focus indicators, and screen reader friendly status announcements

### 2.4 View modes

| Mode            | Content                                                                                                                                                                                                                                                                                                                                                                        | Target                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| **Summary**     | Open 8 checks for five plain questions in fixed order (see §2.5), each with a visible answer. Open a question for numbered sources, supporting details and any disagreement. Copy and screen readers keep the source names. Error results show the eight rows instead, with no Summary/Full switch (they have one view); legacy records and shared snapshots show no questions | Casual users, quick checks |
| **Full Report** | All eight signals in fixed-order disclosure rows, with engine results, classifier details, WHOIS/SSL/DNS evidence, redirect hops, and threat-feed matches                                                                                                                                                                                                                      | Power users, investigation |

### 2.5 Summary questions

`lib/domain/summary-questions.ts` builds every Summary string. Fixed order and a fixed mapping, so each check is cited by exactly one question:

| Question                 | Checks cited                                   | Answers with                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has it been reported?    | VirusTotal, Google Safe Browsing, Threat Feeds | Who lists it and how many engines ("7 of 70 VirusTotal engines…"), feed wording via `feed-copy.ts`, listing age when known; "Not on any list we checked." only when all three answered cleanly; names any list that couldn't be checked; a host listing set aside on a shared host is said, never read as clean                                           |
| Where does it lead?      | Redirect Chain (including the final page)      | The final site when its registered domain differs and the redirect count, sites passed through, plain-HTTP legs, password forms that send elsewhere, hidden frames and hard-to-read code, three or more frames; "couldn't reach" only when nothing answered, and a chain that stopped partway keeps the hops it saw with the destination left unconfirmed |
| Any other warnings?      | Link Pattern Model, Domain Registration        | The link pattern model's and structure checks' readings, each from its own label (agreement only when they match), their combined reading when it differs, and the registration age                                                                                                                                                                       |
| Does HTTPS make it safe? | TLS Certificate                                | Always "No." first, then the certificate state and the leaf certificate's age ("This certificate was issued 2 hours ago", never "first"); plain HTTP or no TLS said plainly                                                                                                                                                                               |
| What does DNS show?      | DNS Profile                                    | Unusual records, and the hosting network ("network AS64500 EXAMPLE-NET, registered in NL", never "located in")                                                                                                                                                                                                                                            |

- A question is pending until every check it cites lands; for a link that starts on plain HTTP, the HTTPS question also waits for the redirect chain, so it never changes from "isn't encrypted" to "moves to HTTPS". Its placeholder holds room shaped like a typical clean answer (`PLACEHOLDER_SHAPE`, drawn as invisible generated content under "Checking…"), so in the common case (a clean link) no later heading moves as answers fill in. Longer findings and hostnames can still expand a row as the individual checks arrive.
- An expanded question explains any disagreement once the relevant checks have answered. This covers clean lists on a domain under 7 days old ("Blocklists usually lag new sites by a day or two; this one is 3 days old."), a list hit while VirusTotal shows fewer than 5 engines (unless every dated listing is over 7 days old), the link pattern model or structure checks flagging a link every list passed (naming whichever flagged it), and a VirusTotal conviction no list shares.
- Keep missed checks, threats and scored findings in the visible answers. Open a question to read routine certificate dates, network registration or which lists returned no match alongside a hit. The certificate's age was already scored before them by one existing rule, a certificate under 7 days old on a domain under 30 days old (+12, "a brand-new certificate on a brand-new domain"); the HTTPS question's why names that pairing when it applies, unless a certificate error (also scored) takes the why. A plain-HTTP link that moves to HTTPS states the certificate read where it does; one that passes through HTTPS and ends on HTTP says so and states that certificate; one that stays on HTTP says it isn't encrypted, or, when its site presents a certificate a browser accepts on 443, that it stays on plain HTTP though its site also answers over HTTPS, and states it; one whose chain never answered still states a certificate the host's own TLS port presented. The questions read the signals only, never `threatInfo.scoredSignals`, so a weak scored hit under a Safe verdict is never called a threat report.
- Every finding the engine scores is named by the question citing its check, and a page finding the engine doesn't count (one sign of hard-to-read script, fewer than three visible frames) isn't raised; `tests/unit/summary-questions.test.ts` walks every scorer branch (`getScoredFindings`) and fails on an unnamed finding or a scorer with no Summary wording. The thresholds the questions name are shared with the engine (`lib/domain/signal-severity.ts`).
- Relative ages of what was seen ("issued 2 hours ago", "listed 6 hours ago"), in Summary and in Full's rows alike, count from the result's check time (`metadata.checkedAt`, else `completedAt`), the same moment as the stored domain age, so reopening it later reads the same; a streaming scan counts from its server start time. An expiry already past at the check counts from the check too; one still ahead counts from now. Whether a VirusTotal analysis is still current (30 days) is judged at the same check time everywhere: by the verdict engine (a cache hit re-derives its verdict as of the original check), the coverage caveat, the band's "known threat", and Summary's "Has it been reported?" and DNS answers.
- Question text wraps anywhere, so a long hostname breaks rather than widening a phone screen, and is never truncated. A sources line copies and reads as "Sources: VirusTotal, Safe Browsing, Threat feeds" (an `sr-only` plain list); the numbered names are visual (`aria-hidden`, not selectable).
- The link anatomy states the owner and any look-alike; no question repeats them, and the anatomy draws no check's facts, which the evidence below states (so nothing under the band collapses when the verdict lands).
- Unknown results get questions with honest "couldn't reach" answers. A strip cell moves focus to the question citing its check (Summary) or opens its row (Full).

## 3) Functional Requirements

### Core Analysis

- **FR-1** MUST accept a single URL input, validate it, and return a multi-signal threat analysis
- **FR-2** MUST query VirusTotal API and return engine-level detection results
- **FR-3** MUST run URL through multiple ML classification models and aggregate predictions
- **FR-4** MUST check URL against threat intelligence feeds (URLhaus, OpenPhish, ThreatFox, and DNSBL sources)
- **FR-5** MUST check URL against Google Safe Browsing API
- **FR-6** MUST perform SSL certificate analysis (issuer, validity, expiry, chain trust)
- **FR-7** MUST perform WHOIS lookup (domain age, registrar, registration date)
- **FR-8** MUST perform DNS analysis (record types, anomalies, MX/A/CNAME)
- **FR-9** MUST trace HTTP redirect chain (hops, final destination, status codes) and associate password inputs with their submitting form and viable `formaction` overrides before scoring cross-origin credential posts
- **FR-10** MUST compute an overall threat verdict from all available signals

### UX & Presentation

- **FR-11** MUST display results in a streaming fashion — each signal populates as it resolves
- **FR-12** MUST provide Summary / Full Report view toggle
- **FR-13** MUST show partial results when some sources fail, with clear signal-level status messaging and a full-scan rerun path
- **FR-14** MUST support batch URL analysis (up to 10 URLs, concurrent processing)
- **FR-15** MUST show batch results as a grid with per-URL drill-down and per-URL error isolation

### History & Export

- **FR-16** SHOULD persist scan history in IndexedDB with search/filter across every verdict, including unreachable-host `unknown` results, keeping one entry (the latest scan) per normalized URL
- **FR-17** SHOULD support CSV/JSON export for individual and batch results
- **FR-18** SHOULD export every matching scan across pages and let people undo a confirmed clear without overwriting newer results from another tab

### Polish

- **FR-19** MUST support dark and light themes
- **FR-20** MUST be responsive (mobile-friendly)
- **FR-21** SHOULD include educational content about URL threats
- **FR-22** SHOULD surface lightweight trust/privacy/methodology context on the public site
- **FR-23** MAY include shareable result links (URL-encoded state, no server persistence). A shared link MUST state a verdict only when it carries the server's signature of its payload, and SHOULD open recipient-first (the shared result, then "Check another link")
- **FR-24** SHOULD accept links from outside the page: `/?url=` and the installed app's share target fill in the Single field and wait. A scan MUST NOT start without the visitor's own tap (Analyze, or a re-scan button); nothing scans on arrival. A share with no link to fill in SHOULD say so in one quiet line rather than land silently

## 4) System Design

### 4.1 Architecture (components + boundaries)

```
┌──────────────────────────────────────────────────────┐
│                 Next.js Request Proxy               │
│  proxy.ts                                           │
│  - IP-based rate limiting                           │
│  - fast rejection for abusive API traffic           │
└──────────────────────────────────────────────────────┘
                         │
┌──────────────────────────────────────────────────────┐
│              Next.js App Router (Node)              │
│  - RSC pages and metadata routes                    │
│  - POST /api/analyze                                │
│  - POST /api/analyze/batch                          │
└──────────────────────────────────────────────────────┘
                         │
┌──────────────────────────────────────────────────────┐
│            Analysis Orchestration Layer             │
│  - URL normalization and private-network rejection  │
│  - parallel signal execution                        │
│  - cache short-circuiting                           │
│  - verdict aggregation and safe logging             │
└──────────────────────────────────────────────────────┘
                         │
┌──────────────────────────────────────────────────────┐
│                    Signal Sources                   │
│  VT | ML ensemble | GSB | Threat feeds | SSL |      │
│  WHOIS/RDAP | DNS | Redirect chain                  │
└──────────────────────────────────────────────────────┘
                         │
┌──────────────────────────────────────────────────────┐
│                  Client Experience                  │
│  - single-column server-rendered shell               │
│  - streamed verdict + Summary/Full signal rows       │
│  - batch result list                                 │
│  - in-flow IndexedDB history, export, re-scan, undo │
│  - theme toggle, share links, trust routes           │
└──────────────────────────────────────────────────────┘
```

### 4.2 Data model (schemas + invariants)

**AnalysisResult** (core response object):

```typescript
interface AnalysisResult {
  id: string; // unique scan ID (UUID)
  url: string; // normalized input URL
  verdict: Verdict; // computed overall verdict
  signals: SignalResults; // per-source results
  threatInfo: ThreatInfo | null; // null only when no check succeeded (verdict 'error')
  metadata: ScanMetadata; // startedAt, completedAt, checkedAt, cache hit, etc.
  share?: ResultShare; // signed share-link parts, added to streamed results
}

type Verdict =
  "safe" | "suspicious" | "malicious" | "critical" | "unknown" | "error";

interface SignalResults {
  virusTotal: SignalResult<VirusTotalData>;
  mlEnsemble: SignalResult<MLEnsembleData>;
  googleSafeBrowsing: SignalResult<GSBData>;
  threatFeeds: SignalResult<ThreatFeedData>;
  ssl: SignalResult<SSLData>;
  whois: SignalResult<WHOISData>;
  dns: SignalResult<DNSData>;
  redirectChain: SignalResult<RedirectData>;
}

type SignalStatus = "pending" | "success" | "error" | "skipped";

interface SignalResult<T> {
  status: SignalStatus;
  data: T | null;
  error: string | null;
  durationMs: number;
}
```

**Evidence-only fields** are optional and never scored. Use `z.catch(z.optional(schema), undefined)` so older cached results, history and shared payloads still load.

```typescript
interface DNSData {
  // ...addresses, cnames, mx, txt, nameservers, reverseHostnames, anomalies, observations
  unanswered?: string[]; // record types ("MX", "PTR") whose lookup got no answer, so an empty list isn't "none"
  warnings?: string[]; // lost coverage: set only when no address was found and an A or AAAA lookup got no answer
  hosting?: {
    ip: string; // first public IPv4 resolved, else the first global unicast (2000::/3) IPv6; mapped/NAT64 forms never queried
    asn: number | null; // integer 1–4294967295; null = Team Cymru answered NXDOMAIN: no network routes the address. A missing or invalid asn drops `hosting`
    asName: string | null; // "EXAMPLE-NET" (country suffix dropped)
    prefix: string | null; // most specific announced prefix
    registeredCountry: string | null; // the AS record's registry country only (null if that lookup failed; the prefix's country, which can differ, is never substituted); worded "registered in", never "located in"
  };
}

interface ThreatFeedMatch {
  // ...feed, matchedUrl, detail, confidence, matchType, listedElsewhereOnHost
  listedAt?: string; // ISO; URLhaus date_added (exact URL) or ThreatFox first_seen; unset for OpenPhish and DNSBLs
}
```

`hosting` is unset when there is no public address, the lookup timed out or failed, or the answer was malformed; that never fails the DNS signal or marks the scan partial. A record lookup that gets no answer (a timeout or SERVFAIL, not "no such record") is listed in `unanswered`, and its row reads "Couldn't check", never "None". It marks the scan partial, through `warnings`, only when no address was found and an A or AAAA lookup got no answer. CNAME, MX, NS, TXT and PTR feed no score, and AAAA alone often times out behind a working site, so those leave the result complete and cacheable. Private, reserved, and documentation addresses are never queried.

**Invariants:**

- `id` is unique per scan (not per URL — rescanning generates new ID)
- `verdict` is always computed from available signals, never null
- `signals` always contains all 8 keys, even if `status: 'error'`
- The times in `metadata` are server-generated, never client-provided

### 4.3 Interfaces / API contracts

**POST /api/analyze**

```
Request:  { url: string }
Response: ReadableStream<AnalyzeEvent>

AnalyzeEvent: { type: 'scan_started', scanId: string, url: string, cached: boolean, startedAt: string }
            | { type: 'signal_result', name: SignalName, result: SignalResult<T> }
            | { type: 'scan_complete', result: AnalysisResult }
            | { type: 'scan_error', error: ApiError }
```

Both routes send newline-delimited JSON (`application/x-ndjson`), one event per line. Ignore `{ type: 'keepalive' }` lines.

**POST /api/analyze/batch**

```
Request:  { urls: string[] }  // max 10
Response: ReadableStream<BatchUpdate>

BatchUpdate: { type: 'url_complete', index: number, url: string, result: AnalysisResult }
           | { type: 'batch_complete', results: AnalysisResult[] }
```

Batch streams also emit `batch_started`, `url_started`, and `batch_error`, with a concurrency limit of 3 URLs in flight. By default, `batch_complete.results` contains every result in input order. With `?results=stream`, each result travels once in its `url_complete` event and `batch_complete.results` is empty. Use the zero-based `index` to restore input order. The app keeps the first result for each input position, unless its address is another submitted link’s. A differently encoded address still counts, because browsers and the server can percent-encode the same link differently. It ignores invalid or repeated positions. For older servers, an array with the original length can fill gaps in the report and history. Malformed entries leave their positions empty. If a result is missing after the terminal event, the app keeps the others, marks the missing row “No result” and asks the user to check the missing links again.

Implementation note: every stream ends with one terminal event (`scan_complete`/`scan_error`, `batch_complete`/`batch_error`). If a handler throws after it already sent one, the stream backstop appends a second error event; clients keep the first terminal event and ignore the rest.

- **Error model:** `{ error: { code: string, message: string, retryable: boolean } }`. Unexpected terminal failures return a generic summary plus `Reference: <id>`, where the id is the scan id (the batch id for a whole-batch failure). A failed check (signal row, feed warning, probe fallback, failed batch item) shows a plain sentence instead; the result states its scan id once in the verdict details when the scan failed or was partial. The exception text is logged server-side, under that id and with URL redaction, and is not sent to the client. Intentional copy — invalid URL, batch size, rate limit, and other messages thrown as `PublicError` — keeps its specific text.
- **Idempotency:** Same normalized URL returns a cached result with a new scan ID only when a complete, non-partial result remains inside the 15-minute TTL (shared-cache keys carry a result-format version, bumped whenever older cached results must not be replayed; an unexpected TLS probe failure counts as partial, and so does an unanswered DNS lookup that leaves the address unknown; a plain-HTTP link with no HTTPS in its path does not)
- **Rate limits:** 10 tokens/min per IP, 50 tokens/day per IP. An admitted batch costs one token per URL, and an invalid body costs one (enforced in `proxy.ts` before analysis work starts). A request the limiter refuses scans nothing and costs nothing: the day is charged only once the minute admits it, and a batch that doesn't fit leaves the rest for smaller scans. Both windows are fixed, so `Retry-After` is when the count is really gone. The per-result share image route is metered separately (30/min, 600/day per IP) so link previews never spend scan quota

### 4.4 State, caching, concurrency

- **Source of truth:** Each scan is ephemeral server-side (computed, cached briefly, not persisted). Client-side IndexedDB is the only persistence layer
- **Server cache:** LRU cache (200 items, 15-min TTL) keyed by normalized URL, with optional shared Redis. A completed scan updates the local cache before returning. Next.js tracks the best-effort write with `after` for up to one second so the verdict and next batch item can proceed. Another instance may miss until the write completes. Standalone callers await the bounded write. Shared Redis keys are hashed and namespaced by `VERCEL_ENV` (each preview commit separately; `local` off Vercel; test-fixture mode never uses the shared cache), so previews never answer production scans; rate-limit state stays shared. Only complete, non-partial results are eligible; error, warning-degraded composite, incomplete redirect, partial-failure, and aborted scans always trigger fresh work. Composite and DNS `warnings` and redirect terminal errors represent lost coverage; informational feed notes use `observations`
- **Concurrency:** All 8 checks run in parallel, and each turns its own failure into an `error` result. Batch mode uses a concurrency limiter (max 3 URLs in-flight simultaneously to stay within API quotas)
- **Hazards:** VT rate limit (4 req/min on free tier). VT calls aren't queued; see §6.2 for how a 429 is retried. Bound bundled-model initialization to 10 seconds and each local inference to 2 seconds so cold starts cannot consume the full scan budget

### 4.5 Performance targets

- After a production build, `npm run check:bundle` measures the scripts and fonts a fresh Chromium browser requests on `/` through network idle, including hydration imports. `package.json#bundleBudget` caps the sum of per-script gzip sizes at 200,000 bytes and the requested fonts at 48,000 bytes. It also reports raw script sizes. CI can supply Chromium through `CHROME_PATH`.
- The form checks URLs immediately. Focusing the scanner or hovering over or focusing a shared scan or retry button starts loading the result schemas. Focusing the Batch field also loads the site parser. Submitting waits for the schemas before posting a link or spending quota. Cancel and navigation stop a pending submission. The reader stops at the first valid terminal event. History opens IndexedDB on arrival and loads the same validators only if there are saved rows.
- **Typography:** Newsreader (SIL OFL 1.1) is the one page web font: two static latin cuts (400 at opsz 16, 600 at opsz 60; 46,864 bytes) built from `@fontsource-variable/newsreader` 5.3.0 by `scripts/build-display-fonts.sh`, vendored in `fonts/newsreader/` with `OFL.txt`, loaded by `next/font/local` (preloaded CSS, no runtime script) as `--font-display`. System sans for the interface, system monospace for the link and data. Share cards read the same cuts as TTF, with bundled Geist for interface text.

- **First signal:** < 3 seconds (SSL, DNS, redirect chain are fast self-computed signals)
- **Full result:** < 30 seconds (VT polling is the bottleneck; other signals stream in earlier)
- **Cached result:** < 500ms
- **Batch (10 URLs):** < 2 minutes total (concurrent with rate limit awareness)
- **Payload limits:** Max URL length 2048 chars, measured on the normalized URL (`normalizeUrlInput`; input longer than that as typed is refused before parsing). Max batch size 10 URLs. Response streamed, no payload size concern

### 4.6 Dependencies / integrations

| Dependency                   | Type              | Free Tier              | Failure Behavior                                                              |
| ---------------------------- | ----------------- | ---------------------- | ----------------------------------------------------------------------------- |
| VirusTotal API v3            | External          | 4 req/min, 500 req/day | One primary report request per uncached lookup; signal unavailable on failure |
| Bundled URL classifier       | Self-computed     | N/A                    | Signal degrades to the lexical model on init/inference failure                |
| Google Safe Browsing API v4  | External          | 10k req/day            | Signal marked unavailable; verdict remains partial                            |
| URLhaus API                  | External          | Unlimited              | Signal marked unavailable; verdict remains partial                            |
| OpenPhish feed               | External          | Public feed            | Signal marked unavailable; verdict remains partial                            |
| ThreatFox API                | External          | abuse.ch account key   | Source warning recorded; other threat feeds still contribute                  |
| Spamhaus DBL / SURBL DNSBL   | External DNS      | Public DNS             | Blocked/wildcard resolvers are treated as unavailable, not clean              |
| DNS resolution               | Self-computed     | N/A                    | Prefer success-with-observation over hard failure where possible              |
| Team Cymru IP-to-ASN (DNS)   | External DNS      | Free, no key           | 2 s per query, abort-aware; failure leaves `dns.hosting` unset, never partial |
| SSL cert inspection          | Self-computed     | N/A                    | Prefer success-with-validation-state over hard failure                        |
| WHOIS lookup                 | Self-computed/API | Varies                 | Prefer success-with-observation or skipped where applicable                   |
| Redirect chain               | Self-computed     | N/A                    | Prefer success-with-observation over hard failure where possible              |
| Public Suffix List (`tldts`) | Bundled data      | N/A                    | Fall back to the normalized host when no registrable domain exists            |

## 5) Security, Privacy, Compliance

- **Authn/authz:** None. Anonymous usage. No user accounts
- **PII:** No accounts and no per-user records. Two server-side stores can still hold personal data, both disclosed on `/privacy`: complete results (not partial, error, or aborted), including the scanned URL, which may itself carry personal data, are cached for 15 minutes (the in-memory copy can outlive that unserved; see the privacy contract), and rate limiting stores the client IP address with each count. Logs carry a URL hash, never the URL. Client-side history is user-controlled
- **Public disclosure:** `/privacy` explains local history, hashed server logging, signed, server-less share links, and what sharing a link to Scrutinix sends (the first link only, nothing logged or stored; the page opens with it filled in and checks it only when you tap Analyze, like any link that opens Scrutinix with a link filled in), without mentioning installing; `/about` publishes the scoring method in full (every finding's points, the bands, what convicts on its own, what can't erase a hit, Unknown, Look-alike, confidence cut-offs and caps) from `lib/domain/methodology.ts`: point rows are checked against the verdict engine by a unit test (every printed number, both sides of each threshold), and the confidence figures are the engine's own `CONFIDENCE_POLICY`; it also says how to pronounce the name
- **Privacy contract (`/privacy` must stay true to the code):**
  - Recipients: the full link goes to VirusTotal, Google Safe Browsing, and URLhaus (which also gets a hostname lookup); only the hostname to ThreatFox (`search_ioc`); the registrable domain to Spamhaus DBL, SURBL, and rdap.org (`whois.ts` queries `https://rdap.org/domain/…`, which forwards to the domain's registry); only the IP address of the link's server to Team Cymru (as a DNS query name); nothing to OpenPhish, whose list is downloaded and matched on our server.
  - Checking a link visits it (redirect chain GET, TLS handshake), which can use up a one-time link. A link VirusTotal has never seen is submitted for analysis (`virustotal.ts` POSTs `/urls` on a 404 report), which can make it visible to VirusTotal's users.
  - Only complete results are cached, for 15 minutes; error, partial (`partialFailure`), and aborted scans never are (`lib/server/analyze.ts`). Upstash deletes its copy at the TTL; an in-memory copy is never served after 15 minutes but stays until it is read again, crowded out of the 200-entry LRU, or the process ends (`lib/server/cache.ts`).
  - Rate limiting counts requests by IP address. With Upstash, `@upstash/ratelimit` 2.2.0's fixed window sets `PEXPIRE window` on each key (`dist/index.js`), so per-minute keys expire after 60 s and per-day keys after 24 h. Without Upstash the counts stay in process memory.
  - Opening a shared link sends it to our server to verify its signature; the link inside is not scanned until the visitor chooses to scan it.
- **Shared links:** a `?shared=` payload is attacker-writable, so it is never rendered as Scrutinix's statement unless `sig` verifies (`lib/server/share-signing.ts`: HMAC-SHA256, domain-separated, `timingSafeEqual`, canonical 43-character base64url only, never throws, never logs the secret, payload, or URL). `SHARE_SIGNING_SECRET` must be at least 32 characters (shorter values are ignored with one warning that omits the value); `SHARE_SIGNING_SECRET_PREVIOUS` verifies, never signs, during rotation. With no secret configured, shares are unsigned and every shared link opens neutral. A signed result is a statement about one moment: the view and card show when the evidence was gathered (`metadata.checkedAt`, kept from the original scan on a cache hit, dated with its year in UTC), and still offer a fresh scan. It also expires: a genuine signature over a Safe captured while a link was benign (or cloaked) would otherwise keep previewing "Safe" after the link turns, so a verified snapshot whose `capturedAt` (inside the HMAC) is older than `SHARE_MAX_AGE` (72 hours) or more than 5 minutes in the future is treated exactly like an unverified one: neutral band ("This shared result is more than 3 days old, so we're not showing it."), default metadata, and `/og/result` redirecting to the default card. Test-fixture mode (`SCRUTINIX_TEST_FIXTURES=1`) scores unknown hosts Safe, so it and real signing are mutually exclusive: with fixtures on, only the published e2e key signs (any other key is ignored with one value-free warning), and with fixtures off the published e2e key is always ignored. The signing keys belong in the Vercel Production environment only; any deployment holding the key (an unreviewed preview branch included) can mint links production verifies, so Preview/Development leave them unset or use a separate key, and the committed e2e key is ignored outside fixture mode. Share images are cached `public, max-age=3600, s-maxage=3600` (never `immutable`) so forged images age out after a revocation. **Routine rotation:** set the new key as `SHARE_SIGNING_SECRET` and the old one as `SHARE_SIGNING_SECRET_PREVIOUS`, and keep the previous key for at least `SHARE_MAX_AGE` (72 hours), so no link still inside its window stops verifying while its sender was told it shows the result; then remove it. **Revocation runbook:** on a leaked `SHARE_SIGNING_SECRET`, unset it and `SHARE_SIGNING_SECRET_PREVIOUS` (or replace them), redeploy, and purge the `/og/result` CDN cache if the deploy does not. Chat platforms' own unfurl caches are outside our control and may keep showing already-fetched previews
- **Abuse cases + mitigations:**

| Abuse case                                       | Mitigation                                                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| API quota exhaustion via flood                   | IP-based rate limiting (10/min, 50/day)                                                                    |
| Scanning internal/private URLs                   | URL validation rejects private IP ranges (10.x, 192.168.x), localhost and names like `app.localhost`       |
| Using tool to enumerate which URLs are malicious | Rate limiting + no bulk API access                                                                         |
| XSS via crafted URL display                      | Sanitize all URL rendering, never inject raw HTML                                                          |
| Forged share link ("Safe: paypal.com") in a chat | Verdicts render only for server-signed payloads; others open neutral                                       |
| A page or app making a visitor's browser scan    | Nothing scans on arrival: `?url=` and `POST /share` only fill in the field; a scan needs the visitor's tap |

- **Audit/logging policy:** Log each completed uncached scan with its URL hash, scan ID, verdict and whether it was partial. Cache hits and timings aren't logged. Never log full URLs server-side (could contain PII in query params). The hosting platform's own request logs are outside this policy and can record page addresses, so a link carried in a page address (`/?url=`, including the `/share` redirect, and `?shared=` results) can appear there; `/privacy` says so.

## 6) Reliability & Failure Modes

### 6.1 Failure modes table

| Failure                   | Detection                                     | User Impact                   | System Behavior                                                                        | Recovery                    | Blast Radius      |
| ------------------------- | --------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------- | --------------------------- | ----------------- |
| VT API down/timeout       | HTTP error / 25s request or 45s total timeout | Missing VT signal             | Signal row shows "Couldn't run" and the reason                                         | Full scan rerun             | Single signal     |
| VT rate limit exceeded    | 429 response                                  | Delayed/missing VT signal     | Retry up to 3 times (§6.2), then surface partial coverage and keep verdict provisional | Retry after cooldown window | VT signal only    |
| Local model load slow     | Classifier budget exhausted                   | Delayed/partial ML signal     | Lexical scorer still returns a partial ML result                                       | Full scan rerun             | ML signal only    |
| Local model unavailable   | Init or inference error                       | Reduced ML coverage           | Local-model warning; lexical scorer still contributes                                  | Full scan rerun             | ML signal         |
| Google Safe Browsing down | HTTP error / 8s timeout                       | Missing GSB signal            | Signal row shows "Couldn't run" and the reason                                         | Full scan rerun             | Single signal     |
| DNS resolution failure    | Lookup error / bounded timeout                | Reduced DNS coverage          | Prefer a caveat or unavailable state over a threat-colored failure                     | None needed                 | DNS signal        |
| SSL handshake failure     | Connection error                              | Reduced TLS coverage          | Prefer validation-state or unavailable state without inventing malware                 | None needed                 | SSL signal        |
| WHOIS lookup failure      | API error / timeout                           | Reduced registration coverage | Show caveat / unavailable / skipped as appropriate                                     | Full scan rerun             | WHOIS signal      |
| All sources fail          | All signals error                             | No useful analysis            | Show error state with a full rerun path                                                | Full retry                  | Complete          |
| Scan budget exhausted     | 60s per link (`SCAN_BUDGET_MS`)               | Partial results               | Unfinished checks fail; the verdict uses the rest                                      | Retry                       | Depends on timing |

### 6.2 Retries/timeouts/circuit breakers

- **Per-source timeout:** 8s per external request unless the provider sets its own. VirusTotal gets 25s per request and 45s in total, and ThreatFox 5s. DNSBL and Team Cymru queries get 2s. The certificate and redirect checks each get 12s
- **Scan and function limits:** Each link gets 60s (`SCAN_BUDGET_MS`). The routes export `maxDuration` 120s (single) and 300s (batch). Ten slow links, three at a time, can stream for about 4 minutes, so a proxy in front of the batch route needs a longer limit than that
- **Auto-retry:** A VirusTotal 429 is retried up to 3 times inside its 45s, after `Retry-After` when given. The app never re-runs a failed scan on its own
- **Manual retry:** Re-run the full scan from the primary controls when coverage gaps matter
- **No circuit breaker needed** — external APIs are independent, no cascading failure risk

### 6.3 Data integrity + rollback

- No persistent server data — nothing to corrupt or roll back
- A failed IndexedDB upgrade leaves the previous version intact. Retry history reopens the database. While the original rows are unavailable, the panel withholds Clear and Export.
- Clear captures the rows it removes in the same transaction. Undo skips existing IDs. For the same normalized URL it compares completion times, then save times, just as a regular save does. If both times tie, it keeps the result already in the database.

## 7) Observability & Ops

- **Logging:** Vercel function logs. Log: completed uncached scans, failed checks, provider problems and rate-limiter degradation (not each 429). Do NOT log: full URLs, IP addresses, or raw query strings
- **Metrics:** None. The site has no analytics or web-vitals script
- **Alerts:** Vercel deployment notifications. Monitor VT quota usage via API dashboard
- **Debugging:** Structured JSON logs with scan ID for request tracing. Each signal in the API result includes `durationMs`

## 8) Rollout, Migration, Compatibility

- **Strategy:** Continuous delivery from `main` with protected previews and a
  production deployment on Vercel
- **Feature flags:** None currently required
- The browser imports `malicious-url-detector-v2` into
  `scrutinix-v2`. Version 2 of that database retains scan IDs and original URLs,
  adds a normalized URL index and orders scans by save time and batch position.
  For the same link, the later server completion wins even if its response
  arrives first. If either completion time is missing or both are equal, use
  the save time, then batch order. A discarded scan never changes the surviving
  scan's position. Times must be real calendar dates with an explicit zone.
  The upgrade processes 128 records at a time in one transaction. An open tab
  running version 1 can delay the upgrade until it closes. If an import stops
  after copying rows, a retry skips existing IDs. Clear and Export stay hidden
  until the import finishes and the old database is gone.
- A version 1 client gets `VersionError` when opening an upgraded store. Only
  roll back to a deployment that reads and writes version 2. To recover the
  scanner from `f7640a8`, build a new release as described below.
- **Backwards compatibility:** Current public endpoints remain stable; no
  versioned third-party API guarantee is advertised
- **Domain/DNS:** `https://www.scrutinix.net` is the canonical production host

### Rolling back the scanner after the history upgrade

For a regression introduced after #107, redeploy `62732b68` or `7f059576`.
Both already read and write version 2. The steps below are only for going
back further, to `f7640a8`.

1. Start a clean build from `f7640a8`. Take every file and test named here
   from `7f059576`. The copies on `main` import modules that `f7640a8`
   lacks. Copy the version 2
   `lib/client/scan-history.ts`, `lib/client/result-validators.ts`,
   `hooks/use-scan-history.ts`, `components/scrutinix/history-section.tsx`
   and `components/scrutinix/history-panel.tsx`. Keep `historyTimeSchema`
   from `lib/domain/schemas.ts` and the matching `sanitizeHistoryEntry` and
   schema import in `lib/domain/runtime-safety.ts`. This keeps the same date
   validation and prevents undated results from acquiring a new timestamp.
   Keep the matching DOM tests for `use-scan-history`, `history-legacy-drivers`,
   `history-export-parser`, `history-search-parser` and `link-parser-failed`.
2. In `history-section.tsx`, use the older runtime's `useAnalyzerRuntime()`
   directly in place of `useAnalyzerRuntime().history`, and call
   `drainHistoryQueue()` without an argument.
3. Run `npm run typecheck`, `npm run test:dom -- --run`, `npm run build` and
   `npm run check:trace`. Serve both builds in turn on the same local origin
   with fixtures enabled. Save a scan on version 2, reopen it on the rollback
   build, add a second link and re-scan the first. Reload and verify two rows.
   Switch back to the current build, confirm both rows and save a third link.
   Keep the same browser profile and storage throughout.

## 9) Testing & Acceptance Criteria

### 9.1 Acceptance criteria (Given/When/Then)

**AC-1: Single URL scan**
Given a user on the home page
When they paste a valid URL and submit
Then they see streaming results with each signal populating independently, and a final verdict within 30 seconds

**AC-2: View mode toggle**
Given a completed scan result
When the user toggles between Summary and Full Report
Then Summary shows the verdict and the five questions (§2.5), Full Report shows all 8 signal sections with detailed data; an Error result shows its 8 rows and no toggle, and the chosen mode carries to the next result

**AC-3: Partial failure handling**
Given a scan where VirusTotal times out but other sources succeed
When results are displayed
Then the VirusTotal row reads "Couldn't run" with the reason, the verdict is computed from remaining signals, and the full-scan rerun control remains available

**AC-4: Batch scan**
Given the user switches to Batch tab and enters 5 URLs
When they submit
Then up to 3 run at once, each row fills in as its scan completes, and the finished list shows every verdict

**AC-5: Rate limiting**
Given a client makes 11 requests within 1 minute
When the 11th request arrives
Then it receives a 429 response with retry-after header

**AC-6: History persistence**
Given a user has completed 3 scans
When they refresh the page
Then all 3 scans appear in the history panel (sourced from IndexedDB)

Given 23 different links with 12 matching the filter
When the user filters history and moves to the second page
Then the two remaining rows appear and both CSV and JSON include all 12 matches

**AC-7: Export**
Given completed batch results
When the user clicks Export CSV
Then a CSV file downloads with URL, verdict, timestamp, and signal summary for each URL

**AC-8: Theme support**
Given the app is loaded
When the user toggles dark/light mode
Then the entire UI switches themes with persisted preference

**AC-9: Responsive design**
Given the app is accessed on a 375px-wide viewport
When viewing scan results
Then all content is readable and interactive without horizontal scrolling

### 9.2 Test plan

- **Unit tests** (Vitest):
  - URL validation + normalization
  - Threat verdict computation logic (given signal inputs, expected verdict)
  - Each enrichment signal parser (given raw API response, expected structured data)
  - Rate limit logic
  - Cache behavior (hit/miss/expiry)

- **Integration tests** (Vitest + MSW for API mocking):
  - Full analyze endpoint with mocked external APIs
  - Streaming response parsing
  - Partial failure scenarios (1-N sources fail)
  - Batch endpoint with concurrent URL processing
  - Rate limit proxy enforcement

- **E2E tests** (Playwright, offline fixtures; Chromium gates merges, and the same suite runs in Firefox and WebKit as separate CI jobs):
  - Single URL scan happy path
  - Batch scan with multiple URLs
  - Accessibility audit with axe-core
  - Keyboard navigation smoke coverage
  - No sideways scrolling at a larger default text size (Chromium and Firefox; Safari has no such setting) and at page zoom (every engine)
  - History persistence across page reload
  - Error/degraded states where providers are unavailable

- **Performance:**
  - Lighthouse CI (Performance > 90, Accessibility > 95)
  - Bundle size monitoring (< 200kb JS initial load)

- **Security:**
  - No XSS via URL display (test with crafted URLs containing script tags)
  - Private IP rejection (10.x, 192.168.x, 127.x, ::1)
  - Rate limit bypass attempts
  - Dependency audit (npm audit)

- **Accessibility:**
  - axe-core automated checks in E2E tests
  - Keyboard navigation for all interactive elements
  - Screen reader announcements for scan status changes

## 10) Decision Log

| Date       | Decision                                                                                  | Alternatives                              | Rationale                                                                                                      | Consequences                                                                    |
| ---------- | ----------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 2026-03-04 | Complete greenfield rewrite                                                               | Incremental upgrade                       | Starting fresh reduced risk versus carrying forward broken assumptions and stale dependencies                  | Lose git history of old code                                                    |
| 2026-03-04 | Next.js + Vercel (web-first)                                                              | SPA + separate API; Astro; Remix          | Web-first product, Vercel free tier fits budget, familiar ecosystem                                            | API not independently consumable                                                |
| 2026-03-04 | Multi-model ML ensemble + threat feeds                                                    | Single model; drop ML; train own          | Multiple signals = higher confidence. Feeds catch known-bad URLs                                               | Higher aggregation complexity                                                   |
| 2026-03-04 | Free APIs + self-computed enrichment                                                      | Premium threat intel APIs                 | Keeps the default deployment public, low-cost, and easy to self-host                                           | Less reliable data sources                                                      |
| 2026-03-04 | IP-based rate limiting                                                                    | Token bucket + fingerprint; auth-based    | Simple, effective, no auth needed                                                                              | Shared IP could hit limits unfairly                                             |
| 2026-03-04 | IndexedDB for history                                                                     | localStorage; server-side DB              | Richer than localStorage, no server cost, privacy-friendly                                                     | More complex, but idb library helps                                             |
| 2026-03-04 | Streaming results                                                                         | Wait for all; polling                     | Best UX — data within seconds vs 30s+ wait                                                                     | More complex client/server impl                                                 |
| 2026-03-04 | Single-release initial launch                                                             | Phased; MVP + fast follow                 | Reduced coordination overhead while the public product surface was still being finalized                       | Longer time to first deploy                                                     |
| 2026-03-04 | Modern bold aesthetic                                                                     | Dark hacker; clinical; brutalist          | Stands out, avoids AI-slop, signals quality                                                                    | Need custom design investment                                                   |
| 2026-03-04 | Full test pyramid                                                                         | E2E only; unit + integration; minimal     | Security tool demands confidence                                                                               | More upfront test writing                                                       |
| 2026-03-06 | Upgrade to the latest stable Next/React baseline                                          | Stay on Next 14.1                         | Existing baseline was already stale and carried known vulnerabilities plus removed tooling assumptions         | Re-scaffold was required                                                        |
| 2026-03-06 | Use NDJSON over fetch for streaming contracts                                             | SSE; wait-for-all JSON                    | Works cleanly with App Router route handlers and shared client parsers                                         | Client needs a stream reader                                                    |
| 2026-03-06 | Keep public `whois` signal name but implement via RDAP-style registration data            | Raw WHOIS only; rename the signal         | Preserves the user-facing contract while avoiding brittle raw WHOIS assumptions                                | UI copy should mention registration lookup rather than raw WHOIS where needed   |
| 2026-03-06 | Add Upstash-backed `proxy.ts` rate limiting with an in-memory degraded fallback           | Dev/prod in-memory only                   | Shared state is preferred for deployed abuse controls, but the app should remain usable when Redis is absent   | Multi-instance deployments lose shared rate-limit state until Upstash is set    |
| 2026-03-06 | Add production security headers in `next.config.ts`                                       | no CSP; reverse-proxy-only hardening      | The app renders untrusted URL text and should ship browser-enforced guardrails alongside safe React rendering  | CSP must allow Next runtime scripts and local dev websocket connections         |
| 2026-03-06 | Switch hosted classifier to Hugging Face router + `DunnBC22/codebert-base-Malicious_URLs` | Keep retired endpoint/model; lexical only | The old Hugging Face inference host was retired and the previous model was not served on the supported router  | Hosted ML depends on a currently routed third-party model                       |
| 2026-08-01 | Replace hosted inference with a bundled quantized ONNX URL classifier                     | Keep router dependency; lexical only      | Hosted inference was unreliable and made scan coverage depend on a third-party runtime                         | Larger deployment artifact; deterministic local inference with bounded fallback |
| 2026-10-25 | Read the bundled classifier on host and path, IDs out, past a set bar                     | Raw 50% label; require member agreement   | Read raw it flagged a third of sites, 91% of short links, half of sign-in links                                | Flags 1% of held-out sites, 16% of account links; 36% of OpenPhish (was 80%)    |
| 2026-03-09 | Add onboarding/trust surfaces on `/`, `/about`, and `/privacy`                            | Tool-only landing page                    | The UI audit showed that first-time visitors lacked value framing, methodology context, and privacy disclosure | Slightly larger static surface area that must stay aligned with implementation  |

## 11) Assumptions, Open Questions, Risks

### Assumptions

- VirusTotal free tier (4 req/min, 500 req/day) is sufficient for initial public traffic
- Google Safe Browsing API free tier (10k req/day) is more than adequate
- URLhaus, OpenPhish, ThreatFox, and DNSBL sources remain accessible enough for best-effort feed coverage
- Vercel Hobby plan ($0) or Pro plan ($20/mo) covers compute needs
- Self-computed signals (DNS, SSL, redirect) can execute within the 60s scan budget

### Open Questions

- No blocking implementation questions remain for the current public state.
- Optional next action: add real Upstash credentials if shared cross-instance rate limiting becomes necessary.
- Optional next action: add another free or self-hosted feed if broader phishing-feed diversity becomes necessary.

### Risks

| Risk                                  | Likelihood | Impact | Mitigation                                                                       |
| ------------------------------------- | ---------- | ------ | -------------------------------------------------------------------------------- |
| VT free tier quota exhausted          | Medium     | High   | Rate limiting + caching + partial-failure-safe verdicts                          |
| Bundled model init/artifact drift     | Low        | Medium | Verify the checked-in model offline and retain lexical-only degradation          |
| RDAP source instability               | Medium     | Medium | Treat registration data as one signal, not a hard requirement for completion     |
| Upstash credentials missing in deploy | Medium     | Medium | Process-local fallback keeps the app usable, but shared rate-limit state is lost |
| Real preview environment drift        | Low        | Medium | Preview and production deployments were both validated on Vercel                 |
