import { expect } from "@playwright/test";

import {
  gotoApp,
  ownerSentence,
  statusRegion,
  submitSingleScan,
  test,
  openChecks,
  openHistory,
  openEditor,
  openScoring,
} from "./helpers";

const privacyNotice =
  "Scans visit links and may send them to outside services.";

test.describe("the opening view on a short phone", () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test("the public-link note opens in place and the example explains its site locally", async ({
    page,
  }) => {
    let scans = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/analyze")) scans++;
    });
    await gotoApp(page);
    await page.evaluate(() => document.fonts.ready);
    const input = page.getByRole("textbox", { name: "URL to analyze" });
    const analyze = page.getByRole("button", { name: "Analyze URL" });
    const note = page.getByRole("button", { name: "Public links only" });
    const sample = page.getByRole("button", { name: "Try an example" });
    for (const control of [input, analyze, note, sample]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await expect(page.getByText(privacyNotice)).toBeHidden();
    await expect(analyze).toHaveAccessibleDescription(privacyNotice);
    const before = await note.boundingBox();
    await note.press("Enter");
    await expect(note).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText(privacyNotice)).toBeInViewport({ ratio: 1 });
    await expect(analyze).toHaveAccessibleDescription(/Keep password resets/);
    await expect(page.getByText(/Keep password resets/)).toBeVisible();
    expect(await note.boundingBox()).toEqual(before);
    await note.press("Space");
    await expect(page.getByText(/Keep password resets/)).toBeHidden();

    await sample.press("Enter");
    await expect(page.getByText(privacyNotice)).toBeInViewport({ ratio: 1 });
    await expect(input).toHaveValue("https://paypal.com.example.org/login");
    await expect(analyze).toBeFocused();
    await expect(statusRegion(page)).toContainText("Example link filled in.");
    await expect(ownerSentence(page)).toContainText(
      "This link belongs to example.org, not paypal.com.",
    );
    await expect(ownerSentence(page)).toBeInViewport({ ratio: 1 });
    await expect(analyze).toBeInViewport({ ratio: 1 });
    const compare = page.getByRole("button", {
      name: "Expecting a particular site?",
    });
    await compare.click();
    const expected = page.getByRole("textbox", {
      name: "Which site were you expecting?",
    });
    await expected.fill("paypal.com");
    await expected.press("Escape");
    await expect(compare).toBeFocused();
    await compare.click();
    await expect(expected).toHaveValue("paypal.com");
    await page.getByRole("button", { name: "Close site comparison" }).click();
    await expect(compare).toBeFocused();
    await expect(
      page.locator("#sx-input-anatomy .sx-anat-owner .sx-anat-text"),
    ).toHaveText("example.org");
    await page.getByRole("button", { name: "Clear link" }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await expect(sample).toBeVisible();
    await expect(statusRegion(page)).toBeEmpty();
    await expect(ownerSentence(page)).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Scan history" }),
    ).toBeEmpty();
    expect(scans).toBe(0);
  });

  test("the compact report leads with the finding and distinguishes a new draft", async ({
    page,
  }) => {
    await gotoApp(page);
    await submitSingleScan(page, "https://malicious.scrutinix.test/login");
    const band = page.getByRole("region", { name: "Scan result: Malicious" });
    await expect(band.getByRole("heading", { level: 2 })).toBeInViewport({
      ratio: 1,
    });
    await expect(band.getByText("Don't open this link.")).toBeInViewport({
      ratio: 1,
    });
    await expect(
      page.getByRole("region", { name: "Scan console" }),
    ).toBeHidden();
    await expect(band.getByRole("link")).toHaveCount(0);
    const reason = band.getByText("7 VirusTotal engines flagged this link.");
    await expect(reason).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("list", { name: "Questions" })).toBeHidden();
    await expect(page.getByRole("switch")).toBeHidden();
    await expect(page.getByRole("meter")).toBeHidden();
    const checks = page.getByRole("button", { name: "8 checks", exact: true });
    const strip = page.getByRole("toolbar", { name: "Checks" });
    await expect(checks).toBeInViewport({ ratio: 1 });
    await expect(checks.locator('[data-severity="malicious"]')).toHaveCount(1);
    await expect(strip).toBeHidden();
    await openChecks(page);
    await expect(strip.getByRole("button")).toHaveCount(8);
    await expect(reason).toBeHidden();
    await expect(
      page.locator('[data-question="reported"] .sx-answer > p'),
    ).toBeVisible();
    await expect(page.getByRole("meter")).toHaveAttribute(
      "aria-valuenow",
      "73",
    );
    await checks.press("Space");
    await expect(strip).toBeHidden();
    for (const name of [
      "Check another link",
      "Download result (JSON)",
      "Share",
      "Re-scan",
    ]) {
      const box = await page
        .getByRole("button", { name, exact: true })
        .boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    await expect(reason).toBeVisible();
    await checks.press("Enter");
    const view = page.getByRole("switch", { name: "Summary Full signal list" });
    await view.getByText("Summary").click();
    await expect(view).not.toBeChecked();
    await view.getByText("Full").click();
    await expect(view).toBeChecked();
    await view.getByText("Full").click();
    await expect(view).toBeChecked();
    await expect(
      page.getByRole("list", { name: "Signals", exact: true }),
    ).toBeVisible();
    await view.press("Space");
    await expect(view).not.toBeChecked();
    await view.click();
    await expect(view).toBeChecked();
    await view.getByText("Summary").click();
    await expect(view).not.toBeChecked();
    const download = page.getByRole("button", {
      name: "Download result (JSON)",
    });
    await download.focus();
    await expect(download).toBeFocused();
    await expect(download).toBeInViewport({ ratio: 1 });
    const input = page.getByRole("textbox", { name: "URL to analyze" });
    const another = page.getByRole("button", { name: "Check another link" });
    await another.press("Enter");
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport({ ratio: 1 });
    expect(
      await input.evaluate((node: HTMLInputElement) =>
        node.value.slice(node.selectionStart ?? 0, node.selectionEnd ?? 0),
      ),
    ).toBe("https://malicious.scrutinix.test/login");
    await input.fill("https://example.org");
    const previous = page.getByText("Previous report", { exact: true });
    const reopen = page.getByRole("button", {
      name: "Show report",
      exact: true,
    });
    await expect(previous).toBeVisible();
    await expect(band).toBeHidden();
    await expect(reopen).toHaveAttribute("aria-expanded", "false");
    await reopen.press("Enter");
    await expect(band).toBeVisible();
    await another.press("Enter");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("https://example.org");
    expect(
      await input.evaluate(
        (node: HTMLInputElement) => node.selectionStart === node.selectionEnd,
      ),
    ).toBe(true);
    await expect(page.getByText(privacyNotice)).toBeVisible();
    await expect(page.locator("#sx-link-anatomy .sx-anat-owner")).toContainText(
      "scrutinix.test",
    );
    await input.fill("https://malicious.scrutinix.test/login#fragment");
    await expect(previous).toHaveCount(0);
    await input.fill("https://example.org/next");
    await expect(band).toBeHidden();
    await reopen.press("Enter");
    await page.getByRole("button", { name: "Re-scan", exact: true }).click();
    await expect(band).toBeVisible();
    await expect(input).toHaveValue("https://example.org/next");
    await expect(previous).toBeVisible();
  });

  test("the reading index jumps to an answer and a missing page offers a way back", async ({
    page,
  }) => {
    for (const [path, section, target] of [
      ["/about", "Score bands", "#bands"],
      ["/privacy", "What the server does", "#server"],
    ] as const) {
      await page.goto(path);
      const contents = page.getByRole("navigation", { name: "On this page" });
      await contents.locator("summary").press("Enter");
      await contents.getByRole("link", { name: section }).press("Enter");
      const heading = page.getByRole("heading", { name: section, exact: true });
      await expect(page).toHaveURL(path + target);
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
    }
    const missing = await page.goto("/missing-page");
    expect(missing?.status()).toBe(404);
    await page.getByRole("link", { name: "Go to the scanner" }).click();
    await expect(
      page.getByRole("button", { name: "Analyze URL" }),
    ).toBeVisible();
  });
});

