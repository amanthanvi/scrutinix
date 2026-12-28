# Verdict and signals

The verdict band, the threat-score meter, the numbered eight-cell strip, Summary's five questions, Full's eight check rows, and the reasoning under `How we reached this verdict`.

## Sub-features

- The `Scan result: <word>` region holds the verdict, instruction, useful finding and any relevant coverage warning. Error offers `Try again`. The highlighted address follows. Open `8 checks` for the score and confidence when available. Find `Scoring` under `How we reached this verdict`. A verified share has a timestamp, `Run a fresh scan` and only the signed readings when present.
- Check the transition from `Scanning URL` through any address check to the final verdict. `tests/e2e/landing.fixture.spec.ts` measures the positions at each frame at 375px, 768px and 1280px, with `8 checks` both closed and open. Chromium also records layout shifts. Coverage caveats and long destinations can take extra lines.
- words: `Safe`, `Suspicious`, `Malicious`, `Critical`, `Unknown`, `Error`, plus two presentation words for a Safe result:
  - `Look-alike`: the link spells out another site. Instruction `Don't sign in or enter details here.`, no meter, and in place of confidence `No check flagged it, but the name is misleading.` (or `The checks found nothing serious, but the name is misleading.` when some finding scored); the details state `No check flagged it: on their own, the checks scored it Safe, <n> out of 100.` (or `On their own, the checks scored it Safe, <n> out of 100.`)
  - `Unconfirmed`: the link parser that spots look-alikes failed to load. Instruction `Check the link's address before you open it.`, no meter, `We couldn't check whether this address imitates another site.`; the details state the checks' own verdict and score the same way as a Look-alike's
  - The stored verdict and score never change; history and batch rows, the live region, and share cards say the same word.
- instructions: Safe `Looks safe to open.` (or `Probably safe — still check who sent it.` when confidence is below high, a check failed or only partly finished, or there were minor warning signs), Suspicious `Don't sign in or enter payment details here.`, Malicious `Don't open this link.`, Critical `Don't open this link — it's a known threat.` when a reputation source confirmed it, Unknown `We couldn't check this link — treat it as unsafe.`, Error `The scan failed — try again.`
- `Different site` appears when an otherwise Safe result belongs to a different domain than the one entered. Like `Look-alike`, it has a caution tone and the underlying score in details. A saved or shared result has no expected site.
- meter: `Threat score` with `aria-valuenow` and a range such as `Safe band 0–24` in its title; absent for Unknown, Error, Look-alike, Different site, Unconfirmed, and every shared snapshot
- Open `8 checks`. The `Checks` toolbar contains eight numbered buttons in order. VirusTotal, Link pattern, Safe Browsing, Threat feeds, Certificate, Registration, DNS and Redirects each carry a mark and a short reading. The accessible name includes both visible lines, for example `VirusTotal: Flagged`. The description gives the full finding. The six settled readings are `Flagged`, `Warning sign`, `Partial`, `No flags`, `Couldn't run` and `Didn't apply`. A pending check reads `Checking`. Check names, marks and readings hold their positions as the stream arrives.
- Arrow keys move between cells. In Summary a cell focuses the question citing it. In Full the same button opens its row. The toolbar describes the destination using its own hidden text for each view (`#sx-strip-hint-question`, `-row`, `-status-row`), outside the toolbar. The button itself has no title. The visual label has a hover title with the full signal name and state.
- summary: list `Questions` (`role="list"` on the `ul`, as on every unstyled list: Safari reads a `list-style: none` list as a group with no count), five `li[data-question]`, each with an h4 and a visible answer. Open the question for numbered citations, context, explanation and any disagreement. Copied and spoken sources use the check names.
  - `reported`: `Has it been reported?`
  - `destination`: `Where does it lead?`
  - `concern`: `Any other warnings?`
  - `https`: `Does HTTPS make it safe?`
  - `other`: `What does DNS show?`
- full: switch `Summary Full signal list` (`aria-checked="true"` on Full), list `Signals`, eight `li[data-signal]` rows reading `<Label>: <finding>`. A row with evidence is a disclosure of label and value pairs whose `summary` is named `<Label>: <finding>` (its drawn text is `aria-hidden`, so it is read once); a row without evidence is a plain item with no name of its own, its one spoken string `<Label>: <finding>` (`sr-only`), so it is not a named group read twice
- error: an Error result has one view, its eight rows, and no switch (there is nothing to answer the questions with, so no control offers Summary); its rows hold no evidence, so a strip cell focuses its row without opening anything and the toolbar's description is `Each check moves to its row below.`; the chosen view comes back for the next result
- details: `How we reached this verdict` (closed): `What we found`, `What to do`, `Caveats`, `Why <level> confidence` (`Why the checks have <level> confidence` for a Look-alike, Unconfirmed, or Different site result, whose band claims no confidence of its own), then `<n>/8 checks · <ms> ms · finished <time>`, or for a cache hit `<n>/8 checks · checked <time the evidence was gathered> · cached` (no duration), and `Reference: <scan id>` once for a failed or partial scan

## How to get to it (user POV)

Run a scan. The verdict word is the heading of region `Scan result: <word>`, followed by the instruction and any main finding. Under the link taken apart, open `8 checks` and click a cell to jump to the answer that uses it. Summary is the default. Each visible label selects its own view. Click the center or press Space or Enter on the switch to toggle views. Click a row that has a chevron to read the evidence pairs.

Fixture URLs, typed as a person would:

