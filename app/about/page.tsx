import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";

import { SectionLink } from "@/components/scrutinix/section-link";
import {
  LIST_MEASURE,
  PROSE,
  PROSE_MEASURE,
  PublicPageShell,
  type ReadingSection,
} from "@/components/scrutinix/public-page-shell";
import {
  SignalCell,
  cellNames,
  checkReadings,
} from "@/components/scrutinix/signal-cell";
import {
  CONFIDENCE,
  RULES,
  SCORE_BANDS,
  SCORING_TABLES,
  type ScoringRow,
} from "@/lib/domain/methodology";
import { signalLabels, signalNames, type SignalName } from "@/lib/domain/types";

export const metadata: Metadata = {
  title: "About Scrutinix",
  description:
    "The exact points, thresholds, and rules Scrutinix uses to turn eight checks into a verdict.",
};

// Use the same readings as the report.
const cellLegend = (
  ["malicious", "suspicious", "clear", "neutral", "error", "skipped"] as const
).map((severity) => ({
  severity,
  meaning: checkReadings[severity],
}));

const DT = "font-semibold text-[var(--sx-text)]";
const DD = "text-[var(--sx-text-muted)]";
const TERMS = `${LIST_MEASURE} sx-terms grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2 wrap-break-word sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-y-5`;
const BULLETS = `${PROSE_MEASURE} flex list-disc flex-col gap-3 pl-5 text-[var(--sx-text-muted)] marker:text-[var(--sx-text-soft)]`;

interface LedgerGroup {
  check?: SignalName;
  rows: readonly ScoringRow[];
}

const scoringTables = SCORING_TABLES.map((table) => ({
  ...table,
  groups:
    table.id === "discounts"
      ? [{ rows: table.rows }]
      : signalNames
          .map((check) => ({
            check,
            rows: table.rows.filter((row) => row.check === check),
          }))
          .filter((group) => group.rows.length > 0),
}));

const confidenceSteps: LedgerGroup[] = [
  {
    rows: CONFIDENCE.steps.map(({ step, value }) => ({
      id: step,
      finding: step,
      points: value,
    })),
  },
];

/** The figures a value opens with ("62", "12, 22, 32, or 42", "+8 / +4.4"). */
const FIGURES = /^[+−]?[\d.]+%?(?:(?:, or |, | \/ )[+−]?[\d.]+)*/;

// The ledger's parts are blocks and grids, which can cost a table its
// semantics in some browsers, so each part names the role it already has.
/* eslint-disable jsx-a11y-x/no-interactive-element-to-noninteractive-role, jsx-a11y-x/no-redundant-roles */

/** One cell reading exactly as the method states it. The figures stand in
 * their own column and what qualifies them goes under the finding. */
function Points({ row }: { row: ScoringRow }) {
  const figures = FIGURES.exec(row.points)?.[0] ?? row.points;
  const [, separator, qualifier] =
    /^(,? ?)(.*)$/.exec(row.points.slice(figures.length)) ?? [];
  return (
    <td role="cell">
      <span className="sx-figure" data-many={/[ ,]/.test(figures) || undefined}>
        {figures}
      </span>
      {qualifier ? (
        <>
          <span className="sr-only">{separator}</span>
          <span className="sx-ledger-note">{qualifier}</span>
        </>
      ) : null}
      {row.convicts ? (
        <>
          <span className="sr-only">. </span>
          <span className="sx-ledger-convicts">
            At least Malicious by itself
          </span>
        </>
      ) : null}
    </td>
  );
}

/** Named by a heading in front of it, or by a caption only a screen reader
 * gets where the control that opens it already says what it is. */
