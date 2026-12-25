import { describe, expect, it } from "vitest";

import { parse } from "tldts";

import { historyToJson, resultsToCsv } from "@/lib/client/export-formats";
import { splitLinkAnatomy } from "@/lib/domain/link-anatomy";
import {
  createPendingSignalResults,
  type AnalysisResult,
} from "@/lib/domain/types";

function buildResult(url: string): AnalysisResult {
  return {
    id: "scan-1",
    url,
    verdict: "safe",
    signals: createPendingSignalResults(),
    threatInfo: null,
    metadata: {
      scanId: "scan-1",
      startedAt: "2026-07-01T00:00:00.000Z",
      completedAt: "2026-07-01T00:00:01.000Z",
      cacheHit: false,
      partialFailure: false,
      signalCount: 8,
      durationMs: 1_000,
    },
  };
}

describe("historyToJson", () => {
  it.each([0, 1, 512, 513, 1024, 1025])(
    "preserves the pretty-printed file and order for %i results",
    async (count) => {
      const rows = Array.from({ length: count }, (_, i) =>
        buildResult(`https://example.com/café/${i}?q="x"`),
      );
      const json = await historyToJson(rows);
      expect(await new Blob([json]).text()).toBe(JSON.stringify(rows, null, 2));
    },
  );
});

describe("resultsToCsv", () => {
  it("neutralizes spreadsheet formula injection in scanned URLs", () => {
    const csv = resultsToCsv([
      buildResult('=HYPERLINK("http://evil.example","click")'),
      buildResult("+1234567890"),
      buildResult("@cmd"),
      buildResult("-2+3"),
    ]);

    // A scanned URL is attacker-controlled; leading formula characters must
    // be prefixed so Excel/Sheets render text instead of executing.
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""click"")"`);
    expect(csv).toContain(`"'+1234567890"`);
    expect(csv).toContain(`"'@cmd"`);
    expect(csv).toContain(`"'-2+3"`);
    expect(csv).not.toMatch(/"=HYPERLINK/);
  });

  it("starts with a UTF-8 BOM and uses CRLF line endings", () => {
    const csv = resultsToCsv([buildResult("https://example.com/")]);

    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain("\r\n");
    expect(csv).toContain('"https://example.com/"');
  });

  it("escapes embedded quotes", () => {
    const csv = resultsToCsv([buildResult('https://example.com/?q="x"')]);

    expect(csv).toContain('"https://example.com/?q=""x"""');
  });

  it("leaves the score blank where the report shows none, never 0", () => {
    const threatInfo = (score: number, confidence: number) =>
      ({ score, confidence, reasons: [] }) as unknown as NonNullable<
        AnalysisResult["threatInfo"]
      >;
    const url = "https://example.com/";
    const [, ...rows] = resultsToCsv([
      { ...buildResult(url), verdict: "error" },
      {
        ...buildResult(url),
        verdict: "unknown",
        threatInfo: threatInfo(0, 0.4),
      },
      { ...buildResult(url), threatInfo: threatInfo(0, 0.97) },
    ]).split("\r\n");
    const cells = rows.map((row) => row.split(",").slice(3, 5));
    expect(cells).toEqual([
      ['""', '""'],
      ['""', '"0.4"'],
      ['"0"', '"0.97"'],
    ]);
  });

  it("names the site a look-alike imitates, keeping the stored verdict", () => {
    const csv = resultsToCsv(
      [
        buildResult("https://paypal.com.secure-login.xyz/verify"),
        buildResult("https://example.com/"),
      ],
      { parse, splitLinkAnatomy },
    );
    const [header, lookAlike, plain] = csv.replace(/^\uFEFF/, "").split("\r\n");
    expect(header).toContain('"Verdict","Look-alike of"');
    expect(lookAlike).toContain('"safe","paypal.com"');
    expect(plain).toContain('"safe",""');
  });

  it("says the look-alike column wasn't checked when the parser isn't there", () => {
    const csv = resultsToCsv([
      buildResult("https://paypal.com.secure-login.xyz/verify"),
    ]);
    const [, row] = csv.replace(/^\uFEFF/, "").split("\r\n");
    // A blank cell would read as "not a look-alike".
    expect(row).toContain('"safe","Not checked"');
  });
});
