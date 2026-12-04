/**
 * Engineering Phase E3 — a small ZIP reader and writer on node:zlib, for three jobs:
 *
 *  1. Safety checks on an untrusted customer workbook before any spreadsheet library parses it: size caps, entry caps,
 *     macros, external links and ZIP64 are detected from the central directory, without unpacking anything.
 *  2. The real unpacking of that workbook (safeWorkbookBuffer, E4B): every part is inflated here, under hard byte caps
 *     and its checksum, and the workbook is re-packed from those bytes, so the spreadsheet library never inflates
 *     anything this module hasn't measured. Unsafe part names, overlapping parts and zip bombs are refused.
 *  3. Reproducible Office files and packets: an .xlsx/.docx (or any ZIP) is rewritten with fixed timestamps, no extra
 *     fields and fixed document-property dates, so unchanged content gives byte-identical files.
 *
 * No ZIP64, no encryption, no multi-disk archives: everything the kit writes is far below those limits, and a customer
 * file that needs them is refused.
 */
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

export const LIMITS = {
  workbookBytes: 25 * 1024 * 1024,
  unpackedBytes: 200 * 1024 * 1024,
  entries: 5000,
  entryBytes: 100 * 1024 * 1024,
};

/** The compression-ratio rule: a part that unpacks to over 10 MB at more than 200 times its packed size is refused. */
export const RATIO = { factor: 200, minBytes: 10 * 1024 * 1024 };

/** A refused archive: `code` says why (zip-…), the message says it in plain words. */
export class ZipRefusal extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ZipRefusal";
    this.code = code;
  }
}

/** Why a part name could escape or disguise itself when unpacked, or null when it is safe. */
export function unsafeEntryName(name) {
  if (typeof name !== "string" || name === "") return "an empty name";
  if (/[\u0000-\u001f\u007f]/.test(name)) return "a control character";
  if (name.includes("�")) return "characters that aren't valid text";
  if (name.includes("\\")) return "a backslash";
  if (name.startsWith("/")) return "an absolute path";
  if (/^[A-Za-z]:/.test(name)) return "a drive letter";
  if (name.split("/").includes("..")) return "a .. segment";
  return null;
}

function findEnd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === SIG_END) return i;
  throw new Error("Not a ZIP file (no end-of-central-directory record).");
}