test.describe("the scanner at the tablet breakpoint", () => {
  test.use({ viewport: { width: 640, height: 750 } });

  test("the harbor stays below the notice for a Batch draft", async ({
    page,
  }) => {
    await gotoApp(page);
    await page.getByRole("tab", { name: "Batch" }).click();
    await page
      .getByRole("textbox", { name: "URLs to analyze, one per line" })
      .fill("example.org");
    const notice = page.getByText(privacyNotice);
    await expect(notice).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const end = await notice.evaluate(
      (node) => node.getBoundingClientRect().bottom,
    );
    const start = await page
      .locator(".sx-coast")
      .evaluate(
        (node) =>
          node.getBoundingClientRect().bottom -
          parseFloat(getComputedStyle(node, "::before").height),
      );
    expect(start).toBeGreaterThanOrEqual(end - 0.5);
  });
});

test.describe("batch reports on narrow phones", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test("viewing a critical report stays in the app and a new batch keeps the warning", async ({
    page,
  }) => {
    await gotoApp(page);
    await page.getByRole("tab", { name: "Batch" }).click();
    const input = page.getByRole("textbox", {
      name: "URLs to analyze, one per line",
    });
    const warning = page.getByText(privacyNotice);
    await expect(warning).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Start batch" }),
    ).toHaveAccessibleDescription(privacyNotice);
    await input.fill(
      "https://critical.scrutinix.test/login\nhttps://example.org/",
    );
    await expect(warning).toBeVisible();
    await page.getByRole("button", { name: "Start batch" }).click();
    const view = page.getByRole("button", {
      name: "View report for critical.scrutinix.test/login",
      exact: true,
    });
    const row = page.getByRole("listitem").filter({ has: view });
    await expect(row).toContainText("Critical");
    await expect(row).toContainText("scrutinix.test");
    const rowBounds = await row.boundingBox();
    const buttonBounds = await view.boundingBox();
    expect(buttonBounds!.width).toBe(rowBounds!.width);
    // The row includes its one-pixel separator.
    expect(buttonBounds!.height).toBeGreaterThanOrEqual(rowBounds!.height - 1);
    await expect(warning).toBeVisible();
    await expect(input).toBeHidden();
    await page.getByRole("button", { name: "Edit 2 links" }).click();
    await expect(input).toBeFocused();
    await input.fill("https://example.com/");
    await expect(warning).toBeVisible();
    await expect(view).toBeVisible();
    expect(
      await view.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return (
          bounds.left >= 0 &&
          bounds.right <= document.documentElement.clientWidth &&
          node.scrollWidth <= node.clientWidth + 1 &&
          bounds.height >= 44
        );
      }),
    ).toBe(true);
    await view.click();
    await expect(
      page.getByRole("region", { name: "Scan result: Critical" }),
    ).toBeVisible();
    await expect(page).toHaveURL("/");
  });
});

