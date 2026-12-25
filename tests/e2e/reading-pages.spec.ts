import { expect, type Page } from "@playwright/test";

import { SCORING_TABLES } from "@/lib/domain/methodology";

import { pressShiftTab, pressTab, test } from "./helpers";

test.use({ contextOptions: { reducedMotion: "reduce" } });

const phone = { width: 390, height: 844 };
const index = (page: Page) =>
  page.getByRole("navigation", { name: "On this page" });
const scrolled = (page: Page) => page.evaluate(() => window.scrollY);

/** The text is where it was, to within a rounded pixel. */
async function expectUnmoved(page: Page, before: number) {
  await expect
    .poll(async () => Math.abs((await scrolled(page)) - before))
    .toBeLessThan(1);
}

/** The heading or check in focus, clear of the index above it. */
async function expectLanded(page: Page, id: string) {
  const place = page.locator(`[id="${id}"]`);
  await expect(place).toBeFocused();
  await expect(place).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const bar = await index(page).boundingBox();
      const landed = await place.boundingBox();
      return bar && landed ? landed.y - (bar.y + bar.height) : -1;
    })
    .toBeGreaterThanOrEqual(0);
}

test.describe("the index on a phone", () => {
  test.use({ viewport: phone });

  test("stays in reach, names the section and opens without moving the text", async ({
    page,
  }) => {
    await page.goto("/about#rules");
    const summary = index(page).locator("summary");
    await expectLanded(page, "rules");
    await expect(summary).toHaveText("On this page The rules");
    await expect(summary).toBeInViewport({ ratio: 1 });

    const before = await scrolled(page);
    const { x, y } = (await summary.boundingBox())!;
    await page.mouse.click(x + 40, y + 20);
    const confidence = index(page).getByRole("link", { name: "Confidence" });
    await expect(confidence).toBeInViewport({ ratio: 1 });
    await expect(
      index(page).getByRole("link", { name: "The rules" }),
    ).toHaveAttribute("aria-current", "location");
    await expectUnmoved(page, before);

    await confidence.click();
    await expect(confidence).toBeHidden();
    await expect(page).toHaveURL("/about#confidence");
    await expectLanded(page, "confidence");
    await expect(summary).toHaveText("On this page Confidence");

    await page.goBack();
    await expect(page).toHaveURL("/about#rules");
    await expectUnmoved(page, before);
    await expect(summary).toHaveText("On this page The rules");
  });

  test("Back returns to where the reader left, not to the linked section", async ({
    page,
  }) => {
    await page.goto("/about#scoring");
    await expectLanded(page, "scoring");
    const leave = async (top: number) => {
      await page.evaluate((y) => window.scrollTo(0, y), top);
      await expectUnmoved(page, top);
      // Without the scroll a real click would add on its way to the link.
      await page
        .getByRole("contentinfo")
        .getByRole("link", { name: "Privacy" })
        .evaluate((link: HTMLElement) => link.click());
      await expect(page).toHaveURL("/privacy");
      await expect(page.locator("#logging")).toBeAttached();
    };
    await leave(3000);
    await page.goBack();
    await expect(page).toHaveURL("/about#scoring");
    await expectUnmoved(page, 3000);

    // One visit can hold several entries. Each keeps its own place.
    await index(page).locator("summary").click();
    await index(page).getByRole("link", { name: "Confidence" }).click();
    await expectLanded(page, "confidence");
    await leave(2000);
    await page.goBack();
    await expect(page).toHaveURL("/about#confidence");
    await expectUnmoved(page, 2000);
    await page.goForward();
    await expect(page).toHaveURL("/privacy");
    await page.evaluate(() => window.history.go(-2));
    await expect(page).toHaveURL("/about#scoring");
    await expectUnmoved(page, 3000);
  });

  test("takes focus in place, and closes on Escape, Tab past its end or a tap outside", async ({
    page,
  }) => {
    await page.goto("/privacy#logging");
    await expectLanded(page, "logging");
    const summary = index(page).locator("summary");
    const links = index(page).getByRole("link");
    const before = await scrolled(page);
    await pressShiftTab(page);
    await expect(summary).toBeFocused();
    await expectUnmoved(page, before);

    await page.keyboard.press("Enter");
    await expect(links).toHaveCount(8);
    await pressTab(page);
    await expect(links.first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(links).toHaveCount(0);
    await expect(summary).toBeFocused();

    await page.keyboard.press("Enter");
    await links.last().focus();
    await pressTab(page);
    await expect(links).toHaveCount(0);

    // The last link out of the article sits near its foot: come back up.
    await page.locator("#logging").evaluate((node) => node.scrollIntoView());
    await summary.press("Enter");
    await expect(links).toHaveCount(8);
    await page.mouse.click(phone.width / 2, phone.height - 20);
    await expect(links).toHaveCount(0);
  });

  test("keeps the plain list and its anchors without JavaScript", async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: phone,
      javaScriptEnabled: false,
    });
    const page = await context.newPage();
    await page.goto("/about");
    await index(page).locator("summary").click();
    await index(page)
      .getByRole("link", { name: "Points for each finding" })
      .click();
    await expect(page).toHaveURL("/about#points");
    await expect(
      page.getByRole("heading", { name: "Points for each finding" }),
    ).toBeInViewport({ ratio: 1 });
    // The open list was left behind: nothing covers the text.
    await expect(index(page)).not.toBeInViewport();
    await page.getByRole("link", { name: "Threat feeds" }).click();
    await expect(
      page.getByRole("rowheader", { name: "Threat feeds" }),
    ).toBeInViewport({ ratio: 1 });
    await context.close();
  });
});

