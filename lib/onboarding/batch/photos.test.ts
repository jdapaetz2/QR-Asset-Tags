import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import sharp, { type Sharp } from "sharp";
import { describe, expect, it, vi } from "vitest";

import { fitWithin } from "@/lib/media/consumer-photo/photo-converter";
import { COVER_PHOTO, PHOTO_REFUSAL_MESSAGES, type RefusalReason } from "@/lib/media/photo-policy";
import { convertCoverPhoto, fitWithinTarget, type CoverConversion } from "./photos";

// Customer photos → cover JPEGs on the operator's machine (lib/onboarding/batch/photos.ts). Fixtures are made here,
// with Sharp or byte by byte; the real-HEIC check reads a public sample through MEDIA_FIXTURES_DIR, like the e2e spec.

// Every Sharp call is counted, so a test can show that a photo was refused before any decoder saw it.
const sharpCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("sharp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sharp")>();
  const counted = new Proxy(actual.default, {
    apply(target, thisArg, args) {
      sharpCalls.count += 1;
      return Reflect.apply(target, thisArg, args);
    },
  });
  return { ...actual, default: counted };
});

const [FIRST, SECOND] = COVER_PHOTO.targets;
const RED = { r: 220, g: 30, b: 30 };
const BLUE = { r: 30, g: 60, b: 220 };

type Converted = Extract<CoverConversion, { ok: true }>;

async function convert(bytes: Uint8Array, fileName?: string) {
  sharpCalls.count = 0;
  const result = await convertCoverPhoto(bytes, { fileName });
  return { result, sharpCalls: sharpCalls.count };
}

const refused = (reason: RefusalReason) => ({ ok: false, reason, message: PHOTO_REFUSAL_MESSAGES[reason] });

const canvas = (width: number, height: number, background: { r: number; g: number; b: number; alpha?: number }) =>
  sharp({ create: { width, height, channels: background.alpha === undefined ? 3 : 4, background } });

/** APPn (EXIF, XMP, ICC, MPF, Photoshop…) and COM segments ahead of the image data. JFIF (APP0) is not metadata. */
function metadataSegments(jpeg: Uint8Array): string[] {
  const found: string[] = [];
  for (let offset = 2; offset + 4 <= jpeg.length && jpeg[offset] === 0xff && jpeg[offset + 1] !== 0xda; ) {
    const marker = jpeg[offset + 1];
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) found.push(`ff${marker.toString(16)}`);
    offset += 2 + ((jpeg[offset + 2] << 8) | jpeg[offset + 3]);
  }
  return found;
}

