import { expect, type Locator } from "@playwright/test";

import {
  gotoApp,
  holdScanStream,
  releaseScanLines,
  submitSingleScan,
  test,
  openEditor,
  openChecks,
  openScoring,
} from "./helpers";

function paste(target: Locator, value: string) {
  return target.evaluate((node, text) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => text },
    });
    return !node.dispatchEvent(event);
  }, value);
}

test("a pasted message stays local, even through Batch and Back from Privacy", async ({
  page,
}) => {
  const message =
    "Here's the message I received.\nhttps://paypal.com.safe.scrutinix.test/reset-password#/verify\nCan you check it?";
  await page.addInitScript((text) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => text },
    });
  }, message);
  const requests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/analyze"))
      requests.push(r.postData() ?? "");
  });
  await gotoApp(page);
  const field = page.locator("#sx-url-input");
  const check = page.getByRole("button", { name: "Analyze URL" });
  const link = "https://paypal.com.safe.scrutinix.test/reset-password#/verify";
  expect(await paste(page.locator("body"), message)).toBe(true);
  await expect(field).toHaveValue(link);
  await expect(check).toHaveAccessibleDescription(
    /one-time link.*use it up.*outside services/,
  );
  await expect(page.locator(".sx-compare bdi")).toHaveText([
    "scrutinix.test",
    "paypal.com",
  ]);
  await expect(page.locator(".sx-coast")).toHaveAttribute("data-lit", "");
  await page
    .getByRole("button", { name: "Expecting a particular site?" })
    .click();
  const compare = page.getByRole("textbox", {
    name: "Which site were you expecting?",
  });
  const otherHost = "expected-site.example.org";
  await compare.fill(otherHost);
  expect(await paste(page.locator("body"), "do not replace")).toBe(false);
  await page.getByRole("tab", { name: "Batch" }).press("Enter");
  const single = page.getByRole("tab", { name: "Single" });
  await single.press("Enter");
  await expect(compare).toHaveValue(otherHost);
  await expect(single).toBeFocused();
  await page
    .getByRole("link", { name: "Privacy", exact: true })
    .first()
    .click();
  await page.waitForURL("/privacy");
  await page.goBack();
  await expect(compare).toHaveValue(otherHost);
  await expect(compare).not.toBeFocused();
  await page.getByRole("button", { name: "Clear link" }).click();
  await expect(check).not.toHaveAccessibleDescription(/one-time link/);
  await page.getByRole("button", { name: "Paste", exact: true }).click();
  await expect(field).toHaveValue(link);
  await expect(compare).toHaveCount(0);
  // A third site matters even when the address also imitates PayPal.
  await page
    .getByRole("button", { name: "Expecting a particular site?" })
    .click();
  await compare.fill(otherHost);
  expect(requests).toHaveLength(0);
  await check.click();
  const band = page.getByRole("region", { name: "Scan result: Look-alike" });
  await expect(band).toHaveAttribute("data-tone", "suspicious");
  await expect(band).toContainText("You expected example.org.");
  await expect(
    page.locator('section[aria-label="Results"] [aria-live]'),
  ).toContainText("You expected example.org.");
  const parts = page.getByRole("button", { name: "Link parts" });
  await parts.press("Enter");
  await expect(parts).toHaveAttribute("aria-expanded", "true");
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toMatch(/message|expected-site|example\.org|verify/);
  const saved = JSON.stringify(
    await page.context().storageState({ indexedDB: true }),
  );
  expect(saved).not.toContain("example.org");
  expect(saved).not.toContain("message I received");
});

test("Escape from Checking cancels a single scan and restores the draft @smoke", async ({
  page,
}) => {
  await holdScanStream(page);
  await gotoApp(page);
  const url = "https://safe.scrutinix.test/cancel";
  await submitSingleScan(page, url);
  await releaseScanLines(page, 1);
  await expect(page.getByLabel("Scanning URL")).toBeVisible();
  await expect(page.locator("#sx-verdict-heading")).toBeFocused();
  await page.keyboard.press("Escape");

  const field = page.locator("#sx-url-input");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(url);
  await expect(page.getByLabel("Scanning URL")).toBeHidden();
  // The fixture can deliver the rest of the stream even after the abort.
  await releaseScanLines(page, 8);
  await expect(page.locator("#sx-verdict-heading")).toHaveCount(0);
  await expect(field).toBeFocused();
});