test("Paste trims the link, returns focus and ignores a delayed read after an edit", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let reads = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => {
          if (++reads === 1) return "  https://example.org/   ";
          return new Promise<string>((resolve) => {
            window.addEventListener(
              "finish-paste",
              () => resolve("stale.example"),
              { once: true },
            );
          });
        },
      },
    });
  });
  await gotoApp(page);
  const paste = page.getByRole("button", { name: "Paste", exact: true });
  const input = page.getByRole("textbox", { name: "URL to analyze" });
  await paste.click();
  await expect(input).toHaveValue("https://example.org/");
  await expect(input).toBeFocused();
  const clear = page.getByRole("button", { name: "Clear link" });
  await clear.click();
  await paste.click();
  await input.fill("https://example.com/");
  await clear.click();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-paste")));
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
});

test("empty and denied clipboard reads give useful feedback without starting a scan", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let reads = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => {
          if (++reads === 1) return "   ";
          throw new DOMException("denied", "NotAllowedError");
        },
      },
    });
  });
  await gotoApp(page);
  const paste = page.getByRole("button", { name: "Paste", exact: true });
  const input = page.getByRole("textbox", { name: "URL to analyze" });
  for (const message of [
    "The clipboard is empty. Copy a link first.",
    "Clipboard access was blocked. Paste into the field instead.",
  ]) {
    await paste.click();
    await expect(statusRegion(page)).toHaveText(message);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await expect(
      page.getByRole("region", { name: "Results", exact: true }),
    ).toBeEmpty();
  }
});

