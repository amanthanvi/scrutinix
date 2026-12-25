import { expect, test, type Page } from "@playwright/test";

import {
  encodeSharedPayload,
  gate,
  isolateRateLimit,
  ownerSentence,
  recordScans,
  routeParser,
  sharedPath,
  signSharedPayload,
  statusRegion,
  openChecks,
  openEditor,
  openScoring,
} from "./helpers";

const LINK = "https://malicious.scrutinix.test/login";

/** What each response from /share tried to store: its Set-Cookie, if any. */
function recordShareCookies(page: Page): Promise<string | null>[] {
  const cookies: Promise<string | null>[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/share") {
      cookies.push(response.headerValue("set-cookie"));
    }
  });
  return cookies;
}

/**
 * Launch the share target the way the share sheet does. The share target
 * is a POST navigation the browser builds itself: turn a browser-initiated
 * navigation to /share into that POST. Chromium's network stack still
 * stamps it Sec-Fetch-Site: none, as it does for a real launch. Resolves
 * with the request /share received, as sent.
 */
async function launchFromShareSheet(
  page: Page,
  fields: Record<string, string>,
) {
  await page.route("**/share", (route) =>
    route.continue({
      method: "POST",
      headers: {
        ...route.request().headers(),
        "content-type": "application/x-www-form-urlencoded",
      },
      postData: new URLSearchParams(fields).toString(),
    }),
  );
  const shared = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/share",
  );
  await page.goto("/share");
  await page.unroute("**/share");
  return (await shared).request();
}

/** The Single field, hydrated (the theme toggle names its target once mounted). */
async function urlField(page: Page) {
  await expect(
    page.getByRole("button", { name: /switch to (light|dark) theme/i }),
  ).toBeVisible();
  return page.getByRole("textbox", { name: /url to analyze/i });
}

/**
 * The page the link arrived on: the link filled in and taken apart below
 * the field, Analyze focused, and no scan, however long it waits.
 */
async function expectWaitingForAnalyze(
  page: Page,
  scans: string[],
  link: string,
) {
  const input = await urlField(page);
  await expect(input).toHaveValue(link);
  await page.waitForTimeout(750);
  expect(scans).toEqual([]);
  await expect(page.getByLabel(/^scan result/i)).toHaveCount(0);
  // Analyze holds focus; the field doesn't, so no keyboard covers the link.
  await expect(page.getByRole("button", { name: "Analyze URL" })).toBeFocused();
  await expect(input).not.toBeFocused();
  await expect(
    page.getByRole("region", { name: "The link, taken apart" }),
  ).toContainText("scrutinix.test");
  // Said once, politely, so the arrival doesn't depend on focus (TalkBack
  // said only "Analyze URL, button"; VoiceOver's page read moves focus).
  await expect(statusRegion(page)).toHaveText(
    `Link filled in: ${new URL(link).hostname}. Press Analyze to check it.`,
  );
}

/** Tap Analyze: exactly one scan, of the link in the field. */
async function analyzeOnce(page: Page, scans: string[]) {
  await page.getByRole("button", { name: /analyze url/i }).click();
  await expect(page.getByLabel(/^scan result: malicious$/i)).toBeVisible();
  await page.waitForTimeout(500);
  expect(scans).toHaveLength(1);
  // The result replaced what the page opened on.
  expect(new URL(page.url()).searchParams.has("url")).toBe(false);
}

test("a /?url= link fills in the field and waits for Analyze @smoke", async ({
  page,
}) => {
  await isolateRateLimit(page);
  const scans = recordScans(page);
  // Normalized on the server: scheme and host case, default port, fragment.
  await page.goto(
    `/?url=${encodeURIComponent("HTTPS://Malicious.Scrutinix.Test:443/login#top")}`,
  );
  await expectWaitingForAnalyze(page, scans, LINK);
  await analyzeOnce(page, scans);

  // Anything that is not a link to check prefills nothing, silently.
  await page.goto(`/?url=${encodeURIComponent("%%%")}`);
  await expect(await urlField(page)).toHaveValue("");
  expect(scans).toHaveLength(1);
});

