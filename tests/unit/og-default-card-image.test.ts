import sharp from "sharp";
import { describe, expect, it } from "vitest";

const { default: OpenGraphImage } = await import("@/app/opengraph-image");

/** Drawn with the real renderer: a renderer can lose part of the harbor and
 * still return a valid image. */
describe("the default card's harbor", () => {
  it("draws the sun, the boat and the lighthouse", async () => {
    const response = await OpenGraphImage();
    const { data, info } = await sharp(await response.arrayBuffer())
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1200, 630]);

    const colorAt = (x: number, y: number) => {
      const start = (y * info.width + x) * info.channels;
      return `#${data.subarray(start, start + 3).toString("hex")}`;
    };
    // --sun, --sail and --tile in public/harbor.svg.
    expect({
      sun: colorAt(684, 505),
      sail: colorAt(415, 528),
      roof: colorAt(1140, 460),
    }).toEqual({ sun: "#ffcc68", sail: "#fffcf2", roof: "#db7040" });
  });
});