test("paste keeps a list on separate lines, leaves both drafts intact and waits for review", async ({
  page,
}) => {
  let scans = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/analyze")) scans++;
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => "one.example.org\r\ntwo.example.org" },
    });
  });
  await gotoApp(page);
  const single = page.getByRole("textbox", { name: "URL to analyze" });
  const batch = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  const paste = async () => {
    await single.evaluate((node) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { getData: () => "first.example.org\nsecond.example.org" },
      });
      if (node.dispatchEvent(event))
        throw new Error("The browser would join two links");
    });
  };
  await single.fill("draft.example.org");
  await paste();
  await expect(batch).toBeFocused();
  await expect(batch).toHaveValue("first.example.org\nsecond.example.org");
  await page.getByRole("tab", { name: "Single" }).click();
  await expect(single).toHaveValue("draft.example.org");
  await paste();
  await expect(statusRegion(page)).toContainText("your existing list");
  await expect(single).toHaveValue("draft.example.org");
  await page.getByRole("tab", { name: "Batch" }).click();
  await expect(batch).toHaveValue("first.example.org\nsecond.example.org");
  await batch.clear();
  await page.getByRole("tab", { name: "Single" }).click();
  await page.getByRole("button", { name: "Clear link" }).click();
  await page.getByRole("button", { name: "Paste", exact: true }).click();
  await expect(batch).toBeFocused();
  await expect(batch).toHaveValue("one.example.org\ntwo.example.org");
  expect(scans).toBe(0);
  await page.getByRole("tab", { name: "Single" }).click();
  await single.fill("draft.example.org");
  await page.getByRole("tab", { name: "Batch" }).click();
  await page.getByRole("button", { name: "Start batch" }).click();
  const report = page.getByRole("button", {
    name: /^View report for one\.example\.org/,
  });
  await report.press("Enter");
  await expect(single).toHaveValue("draft.example.org");
  await expect(
    page.getByText("Previous report", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to batch results" }).click();
  await expect(report).toBeFocused();
  await page.getByRole("tab", { name: "Single" }).click();
  await expect(single).toHaveValue("draft.example.org");
  expect(scans).toBe(1);
});

test("Enter in the link field refuses what can't be checked and scans what can", async ({
  page,
}) => {
  await gotoApp(page);
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/analyze") requests++;
  });
  const field = page.getByRole("textbox", { name: "URL to analyze" });
  const error = page.locator("#sx-url-error");
  const anatomy = page.getByRole("region", { name: "The link, taken apart" });
  await field.fill("   ");
  await field.press("Enter");
  await expect(error).toHaveText("Paste a link to check.");
  // Taken apart once the parser is here, so its absence below is a refusal.
  await field.fill("example.org");
  await expect(anatomy).toContainText("example.org");
  for (const [link, message] of [
    ["javascript:alert(1)", /^Only web links/],
    ["http://127.0.0.1/admin", /private network can't be checked/],
    ["https://", /^That doesn't look like a web link/],
  ] as const) {
    await field.fill(link);
    await expect(anatomy).toHaveCount(0);
    await field.press("Enter");
    await expect(error).toHaveText(message);
  }
  expect(requests).toBe(0);
  await field.fill("example.org");
  await field.press("Enter");
  await expect(
    page.getByRole("region", { name: "Scan result: Safe" }),
  ).toBeVisible();
  expect(requests).toBe(1);
});

