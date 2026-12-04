import { createHash } from "node:crypto";
import { createRequire } from "node:module";

import sharp, { type Metadata, type SharpOptions } from "sharp";

import { validateCoverFile } from "@/lib/assets/cover";
import {
  classifyImageBytes,
  isStoredImage,
  readImageDimensions,
  type ImageDimensions,
  type ImageKind,
} from "@/lib/media/classify";
import {
  COVER_PHOTO,
  PHOTO_REFUSAL_MESSAGES,
  decidePhoto,
  type EncodeTarget,
  type RefusalReason,
} from "@/lib/media/photo-policy";

/**
 * Customer equipment photos → asset cover images, for the operator batch tool (Phase E4B). Runs in Node on the
 * operator's machine — never in the browser or a Vercel function — and follows the dashboard's browser pipeline
 * (lib/media/consumer-photo/prepare-photos.ts, public/workers/photo-worker.js): the same refusals and messages
 * (`decidePhoto` with `COVER_PHOTO`) and the same output profile — the policy's JPEG targets in order, each fitted by
 * the same arithmetic and flattened onto white, the first one within 5 MB winning.
 *
 * Where it differs, it is stricter:
 * - Every photo is re-encoded, even one the browser would keep as-is, so a cover never carries the customer's EXIF,
 *   GPS, XMP, IPTC or ICC data. Sharp writes none of it (pixels are converted to sRGB), and each output is checked.
 * - The frame size is read from the header before any pixel is decoded (the decompression-bomb guard): JPEG, PNG, WebP
 *   and GIF by `readImageDimensions`, TIFF and AVIF by Sharp's header read, HEIC/HEIF by libheif's primary image
 *   handle. The limits match what the browser shrinks rather than refuses: up to 100 MP and 32,768 px a side, and
 *   HEIC/HEIF up to 52 MP (the photo worker's LIBHEIF_MAX_PIXELS), so a 48 MP phone photo becomes a cover here too.
 *   Sharp also decodes with `limitInputPixels` at the same limit. The stored cover is always within the stored-image
 *   limits (`isStoredImage`).
 * - TIFF-based camera RAW is refused by its bytes, not only by its extension.
 *
 * Decoders: Sharp for JPEG, PNG, WebP, GIF (first frame), TIFF (first page) and AVIF, applying EXIF orientation;
 * libheif-js (WebAssembly, loaded on the first HEIC/HEIF and kept) for HEIC/HEIF. libheif has already applied the
 * image's irot/imir transforms, so those pixels are never rotated again; it ignores ICC profiles, as in the browser.
 */

export type CoverConversion =
  | {
      ok: true;
      /** The cover: a baseline sRGB JPEG with no metadata, at most 5 MB. */
      bytes: Uint8Array;
      mime: "image/jpeg";
      width: number;
      height: number;
      /** The input's format by its bytes: "jpeg", "png", "webp", "gif", "tiff", "heic", "heif" or "avif". */
      source: string;
      /** Lowercase hex SHA-256 of `bytes`. */
      sha256: string;
    }
  | {
      ok: false;
      /** A photo-policy `RefusalReason`. */
      reason: string;
      /** The policy's guidance for it (`PHOTO_REFUSAL_MESSAGES`). */
      message: string;
    };

type Refusal = Extract<CoverConversion, { ok: false }>;

const refuse = (reason: RefusalReason): Refusal => ({ ok: false, reason, message: PHOTO_REFUSAL_MESSAGES[reason] });

/** The browser converter's per-photo limit (CONVERT_TIMEOUT_MS in lib/media/consumer-photo/photo-converter.ts). */
const CONVERT_TIMEOUT_SECONDS = 45;

/** The largest photo decoded (see the header note): Sharp's formats, and HEIC/HEIF as the browser's photo worker. */
const SOURCE_MAX_EDGE = 32_768;
const SOURCE_MAX_PIXELS = 100_000_000;
const HEIF_MAX_PIXELS = 52_000_000;

const withinSourceLimits = (size: ImageDimensions, maxPixels = SOURCE_MAX_PIXELS): boolean =>
  size.width <= SOURCE_MAX_EDGE && size.height <= SOURCE_MAX_EDGE && size.width * size.height <= maxPixels;

