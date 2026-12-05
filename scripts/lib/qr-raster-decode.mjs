/**
 * Engineering Phase E5A — decode a QR symbol from RASTER pixels: the PNG tag file, read independently of the SVG it
 * was made from. Pure: no I/O, no dependency beyond the vector decoder's matrix reader.
 *
 * The tag files are rendered on an exact module grid (a whole number of pixels per module, no rotation, a quiet zone),
 * so no image processing is needed: the dark bounding box is the symbol (the three finder patterns reach three of its
 * corners), the top-left finder's top edge is 7 modules wide and gives the pitch, and each module is sampled at its
 * centre. The matrix then goes through decodeMatrix, which verifies every Reed-Solomon block. A photo of a printed tag
 * is out of scope: that is the phone scan in the manufacture queue (docs/phase-e/LAUNCH_APPROVAL.md).
 */
import { decodeMatrix, matrixSha256, QrDecodeError } from "./qr-decode.mjs";

/**
 * @param {{ width: number, height: number, channels: number, data: Uint8Array | Buffer }} image raw pixels
 *   (sharp's `.raw()`; 1–4 channels, 8 bits each)
 * @returns {{ modules: boolean[][], pitch: number, origin: [number, number] }}
 */
export function sampleModules(image) {
  const { width, height, channels, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 21 || height < 21) throw new QrDecodeError("the image is too small for a QR symbol");
  if (![1, 2, 3, 4].includes(channels) || data.length < width * height * channels) throw new QrDecodeError("the pixel buffer does not match its size");
  const dark = (x, y) => {
    const i = (y * width + x) * channels;
    const lum = channels >= 3 ? 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] : data[i];
    const alpha = channels === 4 ? data[i + 3] : channels === 2 ? data[i + 1] : 255;
    return alpha >= 128 && lum < 128;
  };

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!dark(x, y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) throw new QrDecodeError("the image has no dark pixels");
  if (minX === 0 || minY === 0 || maxX === width - 1 || maxY === height - 1) throw new QrDecodeError("the symbol touches the image edge: no quiet zone");
  const sizeX = maxX - minX + 1;
  const sizeY = maxY - minY + 1;
  if (sizeX !== sizeY) throw new QrDecodeError("the symbol is not square");

  let run = 0;
  while (minX + run <= maxX && dark(minX + run, minY)) run++;
  const finderPitch = run / 7;
  const n = Math.round(sizeX / finderPitch);
  if (n < 21 || n > 177 || (n - 17) % 4 !== 0) throw new QrDecodeError(`${n} modules is not a QR symbol size`);
  const pitch = sizeX / n;
  if (Math.abs(pitch - finderPitch) > pitch * 0.1) throw new QrDecodeError("the finder pattern does not match the module grid");

  const modules = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(dark(Math.floor(minX + (c + 0.5) * pitch), Math.floor(minY + (r + 0.5) * pitch)));
    modules.push(row);
  }
  return { modules, pitch, origin: [minX, minY] };
}

/** Decode raw pixels: { result (decodeMatrix's), modules, matrixSha256 }. Throws QrDecodeError when no grid is found. */
export function decodeRaster(image) {
  const { modules, pitch } = sampleModules(image);
  return { result: decodeMatrix(modules), modules, matrixSha256: matrixSha256(modules), pitch };
}
