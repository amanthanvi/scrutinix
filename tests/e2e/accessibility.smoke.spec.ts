import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import {
  encodeSharedPayload,
  gotoApp,
  holdScanStream,
  pressShiftTab,
  pressTab,
  releaseScanLines,
  settleAnimations,
  sharedPath,
  signSharedPayload,
  submitSingleScan,
  stubClipboard,
  test,
  openBatch,
  openChecks,
  openHistory,
} from "./helpers";

/** Axe measures settled colors, so entrance motion finishes first. */
async function expectNoAxeViolations(page: Page, label?: string) {
  await settleAnimations(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations, label).toEqual([]);
}

test("forced colors keep the selected mode and view legible without loading the harbor", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  const drawings: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (["/sky.svg", "/harbor.svg", "/waterline.svg"].includes(path))
      drawings.push(path);
  });
  await gotoApp(page);
  await page.waitForLoadState("load");
  await expect(page.locator(".sx-coast")).toBeHidden();
  const single = page.getByRole("tab", { name: "Single" });
  const batch = page.getByRole("tab", { name: "Batch" });
  await expect(single).toHaveCSS("text-decoration-line", "underline");
  await batch.click();
  await expect(batch).toHaveCSS("text-decoration-line", "underline");
  await expect(single).toHaveCSS("text-decoration-line", "none");
  await single.click();
  await submitSingleScan(page, "https://malicious.scrutinix.test/contrast");
  await openChecks(page);
  const view = page.getByRole("switch", { name: "Summary Full signal list" });
  await expect(view.getByText("Summary")).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  await view.press("Space");
  await expect(view.getByText("Full")).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  await expect(view.getByText("Summary")).toHaveCSS(
    "text-decoration-line",
    "none",
  );
  expect(drawings).toEqual([]);
});

test("reduced motion draws marks and turns chevrons in place", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const moved: string[] = [];
    Object.assign(window, { __moved: moved });
    // Both bubble from ::before and ::after too. Colours may still fade.
    document.addEventListener("animationstart", (event) =>
      moved.push(event.animationName),
    );
    document.addEventListener("transitionrun", ({ propertyName, target }) => {
      if (/^(transform|translate|rotate|scale)$/.test(propertyName))
        moved.push(`${propertyName} on ${(target as Element).className}`);
    });
  });
  await holdScanStream(page);
  await gotoApp(page);
  const note = page.getByRole("button", { name: "Public links only" });
  await note.click();
  await expect(note).toHaveAttribute("aria-expanded", "true");
  await submitSingleScan(page, "https://malicious.scrutinix.test/still");
  await openChecks(page);
  await releaseScanLines(page, 8);
  await expect(page.getByText("8 of 8 checks finished")).toBeVisible();
  await releaseScanLines(page, 1);
  await expect(page.getByLabel(/^scan result: malicious$/i)).toBeVisible();
  await settleAnimations(page);
  expect(
    await page.evaluate(
      () => (window as unknown as { __moved: string[] }).__moved,
    ),
  ).toEqual([]);
});

test("result view accessibility @smoke", async ({ page }) => {
  await gotoApp(page);
  await submitSingleScan(page, "https://malicious.scrutinix.test/login");
  await expect(page.getByLabel(/^scan result: malicious$/i)).toBeVisible();
  await openChecks(page);
  await page.getByRole("switch", { name: /^summary full/i }).click();
  await expect(page.getByLabel(/DNS Profile:/i)).toBeVisible();
  await expectNoAxeViolations(page);
});

/**
 * No sideways scrolling on the home, a result, the Full list with every
 * check's details open, a filtered history, a shared look-alike
 * (verified, unverified, and expired), and /about and /privacy with every
 * disclosure open, at each default text size and width given. `open`
 * gives the page for one size and width, starting with `seed`'s history.
 */