test("batch validation selects the right line through blanks and never sends a bad list", async ({
  page,
}) => {
  await gotoApp(page);
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/analyze/batch") requests++;
  });
  await page.getByRole("tab", { name: "Batch" }).click();
  const field = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  const selected = () =>
    field.evaluate((node: HTMLTextAreaElement) =>
      node.value.slice(node.selectionStart, node.selectionEnd),
    );
  const error = page
    .getByRole("tabpanel", { name: "Batch" })
    .getByRole("alert");
  await field.press("Control+Enter");
  await expect(error).toHaveText("Paste at least one link to check.");
  await field.fill("first.example.org\n  \nlocalhost\n\nlast.example.org");
  await field.press("Control+Enter");
  await expect(error).toHaveText(/^Line 3: Links to/);
  await expect(field).toBeFocused();
  expect(await selected()).toBe("localhost");
  await field.fill("first.example.org\nnot a link\nlast.example.org");
  await field.press("Control+Enter");
  await expect(error).toHaveText(/^Line 2: That doesn't look/);
  await expect(field).toBeFocused();
  expect(await selected()).toBe("not a link");
  await field.fill("first.example.org\nexample.org/reset-password");
  await expect(
    page.getByRole("button", { name: "Start batch" }),
  ).toHaveAccessibleDescription(/Line 2 may contain a one-time link/);
  const list = Array.from(
    { length: 11 },
    (_, i) => `test.example.org/${i + 1}`,
  ).join("\n");
  await field.fill("\n" + list);
  await page.getByRole("button", { name: "Start batch" }).click();
  await expect(error).toHaveText(
    "That's 11 links. A batch checks up to 10. Remove the extra links starting on line 12.",
  );
  await expect(field).toBeFocused();
  expect(await selected()).toBe("test.example.org/11");
  expect(requests).toBe(0);
});

test("edited links keep their draft and return to the correct duplicate report row", async ({
  page,
}) => {
  await gotoApp(page);
  await page.getByRole("tab", { name: "Batch" }).click();
  const list = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  const start = page.getByRole("button", { name: "Start batch" });
  const submitted = "example.org\nexample.org";
  await list.fill(submitted);
  await start.click();
  const results = page.getByRole("region", { name: "Batch scan results" });
  await expect(results.getByRole("heading")).toHaveText("Batch results");
  await expect(
    results.getByRole("button", { name: "Export batch CSV" }),
  ).toBeVisible();
  await expect(
    results.getByRole("button", { name: "Export batch JSON" }),
  ).toBeVisible();
  const warning = results.getByText(/edits haven’t been checked/);
  await expect(warning).toHaveCount(0);
  await expect(list).toBeHidden();
  await page.getByRole("button", { name: "Edit 2 links" }).press("Enter");
  await expect(list).toBeFocused();
  await expect(list).toHaveValue(submitted);
  await list.fill("next.example.org");
  await expect(warning).toBeVisible();
  const row = results.getByRole("button", { name: /^View report for/ }).nth(1);
  await row.press("Enter");
  await expect(page.getByText("Link 2 of 2")).toBeVisible();
  await expect(page.locator("#sx-verdict-heading")).toBeFocused();
  await page
    .getByRole("button", { name: "Back to batch results" })
    .press("Enter");
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  await expect(list).toHaveValue("next.example.org");
  await expect(warning).toBeVisible();
  await list.fill(submitted);
  await expect(warning).toHaveCount(0);
});

