# Site chrome

The frame around every page: skip link, wordmark, About and Privacy, theme control, footer, and a way back from unknown paths.

## Sub-features

- skip-link: first Tab stop is `Skip to content`, targeting `#main-content`
- header: lighthouse and wordmark, navigation `Primary` (About, Privacy, the theme button)
- keyboard: Tab order is Skip to content, About, Privacy, the theme button, then tab `Single`; the arrow keys move focus between `Single` and `Batch` without switching (Enter or Space switches)
- status: an empty `p[role='status']` (`components/ui/announcer.tsx`) is in every page from the first paint; notifications, a link arriving through `?url=`, the expected-site answer, and history Clear/Undo are said there once and cleared a few seconds later
- headline: the home `<h1>` is `Is this link what it says it is?`, in the Newsreader display serif
- previews: the headline is the site's line everywhere it is stated. The title (and `og:title`, `twitter:title`) is `Scrutinix — Is this link what it says it is?` on `/` and on a shared link that isn't verified or has expired; `og:description` and `twitter:description` are `Eight separate checks, one plain verdict.`; `og:image` and `twitter:image` are the same `/opengraph-image?<hash>` URL, the default card with the headline in two lines (`Is this link` / `what it says it is?`), and `og:image:alt` and `twitter:image:alt` are `Scrutinix: Is this link what it says it is?` followed by the card's supporting line; the `public/site.webmanifest` description is `Is this link what it says it is? Eight separate checks, one plain verdict.` `/about` and `/privacy` have their own titles and the same `og:` and `twitter:` lines, card, and alt text. A verified shared result previews its result instead (share-and-rescan).
- footer: navigation `Footer` with About, Privacy and Source
- not-found: unknown paths return 404 and offer `Go to the scanner`

## How to get to it (user POV)

Open `/`. The wordmark on the home page is text, not a link. On `/about` and `/privacy` the wordmark is the link `Scrutinix home` back to `/`. Tab once from the top of the home page to focus Skip to content; keep tabbing through About, Privacy, and the theme button to the Single tab. The footer is the last landmark. Use `Skip to content` to focus the main landmark. From the end of About or Privacy, `Check a link` opens a new scan and focuses the empty field. Browser Back from those pages restores the previous scanner visit.

## Driving it with Playwright

`npm run verify:drive` test `site chrome and theme`, plus the navigation in `about and privacy`.

- `page.getByRole("heading", { level: 1, name: "Is this link what it says it is?" })`
- `expect(page).toHaveTitle("Scrutinix — Is this link what it says it is?")`; the e2e test `every preview of the site states the home headline` (`tests/e2e/app.smoke.spec.ts`) checks the `og:`/`twitter:` tags on `/`, `/about`, and `/privacy`, the card's lines, and the manifest against the `<h1>`; `tests/unit/og-default-card.test.ts` checks the card draws those lines and that its alt text reads the card
- `page.getByRole("link", { name: "Skip to content" })` after one Tab, then About and Privacy in `page.getByRole("navigation", { name: "Primary" })`, the theme button, and `page.getByRole("tab", { name: "Single" })`; ArrowRight focuses tab `Batch`
- `page.getByRole("navigation", { name: "Footer" })` has links `About`, `Privacy`, and `Source`
- The empty `Scan history` region is attached and draws nothing
- `page.goto("/no-such-scrutinix-page")` shows `This page could not be found.` and a `Go to the scanner` link to `/`
- From `/privacy`, `page.getByRole("link", { name: "Scrutinix home" })` returns to the scan console

Screenshots: `chrome-theme.png`, `not-found.png`.

## Gotchas

- The theme button's accessible name is `Toggle theme` until the client has mounted, then `Switch to light theme` or `Switch to dark theme`. Wait for the settled name before clicking. `gotoApp` (and `waitForHydration`) in `scripts/support.ts` do this. Its tooltip is a `title` on an `aria-hidden` layer over the button: a `title` on the button itself was read again after its name.
- As soon as the band or Batch results appear (including `Checking`), the day or night harbor disappears, the home `<h1>` is visually hidden (it stays in the outline), so the verdict owns the first view. Assert the headline before a scan, not after.
- A shared result link (`/?shared=…`) has no visible headline: its `<h1>` is the visually hidden `A link shared with you`, and the Single form sits under the h2 `Check another link`. In Batch, the editor comes before the list.
- Next.js dev adds a small dev-tools badge. Click by role, not by coordinates.
