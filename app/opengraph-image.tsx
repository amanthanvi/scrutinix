import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";

import { CARD_SIZE, DefaultCard, HARBOR_HEIGHT } from "@/lib/og/cards";
import { loadOgFonts } from "@/lib/og/fonts";

// Spelled out, not built from SCANNER_LEAD: the image's URL is a hash of
// this file's own source, so new words on the card must change this line
// or chat apps keep the old card (tests/unit/og-default-card.test.ts).
export const alt =
  "Scrutinix: Is this link what it says it is? See where a link leads and check for threats before you open it.";
export const size = CARD_SIZE;
export const contentType = "image/png";

/** The SVG renderer needs explicit bounds and can't resolve CSS variables.
 * Use the daylight palette from the same local artwork as the home page. */
async function daylightHarbor() {
  const source = await readFile(
    path.join(process.cwd(), "public/harbor.svg"),
    "utf8",
  );
  const daylight = source.split("@media")[0]!;
  const palette = new Map(
    [...daylight.matchAll(/(--[a-z-]+):\s*(#[a-f0-9]+);/g)].map(
      ([, name, value]) => [name, value],
    ),
  );
  const svg = source
    .replace(
      'width="100%" height="100%"',
      `width="${CARD_SIZE.width}" height="${HARBOR_HEIGHT}"`,
    )
    .replace(/var\((--[a-z-]+)\)/g, (_, name: string) => {
      const color = palette.get(name);
      if (!color) throw new Error(`Missing daylight color for ${name}`);
      return color;
    });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export default async function OpenGraphImage() {
  const [fonts, harbor] = await Promise.all([loadOgFonts(), daylightHarbor()]);
  return new ImageResponse(<DefaultCard harbor={harbor} />, {
    ...size,
    fonts,
    // The default renderer (resvg) drops the lighthouse, boat and sun. sharp
    // is only for artwork we ship: never pass it an SVG someone else wrote.
    renderer: "sharp",
  });
}
