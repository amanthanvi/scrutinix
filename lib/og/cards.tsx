import { SCANNER_LEAD } from "@/lib/domain/copy";
import { LIGHTHOUSE_PATH, MARK_SIZE } from "@/lib/brand-mark";
import {
  signalNames,
  type SignalSignature,
  type Verdict,
} from "@/lib/domain/types";
import type { Severity } from "@/lib/domain/signal-severity";
import { shareHeadline } from "@/lib/domain/verdict-guidance";
import {
  OWNERSHIP_LINE,
  TRACKING,
  baselineOf,
  drawableDomain,
  fitRegisteredDomain,
  layOutOwnership,
  lineHeightFor,
} from "@/lib/og/card-layout";

/**
 * Share cards (1200 x 630) in the light theme: the cool near-white ground,
 * ink, the tinted verdict band and the eight-cell
 * strip. Colours are the hex equivalents of the `app/globals.css` light
 * tokens (Satori does not read OKLCH or CSS variables). Display text is
 * Newsreader, interface text Geist, both read from disk
 * (`lib/og/fonts.ts`). The renderer would download a font for any
 * character they lack, so no text may hold one (`drawableDomain`,
 * `tests/unit/og-card-fetch.test.ts`). Look at the rendered PNGs after any
 * change to a card: text tests can't see a bad line break or an overflow.
 */
export const CARD_SIZE = { width: 1200, height: 630 } as const;

const C = {
  bg: "#f6fbff",
  ink: "#0f2948",
  muted: "#335070",
  soft: "#4e647c",
  track: "#dee9f3",
} as const;

/** The display face: the page's `--font-display`. */
const SERIF = "Newsreader";

/**
 * The ramp with its shapes, as in `app/scrutinix.css`: flagged solid,
 * caution hatched, found-nothing a thin dash, partial a centred short
 * block (never a length that reads as progress), failed an outline,
 * didn't-apply a dashed outline, running the bare track.
 */
type CellShape =
  "solid" | "hatch" | "dash" | "partial" | "outline" | "dashed" | "empty";

const CELL: Record<Severity, { color: string; shape: CellShape }> = {
  malicious: { color: "#d02c2a", shape: "solid" },
  suspicious: { color: "#c76b00", shape: "hatch" },
  clear: { color: "#6a788d", shape: "dash" },
  neutral: { color: "#6b7c8f", shape: "partial" },
  error: { color: "#6e7279", shape: "outline" },
  skipped: { color: "#6e8198", shape: "dashed" },
  pending: { color: C.track, shape: "empty" },
};

const BAND: Record<Verdict, { surface: string; ink: string }> = {
  safe: { surface: "#d8fae9", ink: "#006442" },
  suspicious: { surface: "#fff1d1", ink: "#924a03" },
  malicious: { surface: "#ffe8e4", ink: "#a71024" },
  critical: { surface: "#ffeef5", ink: "#a0005d" },
  unknown: { surface: "#ddedfc", ink: "#475768" },
  error: { surface: "#faebe7", ink: "#82493f" },
};

const CELL_NAMES = [
  "VirusTotal",
  "Link pattern",
  "Safe Browsing",
  "Threat feeds",
  "Certificate",
  "Registration",
  "DNS",
  "Redirects",
] as const;

function Brand() {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 9,
        fontFamily: SERIF,
        fontSize: 36,
        fontWeight: 600,
        letterSpacing: "-0.012em",
        color: C.ink,
      }}
    >
      <svg width={49} height={49} viewBox={`0 0 ${MARK_SIZE} ${MARK_SIZE}`}>
        <path d={LIGHTHOUSE_PATH} fill="#1254c4" />
      </svg>
      Scrutinix
    </div>
  );
}