test("cancelling a batch preserves the keyboard position, draft and stopped rows", async ({
  page,
}) => {
  await gotoApp(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/analyze/batch?results=stream", async (route) => {
    await held;
    await route.abort();
  });
  await page.getByRole("tab", { name: "Batch" }).click();
  const batch = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  await batch.fill("one.example.org\ntwo.example.org");
  const start = page.getByRole("button", { name: "Start batch" });
  await start.press("Enter");
  await page.getByRole("button", { name: "Cancel batch" }).press("Enter");
  release();
  await expect(start).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Batch stopped" }),
  ).toBeVisible();
  await expect(batch).toHaveValue("one.example.org\ntwo.example.org");
  await expect(page.getByRole("button", { name: /Export batch/ })).toHaveCount(
    0,
  );
});

test("errors follow their own tab and a history report takes you back to its saved row", async ({
  page,
}) => {
  await gotoApp(page);
  await submitSingleScan(page, "https://critical.scrutinix.test/return");
  const history = page.getByRole("region", { name: "Scan history" });
  const saved = history.getByRole("button", {
    name: /critical\.scrutinix\.test/,
  });
  await openHistory(page);
  await expect(saved).toBeVisible();
  await page.route("**/api/analyze", (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/analyze/batch?results=stream", async (route) => {
    await held;
    await route.fulfill({ status: 429, body: "" });
  });
  await submitSingleScan(page, "https://example.org");
  const console = page.getByRole("region", { name: "Scan console" });
  await expect(console.getByRole("alert")).toContainText("503");
  await page.getByRole("tab", { name: "Batch" }).click();
  await expect(console.getByRole("alert")).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "URLs to analyze, one per line" })
    .fill("example.org");
  await page.getByRole("button", { name: "Start batch" }).click();
  await page.getByRole("button", { name: "Edit 1 link", exact: true }).click();
  const draft = page.locator("#sx-batch-input");
  await draft.fill("another.example.org");
  release();
  const results = page.getByRole("region", { name: "Batch scan results" });
  await expect(results.getByRole("alert")).toContainText("429");
  await expect(draft).toHaveValue("another.example.org");
  await expect(draft).toBeFocused();
  await expect(console.getByRole("alert")).toHaveCount(0);
  await page.getByRole("tab", { name: "Single" }).click();
  await expect(console.getByRole("alert")).toContainText("503");
  await submitSingleScan(page, "localhost");
  await expect(console.getByRole("alert")).toContainText("private network");
  await saved.press("Enter");
  await expect(console.getByRole("alert")).toHaveCount(0);
  await expect(
    console.getByRole("textbox", { name: "URL to analyze" }),
  ).toHaveValue("localhost");
  await expect(page.locator("#sx-verdict-heading")).toBeFocused();
  // In the reader's own time, like the history row and the details.
  await expect(
    page.getByText(/^Checked \w{3} \d{1,2}, \d{4}, \d{2}:\d{2} [AP]M$/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to history" }).press("Enter");
  await expect(saved).toBeFocused();
  await expect(saved).toBeInViewport({ ratio: 1 });
});

