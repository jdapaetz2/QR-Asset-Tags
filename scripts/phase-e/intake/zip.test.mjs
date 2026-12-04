/**
 * Engineering Phase E4B — the real unpacking of an untrusted workbook (zip.mjs safeWorkbookBuffer): every part is
 * inflated under hard caps and its checksum before exceljs sees anything, and the workbook is re-packed from those
 * bytes. Unsafe part names, duplicate and overlapping parts, a part that lies about its size, and parts whose REAL
 * sizes break the limits are refused with a code; the readers pass the refusal on with the file's name.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { KIT, PATHS } from "./kit-config.mjs";
import { readFleetExport, readWorkbook } from "./read.mjs";
import { LIMITS, RATIO, ZipRefusal, inspectWorkbookZip, listZip, readZip, safeWorkbookBuffer, unsafeEntryName, writeZip } from "./zip.mjs";

vi.setConfig({ testTimeout: 30_000 });
const date = KIT.fixedDate;
const EXAMPLE_FILE = readFileSync(path.join(PATHS.internal, `EXAMPLE-setup-workbook-v${KIT.workbookVersion}.xlsx`));

/** A minimal workbook-shaped ZIP (enough for the directory checks), with extra parts. */
const workbookZip = (extra = []) => writeZip([{ name: "[Content_Types].xml", data: Buffer.from("<Types/>") }, { name: "xl/workbook.xml", data: Buffer.from("<workbook/>") }, ...extra], { date });

/** The central directory records of a ZIP: where each starts, its name, and its local header's offset. */
function centralRecords(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const records = [];
  for (let i = 0; i < count; i++) {
    const nameLength = buf.readUInt16LE(p + 28);
    const length = 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    records.push({ at: p, length, name: buf.subarray(p + 46, p + 46 + nameLength).toString("utf8"), local: buf.readUInt32LE(p + 42) });
    p += length;
  }
  return { end, records };
}

/** Change one part's recorded fields (central record and local header alike). */
function patchPart(zip, name, { size, crc, flags }) {
  const buf = Buffer.from(zip);
  const r = centralRecords(buf).records.find((x) => x.name === name);
  if (size !== undefined) {
    buf.writeUInt32LE(size, r.at + 24);
    buf.writeUInt32LE(size, r.local + 22);
  }
  if (crc !== undefined) {
    buf.writeUInt32LE(crc >>> 0, r.at + 16);
    buf.writeUInt32LE(crc >>> 0, r.local + 14);
  }
  if (flags !== undefined) {
    buf.writeUInt16LE(flags, r.at + 8);
    buf.writeUInt16LE(flags, r.local + 6);
  }
  return buf;
}

/** Add a second central record for a part's bytes under another name (same length): two parts over one stretch of bytes. */
function aliasPart(zip, name, alias) {
  const { end, records } = centralRecords(zip);
  const r = records.find((x) => x.name === name);
  const copy = Buffer.from(zip.subarray(r.at, r.at + r.length));
  copy.write(alias, 46, "utf8");
  const cdStart = zip.readUInt32LE(end + 16);
  const cd = Buffer.concat([zip.subarray(cdStart, end), copy]);
  const tail = Buffer.from(zip.subarray(end, end + 22));
  tail.writeUInt16LE(records.length + 1, 8);
  tail.writeUInt16LE(records.length + 1, 10);
  tail.writeUInt32LE(cd.length, 12);
  return Buffer.concat([zip.subarray(0, cdStart), cd, tail]);
}

const refusal = (fn) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ZipRefusal);
    return error.code;
  }
  throw new Error("expected a refusal");
};