test("a re-scan leaves the reader at the checks when they scroll away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 540 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await holdScanStream(page);
  await gotoApp(page);
  await submitSingleScan(page, "https://safe.scrutinix.test/reading");
  await releaseScanLines(page, 9);
  await openChecks(page);
  await page
    .getByRole("button", { name: "Re-scan", exact: true })
    .press("Enter");
  await releaseScanLines(page, 8);
  const heading = page.locator("#sx-verdict-heading");
  await expect(heading).toBeFocused();
  await page.evaluate(() => window.scrollTo(0, 420));
  await expect(heading).not.toBeInViewport();
  await expect(heading).toBeFocused();
  const top = await page.evaluate(() => window.scrollY);
  await releaseScanLines(page, 1);
  await expect(page.getByLabel("Scan result: Safe")).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(heading).not.toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(top);
});

test("a re-scan leaves focus in the reopened editor before the first edit", async ({
  page,
}) => {
  await holdScanStream(page);
  await gotoApp(page);
  await submitSingleScan(page, "https://safe.scrutinix.test/again");
  await releaseScanLines(page, 9);
  await page
    .getByRole("button", { name: "Re-scan", exact: true })
    .press("Enter");
  await expect(page.getByLabel("Scanning URL")).toBeVisible();
  await openEditor(page);
  const field = page.locator("#sx-url-input");
  await expect(field).toBeFocused();
  await releaseScanLines(page, 9);
  await expect(page.getByLabel("Scan result: Safe")).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
});

test("a late result for a different address stays folded until requested", async ({
  page,
}) => {
  await holdScanStream(page);
  await gotoApp(page);
  const url = "https://safe.scrutinix.test/one";
  await submitSingleScan(page, url);
  await expect(page.getByLabel("Scanning URL")).toBeVisible();
  const field = page.locator("#sx-url-input");
  await openEditor(page);
  await field.fill("https://safe.scrutinix.test/two");
  await releaseScanLines(page, 9);
  const band = page.getByRole("region", { name: "Scan result: Safe" });
  const show = page.getByRole("button", { name: "Show report", exact: true });
  await expect(show).toBeVisible();
  await expect(field).toBeFocused();
  await expect(band).toBeHidden();
  await expect(page.locator(".sx-previous")).toContainText(
    "safe.scrutinix.test/one",
  );
  await expect(
    page.locator('section[aria-label="Results"] [aria-live]'),
  ).toBeEmpty();
  await show.press("Enter");
  await expect(band).toBeVisible();
  await page.getByRole("button", { name: "Hide report" }).press("Space");
  await expect(band).toBeHidden();
  await field.fill(url + "#local");
  await expect(band).toBeVisible();
  await expect(show).toHaveCount(0);
  await field.clear();
  await expect(band).toBeHidden();
  await expect(show).toBeVisible();
  await page
    .getByRole("link", { name: "Privacy", exact: true })
    .first()
    .click();
  await page.waitForURL("/privacy");
  await page.goBack();
  await expect(band).toBeHidden();
  await expect(show).toBeVisible();
});