async function expectReflow(
  seed: Page,
  sizes: ReadonlyArray<readonly [standard: number, width: number]>,
  open: (standard: number, options: BrowserContextOptions) => Promise<Page>,
) {
  // Three saved scans; the first result below makes four, which brings up
  // the history filter.
  await gotoApp(seed);
  for (const [link, verdict] of [
    ["https://malicious.scrutinix.test/", /^scan result: malicious$/i],
    ["https://unreachable.scrutinix.test/", /^scan result: unknown$/i],
    ["https://example.com/", /^scan result: safe$/i],
  ] as const) {
    await submitSingleScan(seed, link);
    await expect(seed.getByLabel(verdict)).toBeVisible({ timeout: 15_000 });
  }

  // A look-alike whose registered domain ("secure-login.xyz") is kept
  // whole where it fits.
  const shared = (capturedAt: Date) =>
    encodeSharedPayload({
      verdict: "malicious",
      url: "https://paypal.com.secure-login.xyz/verify",
      summary: "Google Safe Browsing flagged this link.",
      capturedAt: capturedAt.toISOString(),
      signature: Array(8).fill("malicious"),
    });
  const fresh = shared(new Date());
  const old = shared(new Date(Date.now() - 4 * 24 * 60 * 60 * 1000));
  const sharedViews = [
    ["verified", sharedPath(fresh, signSharedPayload(fresh))],
    ["unverified", sharedPath(fresh, null)],
    ["expired", sharedPath(old, signSharedPayload(old))],
  ] as const;

  // History lives in IndexedDB, which a new context starts without.
  const storageState = await seed.context().storageState({ indexedDB: true });

  for (const [standard, width] of sizes) {
    const at = `${standard}px text at ${width}px`;
    const page = await open(standard, {
      storageState,
      viewport: { width, height: 700 },
    });
    const scrollsSideways = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
    await gotoApp(page);
    expect(await scrollsSideways(), `home, ${at}`).toBe(false);

    // A short last part ("/login") whose caption runs past it, at the
    // right edge just after the link goes inline.
    await submitSingleScan(page, "https://critical.scrutinix.test/login");
    await expect(page.getByLabel(/^scan result: critical$/i)).toBeVisible();
    expect(await scrollsSideways(), `result, ${at}`).toBe(false);
    await openChecks(page);
    const parts = page.getByRole("button", { name: "Link parts" });
    await parts.click();
    await expect(parts).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "Has it been reported?" }).click();
    expect(
      await scrollsSideways(),
      `expanded address and explanation, ${at}`,
    ).toBe(false);

    await page.getByRole("switch", { name: /^summary full/i }).click();
    await page.locator("li[data-signal] details").first().waitFor();
    await page.evaluate(() => {
      for (const row of document.querySelectorAll("details")) row.open = true;
    });
    expect(await scrollsSideways(), `full details, ${at}`).toBe(false);

    await openHistory(page);
    // A filter lengthens the export labels ("Export filtered history …").
    await page
      .getByRole("searchbox", { name: "Filter scan history" })
      .fill("scrutinix");
    await expect(
      page.getByRole("button", { name: "Export filtered history JSON" }),
    ).toBeVisible();
    expect(await scrollsSideways(), `filtered history, ${at}`).toBe(false);

    for (const [view, path] of sharedViews) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "Check another link" }),
      ).toBeVisible();
      expect(await scrollsSideways(), `${view} shared link, ${at}`).toBe(false);
    }

    // The methodology's fixed-layout tables, every disclosure open.
    for (const path of ["/about", "/privacy"]) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => {
        for (const part of document.querySelectorAll("details")) {
          part.open = true;
        }
      });
      expect(await scrollsSideways(), `${path}, ${at}`).toBe(false);
    }
  }
}

// 150% and 200% from the narrowest phone; and where the link first goes
// inline at each larger size (at the default size, 656px: the page zoom
// test, which every engine runs).
const REFLOW_SIZES = [
  [24, 320],
  [32, 320],
  [32, 360],
  [24, 960],
  [32, 1280],
] as const;

test("larger default text reflows without sideways scrolling @smoke", async ({
  page,
  pageAtDefaultTextSize,
}) => {
  await expectReflow(page, REFLOW_SIZES, pageAtDefaultTextSize);
});