test("the header marks the page you are on and its wordmark leads home", async ({
  page,
}) => {
  const primary = page.getByRole("navigation", { name: "Primary" });
  const footer = page.getByRole("navigation", { name: "Footer" });
  const footerLinks = ["About", "Privacy", "Source"];
  await page.goto("/");
  await expect(footer.getByRole("link")).toHaveText(footerLinks);
  await expect(primary.locator("[aria-current='page']")).toHaveCount(0);
  for (const [name, path] of [
    ["About", "/about"],
    ["Privacy", "/privacy"],
  ] as const) {
    await primary.getByRole("link", { name }).click();
    await expect(page).toHaveURL(path);
    await expect(primary.locator("[aria-current='page']")).toHaveText(name);
    await expect(footer.getByRole("link")).toHaveText(footerLinks);
  }
  await page.getByRole("link", { name: "Scrutinix home" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("button", { name: "Analyze URL" })).toBeVisible();
});

test("the index keeps clear of its destination with 200% text on a small phone", async ({
  pageAtDefaultTextSize,
}) => {
  const page = await pageAtDefaultTextSize(32, {
    viewport: { width: 320, height: 700 },
  });
  await page.goto("/about#domain");
  await expectLanded(page, "domain");
  await expect(index(page).locator("summary")).toHaveText(
    "On this page Which site a link belongs to",
  );
  // The stacked tables keep their column headings for a screen reader.
  await expect(page.getByRole("columnheader", { name: "Points" })).toHaveCount(
    3,
  );
});

test("the scoring tables state every finding under the check a report numbers", async ({
  page,
}) => {
  await page.setViewportSize(phone);
  await page.goto("/about");
  const checks = page.getByRole("list", { name: "Points by check" });
  await expect(checks.getByRole("link")).toHaveText([
    "VirusTotal",
    "Link pattern",
    "Safe Browsing",
    "Threat feeds",
    "Certificate",
    "Registration",
    "DNS",
    "Redirects",
    "What lowers the score",
  ]);

  const counts: Record<string, number> = {};
  for (const table of SCORING_TABLES) {
    const ledger = page.getByRole("table", { name: table.caption });
    const rows = await ledger
      .getByRole("row")
      .filter({ has: page.getByRole("cell") })
      .evaluateAll((all) =>
        all.map((row) => ({
          check:
            row.parentElement?.querySelector("[scope='rowgroup']")
              ?.textContent ?? "",
          finding: row.querySelector("th")?.textContent,
          points: row.querySelector("td")?.textContent,
        })),
      );
    for (const { check } of rows) counts[check] = (counts[check] ?? 0) + 1;
    // One cell holds the whole value, however it is drawn.
    const stated = table.rows.map(({ finding, points, convicts }) => ({
      finding,
      points: convicts ? `${points}. At least Malicious by itself` : points,
    }));
    expect(
      rows.map(({ finding, points }) => ({ finding, points })),
    ).toHaveLength(stated.length);
    expect(rows.map(({ finding, points }) => ({ finding, points }))).toEqual(
      expect.arrayContaining(stated),
    );
  }
  expect(counts).toEqual({
    VirusTotal: 3,
    "Link pattern": 2,
    "Safe Browsing": 1,
    "Threat feeds": 10,
    Certificate: 3,
    Registration: 2,
    DNS: 2,
    Redirects: 7,
    "": 2,
  });

  await checks.getByRole("link", { name: "Redirects" }).press("Enter");
  await expect(page).toHaveURL("/about#points-redirectChain");
  await expectLanded(page, "points-redirectChain");
  await expect(index(page).locator("summary")).toHaveText(
    "On this page Points for each finding",
  );
});
