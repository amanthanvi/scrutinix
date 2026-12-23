# Batch scan

Analyze up to 10 URLs, then open one result in the single scanner. The Batch panel and its results table load with the tab, and a failed load retries in place.

## Sub-features

- The warning about outside services stays visible while editing a completed batch. `Public links only` shows examples of private links to avoid.
- The editor and results load the first time Batch opens. The disabled editor reads `Loading batch editor…` while it holds the space. The results region reads `Loading batch results…`.
- retry: if that load fails, tabpanel `Batch` shows alert `Batch didn't load. Check your connection and try again.` and region `Results` (match it with `exact: true`) shows `Batch results didn't load. Check your connection and try again.`, each with button `Try again`; Single and any result on it keep working
- input: one URL per line, Cmd/Ctrl+Enter or Start batch; a nonempty draft shows `<n> / 10`
- progress: region `Batch scan results` reads `Checking links` while running (rows `Checking`, button `Cancel batch`), then `Batch results` with a finished count such as `2/2`, or `Batch stopped` with `Not checked` on unfinished rows after cancellation or `No result` after a stream error; the live region says `Checking <n> links.` once (not each finished link; the visible count is the progress), then `Batch complete: <done> of <total> links scanned.` or `Batch stopped: …`
- export: `Export batch CSV` and `Export batch JSON` (toasts `Downloaded batch.csv`, `Downloaded batch.json`, each also said by the status region `p[role='status']`, with a full stop)
- When every row has finished, the editor folds into `Edit 2 links` (with the actual count) and `Check again`. Editing restores the submitted list and focuses the field. The outside-service notice stays visible in both views.
- Edits leave the original results and downloads in place. The list reads `These results are for the submitted list. Your edits haven’t been checked.` until the original text is restored or the next batch starts.
- A finished row’s `View report for <link>` opens the verdict in Single. `Back to batch results` focuses that exact row, even among duplicates. The draft in each mode survives the trip.
- History folds under the results. Expand it with `History <n> scans` to filter or export the saved list.
- rows: the verdict word (`Look-alike` for a Safe look-alike), and the link with its registered domain in bold

## How to get to it (user POV)

On `/`, choose the Batch tab. Its accessible name is `Batch`; its accessible description is `up to 10 links`. The tabs switch on Enter, Space, or a click, never on focus alone. Paste URLs, one per line. The empty hint gives the limit of 10. The field exposes Cmd/Ctrl+Enter through `aria-keyshortcuts`. Click Start batch. When the list says `Batch results` and `2/2`, scroll below the rows and use `Export batch CSV` or `Export batch JSON`. Select a completed row to read its verdict in Scrutinix without visiting the link.

## Driving it with Playwright

`npm run verify:drive` tests `batch scan` and `a Batch panel that fails to load retries in place`.

```ts
await page.getByRole("tab", { name: "Batch" }).click();
const batch = page.getByRole("textbox", {
  name: "URLs to analyze, one per line",
});
await batch.fill("example.org\nhttps://example.net");
await page.getByRole("button", { name: "Start batch" }).click();
const results = page.getByRole("region", { name: "Batch scan results" });
await expect(results).toContainText("Batch results");
await expect(results).toContainText("2/2");
```

Side effects:

- IndexedDB contains `https://example.org/` and `https://example.net/`.
- The `Export batch CSV` download contains both hosts. Saved as `batch.csv` in the evidence directory.
- `View report for example.org/` selects the Single tab (`aria-selected="true"`) and shows region `Scan result: safe` with `example.org` under the verdict word.

The retry test waits for `networkidle`, then aborts every `**/_next/static/chunks/**/*.js` request, opens Batch, expects both alerts and no `This part of the page stopped working.`, switches to Single (its field is still editable), removes the route, and clicks each `Try again`: the textarea appears and the results alert goes.

Screenshots: `batch-complete.png`, `batch-opened.png`, `batch-load-failed.png`.

Validation for an empty batch and an 11th URL is in `input-validation.md`.

## Gotchas

- The batch costs one rate-limit token per URL. Two URLs cost 2. Eleven URLs are rejected in the browser and cost nothing.
- The download below the batch results is named `Export batch CSV`. The history control is named `Export history CSV`. Use the exact name.
- Each View report button is named `View report for <link>`, the normalized link without its scheme: `example.org` becomes `View report for example.org/`, `https://example.com/p0` becomes `View report for example.com/p0`, plus ` (look-alike link)` for a look-alike. A link whose path runs past 48 characters is shortened as history rows speak it (`…, and <n> more characters`, see `history.md`). The drive matches it with `exact: true`; a bare substring like `example.org` also matches `example.org/path`.
- Both fixture hosts are `safe`. Check the host on the band to verify which report opened.
- Open the tab only after `networkidle` when you mean to fail its chunk: a route added earlier also fails the page's own chunks.
- The tab's screen reader hint `up to 10 links` is its description, not its name: match `getByRole("tab", { name: "Batch" })`. Moving focus to it with the arrows does not open it; press Enter or Space, or click.
- The field is named by `aria-label` only (no hidden `<label>`, which was a reading stop of its own), and its hint paragraph is `aria-hidden`: it is the field's description, so a reading cursor meets it once.
- The tab uses a hidden description outside the tablist. The field and its separate hint appear only after Batch has been chosen. Verify speech order on a physical device before reporting VoiceOver or TalkBack behavior.
- The supervised fixtures finish too quickly for a stable Cancel target. The browser suite holds the response in `scanner-controls.spec.ts` to check keyboard cancellation, the draft, stopped rows and focus restoration.