test("a prefilled link names its owner before the parser arrives, until edited", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 440 });
  const scans = recordScans(page);
  let parserRequested = false;
  const { held, release } = gate();
  await routeParser(page, async () => {
    parserRequested = true;
    await held;
    return "go";
  });
  const link = "https://paypal.com.safe.scrutinix.test/login";
  const anatomy = page.getByRole("region", { name: "The link, taken apart" });
  try {
    // The held chunk can hold up the page's load event.
    await page.goto(`/?url=${encodeURIComponent(link)}`, {
      waitUntil: "domcontentloaded",
    });
    const field = await urlField(page);
    await expect.poll(() => parserRequested).toBe(true);
    await expect(ownerSentence(anatomy)).toContainText(
      "This link belongs to scrutinix.test, not paypal.com.",
    );
    await expect(statusRegion(page)).toContainText(
      "This link belongs to scrutinix.test, not paypal.com.",
    );
    await expect(ownerSentence(anatomy)).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("button", { name: "Analyze URL" }),
    ).toBeInViewport({ ratio: 1 });
    await field.fill("https://other.example.org/");
    await expect(anatomy).toHaveCount(0);
    await expect(statusRegion(page)).toBeEmpty();
  } finally {
    release();
  }
  await expect(anatomy).toContainText("example.org");
  await expect(ownerSentence(anatomy)).toHaveCount(0);
  await expect(
    anatomy.getByRole("button", { name: /Expecting/ }),
  ).toBeEnabled();
  expect(scans).toEqual([]);
});

test("a prefilled link the browser encodes differently keeps the server's page", async ({
  page,
}) => {
  // Chromium writes "|" in a path as "%7C". The server doesn't.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/?url=${encodeURIComponent("https://example.org/a|b")}`);
  const anatomy = page.getByRole("region", { name: "The link, taken apart" });
  // This button waits for the browser's parser, so hydration is done.
  await expect(
    anatomy.getByRole("button", { name: /Expecting/ }),
  ).toBeEnabled();
  expect(errors).toEqual([]);
});

test("Share → Scrutinix fills in the shared link and waits for Analyze @smoke", async ({
  page,
}) => {
  await isolateRateLimit(page);
  const scans = recordScans(page);
  const shareCookies = recordShareCookies(page);
  const sent = await launchFromShareSheet(page, {
    title: "Delivery",
    text: `Your parcel is waiting: ${LINK}`,
    url: "",
  });

  // The share sheet's own POST (Sec-Fetch-Site: none, which Playwright
  // doesn't report for a routed request), which sets nothing and only
  // fills in.
  expect(sent.method()).toBe("POST");
  expect(await Promise.all(shareCookies)).toEqual([null]);
  expect(await page.context().cookies()).toEqual([]);
  expect([...new URL(page.url()).searchParams.keys()]).toEqual(["url"]);
  await expectWaitingForAnalyze(page, scans, LINK);
  await analyzeOnce(page, scans);
});

test("a share with no link says so in one quiet line @smoke", async ({
  page,
}) => {
  await isolateRateLimit(page);
  const note = "We didn't find a link to check in what you shared.";
  // Android shares plain text as title and text, with no url.
  await launchFromShareSheet(page, {
    title: "Dinner plans",
    text: "Call me when you get home, the door code is the usual one.",
  });

  // Nothing of the text rides along: only the flag.
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    nolink: "1",
  });
  const input = await urlField(page);
  await expect(input).toHaveValue("");

  // One line under the form, in reading order too; spoken once, politely,
  // from the page's status region.
  const line = page.locator("p:not([role='status'])", { hasText: note });
  await expect(line).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: note })).toHaveText(
    note,
  );
  expect((await line.boundingBox())!.y).toBeGreaterThan(
    (await input.boundingBox())!.y,
  );
  // Not an error anywhere on the page (the line sits outside the form).
  await expect(page.getByRole("alert").filter({ hasText: note })).toHaveCount(
    0,
  );

  // A plain visit never shows it.
  await page.goto("/");
  await urlField(page);
  await expect(page.getByText(note)).toHaveCount(0);
});

