import { expect, test, type Page } from "@playwright/test";

import {
  dropRoutes,
  gate,
  gotoApp,
  holdScanStream,
  openChecks,
  releaseScanLines,
  routeParser,
  submitSingleScan,
  test as textSizeTest,
} from "./helpers";

test.afterEach(dropRoutes);

/**
 * Nothing on the page moves when a scan lands. From "Checking" on, the
 * band holds the room the tallest verdict that can still land takes, and
 * nothing above the evidence collapses or appears as the verdict lands, so
 * for every fixture verdict the band keeps its height, the evidence keeps
 * its place, and the browser records no layout shift. The one exception,
 * a coverage caveat, is pinned below. Depends on SCRUTINIX_TEST_FIXTURES=1
 * (scripts/run-e2e.mjs); see lib/server/test-fixtures.ts for the scenarios.
 */

const VERDICTS = [
  ["https://example.com/", "Safe"],
  ["https://malicious.scrutinix.test/login", "Malicious"],
  ["https://critical.scrutinix.test/login", "Critical"],
  ["https://unreachable.scrutinix.test/", "Unknown"],
  ["https://error.scrutinix.test/", "Error"],
  ["https://feed-hit.scrutinix.test/payload.exe", "Malicious"],
  ["https://long-hop.scrutinix.test/", "Safe"],
  ["https://paypal.com.safe.scrutinix.test/login", "Look-alike"],
] as const;

const PHONE = { name: "phone", width: 375, height: 812, mobile: true };
const DESKTOP = { name: "desktop", width: 1280, height: 900, mobile: false };

const VIEWPORTS = [
  PHONE,
  { name: "tablet", width: 768, height: 1024, mobile: false },
  DESKTOP,
] as const;

/** The band's height and where everything from it to the evidence sits. */
type Layout = {
  band: number;
  /** What the band says first: the word, then the instruction. */
  said: (number | null)[];
  tops: number[];
  /** The individual checks stay put as each reading arrives. */
  strip: number[];
  items: number[];
};

/**
 * Before the page's own scripts run: `sxLayout`, the measure `layout`
 * takes; a watch that takes it at every frame from `markLanding` until
 * `landing` reads it, so a move that undoes itself before the end state is
 * measured is caught in every engine; and, where the engine records layout
 * shifts (Chromium alone), every shift with its start time, input or not:
 * a landing happens long after the tap, and any shift after `markLanding`
 * is the landing's.
 *
 * The measure is the band's height and where everything from the band to
 * the last question (or row) sits on the page: layout offsets, so neither
 * scrolling nor the viewport's edge hides a move. When all eight checks
 * return the same failure the evidence already shows its eight rows before
 * the verdict arrives.
 */
