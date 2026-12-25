import { createHmac, randomBytes } from "node:crypto";

import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from "@playwright/test";

/**
 * Navigate to the app and wait for React hydration. The theme toggle's
 * accessible name flips from "Toggle theme" to "Switch to ... theme" during
 * its first client render, so once it appears the page is interactive - no
 * fixed sleeps needed.
 */
export async function gotoApp(page: Page) {
  await isolateRateLimit(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("button", { name: /switch to (light|dark) theme/i }),
  ).toBeVisible();
}

/**
 * Wait for running entrance motion to settle so axe measures final colors.
 * Infinite animations never finish, and React can cancel a transition when it
 * re-renders after hydration - a cancelled animation's `finished` rejects with
 * an AbortError - so only finite animations are awaited and cancellation
 * counts as settled.
 */
export async function settleAnimations(page: Page) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
}

/** A result folds its editor and history until requested. */
export async function openEditor(page: Page) {
  const edit = page.getByRole("button", {
    name: "Check another link",
    expanded: false,
  });
  if (await edit.isVisible()) await edit.click();
}

export async function openHistory(page: Page) {
  await page
    .getByRole("button", { name: /^History \d+ scans?$/, expanded: false })
    .click();
}

export async function openChecks(page: Page) {
  const toggle = page.getByRole("button", { name: "8 checks", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export async function openScoring(page: Page) {
  await openChecks(page);
  await page.getByText("How we reached this verdict", { exact: true }).click();
  await page.getByRole("link", { name: "Scoring", exact: true }).press("Enter");
}

export async function submitSingleScan(page: Page, url: string) {
  await openEditor(page);
  const input = page.getByRole("textbox", { name: /url to analyze/i });
  await expect(async () => {
    await input.fill(url);
    await expect(input).toHaveValue(url);
  }).toPass();
  await page.getByRole("button", { name: /analyze url/i }).click();
}

/** Choose Batch and give its field. */
export async function openBatch(page: Page) {
  await page.getByRole("tab", { name: "Batch" }).click();
  return page.getByRole("textbox", { name: "URLs to analyze, one per line" });
}

/** The body of every scan request the page starts. */
export function recordScans(page: Page): string[] {
  const scans: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/analyze"))
      scans.push(request.postData() ?? "");
  });
  return scans;
}

/** Hold a route on `held` until `release()`. */
export function gate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** Paste `value` onto a node. True when the page took the paste over. */
export function paste(target: Locator, value: string): Promise<boolean> {
  return target.evaluate((node, text) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => text },
    });
    return !node.dispatchEvent(event);
  }, value);
}

/** A clipboard of the page's own: it reads `text`, and `copiedText` gives
 * what the page wrote, without touching the system's. */
export async function stubClipboard(page: Page, text = "") {
  await page.addInitScript((value) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => value,
        writeText: async (copied: string) => {
          Object.assign(window, { __copied: copied });
        },
      },
    });
  }, text);
}

export async function copiedText(page: Page): Promise<string> {
  const copied = await page.waitForFunction(
    () => (window as { __copied?: string }).__copied,
  );
  return String(await copied.jsonValue());
}

/**
 * Pass, or fail, every request for the lazily loaded link parser's chunk:
 * tldts and its Public Suffix List, found by one of the list's entries
 * (kitakyushu.jp). tldts' export names are tree-shaken away now that only
 * `parse` is imported.
 */
export async function routeParser(
  page: Page,
  onParser: () => Promise<"go" | "fail">,
) {
  await page.route("**/_next/static/chunks/**/*.js", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (body.includes("kitakyushu") && (await onParser()) === "fail") {
      await route.abort("failed");
      return;
    }
    await route.fulfill({ response, body });
  });
}

/**
 * A look-alike's owner sentence ("This link belongs to …, not …."): one
 * paragraph, drawn with its domains set apart and spoken as one string, so
 * `getByText` finds it twice (the drawn copy and the spoken one).
 */
export function ownerSentence(scope: Page | Locator): Locator {
  return scope.locator("p.sx-owner");
}

/**
 * The text nodes a screen reader gets from an element: those outside
 * `aria-hidden` and `hidden` subtrees. A sentence split across elements can
 * be read as separate stops (an inline-block inside it was, in TalkBack and
 * VoiceOver); one text node is always one. WebKit ignores aria-hidden on a
 * `display: contents` element, so that hides nothing here, in any engine.
 */
export function spokenTextNodes(locator: Locator): Promise<string[]> {
  return locator.evaluate((root) => {
    const found: string[] = [];
    const walk = (node: Node) => {
      if (
        node instanceof Element &&
        ((node.getAttribute("aria-hidden") === "true" &&
          getComputedStyle(node).display !== "contents") ||
          node.hasAttribute("hidden"))
      ) {
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.textContent?.trim()) found.push(node.textContent);
        return;
      }
      node.childNodes.forEach(walk);
    };
    walk(root);
    return found;
  });
}