/** Central directory entries, without reading any file data. */
export function listZip(buf) {
  const end = findEnd(buf);
  const count = buf.readUInt16LE(end + 10);
  const cdSize = buf.readUInt32LE(end + 12);
  const cdOffset = buf.readUInt32LE(end + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error("ZIP64 archives are not supported.");
  if (cdOffset + cdSize > end) throw new Error("Corrupt ZIP: the central directory overlaps the end record.");
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== SIG_CENTRAL) throw new Error("Corrupt ZIP: bad central directory entry.");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLength = buf.readUInt16LE(p + 28);
    const extraLength = buf.readUInt16LE(p + 30);
    const commentLength = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw new Error("ZIP64 entries are not supported.");
    const name = buf.subarray(p + 46, p + 46 + nameLength).toString(flags & 0x800 ? "utf8" : "latin1");
    entries.push({ name, flags, method, compressedSize, size, offset, crc: buf.readUInt32LE(p + 16) });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Where an entry's packed bytes start and end, from its local header. */
function entrySpan(buf, entry) {
  if (entry.offset + 30 > buf.length || buf.readUInt32LE(entry.offset) !== SIG_LOCAL) throw new ZipRefusal("zip-corrupt", `Corrupt ZIP: bad local header for ${entry.name}.`);
  const start = entry.offset + 30 + buf.readUInt16LE(entry.offset + 26) + buf.readUInt16LE(entry.offset + 28);
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new ZipRefusal("zip-corrupt", `Corrupt ZIP: ${entry.name} runs past the end of the file.`);
  return { start, end };
}

/**
 * The bytes of one entry, inflated, with a hard output cap (zip-bomb guard): never more than maxBytes, and never more
 * than the size the entry declares plus one byte (enough to catch a part that lies about its size). The declared
 * size, the real output and the checksum must all agree. Failures are ZipRefusal errors with a code.
 */
export function readEntry(buf, entry, maxBytes = LIMITS.entryBytes) {
  const { start, end } = entrySpan(buf, entry);
  if (entry.flags & 0x1) throw new ZipRefusal("zip-encrypted", `${entry.name} is encrypted.`);
  if (entry.size > maxBytes) throw new ZipRefusal("zip-part-too-large", `${entry.name} unpacks to ${entry.size} bytes; the limit is ${maxBytes}.`);
  const raw = buf.subarray(start, end);
  let data;
  if (entry.method === 0) data = Buffer.from(raw);
  else if (entry.method === 8) {
    try {
      data = inflateRawSync(raw, { maxOutputLength: entry.size + 1 });
    } catch (error) {
      if (error?.code === "ERR_BUFFER_TOO_LARGE") throw new ZipRefusal("zip-size-mismatch", `${entry.name} unpacks to more than the ${entry.size} bytes it declares.`);
      throw new ZipRefusal("zip-corrupt", `Corrupt ZIP: ${entry.name} doesn't unpack (${error?.message ?? error}).`);
    }
  } else throw new ZipRefusal("zip-method", `${entry.name} uses unsupported compression method ${entry.method}.`);
  if (data.length !== entry.size) throw new ZipRefusal("zip-size-mismatch", `${entry.name} unpacks to ${data.length} bytes, not the ${entry.size} it declares.`);
  if ((crc32(data) >>> 0) !== (entry.crc >>> 0)) throw new ZipRefusal("zip-corrupt", `${entry.name}: checksum mismatch.`);
  return data;
}

export function readZip(buf, maxBytes = LIMITS.entryBytes) {
  return listZip(buf).map((e) => ({ name: e.name, data: readEntry(buf, e, maxBytes) }));
}

/**
 * Checks an untrusted .xlsx before parsing, from its central directory only (the sizes the file declares). Returns
 * { ok, problems, codes, notes }: problems refuse the file (codes says why, one per problem), notes are reported
 * (external links are never fetched, so they are noted, not refused). safeWorkbookBuffer then checks the real sizes.
 */
export function inspectWorkbookZip(buf) {
  const problems = [];
  const codes = [];
  const notes = [];
  const refuse = (code, problem) => {
    codes.push(code);
    problems.push(problem);
  };
  if (buf.length > LIMITS.workbookBytes) refuse("zip-too-large", `The workbook is ${buf.length} bytes; the limit is ${LIMITS.workbookBytes}.`);
  let entries = [];
  try {
    entries = listZip(buf);
  } catch (error) {
    refuse("zip-unreadable", `Not a readable .xlsx file: ${error.message}`);
    return { ok: false, problems, codes, notes };
  }
  if (entries.length > LIMITS.entries) refuse("zip-too-many-parts", `The workbook has ${entries.length} parts; the limit is ${LIMITS.entries}.`);
  const unpacked = entries.reduce((sum, e) => sum + e.size, 0);
  if (unpacked > LIMITS.unpackedBytes) refuse("zip-unpacked-too-large", `The workbook unpacks to ${unpacked} bytes; the limit is ${LIMITS.unpackedBytes}.`);
  for (const e of entries) {
    if (e.size > LIMITS.entryBytes) refuse("zip-part-too-large", `${e.name} unpacks to ${e.size} bytes; the limit is ${LIMITS.entryBytes}.`);
    if (e.compressedSize > 0 && e.size / e.compressedSize > RATIO.factor && e.size > RATIO.minBytes) refuse("zip-ratio", `${e.name} has a suspicious compression ratio.`);
  }
  const names = entries.map((e) => e.name.toLowerCase());
  if (names.some((n) => n.endsWith("vbaproject.bin") || n.includes("/macrosheets/") || n.includes("/activex/"))) refuse("workbook-macros", "The workbook contains macros. Save it as a normal .xlsx workbook and send it again.");
  if (names.some((n) => n.startsWith("xl/externallinks/"))) notes.push("The workbook links to other workbooks. The links were ignored and never opened.");
  if (!names.includes("xl/workbook.xml")) refuse("not-a-workbook", "This is not an Excel workbook (.xlsx).");
  return { ok: problems.length === 0, problems, codes, notes };
}

/** Any fixed date will do for the in-memory re-pack (ZIP dates start in 1980). */
const REPACK_DATE = new Date("1980-01-01T00:00:00Z");

/**
 * Unpack an untrusted workbook for real, under the limits, and re-pack it, so the spreadsheet library only ever sees
 * bytes measured here. Refuses (ZipRefusal, with a code) part names that are absolute, hold a .. segment, a backslash,
 * a drive letter or a control character (zip-unsafe-name); two parts with the same name, in any case
 * (zip-duplicate-part); parts that overlap in the file (zip-overlap); and any part whose real unpacked size breaks a
 * limit: over 100 MB (zip-part-too-large), over 200 MB in all (zip-unpacked-too-large), over 10 MB at more than 200
 * times its packed size (zip-ratio), or other than it declares (zip-size-mismatch). Every part's checksum is checked
 * (zip-corrupt). Folder entries are dropped. Returns the re-packed bytes (stored, not compressed: they stay in
 * memory). `limits` and `ratio` replace LIMITS and RATIO (tests).
 */
export function safeWorkbookBuffer(buf, { limits = LIMITS, ratio = RATIO } = {}) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length > limits.workbookBytes) throw new ZipRefusal("zip-too-large", `The workbook is ${bytes.length} bytes; the limit is ${limits.workbookBytes}.`);
  let entries;
  try {
    entries = listZip(bytes);
  } catch (error) {
    throw new ZipRefusal("zip-unreadable", `Not a readable .xlsx file: ${error.message}`);
  }
  if (entries.length > limits.entries) throw new ZipRefusal("zip-too-many-parts", `The workbook has ${entries.length} parts; the limit is ${limits.entries}.`);
  const seen = new Set();
  for (const e of entries) {
    const why = unsafeEntryName(e.name);
    if (why) throw new ZipRefusal("zip-unsafe-name", `A part's name has ${why} (${JSON.stringify(e.name)}), so the workbook wasn't opened.`);
    const key = e.name.toLowerCase();
    if (seen.has(key)) throw new ZipRefusal("zip-duplicate-part", `Two parts are named ${JSON.stringify(e.name)}, so the workbook wasn't opened.`);
    seen.add(key);
  }
  // Overlapping parts (one stretch of packed bytes counted by several parts) are a zip-bomb technique.
  const spans = entries.map((e) => ({ name: e.name, offset: e.offset, ...entrySpan(bytes, e) })).sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].offset < spans[i - 1].end) throw new ZipRefusal("zip-overlap", `The parts ${spans[i - 1].name} and ${spans[i].name} overlap in the file, so the workbook wasn't opened.`);
  }
  const files = [];
  let total = 0;
  for (const e of entries) {
    const room = limits.unpackedBytes - total;
    let data;
    try {
      data = readEntry(bytes, e, Math.min(limits.entryBytes, room));
    } catch (error) {
      if (error.code === "zip-part-too-large" && room < limits.entryBytes) throw new ZipRefusal("zip-unpacked-too-large", `The workbook unpacks to more than ${limits.unpackedBytes} bytes, the limit.`);
      throw error;
    }
    total += data.length;
    if (data.length > ratio.minBytes && data.length / Math.max(1, e.compressedSize) > ratio.factor) throw new ZipRefusal("zip-ratio", `${e.name} unpacks to ${data.length} bytes from ${e.compressedSize}: a suspicious compression ratio.`);
    if (e.name.endsWith("/")) {
      if (data.length > 0) throw new ZipRefusal("zip-corrupt", `Corrupt ZIP: the folder entry ${e.name} holds data.`);
      continue;
    }
    files.push({ name: e.name, data });
  }
  return writeZip(files, { date: REPACK_DATE, store: true });
}