async function watchLayout(page: Page) {
  await page.addInitScript(() => {
    const top = (node: Element) => {
      let sum = 0;
      for (
        let at: HTMLElement | null = node as HTMLElement;
        at;
        at = at.offsetParent as HTMLElement | null
      ) {
        sum += at.offsetTop;
      }
      return sum;
    };
    const measure = (): Layout | null => {
      const heading = document.getElementById("sx-verdict-heading");
      const band = heading?.closest("section");
      if (!band) return null;
      const marks = [
        band,
        document.getElementById("sx-link-anatomy-heading"),
        document.getElementById("sx-evidence-heading"),
        document.querySelector(
          '#sx-check-index:not([hidden]) [role="toolbar"]',
        ),
        document.querySelector(
          'ul[aria-label="Questions"], ul[aria-label="Signals"]',
        ),
      ].filter((node): node is Element => node !== null);
      const questions = document.querySelectorAll(
        'ul[aria-label="Questions"] h4',
      );
      const strip = document.querySelector(
        '#sx-check-index:not([hidden]) [role="toolbar"], .sx-checks-toggle[aria-expanded="false"] .sx-check-marks',
      );
      const stripTop = strip?.getBoundingClientRect().top ?? 0;
      return {
        band: band.getBoundingClientRect().height,
        said: [
          heading,
          band.querySelector(":scope > .sx-band-body > .sx-band-imperative"),
        ].map((node) => (node ? top(node) : null)),
        tops: marks.map(top),
        strip: strip
          ? [
              strip.getBoundingClientRect().height,
              ...Array.from(
                strip.querySelectorAll(
                  ".sx-cell-name, .sx-cell, .sx-check-state",
                ),
                (node) =>
                  Math.round(node.getBoundingClientRect().top - stripTop),
              ),
            ]
          : [],
        items: [
          ...(questions.length > 0
            ? questions
            : document.querySelectorAll('ul[aria-label="Signals"] > li')),
        ].map(top),
      };
    };

    const frames: (Layout | null)[] = [];
    let watching = false;
    const watch = () => {
      if (!watching) return;
      requestAnimationFrame(watch);
      frames.push(measure());
    };

    const shifts: { at: number; value: number; moved: string[] }[] = [];
    const recorded =
      PerformanceObserver.supportedEntryTypes.includes("layout-shift");
    Object.assign(window, {
      sxLayout: measure,
      sxFrames: frames,
      sxWatch: (on: boolean) => {
        if (on && !watching) {
          frames.length = 0;
          requestAnimationFrame(watch);
        }
        watching = on;
      },
      sxShifts: shifts,
      sxShiftsRecorded: recorded,
      sxLanding: Infinity,
    });
    if (!recorded) return;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        startTime: number;
        value: number;
        sources?: { node?: Node | null }[];
      }[]) {
        shifts.push({
          at: entry.startTime,
          value: entry.value,
          moved: (entry.sources ?? []).map((source) =>
            source.node instanceof Element
              ? `${source.node.tagName.toLowerCase()}.${source.node.className}`
              : String(source.node?.nodeName),
          ),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function layout(page: Page) {
  const now = await page.evaluate(() =>
    (window as unknown as { sxLayout: () => Layout | null }).sxLayout(),
  );
  if (!now) throw new Error("No verdict band.");
  return now;
}

/** From here, anything that moves is the landing's: watch every frame. */
async function markLanding(page: Page) {
  await page.evaluate(async () => {
    // A layout read can already see the last streamed answer while that
    // frame is still waiting to paint. Let it paint before timestamping
    // the verdict. The stream stays held until the watch is armed.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    Object.assign(window, { sxLanding: performance.now() });
    (window as unknown as { sxWatch: (on: boolean) => void }).sxWatch(true);
  });
}

/** Let the frames after the landing draw, then stop the watch and read it. */
async function landing(page: Page) {
  return page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { sxFrames, sxWatch, sxShifts, sxShiftsRecorded, sxLanding } =
      window as unknown as {
        sxFrames: (Layout | null)[];
        sxWatch: (on: boolean) => void;
        sxShifts: { at: number; value: number; moved: string[] }[];
        sxShiftsRecorded: boolean;
        sxLanding: number;
      };
    sxWatch(false);
    const landed = sxShifts.filter((shift) => shift.at >= sxLanding);
    return {
      frames: [...sxFrames],
      recorded: sxShiftsRecorded,
      sum: landed.reduce((total, shift) => total + shift.value, 0),
      moved: landed.flatMap((shift) => shift.moved),
    };
  });
}

/**
 * The verdict lands as `label` and nothing moves at any frame, in every
 * engine. Chromium must also record no layout shift; Firefox and WebKit
 * have no Layout Instability API, where an empty record proves nothing.
 */
async function expectStillLanding(
  page: Page,
  browserName: string,
  label: string,
  before: Layout,
  at = label,
) {
  await markLanding(page);
  await releaseScanLines(page, 1);
  await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  const { frames, recorded, sum, moved } = await landing(page);
  expect(frames.length, `${at}: frames measured`).toBeGreaterThan(0);
  for (const frame of [...frames, await layout(page)]) {
    expect(frame, at).toEqual(before);
  }
  if (browserName === "chromium") {
    expect(recorded, "Chromium records layout shifts").toBe(true);
  }
  if (recorded) expect(sum, `${at}: moved ${moved.join(", ")}`).toBe(0);
}

/** Every check's cell has settled in the strip. */
async function expectChecksLanded(page: Page) {
  await expect(
    page
      .getByRole("button", { name: "8 checks", exact: true })
      .locator('[data-severity]:not([data-severity="pending"])'),
  ).toHaveCount(8);
}

for (const viewport of VIEWPORTS) {
  test.describe(`on a ${viewport.name}`, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.mobile,
      hasTouch: viewport.mobile,
    });

    for (const expanded of [false, true]) {
      test(`nothing moves when any verdict lands (${viewport.width}px, ${expanded ? "expanded" : "compact"})`, async ({
        page,
        browserName,
      }) => {
        test.setTimeout(120_000);
        await watchLayout(page);
        await holdScanStream(page);
        for (const [link, word] of VERDICTS) {
          await gotoApp(page);
          await page.evaluate(() => document.fonts.ready);
          await submitSingleScan(page, link);
          const checking = page.getByLabel("Scanning URL");
          await expect(checking).toBeVisible();
          // Exercise both the compact header and the expanded index. The
          // check marks must hold their positions when the list is open.
          if (expanded) await openChecks(page);
          const started = await layout(page);

          // Every check lands; the verdict hasn't.
          await releaseScanLines(page, 8);
          await expectChecksLanded(page);
          await expect(checking).toBeVisible();
          const before = await layout(page);
          expect(before.band, `${link}: checks landing`).toBe(started.band);
          expect(started.strip).toHaveLength(1 + 8 * (expanded ? 3 : 1));
          expect(before.strip, `${link}: readings landing`).toEqual(
            started.strip,
          );

          if (expanded && word === "Error") {
            expect(before.items, "eight rows").toHaveLength(8);
          }
          await expectStillLanding(
            page,
            browserName,
            `Scan result: ${word}`,
            before,
            link,
          );
        }
      });
    }
  });
}

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  test("a Safe verdict held for the address check, and the one it becomes, keep the band's height", async ({
    page,
    browserName,
  }) => {
    const { held: parserHeld, release: releaseParser } = gate();
    await routeParser(page, async () => {
      await parserHeld;
      return "go";
    });
    await watchLayout(page);
    await holdScanStream(page);
    await gotoApp(page);
    await page.evaluate(() => document.fonts.ready);
    await submitSingleScan(page, "https://example.com/");
    await releaseScanLines(page, 8);
    await expectChecksLanded(page);
    const before = await layout(page);

    // The verdict lands while the parser is still loading: the band holds.
    await expectStillLanding(
      page,
      browserName,
      "Checking the link's address",
      before,
    );

    // The parser arrives: the band states the verdict in the same room.
    // (The link's breakdown below it is drawn only now, so it may reflow.)
    await markLanding(page);
    releaseParser();
    await expect(
      page.getByLabel("Scan result: Safe", { exact: true }),
    ).toBeVisible();
    for (const frame of [...(await landing(page)).frames, await layout(page)]) {
      expect([frame?.band, frame?.said, frame?.tops[0]]).toEqual([
        before.band,
        before.said,
        before.tops[0],
      ]);
    }
  });

  test("an Unconfirmed verdict lands without moving anything", async ({
    page,
    browserName,
  }) => {
    let parserRequests = 0;
    await routeParser(page, async () => {
      parserRequests += 1;
      return "fail";
    });
    await watchLayout(page);
    await holdScanStream(page);
    await gotoApp(page);
    await page.evaluate(() => document.fonts.ready);
    // Typing loads the parser; let it fail (and be retried) first.
    await page
      .getByRole("textbox", { name: /url to analyze/i })
      .fill("https://paypal.com.safe.scrutinix.test/login");
    await expect.poll(() => parserRequests).toBeGreaterThanOrEqual(3);
    await page.getByRole("button", { name: /analyze url/i }).click();
    await releaseScanLines(page, 8);
    await expectChecksLanded(page);
    // The unparsed address stays visible without a guessed owner.
    await expect(page.locator("#sx-link-anatomy")).toContainText(
      "paypal.com.safe.scrutinix.test",
    );
    await expect(page.locator("#sx-link-anatomy .sx-anat-owner")).toHaveCount(
      0,
    );
    const before = await layout(page);

    await expectStillLanding(
      page,
      browserName,
      "Scan result: Unconfirmed",
      before,
    );
  });
});