export function statusRegion(page: Page): Locator {
  return page.locator("p[role='status']");
}

/**
 * A chunk can still be on its way when a test ends (a failed import retries
 * after 1s). Closing the page then makes a route's `response.text()` throw
 * "Response has been disposed", which Playwright reports as a failed test.
 * Drop the routes first, and that late handler's error with them.
 */
async function dropContextRoutes(contexts: BrowserContext[]) {
  await Promise.all(
    contexts
      .flatMap((context) => context.pages())
      .map((page) => page.unrouteAll({ behavior: "ignoreErrors" })),
  );
}

/**
 * For `test.afterEach` in a spec whose routes read a response. It takes the
 * browser, not `page`, so that a test with a page of its own opens no other.
 */
export async function dropRoutes({ browser }: { browser: Browser }) {
  await dropContextRoutes(browser.contexts());
}

let clientCounter = 0;
// One dev server can serve many runs within the limit's window.
const runId = randomBytes(2).toString("hex");

/**
 * Give each test its own rate-limit identity. The suite runs more scans
 * than one client may start per minute (lib/server/rate-limit.ts), so the
 * limit stays as shipped and each test presents a distinct documentation
 * address through the x-real-ip header the limiter trusts. Keep the
 * run, worker and counter in separate IPv6 groups so they can't collide.
 */
export async function isolateRateLimit(page: Page) {
  const worker = base.info().workerIndex.toString(16);
  clientCounter += 1;
  await page.setExtraHTTPHeaders({
    "x-real-ip": `2001:db8:${runId}:${worker}::${clientCounter.toString(16)}`,
  });
}

/**
 * A `?shared=` payload: base64 of the URI-encoded JSON snapshot, as
 * `encodeSharedSnapshot` writes it.
 */
export function encodeSharedPayload(snapshot: object): string {
  return Buffer.from(encodeURIComponent(JSON.stringify(snapshot))).toString(
    "base64",
  );
}

/**
 * The server's signature of a payload, computed here from the documented
 * contract (lib/server/share-signing.ts) with the test-only key
 * `scripts/run-e2e.mjs` hands both the server and this runner.
 */
export function signSharedPayload(payload: string): string {
  const secret = process.env.SHARE_SIGNING_SECRET;
  if (!secret) {
    throw new Error("SHARE_SIGNING_SECRET is unset; run via npm run test:e2e.");
  }
  return createHmac("sha256", secret)
    .update(`scrutinix-share-v1\n${payload}`)
    .digest("base64url");
}

/** A `/?shared=` path, signed unless `sig` is null. */
export function sharedPath(payload: string, sig: string | null): string {
  const params = new URLSearchParams({ shared: payload });
  if (sig) params.set("sig", sig);
  return `/?${params.toString()}`;
}

/**
 * The key that moves focus through every control in this engine: Tab, or
 * Option+Tab in WebKit on macOS. There, as in Safari unless "Press Tab to
 * highlight each item on a webpage" is on, Tab reaches only text fields,
 * selects, and elements with an explicit tabindex: it skips links, buttons,
 * and checkboxes. (WebKit on Linux, like Chromium and Firefox, tabs to
 * every control.)
 */
function tabKey(page: Page): "Tab" | "Alt+Tab" {
  const engine = page.context().browser()?.browserType().name();
  return engine === "webkit" && process.platform === "darwin"
    ? "Alt+Tab"
    : "Tab";
}

export async function pressTab(page: Page) {
  await page.keyboard.press(tabKey(page));
}

export async function pressShiftTab(page: Page) {
  await page.keyboard.press(
    tabKey(page) === "Alt+Tab" ? "Alt+Shift+Tab" : "Shift+Tab",
  );
}

/**
 * Set Chromium's default text size on an open page over DevTools
 * (Page.setFontSizes), the setting a reader changes for larger text: rem
 * grows (padding and rem media queries included) while the viewport
 * doesn't, which page zoom or a root font-size override would not
 * reproduce. Chromium only; specs use `pageAtDefaultTextSize`, which works
 * in every engine that has the setting.
 */
async function setDefaultTextSize(page: Page, standard: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.setFontSizes", { fontSizes: { standard, fixed: 13 } });
}

/**
 * Opens a new page, in a new context with the test's options (viewport,
 * isMobile, baseURL, ...) plus `options`, whose browser's default text size
 * is `standard` px. The page starts blank: navigate it and recreate any
 * state the check needs (`options.storageState` carries history).
 */
export type PageAtDefaultTextSize = (
  standard: number,
  options?: BrowserContextOptions,
) => Promise<Page>;