function Ledger({
  labelledBy,
  caption,
  columns,
  groups,
}: {
  labelledBy?: string;
  caption?: string;
  columns: readonly [finding: string, points: string];
  groups: readonly LedgerGroup[];
}) {
  return (
    <table role="table" aria-labelledby={labelledBy} className="sx-ledger">
      {caption ? <caption className="sr-only">{caption}</caption> : null}
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((column) => (
            <th key={column} role="columnheader" scope="col">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      {groups.map(({ check, rows }) => (
        <tbody key={check ?? "all"} role="rowgroup">
          {check ? (
            <tr role="row" className="sx-ledger-check">
              <th
                id={`points-${check}`}
                role="rowheader"
                scope="rowgroup"
                colSpan={2}
                tabIndex={-1}
              >
                <span
                  className="sx-tag"
                  aria-hidden="true"
                  data-n={signalNames.indexOf(check) + 1}
                />
                {cellNames[check]}
              </th>
            </tr>
          ) : null}
          {rows.map((row) => (
            <tr key={row.id} role="row" className="sx-ledger-row">
              <th role="rowheader" scope="row">
                {row.finding}
              </th>
              <Points row={row} />
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}

/* eslint-enable jsx-a11y-x/no-interactive-element-to-noninteractive-role, jsx-a11y-x/no-redundant-roles */

const sections: ReadingSection[] = [
  {
    id: "scoring",
    title: "Scoring",
    body: (
      <dl className={TERMS}>
        <dt className={DT}>Moves the verdict</dt>
        <dd className={DD}>
          Google Safe Browsing, VirusTotal, the threat feeds (URLhaus,
          OpenPhish, ThreatFox, Spamhaus DBL and SURBL) and the link pattern
          model. The model reads the link text on our server.
        </dd>
        <dt className={DT}>Supporting</dt>
        <dd className={DD}>
          The site&apos;s security certificate, domain age and registrar,
          unusual DNS records, redirects.
        </dd>
        <dt className={DT}>Adding up</dt>
        <dd className={DD}>
          The verdict depends on the total points, capped at 100.
        </dd>
      </dl>
    ),
  },
  {
    id: "bands",
    title: "Score bands",
    body: (
      <>
        <p className={PROSE}>
          A higher score means more risk. Unknown and Error results have no
          score because the site didn&apos;t respond or the scan failed. You can
          still read the reputation checks on an Unknown result.
        </p>
        <dl className="sx-score-bands">
          {SCORE_BANDS.map((band) => (
            <div
              key={band.verdict}
              style={{
                backgroundColor: `var(--sx-${band.verdict}-surface)`,
                color: `var(--sx-${band.verdict}-fg)`,
              }}
            >
              <dt className="text-meta tabular-nums">
                {band.min}–{band.max}
              </dt>
              <dd className="font-semibold">{band.label}</dd>
            </div>
          ))}
        </dl>
      </>
    ),
  },
  {
    id: "points",
    title: "Points for each finding",
    body: (
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-4">
          <p className={PROSE}>
            Checks keep their report numbers. A clean check adds no points.
          </p>
          <ul role="list" aria-label="Points by check" className="sx-checks">
            {signalNames.map((name, index) => (
              <li key={name}>
                <span
                  className="sx-tag"
                  aria-hidden="true"
                  data-n={index + 1}
                />
                <SectionLink
                  targetId={`points-${name}`}
                  className=""
                  updateHash
                >
                  {cellNames[name]}
                </SectionLink>
              </li>
            ))}
            {scoringTables
              .filter((table) => table.id === "discounts")
              .map((table) => (
                <li key={table.id}>
                  <SectionLink
                    targetId={`points-${table.id}`}
                    className=""
                    updateHash
                  >
                    {table.caption}
                  </SectionLink>
                </li>
              ))}
          </ul>
        </div>
        {scoringTables.map((table) => (
          <div key={table.id} className="flex flex-col gap-3">
            <h3
              id={`points-${table.id}`}
              tabIndex={-1}
              className="sx-ledger-title"
            >
              {table.caption}
            </h3>
            <Ledger
              labelledBy={`points-${table.id}`}
              columns={["Finding", "Points"]}
              groups={table.groups}
            />
            {table.notes.map((note) => (
              <p key={note} className={`${PROSE} text-meta`}>
                {note}
              </p>
            ))}
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "rules",
    title: "The rules",
    body: (
      <dl className={TERMS}>
        {RULES.map((rule) => (
          <Fragment key={rule.term}>
            <dt className={DT}>{rule.term}</dt>
            <dd className={DD}>{rule.text}</dd>
          </Fragment>
        ))}
      </dl>
    ),
  },
  {
    id: "confidence",
    title: "Confidence",
    body: (
      <>
        <p className={PROSE}>
          Confidence tells you how much evidence we have. We show High from{" "}
          {CONFIDENCE.high}%, Moderate from {CONFIDENCE.moderate}% and Low below
          that.
        </p>
        <ul className={BULLETS}>
          {CONFIDENCE.caps.map((cap) => (
            <li key={cap}>{cap}</li>
          ))}
        </ul>
        <details className="sx-breakdown">
          <summary className="text-body inline-flex min-h-11 items-center gap-2 font-medium text-[var(--sx-text-muted)] hover:text-[var(--sx-text)]">
            How the figure adds up
          </summary>
          <Ledger
            caption="How the confidence figure adds up, before the limits above. The major lists are VirusTotal, Google Safe Browsing, and the threat feeds."
            columns={["For", "Percentage points"]}
            groups={confidenceSteps}
          />
          <p className={`${PROSE} text-meta mt-3`}>{CONFIDENCE.footnote}</p>
        </details>
        <p className={PROSE}>
          Any check that didn&apos;t finish is named next to the verdict.
        </p>
      </>
    ),
  },
  {
    id: "cells",
    title: "Reading the eight checks",
    body: (
      <>
        <p className={PROSE}>
          Each number identifies one check. Select a check in Summary to jump to
          the question it helps answer. In Full, the same number opens the
          check&apos;s details.
        </p>
        <ol className="sx-cell-order">
          {signalNames.map((name) => (
            <li key={name}>
              {cellNames[name] === signalLabels[name]
                ? cellNames[name]
                : `${cellNames[name]} (${signalLabels[name]})`}
            </li>
          ))}
        </ol>
        <p className={PROSE}>
          A dash means this check found no warning signs. Partial means the
          check could only answer part of the question. Only the overall verdict
          can say Safe.
        </p>
        <ul
          role="list"
          className={`${PROSE_MEASURE} grid gap-x-6 gap-y-2.5 sm:grid-cols-2`}
        >
          {cellLegend.map((item) => (
            <li
              key={item.severity}
              className="text-body flex items-center gap-3"
            >
              <SignalCell
                severity={item.severity}
                settled
                className="sx-cell-tall h-5 w-11 shrink-0"
              />
              <span className="text-[var(--sx-text-muted)]">
                {item.meaning}
              </span>
            </li>
          ))}
        </ul>
        <p className={PROSE}>
          Threat feeds flag a link when a listing alone establishes a threat, or
          when Spamhaus DBL or SURBL return a high-confidence listing. A weaker
          listing, or a listing for other links on the same site, counts as a
          warning sign.
        </p>
        <p className={PROSE}>
          The certificate check shows Didn&apos;t apply for a plain HTTP link
          that never moves to HTTPS and whose site offers no HTTPS a browser
          would use instead.
        </p>
      </>
    ),
  },
  {
    id: "domain",
    title: "Which site a link belongs to",
    body: (
      <>
        <p className={PROSE}>
          Look for the registered domain. It includes the ending, such as .com
          or .co.uk, and the name immediately before it. The owner can choose
          the labels to its left.
        </p>
        <p className="sx-reading-example">
          <code>
            paypal.com.<mark>secure-login.xyz</mark>
          </code>
        </p>
        <p className={PROSE}>
          This address belongs to secure-login.xyz. Its owner added paypal.com
          on the left.
        </p>
      </>
    ),
  },
  {
    id: "scanner",
    title: "Using the scanner",
    body: (
      <ul className={BULLETS}>
        <li>
          Select a question in Summary for an explanation. Full shows the
          details of all eight checks.
        </li>
        <li>
          Batch takes up to 10 links, one per line. Select a row to open its
          report or download completed results as CSV or JSON.
        </li>
        <li>
          Saved scans stay on this device unless you export or share them. See{" "}
          <Link prefetch={false} href="/privacy" className="sx-link">
            privacy
          </Link>{" "}
          for what the server still processes.
        </li>
      </ul>
    ),
  },
  {
    id: "name",
    title: "The name",
    body: (
      <p className={PROSE}>
        Scrutinix (SCROO-tih-nix) comes from scrutiny, looking closely before
        you trust something.
      </p>
    ),
  },
];

export default function AboutPage() {
  return (
    <PublicPageShell
      title="How a scan becomes a verdict."
      lead="Scrutinix weighs eight checks. Reports of known threats count most."
      sections={sections}
    />
  );
}
