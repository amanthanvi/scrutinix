import type * as LinkParserModule from "@/lib/client/link-parser";
import { yieldToBrowser } from "@/lib/client/yield-to-browser";
import type { AnalysisResult } from "@/lib/domain/types";

/**
 * The CSV and JSON formats for exported results. Only the Batch and history
 * panels export, and both load on demand, so these stay out of the page's
 * first load. The look-alike column comes from the loaded parser chunk
 * (`loadLinkParser`), so the anatomy code isn't copied into those panels.
 */

/** The parts of the parser chunk the CSV uses. */
type CsvParser = Pick<typeof LinkParserModule, "parse" | "splitLinkAnatomy">;

/**
 * Neutralize spreadsheet formula injection: a scanned URL is attacker-
 * controlled text, and a cell starting with = + - @ (or a tab/CR smuggle)
 * executes on open in Excel/Sheets.
 */
function escapeCsvCell(value: unknown): string {
  let cell = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(cell)) {
    cell = `'${cell}`;
  }
  return `"${cell.replaceAll('"', '""')}"`;
}

/**
 * `parser` (the Public Suffix List parser, when loaded) fills "Look-alike
 * of": the site a link's address imitates. The stored verdict and score
 * stay as data; a reader of the sheet still sees that a "safe" row's
 * address is a look-alike. Without the parser the column says so, since
 * a blank cell would read as "not a look-alike".
 */
const NOT_CHECKED = "Not checked";

export function resultsToCsv(
  results: AnalysisResult[],
  parser: CsvParser | null = null,
) {
  const rows = [
    [
      "URL",
      "Verdict",
      "Look-alike of",
      "Score",
      "Confidence",
      "Cache Hit",
      "Completed At",
      "Top Reasons",
    ],
    ...results.map((result) => [
      result.url,
      result.verdict,
      parser
        ? (parser.splitLinkAnatomy(parser.parse, result.url)?.impersonates ??
          "")
        : NOT_CHECKED,
      // Blank, as the report shows none: a 0 would rank an unreachable or
      // failed link beside one the checks scored 0.
      result.verdict === "unknown" ? "" : result.threatInfo?.score,
      result.threatInfo?.confidence,
      String(result.metadata?.cacheHit ?? false),
      result.metadata?.completedAt ?? "",
      (result.threatInfo?.reasons ?? []).slice(0, 3).join(" | "),
    ]),
  ];

  // BOM keeps Excel from mangling UTF-8; CRLF is the RFC 4180 line ending.
  return `﻿${rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n")}`;
}

export function resultsToJson(results: AnalysisResult[]) {
  return JSON.stringify(results, null, 2);
}

/** Keep large exports responsive without changing the saved JSON bytes. */
export async function historyToJson(results: AnalysisResult[]) {
  if (results.length <= 512) return resultsToJson(results);

  const limit = 128;
  const parts: BlobPart[] = ["[\n"];
  for (let i = 0; i < results.length; i += limit) {
    if (i) {
      await yieldToBrowser();
      parts.push(",\n");
    }
    // Remove each group's bracket lines. Encode now so the final Blob
    // only combines bytes instead of encoding the whole file at once.
    const group = resultsToJson(results.slice(i, i + limit));
    parts.push(new Blob([group.slice(2, -2)]));
  }
  parts.push("\n]");
  return new Blob(parts);
}