/** Untrusted input: stop at any decoder warning, never past the source limit, first frame or page only. */
const SHARP_INPUT: SharpOptions = { failOn: "warning", limitInputPixels: SOURCE_MAX_PIXELS, animated: false };

/** The format Sharp's header read must report for each kind it decodes (AVIF is HEIF compressed with AV1). */
const SHARP_FORMAT: Partial<Record<ImageKind, string>> = {
  jpeg: "jpeg",
  png: "png",
  webp: "webp",
  gif: "gif",
  tiff: "tiff",
  avif: "heif",
};

/** The kinds `readImageDimensions` sizes from their leading bytes. */
const HEADER_SIZED: ReadonlySet<ImageKind> = new Set<ImageKind>(["jpeg", "png", "webp", "gif"]);

/** Pixels ready for the encoder, and their size as displayed (after orientation). */
type Source = { input: Buffer; options: SharpOptions; autoOrient: boolean; width: number; height: number };

export async function convertCoverPhoto(input: Uint8Array, opts: { fileName?: string } = {}): Promise<CoverConversion> {
  const image = classifyImageBytes(input);
  const header = readImageDimensions(input);
  const decision = decidePhoto(
    { image, dimensions: header, size: input.byteLength, name: opts.fileName ?? "" },
    COVER_PHOTO
  );
  if (decision.action === "refuse") return refuse(decision.reason);
  // A photo the browser would keep as-is is converted too: the stored cover must not carry the original's metadata.
  const { kind } = image;
  if (kind === null) return refuse("unsupported"); // decidePhoto has already refused it; this narrows the type
  if (kind === "tiff" && isTiffRaw(input)) return refuse("raw");
  if (HEADER_SIZED.has(kind)) {
    if (!header) return refuse("unsupported");
    if (!withinSourceLimits(header)) return refuse("too-large");
  }
  const source = kind === "heic" || kind === "heif" ? heifSource(input) : await sharpSource(input, kind);
  return "ok" in source ? source : encodeCover(source, kind);
}

/**
 * The output size for a `width` × `height` photo within a target's pixel and edge limits: the same arithmetic as the
 * browser's `fitWithin` (lib/media/consumer-photo/photo-converter.ts, a browser-only module) and the photo worker.
 */