test("a phone can read a full finding and jump to the matching scoring rule", async ({
  page,
}) => {
  await gotoApp(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await submitSingleScan(page, "https://critical.scrutinix.test/rules");
  await expect(
    page.getByRole("region", { name: "Scan result: Critical" }),
  ).toBeVisible();
  await openChecks(page);
  await page.getByRole("switch").getByText("Full").click();
  const row = page.locator('li[data-signal="googleSafeBrowsing"]');
  await row.locator("summary").click();
  const entry = row.locator("dd").first();
  await expect(entry).toHaveText("Link on any platform");
  expect(
    await entry.evaluate(
      (el) => el.clientWidth > 160 && el.scrollWidth <= el.clientWidth,
    ),
  ).toBe(true);
  const rules = row.getByRole("link", {
    name: "Scoring for Google Safe Browsing",
  });
  await rules.press("Enter");
  await expect(page).toHaveURL("/about#points-googleSafeBrowsing");
  const target = page.locator("#points-googleSafeBrowsing");
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(page.getByRole("switch")).toBeChecked();
  await expect(page.locator("#sx-verdict-heading")).toBeFocused();
});

test("the check toolbar stops at row edges on desktop", async ({ page }) => {
  await gotoApp(page);
  await submitSingleScan(page, "https://malicious.scrutinix.test/row");
  await openChecks(page);
  const cells = page.getByRole("toolbar").getByRole("button");
  await cells.nth(1).press("ArrowDown");
  await expect(cells.nth(5)).toBeFocused();
  await cells.nth(5).press("ArrowDown");
  await expect(cells.nth(5)).toBeFocused();
  await cells.nth(5).press("ArrowUp");
  await expect(cells.nth(1)).toBeFocused();
  await cells.nth(1).press("ArrowUp");
  await expect(cells.nth(1)).toBeFocused();
  await page.setViewportSize({ width: 800, height: 800 });
  await cells.nth(1).press("ArrowDown");
  await expect(cells.nth(5)).toBeFocused();
  await cells.nth(5).press("ArrowDown");
  await expect(cells.nth(5)).toBeFocused();
});

test("a different expected domain stays local to its report through Back and Re-scan", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/analyze"))
      requests.push(r.postData() ?? "");
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });
  await gotoApp(page);
  const url = "https://safe.scrutinix.test/expected";
  const field = page.locator("#sx-url-input");
  await field.fill(url);
  await page
    .getByRole("button", { name: "Expecting a particular site?" })
    .click();
  await page
    .getByRole("textbox", { name: "Which site were you expecting?" })
    .fill("https://shop.expected.example/private-note");
  await page.locator("#sx-analyze").click();
  const band = page.getByRole("region", {
    name: "Scan result: Different site",
  });
  await expect(band).toHaveAttribute("data-tone", "suspicious");
  await expect(band).toContainText("You expected expected.example.");
  await expect(band).toContainText("Your comparison stays in this tab.");
  await openChecks(page);
  await expect(page.getByRole("meter")).toHaveCount(0);
  await expect(
    page.locator('section[aria-label="Results"] [aria-live]'),
  ).toContainText("Different site. You expected expected.example.");
  await openScoring(page);
  await page.waitForURL("/about#scoring");
  await page.goBack();
  await expect(band).toBeVisible();
  const again = page.getByRole("button", { name: "Re-scan", exact: true });
  await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/analyze"),
    again.click(),
  ]);
  await expect(band).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests.join("")).not.toMatch(/expected\.example|private-note/);
  const saved = JSON.stringify(
    await page.context().storageState({ indexedDB: true }),
  );
  expect(saved).toContain("safe.scrutinix.test");
  expect(saved).not.toMatch(/expected\.example|private-note/);
  // Check what a recipient actually sees, alongside the machine-readable export.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#sx-download").click(),
  ]);
  const stream = await download.createReadStream();
  let exported = "";
  for await (const data of stream) exported += data;
  expect(JSON.parse(exported).verdict).toBe("safe");
  expect(exported).not.toMatch(/expected\.example|private-note/);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-copied", /shared=/);
  const link = (await body.getAttribute("data-copied"))!;
  const recipient = await page.context().newPage();
  try {
    await recipient.goto(link);
    await expect(
      recipient.getByRole("region", { name: "Scan result: Safe" }),
    ).toBeVisible();
    await expect(recipient.locator("body")).not.toContainText(
      "expected.example",
    );
  } finally {
    await recipient.close();
  }
  await submitSingleScan(page, url + "-another");
  await expect(
    page.getByRole("region", { name: "Scan result: Safe" }),
  ).toBeVisible();
  await expect(page.locator("#sx-report")).not.toContainText(
    "expected.example",
  );
});