/**
 * Page zoom keeps the default text size and narrows the viewport: 400% of
 * a 1280px window lays out at 320px, and 200% of a 1312px one at 656px,
 * where the link first goes inline at the default size. Safari's page zoom
 * (View > Zoom In, Aa on iOS) is this, so in WebKit, where the
 * larger-default-text tests are skipped, these are the reflow checks. Each
 * width runs on the test's own page, at the engine's default text size.
 */
function expectZoomReflow(page: Page, widths: readonly number[]) {
  return expectReflow(
    page,
    widths.map((width) => [16, width] as const),
    async (_standard, { viewport }) => {
      if (viewport) await page.setViewportSize(viewport);
      return page;
    },
  );
}

test("page zoom reflows without sideways scrolling @smoke", async ({
  page,
}) => {
  await expectZoomReflow(page, [320, 656]);
});

test.describe("on a phone", () => {
  // Overlay scrollbars: the full width is the page's, so a bleed past the
  // gutter shows here even where a desktop scrollbar would absorb it.
  test.use({ isMobile: true, hasTouch: true });

  test("larger default text reflows without sideways scrolling @smoke", async ({
    page,
    pageAtDefaultTextSize,
  }) => {
    await expectReflow(
      page,
      [
        [24, 320],
        [32, 320],
        [32, 360],
        [32, 375],
      ],
      pageAtDefaultTextSize,
    );
  });

  test("page zoom reflows without sideways scrolling @smoke", async ({
    page,
  }) => {
    await expectZoomReflow(page, [320]);
  });
});