test("going Back to a page a link arrived on still waits for Analyze @smoke", async ({
  page,
}) => {
  await isolateRateLimit(page);
  const scans = recordScans(page);
  await launchFromShareSheet(page, { text: `Your parcel: ${LINK}` });
  await expect(await urlField(page)).toHaveValue(LINK);

  // The router restores the page as it was rendered into a fresh component.
  await page.locator("header").getByRole("link", { name: "About" }).click();
  await page.waitForURL((url) => url.pathname === "/about");
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(await urlField(page)).toHaveValue(LINK);
  await page.waitForTimeout(750);
  expect(scans).toEqual([]);
});

const maliciousShare = {
  verdict: "malicious",
  url: "https://paypal.com.secure-login.xyz/verify",
  summary: "Google Safe Browsing lists this link as phishing.",
  signature: Array(8).fill("malicious"),
};

test("shared scan actions warn about one-time links before any request", async ({
  page,
}) => {
  const scans = recordScans(page);
  const payload = encodeSharedPayload({
    ...maliciousShare,
    url: "https://safe.scrutinix.test/reset-password",
    capturedAt: new Date().toISOString(),
  });
  for (const signature of [null, signSharedPayload(payload)]) {
    await page.goto(sharedPath(payload, signature));
    const action = page.getByRole("button", {
      name: signature ? "Run a fresh scan" : "Scan this link",
    });
    await expect(action).toHaveAccessibleDescription(
      /one-time link.*use it up.*outside services/,
    );
    await expect(page.getByText(/This may be a one-time link/)).toBeVisible();
  }
  expect(scans).toEqual([]);
});

test("a shared link opens recipient-first: the result, then Check another link @smoke", async ({
  page,
}) => {
  await isolateRateLimit(page);
  const scans = recordScans(page);
  const payload = encodeSharedPayload({
    ...maliciousShare,
    capturedAt: new Date().toISOString(),
  });
  const unsigned = encodeSharedPayload({
    ...maliciousShare,
    capturedAt: new Date().toISOString(),
    verdict: "safe",
  });

  const expired = encodeSharedPayload({
    ...maliciousShare,
    capturedAt: new Date(Date.now() - 4 * 86400000).toISOString(),
  });
  for (const [path, bandLabel] of [
    [
      sharedPath(payload, signSharedPayload(payload)),
      /^scan result: malicious$/i,
    ],
    [sharedPath(unsigned, null), "Shared link, not verified"],
    [sharedPath(expired, signSharedPayload(expired)), "Shared result, expired"],
  ] as const) {
    // A shared result outranks a `?url=` beside it: nothing is filled in.
    await page.goto(
      `${path}&url=${encodeURIComponent("https://other.scrutinix.test/")}`,
    );
    const band = page.getByLabel(bandLabel);
    // generateMetadata judges the link's age on its own clock.
    await expect(page).toHaveTitle(
      typeof bandLabel === "string" ? /^Scrutinix —/ : /^Malicious: /,
    );
    const anatomy = ownerSentence(page);
    const another = page.getByRole("heading", {
      level: 2,
      name: "Check another link",
    });
    const input = await urlField(page);
    await expect(band).toBeVisible();
    await expect(another).toBeVisible();
    // The page's own headline is not drawn over the result.
    await expect(
      page.getByText("Is this link what it says it is?"),
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(input).toHaveValue("");
    await expect(input).not.toBeFocused();

    const top = async (locator: ReturnType<Page["getByText"]>) =>
      (await locator.boundingBox())!.y;
    const notice = "Scans visit links and may send them to outside services.";
    const action = band.getByRole("button", {
      name:
        typeof bandLabel === "string" ? "Scan this link" : "Run a fresh scan",
    });
    await expect(action).toHaveAccessibleDescription(notice);
    await expect(band.getByText(notice)).toBeVisible();
    const order = [await top(band), await top(action), await top(anatomy)];
    if (typeof bandLabel !== "string") {
      expect(
        await top(band.getByText(/^Verified Scrutinix result/)),
      ).toBeLessThan(await top(action));
      await openChecks(page);
      order.push(await top(page.getByRole("list", { name: "Checks" })));
    }
    order.push(await top(another), await top(input));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(scans).toEqual([]);
  }
});

test("Batch on a shared visit puts the editor before its rows and retains the recipient's place", async ({
  page,
}) => {
  await isolateRateLimit(page);
  const payload = encodeSharedPayload({
    ...maliciousShare,
    capturedAt: new Date().toISOString(),
  });
  await page.goto(sharedPath(payload, signSharedPayload(payload)));
  await urlField(page);
  await page.setViewportSize({ width: 375, height: 667 });
  const single = page.getByRole("tab", { name: "Single" });
  const batch = page.getByRole("tab", { name: "Batch" });
  await batch.press("Enter");
  await expect(batch).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Check a list of links" }),
  ).toBeVisible();
  await single.press("Enter");
  await expect(single).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Run a fresh scan" }),
  ).toBeVisible();
  await batch.press("Enter");
  await page
    .getByRole("textbox", { name: "URLs to analyze, one per line" })
    .fill("example.org\nexample.com");
  await page.getByRole("button", { name: "Start batch" }).press("Enter");
  const row = page.getByRole("button", {
    name: "View report for example.org/",
  });
  await expect(row).toBeVisible();
  const editor = page.getByRole("button", { name: "Edit 2 links" });
  expect((await editor.boundingBox())!.y).toBeLessThan(
    (await row.boundingBox())!.y,
  );
  await expect(
    page.getByRole("heading", { name: "Check another link" }),
  ).toHaveCount(0);
  await row.press("Enter");
  await expect(page.locator("#sx-verdict-heading")).toBeFocused();
  await page
    .getByRole("button", { name: "Back to batch results" })
    .press("Enter");
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
});

