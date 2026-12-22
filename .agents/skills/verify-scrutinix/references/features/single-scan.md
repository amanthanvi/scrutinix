# Single scan

Analyze one URL and read the verdict.

## Sub-features

- On an untouched page and in Single, paste prose containing one explicit web link. Check that only the address reaches the input and nothing starts. Check possible one-time links for a warning before submission.
- Change the path after a Safe result. Check `Previous report`, the old address and `Show report`. Check `Hide report` and Back. Repeat during a held scan and confirm the new draft keeps focus when the old result lands.

- `Try an example` fills `https://paypal.com.example.org/login` and focuses Analyze. The highlighted domain is `example.org`. The example sends no scan request and creates no history.
- `Paste` appears when the browser supports clipboard reads. A denial or an empty clipboard returns focus with an explanation. `Clear link` restores the empty field. A delayed read cannot replace an edit or clear.
- Pasting several lines of links opens an empty Batch editor with the lines intact and focus on the list. Neither mode submits. If a list already exists, the scanner explains how to add to it, leaving both drafts alone.
- With a draft or an open disclosure, a visible notice says a scan visits links and may send them to outside services. `Public links only` reveals which links to keep out of scans.
- submit: Analyze button or Enter in the field
- streaming: the band reads `Checking` with `<n> of 8 checks finished` and a `Cancel scan` button (region `Scanning URL`); the marks fill in as checks land. Open `8 checks` for the readings and questions; Analyze is `aria-disabled` and Escape cancels. The live region says `Checking the link: 8 checks running.` once, not each finished check (the visible count is the progress).
- The `Scan result: <word>` region contains the verdict as its h2, one instruction and any useful finding or warning. The highlighted address follows.
- landing: focus stays on the band's heading after Re-scan, and a verdict that lands below the fold is scrolled fully into view
- export: `scan.json` download (button `Download result (JSON)`, toast `Downloaded scan.json`, also said once by the page's status region `p[role='status']` as `Downloaded scan.json.`)
- announce: the live region (`p[aria-live='polite']` in region `Results`) says the result when it lands (see `SKILL.md`) and empties a few seconds later, so a reader moving down the page meets the band, not the same words twice
- history: the finished scan is saved on this device

## How to get to it (user POV)

Open `/`, enter a URL and press Enter or Analyze. The editor folds and focus moves to the verdict. Select `Check another link` to reopen the field. `Download result (JSON)`, `Share` and `Re-scan` sit above the result. Their icons have accessible names. Select `8 checks` for the score when available, numbered index, findings and details and `History` for saved scans.

## Driving it with Playwright

`tests/e2e/scanner-controls.spec.ts` covers the local example, paste paths, 44px actions, disclosure of checks, first finding visibility and return to the editor. `Check another link` selects the checked address and preserves a different draft. A changed address folds the old answer under `Previous report`.

`npm run verify:smoke` covers the safe path. `npm run verify:drive` test `single scan share and rescan` covers export, the five questions, Full, and the TLS detail.

```ts
await fillSingle(page, "example.com");
await page.getByRole("button", { name: "Analyze URL" }).click();
const verdict = page.getByRole("region", { name: /^scan result: safe$/i });
await expect(verdict).toBeVisible();
await expect(
  verdict.getByRole("heading", { level: 2, name: "Safe" }),
).toBeVisible();
```

Side effects:

- The region contains `Looks safe to open.` and the address below highlights `example.com`.
- Open `8 checks`. The meter `aria-valuenow` is between 0 and 24 for this fixture.
- IndexedDB `scrutinix-v2` / `scans` contains `https://example.com/`.
- The `Download result (JSON)` download contains that same URL. The file is saved as `scan.json` in the evidence directory.

Screenshots: `smoke-home.png`, `smoke-safe.png`, `single-safe.png`.

## Gotchas

- Fill the box inside `expect(...).toPass()`. A fill before hydration can be wiped.
- The visible button text is `Analyze`. The accessible name is `Analyze URL`. It is never disabled at rest: an empty submit shows `Paste a link to check.`
- The Single and Batch tabs switch on Enter, Space or a click. The arrows, Home and End move focus only. Reading past a tab leaves the current report in place.
- Toast text is in the DOM twice for a few seconds (the toast and the status region), so match it inside `[data-sonner-toast]`.
- The live region empties a few seconds after it speaks. Assert its text right after the result lands, not after a long wait.
- The supervised fixture can finish before Cancel is available. In `tests/dom/results-section.test.tsx` a held stream delivers one check, then stops or fails. Both paths remove the unfinished evidence and restore only the original snapshot when the page opened on a share.
- A Safe band waits for the link parser before it states a word (region `Checking the link's address`), because the same scan may be a look-alike. Wait on the final region name, not on the first band you see.
- The first scan after launch compiles the analyze route and can take longer than later scans. Assertions wait 20 seconds by default, so the specs give a scan 60 seconds to land (`SCAN_TIMEOUT_MS` in `scripts/support.ts`); the whole test may take 180.
- `example.com` is safe only because fixtures are on. Doctor does not prove that. This verdict does.