/**
 * `test` with `pageAtDefaultTextSize`, the engine-portable way to see a
 * page at a reader's default text size:
 *
 * - Chromium: a context in the test's browser, set over DevTools before
 *   anything loads.
 * - Firefox: a context in a browser launched with the reader's preference
 *   (Playwright sets Firefox preferences only at launch), one browser per
 *   size, shared by the worker's tests; at Firefox's default (16px), the
 *   test's own browser.
 * - WebKit: the test is skipped before it starts, so request the fixture
 *   only in tests that need the setting.
 *
 * (Playwright's docs call each fixture's `provide` argument `use`, a name
 * react-hooks/rules-of-hooks reads as a React hook.)
 */
export const test = base.extend<
  { pageAtDefaultTextSize: PageAtDefaultTextSize },
  { firefoxAtDefaultTextSize: (standard: number) => Promise<Browser> }
>({
  firefoxAtDefaultTextSize: [
    async ({ playwright, launchOptions }, provide) => {
      const launched = new Map<number, Promise<Browser>>();
      await provide((standard) => {
        let browser = launched.get(standard);
        if (!browser) {
          // The project's launch options (headless, args, and on macOS
          // env with MOZ_APP_DATA) apply as well, merged at the top level
          // only: spread `launchOptions.env` into any `env` passed here.
          browser = playwright.firefox.launch({
            firefoxUserPrefs: {
              ...launchOptions.firefoxUserPrefs,
              // Firefox's size for Latin text; the page is lang="en".
              "font.size.variable.x-western": standard,
            },
          });
          launched.set(standard, browser);
        }
        return browser;
      });
      const browsers = await Promise.allSettled(launched.values());
      for (const browser of browsers) {
        if (browser.status === "fulfilled") await browser.value.close();
      }
    },
    { scope: "worker" },
  ],
  pageAtDefaultTextSize: async (
    { browser, browserName, firefoxAtDefaultTextSize },
    provide,
    testInfo,
  ) => {
    testInfo.skip(
      browserName === "webkit",
      "Safari has no default text size setting; the page zoom tests cover it.",
    );
    const contexts: BrowserContext[] = [];
    await provide(async (standard, options = {}) => {
      const host =
        browserName === "firefox" && standard !== 16
          ? await firefoxAtDefaultTextSize(standard)
          : browser;
      const context = await host.newContext(options);
      contexts.push(context);
      const page = await context.newPage();
      if (browserName === "chromium") {
        await setDefaultTextSize(page, standard);
      }
      return page;
    });
    // Firefox draws these in a browser that `dropRoutes` does not see.
    await dropContextRoutes(contexts);
    for (const context of contexts) await context.close();
  },
});

/**
 * Hold every scan's NDJSON stream on this page: the real fixture response
 * is read in full, then handed to the app one line at a time.
 * `scan_started` goes out at once; `releaseScanLines(page, n)` sends the
 * next n lines (eight signal results, then `scan_complete`). `failCheck`
 * turns one check into a failure (its line and the final result), as a
 * provider timeout would, so the result carries a coverage caveat.
 */
export async function holdScanStream(
  page: Page,
  { failCheck = null }: { failCheck?: string | null } = {},
) {
  await page.addInitScript((failed) => {
    const failure = {
      status: "error",
      data: null,
      error: "This check could not be completed.",
      durationMs: 1,
    };
    const rewrite = (line: string) => {
      if (!failed) return line;
      const event = JSON.parse(line);
      if (event.type === "signal_result" && event.name === failed) {
        event.result = failure;
      }
      if (event.type === "scan_complete") {
        event.result.signals[failed] = failure;
      }
      return JSON.stringify(event);
    };
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : input;
      if (!new URL(url, location.href).pathname.endsWith("/api/analyze")) {
        return realFetch(input, init);
      }
      const response = await realFetch(input, init);
      const lines = (await response.text())
        .split("\n")
        .filter(Boolean)
        .map(rewrite);
      const encoder = new TextEncoder();
      let sent = 0;
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
        },
      });
      const release = (count: number) => {
        for (; count > 0 && sent < lines.length; count -= 1) {
          stream.enqueue(encoder.encode(`${lines[sent]}\n`));
          sent += 1;
        }
        if (sent === lines.length) {
          stream.close();
          // Sent in full: the next scan on this page brings its own.
          delete (window as { __sxRelease?: unknown }).__sxRelease;
        }
      };
      (window as unknown as { __sxRelease: typeof release }).__sxRelease =
        release;
      release(1);
      return new Response(body, {
        status: response.status,
        headers: response.headers,
      });
    };
  }, failCheck);
}

export async function releaseScanLines(page: Page, count: number) {
  // The questions show as pending before the response arrives.
  await page.waitForFunction(() => "__sxRelease" in window);
  await page.evaluate(
    (n) =>
      (window as unknown as { __sxRelease: (n: number) => void }).__sxRelease(
        n,
      ),
    count,
  );
}