for (const launch of ["prefill", "share"] as const) {
  test(`a completed ${launch} scan takes precedence when returning from About`, async ({
    page,
  }) => {
    await isolateRateLimit(page);
    const scans = recordScans(page);
    const payload = encodeSharedPayload({
      ...maliciousShare,
      url: LINK,
      capturedAt: new Date().toISOString(),
    });
    await page.goto(
      launch === "prefill"
        ? `/?url=${encodeURIComponent(LINK)}`
        : sharedPath(payload, signSharedPayload(payload)),
    );
    const field = await urlField(page);
    await page
      .getByRole("button", {
        name: launch === "prefill" ? "Analyze URL" : "Run a fresh scan",
      })
      .press("Enter");
    const rescan = page.getByRole("button", { name: "Re-scan" });
    await expect(rescan).toBeVisible();
    await expect(page).toHaveURL("/");
    if (launch === "share") {
      // The fresh result stays where the shared one was: above the form.
      const band = page.getByLabel(/^scan result: malicious$/i);
      const another = page.getByRole("heading", { name: "Check another link" });
      expect((await band.boundingBox())!.y).toBeLessThan(
        (await another.boundingBox())!.y,
      );
    }
    await openChecks(page);
    const view = page.getByRole("switch", { name: "Summary Full signal list" });
    await view.getByText("Full").click();
    const draft = "draft.example.org/still-editing";
    await openEditor(page);
    await field.fill(draft);
    if (launch === "prefill") {
      await expect(rescan).toBeHidden();
      await page
        .getByRole("button", { name: "Show report", exact: true })
        .press("Enter");
    }
    await openScoring(page);
    await expect(page).toHaveURL("/about#scoring");
    await page.goBack();
    await expect(page).toHaveURL("/");
    await expect(rescan).toBeVisible();
    await expect(view).toBeChecked();
    await expect(field).toHaveValue(draft);
    await expect(page.locator("#sx-verdict-heading")).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Run a fresh scan" }),
    ).toHaveCount(0);
    expect(scans).toHaveLength(1);
  });
}

test("the site never mentions installing it @smoke", async ({ page }) => {
  // Owner decision: the browser's own install UI is the only prompt.
  await isolateRateLimit(page);
  for (const path of ["/", "/about", "/privacy"]) {
    await page.goto(path);
    const text = await page.locator("body").innerText();
    expect(text, path).not.toMatch(/\binstall/i);
  }
});