test("home page keyboard navigation @smoke", async ({ page }) => {
  await gotoApp(page);

  // Tab, or Option+Tab in Safari on macOS (pressTab, pressShiftTab).
  await pressTab(page);
  const skipLink = page.getByRole("link", { name: /skip to content/i });
  await expect(skipLink).toBeFocused();

  const header = page.getByRole("banner");

  await pressTab(page);
  await expect(header.getByRole("link", { name: /^about$/i })).toBeFocused();

  await pressTab(page);
  await expect(header.getByRole("link", { name: /^privacy$/i })).toBeFocused();

  await pressTab(page);
  const themeToggle = page.getByRole("button", {
    name: /switch to light theme|switch to dark theme|toggle theme/i,
  });
  await expect(themeToggle).toBeFocused();

  // And back: a button to the link before it.
  await pressShiftTab(page);
  await expect(header.getByRole("link", { name: /^privacy$/i })).toBeFocused();
  await pressTab(page);
  await expect(themeToggle).toBeFocused();

  await pressTab(page);
  const single = page.getByRole("tab", { name: "Single", exact: true });
  await expect(single).toBeFocused();

  // Arrows move focus; Enter or Space chooses. A screen reader moves focus
  // as it reads (VoiceOver), and Batch must not take over then.
  await page.keyboard.press("ArrowRight");
  const batch = page.getByRole("tab", { name: "Batch", exact: true });
  await expect(batch).toBeFocused();
  await expect(batch).toHaveAccessibleDescription("up to 10 links");
  await expect(single).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(single).toBeFocused();
  await page.keyboard.press("End");
  await expect(batch).toBeFocused();
  await pressTab(page);
  await expect(page.getByRole("tabpanel", { name: "Single" })).toBeFocused();
  await pressShiftTab(page);
  await expect(single).toBeFocused();
  await pressShiftTab(page);
  await expect(themeToggle).toBeFocused();
  await pressTab(page);
  await page.keyboard.press("ArrowLeft");
  await expect(batch).toBeFocused();
  await expect(
    page.getByRole("textbox", { name: "URL to analyze" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(batch).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("textbox", { name: "URLs to analyze, one per line" }),
  ).toBeVisible();
});

test("the theme a reader picks outlasts a reload and the system's own @smoke", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await gotoApp(page);
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Switch to light theme" }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
});

test("icon tooltips never repeat the button name @smoke", async ({ page }) => {
  await stubClipboard(page);
  await gotoApp(page);
  async function checkTooltip(name: string, title = name) {
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    await expect(button).not.toHaveAttribute("title", /.*/);
    await expect(button).toHaveAccessibleDescription("");
    await expect(button.locator("[aria-hidden='true'][title]")).toHaveAttribute(
      "title",
      title,
    );
  }
  await checkTooltip("Switch to dark theme");
  await checkTooltip("Paste");
  await page.locator("#sx-url-input").fill("https://safe.scrutinix.test/");
  await checkTooltip("Public links only");
  await page.getByRole("button", { name: "Analyze URL" }).click();
  await expect(page.getByLabel("Scan result: Safe")).toBeVisible();
  await checkTooltip("Download result (JSON)");
  await checkTooltip("Share");
  await checkTooltip("Re-scan");
  await checkTooltip("Link parts", "Show link parts");
  await page.getByRole("button", { name: "Link parts" }).click();
  await checkTooltip("Link parts", "Hide link parts");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme} batch submission, results and expanded history are accessible`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await gotoApp(page);
    const input = await openBatch(page);
    await input.fill("example.org\nmalicious.scrutinix.test");
    const start = page.getByRole("button", { name: "Start batch" });
    const color = await start.evaluate((node) => getComputedStyle(node).color);
    await start.hover();
    await settleAnimations(page);
    expect(await start.evaluate((node) => getComputedStyle(node).color)).toBe(
      color,
    );
    await start.click();
    await expect(
      page.getByRole("heading", { name: "Batch results" }),
    ).toBeVisible();
    const history = page.getByRole("button", { name: "History 2 scans" });
    await expect(history).toHaveAttribute("aria-expanded", "false");
    await expectNoAxeViolations(page, "Batch results");
    await history.click();
    await page.getByRole("button", { name: "Edit 2 links" }).click();
    await input.fill("first.example.org\nlocalhost");
    await input.press("Control+Enter");
    await expect(input).toHaveAccessibleDescription(/^Line 2:/);
    await expectNoAxeViolations(page, "Batch editor and history");
  });

  test(`${colorScheme} theme has zero axe violations on a result @smoke`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await gotoApp(page);
    await submitSingleScan(page, "https://paypal.com.secure-login.xyz/verify");
    await expect(page.getByLabel(/^scan result: look-alike$/i)).toBeVisible();

    await expectNoAxeViolations(page, "Compact");
    await openChecks(page);
    await expect(page.getByRole("list", { name: "Questions" })).toBeVisible();
    await expectNoAxeViolations(page, "Summary");

    await page.getByRole("switch", { name: /^summary full/i }).click();
    await expect(page.getByRole("list", { name: "Signals" })).toBeVisible();
    await expectNoAxeViolations(page, "Full");
  });

  test(`${colorScheme} theme has zero axe violations on a pasted link taken apart @smoke`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await gotoApp(page);
    await page
      .getByRole("textbox", { name: /url to analyze/i })
      .fill("https://paypal.com.secure-login.xyz/verify");
    await page
      .getByRole("button", { name: "Expecting a particular site?" })
      .click();
    await page
      .getByRole("textbox", { name: "Which site were you expecting?" })
      .fill("PayPal");
    await expectNoAxeViolations(page);
  });

  test(`${colorScheme} theme has zero axe violations on shared links, verified or not @smoke`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    const payload = encodeSharedPayload({
      verdict: "malicious",
      url: "https://paypal.com.secure-login.xyz/verify",
      summary: "Google Safe Browsing flagged this link.",
      // Inside the 3-day window a signed share is shown for.
      capturedAt: new Date().toISOString(),
      signature: Array(8).fill("malicious"),
    });
    for (const [label, sig] of [
      [/^scan result: malicious$/i, signSharedPayload(payload)],
      ["Shared link, not verified", null],
    ] as const) {
      await page.goto(sharedPath(payload, sig), {
        waitUntil: "domcontentloaded",
      });
      await expect(page.getByLabel(label)).toBeVisible();
      // Recipient-first: the form follows the shared result.
      await expect(
        page.getByRole("heading", { name: "Check another link" }),
      ).toBeVisible();
      await expectNoAxeViolations(page, String(label));
    }
  });

  test(`${colorScheme} theme has zero axe violations at rest and on /about @smoke`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    for (const path of ["/", "/about", "/privacy"]) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("button", { name: /switch to (light|dark) theme/i }),
      ).toBeVisible();
      await expectNoAxeViolations(page, path);
    }
  });
}