/** An Error result draws no switch but holds its place at any text size. */
for (const standard of [24, 32]) {
  textSizeTest(
    `an Error result moves nothing at ${standard}px text (375px)`,
    async ({ pageAtDefaultTextSize, browserName }) => {
      const page = await pageAtDefaultTextSize(standard, {
        viewport: { width: 375, height: 812 },
      });
      await watchLayout(page);
      await holdScanStream(page);
      await gotoApp(page);
      await page.evaluate(() => document.fonts.ready);
      await submitSingleScan(page, "https://error.scrutinix.test/");
      await openChecks(page);
      await releaseScanLines(page, 8);
      await expectChecksLanded(page);
      const before = await layout(page);

      await expectStillLanding(page, browserName, "Scan result: Error", before);
    },
  );
}

/**
 * A coverage caveat is the one thing a landing still adds. Which checks
 * failed or only partly answered is known before the verdict, but the
 * sentence that qualifies the verdict is stated with it, under the
 * instruction, and holding a line for it would leave a gap in every band.
 * It may grow the band by its own lines, at most (none where the verdict
 * leaves room), and moves nothing else: the word and instruction stay, and
 * everything below moves by exactly what the band grew.
 */
for (const viewport of [PHONE, DESKTOP]) {
  test.describe(`on a ${viewport.name}`, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.mobile,
      hasTouch: viewport.mobile,
    });

    test(`a coverage caveat adds only its own lines (${viewport.width}px)`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await watchLayout(page);
      await holdScanStream(page, { failCheck: "whois" });
      for (const [link, word] of [
        ["https://malicious.scrutinix.test/login", "Malicious"],
        ["https://example.com/", "Safe"],
        ["https://unreachable.scrutinix.test/", "Unknown"],
      ] as const) {
        await gotoApp(page);
        await page.evaluate(() => document.fonts.ready);
        await submitSingleScan(page, link);
        await openChecks(page);
        await releaseScanLines(page, 8);
        await expectChecksLanded(page);
        const before = await layout(page);

        await releaseScanLines(page, 1);
        const band = page.getByLabel(`Scan result: ${word}`, { exact: true });
        await expect(band).toBeVisible();
        const caveat = band.locator(
          ":scope > .sx-band-body > .sx-band-tail > p:not(.sx-band-line)",
        );
        await expect(caveat).toHaveText("Domain Registration didn't finish.");
        const lines = await caveat.evaluate(
          (node) =>
            node.getBoundingClientRect().height +
            parseFloat(getComputedStyle(node).marginTop),
        );
        const after = await layout(page);
        const grew = after.band - before.band;
        expect(grew, `${link}: band growth`).toBeGreaterThanOrEqual(0);
        expect(grew, `${link}: band growth`).toBeLessThanOrEqual(lines + 0.5);
        expect(after.said, `${link}: word and instruction`).toEqual(
          before.said,
        );
        // Everything below the band moves by the band's growth and no more.
        // Layout offsets are whole pixels and the growth is not, so each
        // may round either way: one rounding before and one after leave a
        // true move less than 1px off (0.97px seen, Chromium on Linux).
        expect(after.tops[0], `${link}: band`).toBe(before.tops[0]);
        const below = [
          ...before.tops
            .slice(1)
            .map((offset, index) => [offset, after.tops[index + 1] ?? NaN]),
          ...before.items.map((offset, index) => [
            offset,
            after.items[index] ?? NaN,
          ]),
        ];
        expect(below.length, `${link}: compared`).toBeGreaterThan(5);
        for (const [was, is] of below) {
          expect(
            Math.abs((is ?? NaN) - (was ?? NaN) - grew),
            `${link}: ${was} moved to ${is}, the band grew ${grew}`,
          ).toBeLessThanOrEqual(1);
        }
      }
    });
  });
}