- `example.com` shows `Safe`, `Looks safe to open.`, and in `reported`: `Not on any list we checked.`
- `https://malicious.scrutinix.test/login` shows `Malicious`, `Don't open this link.`; `reported` says `7 of 70 VirusTotal engines flag it as malicious and 2 as suspicious.`; the Full row is `VirusTotal: 7 engines flagged this link as malicious, 2 as suspicious.`
- `https://feed-hit.scrutinix.test/payload.exe` shows `Malicious`; `reported` says `URLhaus lists this link as active malware distribution (listed 6 hours ago).`; the Full row is `Threat Feeds: URLhaus lists this link as active malware distribution.`
- `https://critical.scrutinix.test/login` shows `Critical`, `Don't open this link — it's a known threat.`, and a score of 80 or more
- `https://unreachable.scrutinix.test/` shows `Unknown`, `We couldn't check this link — treat it as unsafe.`, no meter, and `destination` says `We couldn't reach the site, so we can't say where it leads.`
- `https://error.scrutinix.test/` shows `Error`, `The scan failed — try again.`, button `Try again` where Cancel stood. Open `8 checks` to see `All failed` once above eight numbered checks, each still announcing `This check could not be completed.` on focus, no `Summary Full signal list` switch, and a `Reference:` line in the details
- `https://long-hop.scrutinix.test/` shows `Safe` and, in `destination`, `It ends on accountverificationandsecuritycheckpointforyoursigninportalnowx.com, a different site, after 1 redirect.` (one redirect to a 63-letter name). The question wraps inside a 390px-wide page; the page does not scroll sideways
- `https://paypal.com.secure-login.xyz/verify` shows `Look-alike` with `secure-login.xyz` under it (a login part spelling out a site, `https://paypal.com@secure-login.xyz/`, is a look-alike too, captioned `Ignored by browsers`)
- any safe link while the parser chunk fails shows `Unconfirmed`

## Driving it with Playwright

`npm run verify:drive` tests `single scan share and rescan`, `verdicts and history`, `link taken apart on paste, then a look-alike`, `error and critical verdicts`, `an address check that fails to load reads Unconfirmed`, and `a long destination host stays on the page`.

```ts
await scanSingle(page, "https://malicious.scrutinix.test/login", "malicious");
await page.getByRole("button", { name: "8 checks" }).click();
const strip = page.getByRole("toolbar", { name: "Checks" });
await strip.getByRole("button", { name: /^DNS:/ }).click();
await expect(
  page.getByRole("heading", { name: "What does DNS show?" }),
).toBeFocused();
await page.getByRole("switch", { name: "Summary Full signal list" }).click();
const rows = page.getByRole("list", { name: "Signals" });
await rows.getByLabel(/^TLS Certificate:/).click();
await expect(page.getByText("Fixture CA")).toBeVisible();
```

`Fixture CA` is fixture TLS data rendered in the disclosure. That string is the side effect that the signal payload reached the screen.

`Unconfirmed` is driven by failing the parser's chunk, a real network failure: route `**/_next/static/chunks/**/*.js`, fetch each, and abort the one whose body contains `kitakyushu` (a Public Suffix List entry; tldts' unused export names are tree-shaken away).

Screenshots: `verdict-malicious.png`, `verdict-unknown.png`, `verdict-feed.png`, `verdict-critical.png`, `verdict-error.png`, `verdict-look-alike.png`, `verdict-unconfirmed.png`, `verdict-long-hop.png`, `single-safe.png`.

## Gotchas

- Match the region by the word shown, case-insensitively: `Scan result: Look-alike` for a Safe look-alike, never `Scan result: safe`.
- Row names are `<Label>: <finding>` (`VirusTotal: No engines flagged this link.`), not `… signal: …`. Match a row with evidence with a prefix such as `getByLabel(/^DNS Profile:/)`; a row without evidence has no label, so match `li[data-signal="dns"]`. Strip cells use the short names (`DNS:`, `Registration:`, `Threat feeds:`).
- Summary has no per-check rows, so a row label is only on the page after the switch is on (except on an Error result, which has no switch). The view mode lasts for the page, so a later scan in the same test stays on Full.
- The compact view shows a finding when useful. It disappears when the open report states the same evidence. Warnings stay visible.
- `unknown` must not present a `Scan result: safe` region. Absence of findings is not a safe verdict.
- There is no `suspicious` fixture hostname. Do not invent one.
- `How we reached this verdict` opens the reasons and the check line; after a re-scan of a complete result it ends with `· cached`. That is the share-and-rescan check. Failed or partial results are never cached, so a re-scan of `error.scrutinix.test` runs every check again.
- A source that found nothing is `clear` (a gray dash), never green. Each strip state has its own shape. Do not assert colours.
- Live only (fixtures key on the hostname, so `http://example.com` gets the fixture's certificate): a plain `http://` link's certificate is read where its redirects reach HTTPS (`http://github.com` reads github.com's; one on another site is named, `The certificate at <site> …`). One that stays on HTTP and names no port has its own host's 443 read, as browsers that try HTTPS first do: a certificate a browser accepts is shown (`http://example.com` reads example.com's, and the HTTPS question says `No. This link stays on plain HTTP, though its site also answers over HTTPS.`). Otherwise (nothing on 443, no TLS, a certificate error, or a port in the link) it shows `Certificate: This link never moves to HTTPS, so there's no certificate to check.` drawn as `Didn't apply`, with no Reference line. Either way it is cached like any complete result. A link that passes through HTTPS and ends on HTTP answers `No. This link passes through HTTPS, then ends on plain HTTP.` A feed listing only other links on the site draws the threat feeds cell as `Found a warning sign`, never `Flagged the link`.
- A Look-alike's details head the list `Why the checks have <level> confidence`, never `Why high confidence`, and end it with `Confidence covers reputation only; the address still imitates <site>.` An Unconfirmed result ends it with `Confidence covers reputation only; we couldn't check whether the address imitates another site.` A Different site result uses the same heading and adds no line.
