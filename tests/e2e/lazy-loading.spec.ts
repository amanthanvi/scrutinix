import { expect, test } from "@playwright/test";
import {
  gotoApp,
  openChecks,
  openEditor,
  statusRegion,
  submitSingleScan,
} from "./helpers";

for (const width of [1440, 375]) {
  test(`Batch preserves its layout while its chunk loads at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await gotoApp(page);
    await page.waitForLoadState("networkidle");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      await held;
      await route.continue();
    });
    const batch = page.getByRole("tab", { name: "Batch", exact: true });
    await batch.click();
    const panel = page.getByRole("tabpanel", { name: "Batch" });
    await expect(panel.locator('[aria-busy="true"]')).toBeVisible();
    const before = await panel.boundingBox();
    // Leave and come back while both panels are still downloading.
    await page.getByRole("tab", { name: "Single", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "URL to analyze" }),
    ).toBeEditable();
    await batch.click();
    await expect(panel.locator('[aria-busy="true"]')).toBeVisible();
    release();
    await expect(
      page.getByRole("textbox", { name: "URLs to analyze, one per line" }),
    ).toBeVisible();
    const after = await panel.boundingBox();
    expect(after?.height).toBe(before?.height);
  });
}

test("a failed notification chunk preserves the result and first notification", async ({
  page,
}) => {
  await gotoApp(page);
  await submitSingleScan(page, "https://safe.scrutinix.test");
  await expect(
    page.getByRole("heading", { name: "Safe", exact: true }),
  ).toBeVisible();
  await openChecks(page);
  const typography = await page
    .getByRole("meter", { name: "Threat score" })
    .evaluate((meter) => {
      const style = getComputedStyle(meter);
      const widths = Array.from("0123456789", (digit) => {
        const probe = document.createElement("span");
        probe.style.font = style.font;
        probe.style.fontVariantNumeric = style.fontVariantNumeric;
        probe.textContent = digit;
        document.body.append(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return width;
      });
      return {
        widths,
        display: getComputedStyle(document.documentElement).getPropertyValue(
          "--font-display",
        ),
      };
    });
  expect(new Set(typography.widths).size).toBe(1);
  // The identity layer fills layer 4's hook with the self-hosted serif.
  expect(typography.display.toLowerCase()).toContain("newsreader");
  await page.waitForLoadState("networkidle");
  await page.route("**/_next/static/chunks/*.js", (route) => route.abort());
  await page.getByRole("button", { name: "Download result (JSON)" }).click();
  // The fallback notice shows it, and the status region says it.
  await expect(
    page.locator("[data-notice]").getByText("Downloaded scan.json", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(statusRegion(page)).toHaveText("Downloaded scan.json.");
  await expect(
    page.getByRole("heading", { name: "Safe", exact: true }),
  ).toBeVisible();
});

test("a failed Batch chunk stays in its place, keeps the scanner, and loads on retry", async ({
  page,
}) => {
  await gotoApp(page);
  await submitSingleScan(page, "https://safe.scrutinix.test");
  const verdict = page.getByRole("heading", { name: "Safe", exact: true });
  await expect(verdict).toBeVisible();
  await page.waitForLoadState("networkidle");
  const chunks = "**/_next/static/chunks/*.js";
  await page.route(chunks, (route) => route.abort());

  await openEditor(page);
  // Batch's input and its results table both arrive with the tab.
  const batchTab = page.getByRole("tab", { name: "Batch", exact: true });
  await batchTab.click();
  const panel = page.getByRole("tabpanel", { name: "Batch" });
  const results = page.getByRole("region", { name: "Results" });
  await expect(panel.getByRole("alert")).toHaveText(
    "Batch didn't load. Check your connection and try again.",
  );
  await expect(results.getByRole("alert")).toHaveText(
    "Batch results didn't load. Check your connection and try again.",
  );
  // The shared boundary never fires: Single and its result stay usable.
  await expect(
    page.getByText("This part of the page stopped working."),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Single", exact: true }).click();
  await expect(verdict).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: /url to analyze/i }),
  ).toBeEditable();

  await page.unroute(chunks);
  await batchTab.click();
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("textbox", { name: "URLs to analyze, one per line" }),
  ).toBeVisible();
  await results.getByRole("button", { name: "Try again" }).click();
  await expect(results.getByRole("alert")).toHaveCount(0);
});

test("a failed validator download spends no scan quota and Analyze retries", async ({
  page,
}) => {
  await gotoApp(page);
  await page.waitForLoadState("networkidle");
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/analyze")
      requests.push(request.method());
  });
  const chunks = "**/_next/static/chunks/*.js";
  await page.route(chunks, (route) => route.abort());
  await submitSingleScan(page, "https://malicious.scrutinix.test/");
  const scanner = page.getByRole("region", { name: "Scan console" });
  await expect(scanner.getByRole("alert")).toHaveText(
    "Couldn't prepare the scanner. Check your connection and try again.",
  );
  expect(requests).toEqual([]);

  await page.unroute(chunks);
  await page.getByRole("button", { name: "Analyze URL" }).click();
  await expect(
    page.getByRole("region", { name: "Scan result: Malicious" }),
  ).toBeVisible();
  expect(requests).toEqual(["POST"]);
});