test("the history disclosure under a batch keeps its filter and the list stays editable", async ({
  page,
}) => {
  await gotoApp(page);
  await page.getByRole("tab", { name: "Batch" }).click();
  const field = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  const input = ["one", "two", "three", "four"]
    .map((name) => `${name}.example.org`)
    .join("\n");
  await field.fill(input);
  await field.press("Control+Enter");
  const rerun = page.getByRole("button", { name: "Check again" });
  await expect(rerun).toBeFocused();
  await expect(rerun).toHaveAccessibleDescription(privacyNotice);
  const history = page.getByRole("region", { name: "Scan history" });
  const toggle = history.getByRole("button", { name: "History 4 scans" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(history.getByRole("searchbox")).toBeHidden();
  await toggle.press("Enter");
  await history.getByRole("searchbox").fill("no-such-host");
  await expect(history.getByText("No scans match this filter.")).toBeVisible();
  await history.getByRole("searchbox").fill("two");
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await toggle.click();
  await expect(
    history.getByRole("button", { name: "Clear all history" }),
  ).toBeHidden();
  await toggle.click();
  await expect(history.getByRole("searchbox")).toHaveValue("two");
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Edit 4 links" }).click();
  await expect(field).toHaveValue(input);
  await expect(field).toBeFocused();
});

test("the reading index follows links and scroll position", async ({
  page,
}) => {
  await page.goto("/about");
  const index = page.getByRole("navigation", { name: "On this page" });
  const bands = index.getByRole("link", { name: "Score bands" });
  await bands.click();
  await expect(bands).toHaveAttribute("aria-current", "location");
  await page
    .getByRole("heading", { name: "Which site a link belongs to" })
    .evaluate((node) => node.scrollIntoView());
  await expect(
    index.getByRole("link", { name: "Which site a link belongs to" }),
  ).toHaveAttribute("aria-current", "location");
  await expect(bands).not.toHaveAttribute("aria-current", "location");
  await page.getByRole("link", { name: "Back to top" }).click();
  await expect(
    index.getByRole("link", { name: "Scoring", exact: true }),
  ).toHaveAttribute("aria-current", "location");
});

test("Back from scoring restores the report and draft in memory without a second request", async ({
  page,
}) => {
  const draft = "https://draft.example.org/unsent-text";
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/analyze"))
      requests.push(request.postData() ?? "");
  });
  await gotoApp(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const field = page.getByRole("textbox", { name: "URL to analyze" });
  await submitSingleScan(page, "https://critical.scrutinix.test/return");
  const band = page.getByRole("region", { name: "Scan result: Critical" });
  await openChecks(page);
  const view = page.getByRole("switch", { name: "Summary Full signal list" });
  await view.getByText("Full").click();
  await openEditor(page);
  await field.fill(draft);
  await expect(band).toBeHidden();
  await page
    .getByRole("button", { name: "Show report", exact: true })
    .press("Enter");
  await openScoring(page);
  await expect(page).toHaveURL("/about#scoring");
  const scoring = page.getByRole("heading", { name: "Scoring", exact: true });
  await expect(scoring).toBeFocused();
  await expect(scoring).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(band.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(band.getByText(/Don't open this link/)).toBeInViewport({
    ratio: 1,
  });
  await expect(view).toBeChecked();
  await expect(field).toHaveValue(draft);
  await expect(
    page.getByRole("region", { name: "Scan history" }).getByRole("listitem"),
  ).toHaveCount(1);
  expect(
    await page.evaluate(
      (value) =>
        JSON.stringify([
          localStorage,
          sessionStorage,
          history.state,
          location.href,
        ]).includes(value),
      draft,
    ),
  ).toBe(false);
  const storage = await page.context().storageState({ indexedDB: true });
  expect(storage.origins).toMatchObject([
    {
      indexedDB: [
        {
          name: "scrutinix-v2",
          version: 2,
          stores: [{ name: "scans", records: [expect.anything()] }],
        },
      ],
    },
  ]);
  expect(JSON.stringify(storage)).not.toContain(draft);
  await page
    .getByRole("link", { name: "Privacy", exact: true })
    .first()
    .click();
  await page.getByRole("link", { name: "Check a link", exact: true }).click();
  await expect(page).toHaveURL("/#scan-console");
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(band).toHaveCount(0);
  await field.fill(draft);
  await page.reload();
  await expect(field).toHaveValue("");
  await expect(band).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toContain(draft);
});

test("a batch round trip to Privacy restores its edits, rows and selected view", async ({
  page,
}) => {
  await gotoApp(page);
  const mode = page.getByRole("tab", { name: "Batch" });
  const field = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  await mode.click();
  await field.fill("example.org\ncritical.scrutinix.test/return");
  await field.press("Control+Enter");
  await page.getByRole("button", { name: "Edit 2 links" }).click();
  await field.fill("example.org\nunsent.example.org");
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Privacy" })
    .click();
  await expect(page).toHaveURL("/privacy");
  await page.goBack();
  await expect(mode).toHaveAttribute("aria-selected", "true");
  await expect(field).toHaveValue("example.org\nunsent.example.org");
  await expect(page.getByText(/edits haven’t been checked/)).toBeVisible();
  const row = page.getByRole("button", { name: /^View report for critical/ });
  await row.press("Enter");
  await openScoring(page);
  await expect(page).toHaveURL("/about#scoring");
  await page.goBack();
  await expect(page.getByText("Link 2 of 2")).toBeVisible();
  await page
    .getByRole("button", { name: "Back to batch results" })
    .press("Enter");
  await expect(row).toBeFocused();
  await expect(field).toHaveValue("example.org\nunsent.example.org");
});

test("Back after a report disclosure or a reading index jump renders the right page", async ({
  page,
}) => {
  await gotoApp(page);
  const skip = page.getByRole("link", { name: "Skip to content" });
  await skip.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page).toHaveURL("/");
  await submitSingleScan(page, "https://critical.scrutinix.test/shortcut");
  const band = page.getByRole("region", { name: "Scan result: Critical" });
  const primary = page.getByRole("navigation", { name: "Primary" });
  await openChecks(page);
  await expect(page.getByRole("toolbar", { name: "Checks" })).toBeVisible();
  await primary.getByRole("link", { name: "About" }).click();
  await expect(page).toHaveURL("/about");
  await page.goBack();
  await expect(band).toBeVisible();
  await expect(page.locator("#sx-download")).toBeVisible();
  await expect(page).toHaveURL("/");
  await primary.getByRole("link", { name: "About" }).click();
  const index = page.getByRole("navigation", { name: "On this page" });
  const section = index.getByRole("link", { name: "Score bands" });
  await section.click();
  await expect(section).toHaveAttribute("aria-current", "location");
  // Leave from the section once the jump has landed. A real click would
  // scroll up to the header first, and Back returns to where a reader left.
  const heading = page.getByRole("heading", { name: "Score bands" });
  await expect
    .poll(async () => (await heading.boundingBox())?.y)
    .toBeLessThan(100);
  await primary
    .getByRole("link", { name: "Privacy" })
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL("/privacy");
  await page.goBack();
  await expect(section).toHaveAttribute("aria-current", "location");
  await expect(heading).toBeInViewport({ ratio: 1 });
  await page.getByRole("link", { name: "Back to top" }).click();
  await expect(page.getByRole("main")).toBeFocused();
  await expect(
    index.getByRole("link", { name: "Scoring", exact: true }),
  ).toHaveAttribute("aria-current", "location");
  await primary.getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL("/privacy");
  await page.goBack();
  await expect(index).toBeVisible();
});

test("leaving an unfinished batch stops pending checks and keeps the list on return", async ({
  page,
}) => {
  let requests = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/analyze/batch?results=stream", async (route) => {
    requests++;
    await held;
    await route.abort();
  });
  await gotoApp(page);
  await page.getByRole("tab", { name: "Batch" }).click();
  const list = page.getByRole("textbox", {
    name: "URLs to analyze, one per line",
  });
  const draft = "waiting.example.org\nsecond.example.org";
  await list.fill(draft);
  await list.press("Control+Enter");
  await expect.poll(() => requests).toBe(1);
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "About" })
    .click();
  await expect(page).toHaveURL("/about");
  release();
  await page.goBack();
  const rows = page.getByRole("region", { name: "Batch scan results" });
  await expect(rows.getByRole("heading")).toHaveText("Batch stopped");
  await expect(rows.getByText("Not checked")).toHaveCount(2);
  await expect(list).toHaveValue(draft);
  await expect(page.getByRole("button", { name: "Start batch" })).toBeEnabled();
  expect(requests).toBe(1);
});
