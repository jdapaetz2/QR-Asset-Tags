/**
 * Engineering Phase E5A — the raster QR decoder (the PNG tag file, read from its pixels, independently of its SVG).
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { buildQrSvg } from "../../lib/qr/svg.ts";
import { decodeSvg } from "./qr-decode.mjs";
import { decodeRaster, sampleModules } from "./qr-raster-decode.mjs";

const URL_ = "https://mulemark.io/t/ab12cd34ef";

/** The tag SVG rendered at `px` pixels per module (as the tag files are), as raw pixels with `channels` channels. */
async function render(svg, px, channels = 3) {
  const modules = Number(/viewBox="0 0 (\d+) \d+"/.exec(svg)[1]);
  const sized = svg.replace(/<svg\b([^>]*)>/, (_t, attrs) => `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, "")} width="${modules * px}" height="${modules * px}">`);
  let image = sharp(Buffer.from(sized)).flatten({ background: "#ffffff" });
  if (channels === 1) image = image.greyscale();
  if (channels === 4) image = image.ensureAlpha();
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, channels: info.channels, data };
}

describe("decodeRaster", () => {
  it("reads the exact URL and the same modules as the vector decoder, in RGB, grey and RGBA", async () => {
    const svg = await buildQrSvg(URL_);
    const [vector] = decodeSvg(svg);
    for (const channels of [3, 1, 4]) {
      const image = await render(svg, 12, channels);
      expect(image.channels).toBe(channels);
      const decoded = decodeRaster(image);
      expect(decoded.result, `${channels} channels`).toMatchObject({ ok: true, text: URL_ });
      expect(decoded.matrixSha256).toBe(vector.matrixSha256);
      expect(decoded.pitch).toBe(12);
    }
  });

  it("finds the grid at any whole pitch", async () => {
    const svg = await buildQrSvg(URL_);
    for (const px of [4, 7, 20]) expect(decodeRaster(await render(svg, px)).pitch).toBe(px);
  });

  it("refuses pictures that are not a clean symbol on a quiet zone, instead of guessing", async () => {
    const blank = { width: 50, height: 50, channels: 1, data: Buffer.alloc(2500, 255) };
    expect(() => sampleModules(blank)).toThrow(/no dark pixels/);
    expect(() => sampleModules({ width: 10, height: 10, channels: 1, data: Buffer.alloc(100, 255) })).toThrow(/too small/);
    expect(() => sampleModules({ width: 50, height: 50, channels: 3, data: Buffer.alloc(10) })).toThrow(/does not match its size/);

    const edge = Buffer.alloc(2500, 255);
    edge[0] = 0;
    expect(() => sampleModules({ width: 50, height: 50, channels: 1, data: edge })).toThrow(/quiet zone/);

    const oblong = Buffer.alloc(2500, 255);
    for (let y = 10; y < 20; y++) for (let x = 10; x < 40; x++) oblong[y * 50 + x] = 0;
    expect(() => sampleModules({ width: 50, height: 50, channels: 1, data: oblong })).toThrow(/not square/);

    const square = Buffer.alloc(2500, 255);
    for (let y = 10; y < 40; y++) for (let x = 10; x < 40; x++) square[y * 50 + x] = 0;
    expect(() => sampleModules({ width: 50, height: 50, channels: 1, data: square })).toThrow(/not a QR symbol size|finder pattern/);
  });

  it("transparent pixels count as light", async () => {
    const svg = await buildQrSvg(URL_);
    const image = await render(svg, 8, 4);
    const clear = Buffer.from(image.data);
    for (let i = 3; i < clear.length; i += 4) clear[i] = 0; // everything transparent: no symbol left
    expect(() => sampleModules({ ...image, data: clear })).toThrow(/no dark pixels/);
  });
});