/** The result is a cover the upload flow would store: an sRGB JPEG of at most 5 MB, with no metadata at all. */
async function expectCleanCover(result: CoverConversion): Promise<Converted> {
  if (!result.ok) throw new Error(`refused (${result.reason}): ${result.message}`);
  const bytes = Buffer.from(result.bytes);
  expect(result.mime).toBe("image/jpeg");
  expect(bytes.length).toBeGreaterThan(0);
  expect(bytes.length).toBeLessThanOrEqual(COVER_PHOTO.maxBytes);
  expect(result.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  const meta = await sharp(bytes).metadata();
  expect(meta).toMatchObject({
    format: "jpeg",
    width: result.width,
    height: result.height,
    channels: 3,
    space: "srgb",
    hasProfile: false,
  });
  expect({ exif: meta.exif, icc: meta.icc, xmp: meta.xmp, iptc: meta.iptc, orientation: meta.orientation }).toEqual({});
  expect(metadataSegments(bytes)).toEqual([]);
  return result;
}

async function rgbAt(jpeg: Uint8Array, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(Buffer.from(jpeg)).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [data[at], data[at + 1], data[at + 2]];
}

/** Black-or-white noise in every channel: about as hard on a JPEG encoder as a photo can be. */
function noise(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  let state = 0x2545f491;
  for (let index = 0; index < pixels.length; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    pixels[index] = state & 1 ? 255 : 0;
  }
  return pixels;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(typed.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  typed.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(typed), typed.length + 4);
  return chunk;
}

/** A well-formed PNG claiming `width` × `height` 8-bit RGB pixels, with a token of image data. */
function pngClaiming(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(Buffer.alloc(4096))),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

/** A JPEG whose baseline frame header (SOF0) claims `width` × `height` with three components. */
function jpegClaiming(width: number, height: number): Buffer {
  const sof = [0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff];
  return Buffer.from([0xff, 0xd8, ...sof, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

// ISO-BMFF, for HEIC containers built here.
const u16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));
const box = (type: string, payload: number[]) => [...u32(8 + payload.length), ...ascii(type), ...payload];
const fullBox = (type: string, version: number, payload: number[]) => box(type, [version, 0, 0, 0, ...payload]);

/** One length-prefixed NAL unit of nonsense: the HEVC decoder makes no picture of it. */
const NONSENSE_HEVC = [0, 0, 0, 8, 0x26, 0x01, 0xaf, 0x09, 0x40, 0xf3, 0xb8, 0x88];

/**
 * A minimal HEIC: one HEVC image item declared (`ispe`) as `width` × `height`, with an empty decoder configuration and
 * nonsense image data. libheif reads the container, and so the declared size, without decoding anything.
 */
function heicClaiming(width: number, height: number): Uint8Array {
  const ftyp = box("ftyp", [...ascii("heic"), ...u32(0), ...ascii("mif1heic")]);
  // HEVCDecoderConfigurationRecord: Main profile, level 3, 4:2:0, 8-bit, 4-byte NAL lengths, no parameter sets.
  const hvcC = box("hvcC", [1, 1, ...u32(0x60000000), 0x90, 0, 0, 0, 0, 0, 90, 0xf0, 0, 0xfc, 0xfd, 0xf8, 0xf8, 0, 0, 15, 0]);
  // One item, one extent: 4-byte offsets and lengths, no base offset.
  const extent = (dataOffset: number) => [...u32(dataOffset), ...u32(NONSENSE_HEVC.length)];
  const meta = (dataOffset: number) =>
    fullBox("meta", 0, [
      ...fullBox("hdlr", 0, [...u32(0), ...ascii("pict"), ...u32(0), ...u32(0), ...u32(0), 0]),
      ...fullBox("pitm", 0, u16(1)),
      ...fullBox("iloc", 0, [0x44, 0, ...u16(1), ...u16(1), ...u16(0), ...u16(1), ...extent(dataOffset)]),
      ...fullBox("iinf", 0, [...u16(1), ...fullBox("infe", 2, [...u16(1), ...u16(0), ...ascii("hvc1"), 0])]),
      ...box("iprp", [
        ...box("ipco", [...hvcC, ...fullBox("ispe", 0, [...u32(width), ...u32(height)])]),
        ...fullBox("ipma", 0, [...u32(1), ...u16(1), 2, 0x81, 0x02]),
      ]),
    ]);
  const dataOffset = ftyp.length + meta(0).length + 8;
  return new Uint8Array([...ftyp, ...meta(dataOffset), ...box("mdat", NONSENSE_HEVC)]);
}

/** A little-endian TIFF whose first directory holds these entries (values left-justified in the 4-byte field). */
function tiffWith(entries: Array<[tag: number, type: number, count: number, value: number[]]>): Buffer {
  const bytes = Buffer.alloc(8 + 2 + entries.length * 12 + 4);
  bytes.write("II*\0", 0, "latin1");
  bytes.writeUInt32LE(8, 4);
  bytes.writeUInt16LE(entries.length, 8);
  entries.forEach(([tag, type, count, value], index) => {
    const at = 10 + index * 12;
    bytes.writeUInt16LE(tag, at);
    bytes.writeUInt16LE(type, at + 2);
    bytes.writeUInt32LE(count, at + 4);
    bytes.set(value, at + 8);
  });
  return bytes;
}

const short = (value: number) => [value & 0xff, value >> 8, 0, 0];
const SIZE_64x48: Array<[number, number, number, number[]]> = [
  [0x0100, 3, 1, short(64)],
  [0x0101, 3, 1, short(48)],
];

describe("convertCoverPhoto", () => {
  it("turns a JPEG upright by its EXIF orientation and drops its EXIF, GPS and ICC data", async () => {
    // Stored 400 × 300 with red on the left; orientation 6 means "turn 90° clockwise to view", so red ends up on top.
    const stored = await canvas(400, 300, BLUE)
      .composite([{ input: { create: { width: 200, height: 300, channels: 3, background: RED } }, left: 0, top: 0 }])
      .withExif({
        IFD0: { Make: "TestCam" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSMapDatum: "WGS-84" },
      })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 90 })
      .toBuffer();
    const before = await sharp(stored).metadata();
    expect(before).toMatchObject({ width: 400, height: 300, orientation: 6, hasProfile: true });
    expect(before.exif?.includes("WGS-84")).toBe(true);

    const converted = await convert(stored, "IMG_0001.JPG");
    // The Sharp counter sees the module's own calls, so "sharpCalls: 0" below really means no decoder ran.
    expect(converted.sharpCalls).toBeGreaterThan(0);
    const cover = await expectCleanCover(converted.result);
    expect(cover).toMatchObject({ source: "jpeg", width: 300, height: 400 });
    expect(Buffer.from(cover.bytes).includes("WGS-84")).toBe(false);
    expect(Buffer.from(cover.bytes).includes("TestCam")).toBe(false);
    const [top, bottom] = [await rgbAt(cover.bytes, 150, 50), await rgbAt(cover.bytes, 150, 350)];
    expect([top[0] > 180, top[2] < 80]).toEqual([true, true]);
    expect([bottom[2] > 180, bottom[0] < 80]).toEqual([true, true]);
  });

  it("fits a large PNG within the first target (8 MP at quality 0.88) and 5 MB", async () => {
    const png = await canvas(6000, 4000, BLUE).png().toBuffer();
    const cover = await expectCleanCover((await convert(png, "export.png")).result);
    expect({ width: cover.width, height: cover.height }).toEqual(fitWithin(6000, 4000, FIRST));
    expect(cover.width * cover.height).toBeLessThanOrEqual(FIRST.maxPixels);
    expect(cover.source).toBe("png");
  }, 30_000);

  it("falls back to the next, smaller target when the first JPEG is over 5 MB", async () => {
    // 8 MP of noise is about 7 MB at quality 0.88 (no resize needed); the 4 MP fallback at 0.8 is about 2.5 MB.
    const raw = { width: 3200, height: 2500, channels: 3 } as const;
    const png = await sharp(noise(raw.width, raw.height), { raw }).png({ compressionLevel: 1 }).toBuffer();
    const cover = await expectCleanCover((await convert(png, "noise.png")).result);
    expect(fitWithin(raw.width, raw.height, FIRST)).toEqual({ width: 3200, height: 2500 });
    expect({ width: cover.width, height: cover.height }).toEqual(fitWithin(raw.width, raw.height, SECOND));
  }, 30_000);

  it.each<[string, string, (image: Sharp) => Sharp]>([
    ["a WebP", "webp", (image) => image.webp()],
    ["a GIF", "gif", (image) => image.gif()],
    ["a TIFF", "tiff", (image) => image.tiff()],
    ["an AVIF", "avif", (image) => image.avif()],
  ])("converts %s to a metadata-free JPEG", async (_label, kind, encode) => {
    const input = await encode(canvas(320, 240, RED).withExif({ IFD0: { Make: "TestCam" } })).toBuffer();
    const cover = await expectCleanCover((await convert(input, `photo.${kind}`)).result);
    expect(cover).toMatchObject({ source: kind, width: 320, height: 240 });
    expect(Buffer.from(cover.bytes).includes("TestCam")).toBe(false);
  });

  it("flattens transparency onto white, as the browser does for a JPEG", async () => {
    const png = await canvas(64, 64, { r: 0, g: 0, b: 0, alpha: 0 })
      .composite([{ input: { create: { width: 32, height: 64, channels: 3, background: BLUE } }, left: 32, top: 0 }])
      .png()
      .toBuffer();
    const cover = await expectCleanCover((await convert(png)).result);
    expect(Math.min(...(await rgbAt(cover.bytes, 8, 32)))).toBeGreaterThan(245);
    expect((await rgbAt(cover.bytes, 56, 32))[2]).toBeGreaterThan(180);
  });

  it("sizes every output exactly as the browser's fitWithin does", () => {
    const sizes = [
      [1, 1],
      [640, 480],
      [3200, 2500],
      [4032, 3024],
      [5712, 4284],
      [6000, 4000],
      [4000, 6000],
      [7777, 9999],
      [16384, 2441],
      [16384, 16384],
      [1, 16384],
    ];
    for (const target of COVER_PHOTO.targets) {
      for (const [width, height] of sizes) {
        expect(fitWithinTarget(width, height, target)).toEqual(fitWithin(width, height, target));
      }
    }
  });

  it.each([
    ["a PNG claiming 100,000 × 100,000 px", pngClaiming(100_000, 100_000)],
    ["a PNG claiming 12,000 × 10,000 px (120 MP)", pngClaiming(12_000, 10_000)],
    ["a PNG claiming 40,000 × 1,000 px (wider than 32,768)", pngClaiming(40_000, 1_000)],
    ["a JPEG claiming 65,000 × 65,000 px", jpegClaiming(65_000, 65_000)],
  ])("refuses %s from its header, before any decoder runs", async (_label, bytes) => {
    expect(await convert(bytes, "photo")).toEqual({ result: refused("too-large"), sharpCalls: 0 });
  });

  it.each([
    ["20,000 × 20,000 px", 20_000, 20_000],
    ["8,000 × 7,000 px (56 MP, over the photo worker's 52 MP)", 8_000, 7_000],
  ])("refuses a HEIC whose container declares %s before decoding it", async (_label, width, height) => {
    // Decoding its data would fail ("unsupported"): "too-large" shows the declared size stopped it first.
    expect(await convert(heicClaiming(width, height), "IMG_0007.HEIC")).toEqual({
      result: refused("too-large"),
      sharpCalls: 0,
    });
  });

  it("decodes a 48 MP PNG header instead of refusing it (the browser shrinks such photos too)", async () => {
    // Only the header is real, so the decoder fails on the data: "unsupported" shows the size check let it through.
    expect((await convert(pngClaiming(8000, 6000), "photo")).result).toEqual(refused("unsupported"));
  });

  it("refuses a HEIC whose image data cannot be decoded", async () => {
    // The same container as above, so libheif parses it: the refusal comes from the decode itself.
    expect(await convert(heicClaiming(64, 48), "IMG_0008.HEIC")).toEqual({
      result: refused("unsupported"),
      sharpCalls: 0,
    });
  });

  it.each<[string, Uint8Array, string | undefined, RefusalReason]>([
    ["plain text", Buffer.from("Serial 4471, last serviced in May"), "notes.txt", "unsupported"],
    ["a PDF", Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n"), "manual.pdf", "document"],
    ["an SVG drawing", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "logo.svg", "vector"],
    ["a Photoshop file", Buffer.from("8BPS\u0000\u0001\u0000\u0000\u0000\u0000"), "layout.psd", "unsupported"],
    ["an empty file", new Uint8Array(0), "IMG_0003.JPG", "empty"],
    ["a TIFF named as a DNG", tiffWith(SIZE_64x48), "IMG_0004.DNG", "raw"],
    ["a CR3 by its name", new Uint8Array(box("ftyp", [...ascii("crx "), ...u32(1), ...ascii("crx isom")])), "a.CR3", "raw"],
    ["an unnamed DNG, by its version tag", tiffWith([...SIZE_64x48, [0xc612, 1, 4, [1, 4, 0, 0]]]), undefined, "raw"],
    ["a NEF-like TIFF, by its SubIFDs", tiffWith([...SIZE_64x48, [0x014a, 4, 1, [0, 1, 0, 0]]]), "IMG_0006.tif", "raw"],
    ["sensor data, by its CFA photometry", tiffWith([...SIZE_64x48, [0x0106, 3, 1, short(32803)]]), undefined, "raw"],
    ["a CR2, by its signature", Buffer.from([0x49, 0x49, 0x2a, 0, 16, 0, 0, 0, 0x43, 0x52, 2, 0, 0, 0, 0, 0]), "a.tif", "raw"],
  ])("refuses %s with the policy's message, without decoding", async (_label, bytes, fileName, reason) => {
    expect(await convert(bytes, fileName)).toEqual({ result: refused(reason), sharpCalls: 0 });
  });
});

const FIXTURES = process.env.MEDIA_FIXTURES_DIR ?? "";
const heicSample = (() => {
  if (!FIXTURES || !existsSync(FIXTURES)) return null;
  const names = readdirSync(FIXTURES).filter((name) => /\.heic$/i.test(name));
  const name = names.includes("example.heic") ? "example.heic" : names[0];
  return name ? join(FIXTURES, name) : null;
})();

describe("convertCoverPhoto with a real HEIC", () => {
  it.skipIf(!heicSample)(
    "decodes it with libheif into a metadata-free JPEG (skipped unless MEDIA_FIXTURES_DIR holds a .heic sample)",
    async () => {
      const path = heicSample as string;
      const cover = await expectCleanCover((await convert(readFileSync(path), basename(path))).result);
      expect(cover.source).toMatch(/^hei[cf]$/);
      expect(cover.width * cover.height).toBeLessThanOrEqual(FIRST.maxPixels);
    },
    30_000
  );
});
