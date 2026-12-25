# Scrutinix

Scrutinix is a FOSS multi-signal URL threat analyzer. Paste a suspicious link
and get a streamed, evidence-first report that combines browser-protection
lists, threat feeds, redirect tracing, DNS and TLS context, registration data,
and ML scoring in one place.

- Live app: `https://www.scrutinix.net`
- About: `https://www.scrutinix.net/about`
- Privacy: `https://www.scrutinix.net/privacy`
- Spec: [`SPEC.md`](./SPEC.md)
- Contributing: [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- Security: [`SECURITY.md`](./SECURITY.md)
- License: [MIT](./LICENSE)

## Why Scrutinix

- Streamed analysis over NDJSON instead of spinner-then-dump results.
- Eight normalized signals on every scan result.
- Batch triage for up to 10 URLs with per-item failure isolation.
- History keeps the latest scan of each link on this device. Browse ten at a
  time, open a saved result, or scan it again. Search covers the whole list.
  CSV and JSON downloads include every match across all pages.
- Privacy-aware defaults: history stays in IndexedDB, and server logs avoid raw
  URL strings.
- Public-facing trust surfaces that explain methodology, caveats, and data
  handling.

## Signals

- `virusTotal`: multi-engine URL reputation with analysis-freshness context
- `googleSafeBrowsing`: browser-protection verdicts
- `threatFeeds`: URLhaus, cached OpenPhish, ThreatFox, and Spamhaus DBL /
  SURBL DNSBL coverage
- `mlEnsemble`: bundled local transformer classifier (quantized ONNX) plus
  lexical scoring
- `ssl`: certificate validity, trust, and certificate-age signals
- `whois`: RDAP-backed registration and age context
- `dns`: record-level infrastructure context
- `redirectChain`: hop-by-hop redirect tracing with lightweight terminal-page
  content analysis

## Product Surface

- Paste one link, a message that contains one, or up to 10 links for a batch. A
  single link is taken apart in your browser first, with the registered domain
  highlighted.
- Nothing runs until you press **Analyze** or **Start batch**. A scan can visit
  the link and send it to outside services, so keep password resets, sign-in
  links and private documents out.
- Single-URL scans stream `scan_started`, `signal_result`, `scan_complete`, and
  `scan_error` events.
- Batch scans stream per-URL progress and keep one broken URL from aborting the
  rest of the run. By default the API repeats the results in input order at the
  end. The app uses `POST /api/analyze/batch?results=stream` to receive each
  result once, in its indexed `url_complete` event. In that mode
  `batch_complete` ends the stream with an empty `results` array.
- **8 checks** opens the evidence behind the verdict. **Summary** answers five
  questions and **Full** lists every check.
- A signed share link shows its result for three days after the check. After
  that, or without a valid signature, the recipient gets the address to check.
  Opening a share never starts a scan.

## Check links from your phone

**Android (Chrome):** open `https://www.scrutinix.net`, then use Chrome's menu
→ **Install app** (or **Add to Home screen** → **Install**). Scrutinix then
appears in the system share sheet: in a chat, email, or browser, **Share →
Scrutinix** opens the app with the first link in what you shared filled in
and taken apart; tap **Analyze** to check it. Desktop browsers can install it
too, but the share-sheet entry is an Android (and ChromeOS) feature; elsewhere
use the bookmarklet below.

**iPhone and iPad (Shortcuts):** iOS has no web share target, so a Shortcut
you build once opens Scrutinix with the link filled in; tap **Analyze** to
check it. These steps match iOS 26:

1. Open **Shortcuts** and tap **+**. Add **Get URLs from Input**, then tap
   **Input** → **Select Variable** → **Shortcut Input**. It finds links inside
   shared text too.
2. Tap **ⓘ** (Details, in the bar at the bottom) and turn on **Show in Share
   Sheet**. Back in the editor, tap the types in **Receive … from Share
   Sheet**, tap **Clear**, and turn on **Text**, **Safari Web Pages**, and
   **URLs**. Set **If there's no input** to **Get Clipboard**.
3. Add **Get Item from List** (it reads **Get First Item from URLs**).
4. Add **URL Encode** (it encodes the **Item from List**).
5. Add **URL**, type `https://www.scrutinix.net/?url=`, then tap **URL Encoded
   Text** above the keyboard to insert it right after the `=`.
6. Add **Open URLs**.
7. Tap the title at the top → **Rename**, name it **Check with Scrutinix**, and
   tap **‹** to save.

To use it, share a link or a message from any app and choose **Check with
Scrutinix** (in Safari: **Share** → **View More**). With nothing shared, run it
from Shortcuts to check the link on your clipboard.

**Bookmarklet (any desktop browser):** save this as a bookmark's URL to open
the page you're on in Scrutinix, ready to check:

```text
javascript:location.href='https://www.scrutinix.net/?url='+encodeURIComponent(location.href)
```

Every way of sending a link (Share → Scrutinix, the Shortcut, the bookmarklet,
or any `https://www.scrutinix.net/?url=<encoded link>` link) fills it in and
waits for you to tap **Analyze**, so no other site or app can start a scan in
your browser.

## Stack

- Node.js `24` LTS
- Next.js `16`
- React `19`
- TypeScript `5.9`
- Tailwind CSS `4`
- selective shadcn/ui primitives + `next-themes`
- Vitest + MSW
- Playwright + axe-core
- Lighthouse

## Run Locally

1. Install dependencies.

```bash
npm install
```

2. Copy the example env file and add any provider keys you want to enable.

```bash
cp .env.example .env.local
```

3. Start the app.

```bash
npm run dev
```

## Environment

Every variable is optional. [`.env.example`](./.env.example) lists them all and
explains the signing keys. The ML classifier is bundled and needs no key.
Without third-party keys the local checks still run, provider failures are
shown, and confidence in a safe result is capped when primary reputation
coverage is missing.

- `SPAMHAUS_DQS_KEY` is a free Spamhaus Data Query Service key. Without it,
  Spamhaus DBL is unavailable on most cloud hosts, whose resolvers the public
  mirror refuses.
- Set `NEXT_PUBLIC_APP_URL` to your own public address before you deploy a copy.
- Set `SHARE_SIGNING_SECRET` in the Vercel **Production** environment only. Any
  deployment holding it can mint links production accepts as verified.

## Quality Bar

See [`CONTRIBUTING.md`](./CONTRIBUTING.md#quality-bar) for the checks to run
before a pull request. CI runs the full chain on pull requests and pushes to
`main`, with blocking Lighthouse thresholds (Performance `>= 0.90`,
Accessibility `>= 0.95`). `npm run test:e2e` covers Chromium, and
`npm run test:e2e:engines` adds Firefox and WebKit.

## Architecture

- `app/api/analyze/route.ts`: single-scan NDJSON endpoint
- `app/api/analyze/batch/route.ts`: batch NDJSON endpoint
- `proxy.ts`: rate limits for scans and share images, and per-request CSP nonces
- `lib/server/`: orchestration, provider adapters, caching, logging, and stream
  helpers
- `components/scrutinix/`: the analyzer UI: verdict band, link anatomy, the
  eight-cell signal strip, evidence rows, history, and client runtime islands
- `app/og/result/`: per-result share images for `?shared=` links
- `app/share/route.ts`: the installed app's Web Share Target (`POST /share`)
- `hooks/`: NDJSON stream readers and IndexedDB-backed history
- `tests/`: unit, integration, DOM and Playwright (accessibility, keyboard)
  coverage