// ------------------------------------------------------------------------------------------------ writing

function dosDateTime(date) {
  const d = new Date(date);
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  const day = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, day };
}

/**
 * Write a ZIP from [{ name, data }] in the given order: deflate (level 9) unless storing is smaller, fixed timestamps,
 * UTF-8 names, no extra fields or comments. Same input, same bytes. `store` skips compression (an in-memory re-pack).
 */
export function writeZip(files, { date, store: storeAll = false }) {
  const { time, day } = dosDateTime(date);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const deflated = storeAll ? null : deflateRawSync(data, { level: 9 });
    const store = storeAll || deflated.length >= data.length;
    const body = store ? data : deflated;
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_END, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/**
 * Rewrite an Office file (.xlsx/.docx) reproducibly: same parts in the same order, document-property dates fixed,
 * folder entries dropped (Word has refused files with them when opened through cloud co-editing).
 */
export function normalizeOoxml(buf, { date }) {
  const stamp = new Date(date).toISOString().replace(/\.\d{3}Z$/, "Z");
  const files = readZip(buf)
    .filter((f) => !f.name.endsWith("/"))
    .map((f) => {
      if (f.name !== "docProps/core.xml") return f;
      const xml = f.data
        .toString("utf8")
        .replace(/(<dcterms:(?:created|modified)\b[^>]*>)[^<]*(<\/dcterms:(?:created|modified)>)/g, `$1${stamp}$2`)
        .replace(/(<cp:lastPrinted>)[^<]*(<\/cp:lastPrinted>)/g, `$1${stamp}$2`);
      return { name: f.name, data: Buffer.from(xml, "utf8") };
    });
  return writeZip(files, { date });
}