export function fitWithinTarget(
  width: number,
  height: number,
  target: Pick<EncodeTarget, "maxPixels" | "maxEdge">
): ImageDimensions {
  const scale = Math.min(1, Math.sqrt(target.maxPixels / (width * height)), target.maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

/** Sharp's header read (no pixels decoded): the container must be what the bytes said, and the frame within limits. */
async function sharpSource(input: Uint8Array, kind: ImageKind): Promise<Source | Refusal> {
  const buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let meta: Metadata;
  try {
    meta = await sharp(buffer, SHARP_INPUT).metadata();
  } catch (error) {
    return refuse(sharpRefusal(error));
  }
  if (meta.format !== SHARP_FORMAT[kind]) return refuse("unsupported");
  if (kind === "avif" && meta.compression !== "av1") return refuse("unsupported");
  const frame = { width: meta.width, height: meta.height };
  if (!(frame.width > 0 && frame.height > 0)) return refuse("unsupported");
  if (!withinSourceLimits(frame)) return refuse("too-large");
  const { width, height } = meta.autoOrient;
  return { input: buffer, options: SHARP_INPUT, autoOrient: true, width, height };
}

/** Tries the cover targets in order, as the browser does: the first JPEG within 5 MB that proves itself wins. */
async function encodeCover(source: Source, kind: ImageKind): Promise<CoverConversion> {
  for (const target of COVER_PHOTO.targets) {
    if (target.type !== "image/jpeg") continue; // covers convert to JPEG only (COVER_PHOTO has no PNG target)
    const size = fitWithinTarget(source.width, source.height, target);
    let jpeg: Buffer;
    try {
      jpeg = await encodeJpeg(source, size, target.quality);
    } catch (error) {
      return refuse(sharpRefusal(error));
    }
    // Over 5 MB: the next, smaller target. The output is trusted no more than the input: it must be a stored-image
    // JPEG of the size asked for, which is also what the cover upload verifier checks (COVER_OBJECT_RULES).
    if (jpeg.byteLength === 0 || validateCoverFile({ type: target.type, size: jpeg.byteLength }) !== null) continue;
    const frame = readImageDimensions(jpeg);
    if (!frame || frame.width !== size.width || frame.height !== size.height) continue;
    if (!isStoredImage(jpeg, target.type)) continue;
    await assertNoMetadata(jpeg);
    return {
      ok: true,
      bytes: jpeg,
      mime: "image/jpeg",
      width: frame.width,
      height: frame.height,
      source: kind,
      sha256: createHash("sha256").update(jpeg).digest("hex"),
    };
  }
  return refuse("too-large");
}

/** One attempt: orient, fit, flatten onto white (JPEG has no transparency), sRGB, JPEG at the target's quality. */
function encodeJpeg(source: Source, size: ImageDimensions, quality: number): Promise<Buffer> {
  let pipeline = sharp(source.input, source.options).timeout({ seconds: CONVERT_TIMEOUT_SECONDS });
  if (source.autoOrient) pipeline = pipeline.rotate();
  if (size.width !== source.width || size.height !== source.height) {
    // Exactly the size the browser draws, resampled from the fully decoded image as a canvas is.
    pipeline = pipeline.resize({ width: size.width, height: size.height, fit: "fill", fastShrinkOnLoad: false });
  }
  return pipeline
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .jpeg({ quality: Math.round(quality * 100) })
    .toBuffer();
}

/** Sharp strips metadata unless told to keep it; a cover that still carries any is a fault, never a photo to store. */
async function assertNoMetadata(jpeg: Buffer): Promise<void> {
  const meta = await sharp(jpeg).metadata();
  if (meta.exif || meta.xmp || meta.iptc || meta.icc || meta.hasProfile || meta.orientation !== undefined) {
    throw new Error("Cover conversion left metadata in the JPEG; nothing was stored.");
  }
}

/** Sharp's errors as refusals: its pixel limit, libvips's "timeout: N% complete", otherwise bytes it cannot decode. */
function sharpRefusal(error: unknown): RefusalReason {
  const message = error instanceof Error ? error.message : "";
  if (/pixel limit/i.test(message)) return "too-large";
  if (/\btimeout\b/i.test(message)) return "timeout";
  return "unsupported";
}

// ---------------------------------------------------------------------------
// HEIC / HEIF (libheif-js)
// ---------------------------------------------------------------------------

/**
 * The slice of libheif-js's embind API used here (declared in node_modules/libheif-js/libheif-wasm/libheif.d.ts). It
 * is what `HeifDecoder`/`HeifImage.display()` wrap, called directly so that failures come back as values (no console
 * output, no rejection escaping a timer callback) and the context is freed after every photo.
 */
type HeifEnum = { value: number };
type HeifError = { code: HeifEnum; message?: string };
type HeifObject = object;
type HeifChannel = {
  id: HeifEnum;
  width: number;
  height: number;
  stride: number;
  data: Uint8Array;
  bits_per_pixel?: number;
};
type HeifDecoded = { image: HeifObject; width: number; height: number; channels: HeifChannel[] };
type Libheif = {
  heif_context_alloc(): HeifObject | null;
  heif_context_free(context: HeifObject): void;
  heif_context_read_from_memory(context: HeifObject, bytes: Uint8Array): HeifError;
  heif_js_context_get_primary_image_handle(context: HeifObject): HeifObject | HeifError | null;
  heif_image_handle_get_width(handle: HeifObject): number;
  heif_image_handle_get_height(handle: HeifObject): number;
  heif_image_handle_release(handle: HeifObject): void;
  heif_js_decode_image2(handle: HeifObject, colorspace: HeifEnum, chroma: HeifEnum): HeifDecoded | HeifError | null;
  heif_image_release(image: HeifObject): void;
  heif_colorspace: { heif_colorspace_RGB: HeifEnum };
  heif_chroma: { heif_chroma_interleaved_RGBA: HeifEnum };
  heif_channel: { heif_channel_interleaved: HeifEnum };
};

let libheif: Libheif | undefined;

/** libheif-js's WebAssembly build with the binary inlined (no file lookups), loaded on the first HEIC/HEIF and kept. */
function loadLibheif(): Libheif {
  libheif ??= createRequire(import.meta.url)("libheif-js/wasm-bundle") as Libheif;
  return libheif;
}

/** libheif reports success as an error value with code 0 (`heif_error_Ok`). */
const isHeifError = (value: unknown): value is HeifError =>
  typeof value === "object" && value !== null && "code" in value && (value as HeifError).code?.value !== 0;

function heifSource(input: Uint8Array): Source | Refusal {
  const lib = loadLibheif();
  const context = lib.heif_context_alloc();
  if (!context) return refuse("unsupported");
  let handle: HeifObject | null = null;
  try {
    if (isHeifError(lib.heif_context_read_from_memory(context, input))) return refuse("unsupported");
    const primary = lib.heif_js_context_get_primary_image_handle(context);
    if (!primary || isHeifError(primary)) return refuse("unsupported");
    handle = primary;
    // The decompression-bomb guard: the size the container declares, read before any pixel is decoded.
    const frame = { width: lib.heif_image_handle_get_width(handle), height: lib.heif_image_handle_get_height(handle) };
    if (!(frame.width > 0 && frame.height > 0)) return refuse("unsupported");
    if (!withinSourceLimits(frame, HEIF_MAX_PIXELS)) return refuse("too-large");
    const decoded = lib.heif_js_decode_image2(
      handle,
      lib.heif_colorspace.heif_colorspace_RGB,
      lib.heif_chroma.heif_chroma_interleaved_RGBA
    );
    if (!decoded || isHeifError(decoded)) return refuse("unsupported");
    try {
      return rgbaSource(decoded, lib.heif_channel.heif_channel_interleaved) ?? refuse("unsupported");
    } finally {
      lib.heif_image_release(decoded.image);
    }
  } catch {
    // A WebAssembly trap on a malformed file: refused like any other photo that cannot be decoded.
    return refuse("unsupported");
  } finally {
    if (handle) lib.heif_image_handle_release(handle);
    lib.heif_context_free(context);
  }
}

/** libheif's interleaved 8-bit RGBA, copied out of WebAssembly memory row by row (rows may be padded). */
function rgbaSource(decoded: HeifDecoded, interleaved: HeifEnum): Source | null {
  const channel = decoded.channels.find((each) => each.id === interleaved);
  if (!channel) return null;
  const { width, height, stride, data } = channel;
  const row = width * 4;
  if (!(width > 0 && height > 0) || !withinSourceLimits({ width, height }, HEIF_MAX_PIXELS)) return null;
  if ((channel.bits_per_pixel ?? 8) !== 8 || stride < row || data.length < stride * (height - 1) + row) return null;
  const pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) pixels.set(data.subarray(y * stride, y * stride + row), y * row);
  return {
    input: pixels,
    options: { raw: { width, height, channels: 4 }, limitInputPixels: HEIF_MAX_PIXELS },
    autoOrient: false,
    width,
    height,
  };
}

// ---------------------------------------------------------------------------
// TIFF-based camera RAW
// ---------------------------------------------------------------------------

const TIFF_PHOTOMETRIC = 0x0106;
const TIFF_SUBIFDS = 0x014a;
const TIFF_DNG_VERSION = 0xc612;
/** PhotometricInterpretation values only sensor data uses: colour filter array and linear raw. */
const RAW_PHOTOMETRIC: ReadonlySet<number> = new Set([32803, 34892]);

/**
 * Whether TIFF bytes are a camera RAW file (DNG, CR2, NEF, ARW, PEF, …), which Sharp would otherwise "convert" by
 * reading its small embedded preview: Canon's CR2 signature, or a first directory with DNG's version tag, SubIFDs
 * (where RAW formats keep the sensor image) or sensor-data photometry.
 */
function isTiffRaw(b: Uint8Array): boolean {
  if (b.length < 16) return false;
  const little = b[0] === 0x49;
  const u16 = (o: number) => (little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (little ? u16(o) + u16(o + 2) * 0x10000 : u16(o) * 0x10000 + u16(o + 2));
  if (b[8] === 0x43 && b[9] === 0x52 && b[10] === 2) return true; // "CR", version 2
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > b.length) return false;
  const entries = u16(ifd);
  for (let index = 0; index < entries; index++) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > b.length) return false;
    const tag = u16(entry);
    if (tag === TIFF_DNG_VERSION || tag === TIFF_SUBIFDS) return true;
    // A SHORT value sits left-justified in the entry's value field.
    if (tag === TIFF_PHOTOMETRIC && RAW_PHOTOMETRIC.has(u16(entry + 8))) return true;
  }
  return false;
}