function Strip({ signature }: { signature: readonly Severity[] }) {
  return (
    <div style={{ display: "flex", gap: 12, width: "100%" }}>
      {signalNames.map((name, index) => {
        const { shape, color } = CELL[signature[index] ?? "pending"];
        const outlined = shape === "outline" || shape === "dashed";
        return (
          <div
            key={name}
            style={{
              display: "flex",
              flexDirection: "column",
              flex: 1,
              gap: 14,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                height: 22,
                borderRadius: 3,
                overflow: "hidden",
                background: outlined ? "transparent" : C.track,
                border: outlined
                  ? `3px ${shape === "dashed" ? "dashed" : "solid"} ${color}`
                  : "none",
              }}
            >
              {shape === "solid" ? (
                <div
                  style={{ width: "100%", height: "100%", background: color }}
                />
              ) : shape === "partial" ? (
                <div
                  style={{
                    display: "flex",
                    width: "100%",
                    height: "100%",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <div
                    style={{
                      width: "40%",
                      height: "60%",
                      borderRadius: 2,
                      background: color,
                    }}
                  />
                </div>
              ) : shape === "hatch" ? (
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    backgroundImage: `repeating-linear-gradient(-45deg, ${color} 0px, ${color} 5px, transparent 5px, transparent 9px)`,
                  }}
                />
              ) : shape === "dash" ? (
                <div
                  style={{
                    display: "flex",
                    width: "100%",
                    justifyContent: "center",
                  }}
                >
                  <div
                    style={{
                      width: "52%",
                      height: 5,
                      borderRadius: 2,
                      background: color,
                    }}
                  />
                </div>
              ) : null}
            </div>
            <div
              style={{
                display: "flex",
                fontSize: 18,
                color: C.soft,
                whiteSpace: "nowrap",
              }}
            >
              {CELL_NAMES[index]}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The registered domain in the display serif, as on the page: one line,
 * set smaller, or shortened in the middle of its label, when it is long
 * (`fitRegisteredDomain`).
 */
function RegisteredDomain({ domain }: { domain: string }) {
  const { text, size } = fitRegisteredDomain(domain);
  return (
    <div
      style={{
        display: "flex",
        whiteSpace: "pre",
        fontFamily: SERIF,
        fontSize: size,
        fontWeight: 600,
        lineHeight: 1.05,
        letterSpacing: `${TRACKING.display}em`,
      }}
    >
      {text}
    </div>
  );
}

/** The look-alike sentence's line box, and the baseline every run sits on. */
const SENTENCE_LEADING = 1.3;
const SENTENCE_BASELINE = baselineOf(
  "serif",
  OWNERSHIP_LINE.prose,
  SENTENCE_LEADING,
);

/**
 * A look-alike states its owner once, in place of the domain line: the
 * shared `ownershipSentence`, with both domains in mono and the owner
 * emphasised, so each domain appears exactly once on the card. One row,
 * or two broken at its comma when it is too wide (`layOutOwnership`).
 */
function OwnershipLine({
  domain,
  impersonates,
}: {
  domain: string;
  impersonates: string;
}) {
  const rows = layOutOwnership(domain, drawableDomain(impersonates));
  return (
    <div style={{ display: "flex", flexDirection: "column", color: C.ink }}>
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} style={{ display: "flex" }}>
          {row.map((run, index) => (
            <span
              key={index}
              style={{
                display: "flex",
                whiteSpace: "pre",
                fontSize: run.size,
                // Each run's own line box puts its baseline on the row's.
                lineHeight: lineHeightFor(
                  run.face,
                  run.size,
                  SENTENCE_BASELINE,
                ),
                ...(run.face === "mono"
                  ? {
                      fontFamily: "Geist Mono",
                      fontWeight: 500,
                      letterSpacing: `${TRACKING.mono}em`,
                    }
                  : { fontFamily: SERIF }),
              }}
            >
              {run.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The home headline as the default card sets it, in explicit lines broken
 * where the question pauses ("Is this link / what it says it is?"), not
 * mid-clause after "what". Satori's own wrap breaks by width alone and has
 * justified a wide gap into a first line, so the card never relies on it.
 */
export const DEFAULT_CARD_HEADLINE = [
  "Is this link",
  "what it says it is?",
] as const;

/** The default card: what Scrutinix does, in the product's own voice. */
export const HARBOR_HEIGHT = 284;

export function DefaultCard({ harbor }: { harbor: string }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        width: "100%",
        height: "100%",
        backgroundImage: "linear-gradient(180deg, #ddf2ff, #f7fdff)",
        color: C.ink,
        fontFamily: "Geist",
      }}
    >
      {/* ImageResponse takes the local bytes directly. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={harbor}
        width={CARD_SIZE.width}
        height={HARBOR_HEIGHT}
        alt=""
        style={{ position: "absolute", bottom: 0, left: 0 }}
      />
      <div style={{ display: "flex", position: "absolute", top: 44, left: 60 }}>
        <Brand />
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          marginTop: 134,
          fontFamily: SERIF,
          fontSize: 86,
          fontWeight: 600,
          lineHeight: 0.98,
          letterSpacing: "-0.026em",
        }}
      >
        {DEFAULT_CARD_HEADLINE.map((line) => (
          <div key={line} style={{ display: "flex" }}>
            {line}
          </div>
        ))}
      </div>
      <div
        style={{ display: "flex", marginTop: 24, fontSize: 27, color: C.muted }}
      >
        {SCANNER_LEAD}
      </div>
      <div
        style={{
          display: "flex",
          position: "absolute",
          top: 54,
          right: 60,
          fontSize: 25,
          color: C.muted,
        }}
      >
        scrutinix.net
      </div>
    </div>
  );
}

/** A shared result: verdict band, the instruction, the owner, the strip. */
export function ResultCard({
  waterline,
  verdict,
  tone,
  imperative,
  domain,
  impersonates,
  signature,
  capturedAt,
}: {
  /** The local one-ink SVG also used as a mask in the report. */
  waterline?: string;
  verdict: Verdict;
  /** `getVerdictGuidance().tone`: a look-alike Safe takes the caution band. */
  tone: Verdict;
  imperative: string;
  domain: string;
  impersonates: string | null;
  signature: SignalSignature | undefined;
  capturedAt: string;
}) {
  const band = BAND[tone];
  const date = new Date(capturedAt);
  const when = Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric",
      });

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        padding: "56px 72px",
        background: C.bg,
        color: C.ink,
        fontFamily: "Geist",
        gap: 36,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Brand />
        <div style={{ display: "flex", fontSize: 22, color: C.soft }}>
          {when ? `Shared result · ${when}` : "Shared result"}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 16,
          padding: "36px 44px",
          background: band.surface,
          borderRadius: 26,
          position: "relative",
        }}
      >
        {waterline ? (
          // Satori needs the color baked into the SVG. The rightmost 270px
          // leave room for the full instruction, including Unknown.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`data:image/svg+xml;base64,${Buffer.from(
              waterline.replaceAll("currentColor", band.ink),
            ).toString("base64")}`}
            width={270}
            height={84}
            alt=""
            style={{
              position: "absolute",
              right: 32,
              bottom: 26,
              opacity: 0.4,
            }}
          />
        ) : null}
        <div
          style={{
            display: "flex",
            fontFamily: SERIF,
            color: band.ink,
            fontSize: 100,
            fontWeight: 600,
            lineHeight: 0.95,
            letterSpacing: "-0.03em",
          }}
        >
          {shareHeadline({ verdict, impersonates }, { short: true })}
        </div>
        <div style={{ display: "flex", fontSize: 31, fontWeight: 500 }}>
          {imperative}
        </div>
      </div>

      {impersonates ? (
        <OwnershipLine domain={domain} impersonates={impersonates} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <RegisteredDomain domain={domain} />
          <div style={{ display: "flex", fontSize: 24, color: C.muted }}>
            The site this link belongs to.
          </div>
        </div>
      )}

      {signature ? (
        <div style={{ display: "flex", marginTop: "auto" }}>
          <Strip signature={signature} />
        </div>
      ) : null}
    </div>
  );
}
