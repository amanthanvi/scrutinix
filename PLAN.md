# PLAN.md

Open work, pins and decisions with no other home. Shipped work is in git
history and `CHANGELOG.md`. See `SPEC.md` section 10 for the decision log,
`DESIGN.md` for the visual system and `CLAUDE.md` for the directory map.

## Now

- Production runs the shared cache and the rate limits on the Vercel-connected Upstash store, through `KV_REST_API_*`.

## Work Items

### Open

- [ ] Owner: confirm Share → Scrutinix on a real Android device after deploy.
- [ ] Owner: decide whether flagged strip cells keep the red ramp or go ink. One panel judge and the critique preferred ink.
- [ ] Owner: add `Proof` to `fleet-merge-gate`'s required checks once it has run green on a few pull requests.
- [ ] Code-owner review is being turned on in the `fleet-merge-gate` ruleset (by Aman's steward). Every fleet PR is authored as amanthanvi and GitHub ignores an author's own approval, so a PR touching the guard files will need Aman to merge it through his admin bypass. That's intended.
- [ ] Scoring: `lib/domain/url-structure-risk.ts` scores a brand in the subdomain only for its listed `IMPERSONATED_BRANDS`. A generic domain spelled there (`<anything>.com.<owner>`) is surfaced by the link anatomy but adds no score, so such links can still read Safe. Consider a scored brand-agnostic signal.
- [ ] The DNSBL resolver can wait 2 s per nameserver. Its answers feed the score, so bounding it is a separate decision.
- [ ] Decide what an unset `NEXT_PUBLIC_APP_URL` should mean in production. Today a copy names https://www.scrutinix.net in its sitemap and previews.
- [ ] A page that refreshes to its own address with a `#fragment` added reads as moving on (`hasUnfollowedRedirect`).
- [ ] No test shows a crafted URL containing a script tag. `SPEC.md` section 5 has the rule: sanitize all URL rendering, never inject raw HTML.

### December 2026 audit

- [x] Rate limits: both windows are fixed, a refused request costs nothing, and a Redis call past 1 s falls back to memory and is logged (#130).
- [x] Corrected the docs and design records against the code, and fixed check scripts that could pass without checking or leave processes running (#131).
- [x] Verdict copy: 29 distinct bugs from 32 reports fixed. Summaries, caveats, Summary, Full, CSV, share cards, `/about` and `/privacy` state only what the checks found (#132).
- [x] Server checks: 38 reported bugs fixed. Unanswered lookups are lost coverage, limits are wall-clock and cover the body, and the result cache is v4 (#133).
- [x] Link and page detection: 19 bugs fixed, with no change to points or bands (#134).
- [x] Removed the verify skill. Its unique checks moved to `tests/e2e` and the Proof rules to `AGENTS.md` (#135).
- [x] Interface: 24 reported bugs fixed, including green success notices outside a Safe verdict (#136).
- [x] Gave each fact in the docs one home, and the three server-running scripts one way to start, watch and stop a server.

## Pins

- Playwright and `playwright-core` stay on exact 1.64.1 until a stable release fixes `microsoft/playwright#43967`: 1.65.0 crashes Firefox when an axe scan follows a role lookup on `aria-labelledby`.
- `lighthouse` stays on exact 13.5.0. 13.6.0 pulls the `sentry` CLI (`FSL-1.1-Apache-2.0`).
- Keep the npm `overrides` until upstream pins move past the vulnerable versions. `sharp` is pinned twice, so raise both together: Next asks for `^0.35.6` and would otherwise install a second copy.

## Kept on purpose

- The radius steps, which `DESIGN.md` names, and the shadcn-compatible aliases in `app/globals.css` (#102).
- Two local branches exist on no remote: `prototype/scrutinix-lookout` (the home-screen comparison) and `t3/prototype-three-scrutinix-design` (three report layouts with a switcher).