describe("safeWorkbookBuffer: the real unpacking, under the caps", () => {
  it("re-packs a real workbook part for part, byte for byte, and drops folder entries", () => {
    const safe = safeWorkbookBuffer(EXAMPLE_FILE);
    const parts = (buf) => readZip(buf).map((f) => [f.name, f.data.toString("base64")]);
    expect(parts(safe)).toEqual(parts(EXAMPLE_FILE));
    const withFolder = writeZip([{ name: "xl/", data: Buffer.alloc(0) }, { name: "xl/workbook.xml", data: Buffer.from("<workbook/>") }], { date });
    expect(listZip(safeWorkbookBuffer(withFolder)).map((e) => e.name)).toEqual(["xl/workbook.xml"]);
  });

  it("refuses part names that could escape or disguise themselves, and two parts with one name", () => {
    for (const name of ["/xl/evil.xml", "../evil.xml", "xl/../../evil.xml", "xl\\evil.xml", "C:evil.xml", "xl/evil\u0000.xml", "xl/\u0007.xml"]) {
      expect(unsafeEntryName(name), name).not.toBeNull();
      expect(refusal(() => safeWorkbookBuffer(workbookZip([{ name, data: Buffer.from("x") }]))), name).toBe("zip-unsafe-name");
    }
    for (const name of ["xl/worksheets/sheet1.xml", "[Content_Types].xml", "xl/media/Photo café.png", "docProps/..app.xml"]) expect(unsafeEntryName(name), name).toBeNull();
    expect(refusal(() => safeWorkbookBuffer(workbookZip([{ name: "xl/Sheet.xml", data: Buffer.from("a") }, { name: "xl/sheet.xml", data: Buffer.from("b") }])))).toBe("zip-duplicate-part");
  });

  it("refuses a part that unpacks to more than it declares, after unpacking one byte more at most", () => {
    const bomb = patchPart(workbookZip([{ name: "xl/bomb.xml", data: Buffer.alloc(4 * 1024 * 1024) }]), "xl/bomb.xml", { size: 1000 });
    // The directory only sees the declared size, so it passes; the real unpacking catches it.
    expect(inspectWorkbookZip(bomb).ok).toBe(true);
    expect(refusal(() => safeWorkbookBuffer(bomb))).toBe("zip-size-mismatch");
    const short = patchPart(workbookZip([{ name: "xl/short.xml", data: Buffer.from("a".repeat(500)) }]), "xl/short.xml", { size: 900 });
    expect(refusal(() => safeWorkbookBuffer(short))).toBe("zip-size-mismatch");
  });

  it("enforces the limits on the real unpacked sizes: per part, in all, by ratio, and by count", () => {
    const parts = (n, bytes) => Array.from({ length: n }, (_, i) => ({ name: `xl/p${i}.xml`, data: Buffer.from(String(i).repeat(bytes)).subarray(0, bytes) }));
    expect(refusal(() => safeWorkbookBuffer(workbookZip(parts(1, 1500)), { limits: { ...LIMITS, entryBytes: 1000 } }))).toBe("zip-part-too-large");
    expect(refusal(() => safeWorkbookBuffer(workbookZip(parts(3, 1000)), { limits: { ...LIMITS, unpackedBytes: 2500 } }))).toBe("zip-unpacked-too-large");
    expect(refusal(() => safeWorkbookBuffer(workbookZip([{ name: "xl/zeros.xml", data: Buffer.alloc(50_000) }]), { ratio: { ...RATIO, minBytes: 1000 } }))).toBe("zip-ratio");
    expect(refusal(() => safeWorkbookBuffer(workbookZip(parts(2, 10)), { limits: { ...LIMITS, entries: 3 } }))).toBe("zip-too-many-parts");
    expect(refusal(() => safeWorkbookBuffer(workbookZip(), { limits: { ...LIMITS, workbookBytes: 10 } }))).toBe("zip-too-large");
    // Within the limits, the same files pass.
    expect(() => safeWorkbookBuffer(workbookZip(parts(3, 1000)), { limits: { ...LIMITS, unpackedBytes: 4000 } })).not.toThrow();
  });

  it("refuses overlapping parts, a bad checksum, encryption and what isn't a ZIP", () => {
    const base = workbookZip([{ name: "xl/a.xml", data: Buffer.from("a".repeat(300)) }]);
    expect(refusal(() => safeWorkbookBuffer(aliasPart(base, "xl/a.xml", "xl/b.xml")))).toBe("zip-overlap");
    expect(refusal(() => safeWorkbookBuffer(patchPart(base, "xl/a.xml", { crc: 1234 })))).toBe("zip-corrupt");
    expect(refusal(() => safeWorkbookBuffer(patchPart(base, "xl/a.xml", { flags: 0x0801 })))).toBe("zip-encrypted");
    expect(refusal(() => safeWorkbookBuffer(Buffer.from("not a zip at all")))).toBe("zip-unreadable");
  });

  it("is what the readers open: a refusal names the file and keeps its code", async () => {
    const evil = workbookZip([{ name: "../evil.xml", data: Buffer.from("x") }]);
    await expect(readWorkbook(evil, { file: "evil.xlsx" })).rejects.toMatchObject({ code: "zip-unsafe-name", message: expect.stringMatching(/^evil\.xlsx was not read: A part's name has a \.\. segment/) });
    const bomb = patchPart(workbookZip([{ name: "xl/bomb.xml", data: Buffer.alloc(1024 * 1024) }]), "xl/bomb.xml", { size: 10 });
    await expect(readFleetExport(bomb, { file: "list.xlsx" })).rejects.toMatchObject({ code: "zip-size-mismatch", message: expect.stringMatching(/^list\.xlsx was not read: /) });
    // The directory checks still come first, with their own codes.
    const macros = workbookZip([{ name: "xl/vbaProject.bin", data: Buffer.from("x") }]);
    await expect(readWorkbook(macros, { file: "macro.xlsx" })).rejects.toMatchObject({ code: "workbook-macros", message: expect.stringMatching(/macros/) });
  });
});
