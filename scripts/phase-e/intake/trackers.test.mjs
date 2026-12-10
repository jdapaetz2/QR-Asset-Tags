/**
 * Engineering Phase E5B — Mulemark's trackers (trackers.mjs): the tag order `tags` writes for a released version (people
 * type only the queue dates, which `status` reads back), the pilot verification sheet (a SIMULATED sheet never counts;
 * lines 9 and 10 need a person), and the baseline (observed numbers only, from read-only queries).
 */
import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

import { editWorkbook } from "./test-helpers.mjs";
import {
  BASELINE_MEASURES,
  BASELINE_QUERIES,
  baselineXlsx,
  cellDate,
  HANDOFF_FIELDS,
  QUEUE_DATES,
  readTagOrder,
  readVerification,
  TAG_COLUMNS,
  TAG_MANIFEST_COLUMNS,
  tagOrderCsv,
  tagOrderXlsx,
  VERIFICATION_LINES,
  verificationCsv,
  verificationXlsx,
} from "./trackers.mjs";

vi.setConfig({ testTimeout: 30_000 });
const require = createRequire(import.meta.url);
const ExcelJS = require("exceljs");

async function load(bytes) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  return wb;
}
const rowOf = (ws, label) => {
  for (let r = 1; r <= 60; r++) if (String(ws.getCell(r, 1).value ?? "") === label) return r;
  throw new Error(`no row ${label}`);
};

const MANIFEST_ROW = (code, ready = true) => ({
  asset_code: code,
  asset_name: `Trailer ${code}`,
  make: "Big Tex",
  model: "35SA",
  short_code: ready ? `k${code}abcd` : null,
  url: ready ? `http://localhost:3000/t/k${code}abcd` : null,
  svg_file: `TEST-${code}.svg`,
  png_file: `TEST-${code}.png`,
  size: "2 x 2 in",
  material: "Aluminum",
  mounting: "Adhesive",
  ship_to: "12 Yard Rd",
  quantity: 1,
  artwork_ready: ready,
  manufacture_authorized: false,
  test: true,
  problems: ready ? [] : ["no active code"],
});

describe("the tag order", () => {
  it("carries the version's facts and one TAGS row per manifest row, in the manifest's own columns", async () => {
    const rows = [MANIFEST_ROW("00101"), MANIFEST_ROW("00102", false)];
    const bytes = await tagOrderXlsx({ company: "Synthetic Rentals", batch: "synthetic-rentals/batch-1", version: "v1-0a1b2c3d", approval: "Approved in the app by Dana Ortiz", approvedOn: "2026-12-10", releasedOn: "2026-12-11", installer: "Customer", artworkReadyOn: "2026-12-11" }, rows);
    const wb = await load(bytes);
    const h = wb.getWorksheet("HANDOFF");
    expect(h.getCell(rowOf(h, "Content version"), 2).value).toBe("v1-0a1b2c3d");
    expect(cellDate(h.getCell(rowOf(h, "Approved on"), 2).value)).toBe("2026-12-10");
    expect(h.getCell(rowOf(h, "Tags in this run"), 2).value).toMatchObject({ formula: "COUNTA(TAGS!$A$2:$A$1001)", result: 2 });
    expect(h.getCell(rowOf(h, "Artwork ready (decoded to the exact URL)"), 2).value).toMatchObject({ result: 1 });
    // The queue dates are left for people to type.
    for (const [, label] of QUEUE_DATES) expect(h.getCell(rowOf(h, label), 2).value ?? null).toBeNull();
    const t = wb.getWorksheet("TAGS");
    expect(TAG_COLUMNS.map((_, i) => t.getCell(1, i + 1).value)).toEqual(TAG_COLUMNS);
    expect(t.getCell(2, 1).value).toBe("00101");
    expect(t.getCell(2, TAG_MANIFEST_COLUMNS.indexOf("artwork_ready") + 1).value).toBe("Yes");
    expect(t.getCell(3, TAG_MANIFEST_COLUMNS.indexOf("problems") + 1).value).toBe("no active code");
    expect(t.getCell(4, 1).value).toBeNull();
    // Same inputs, same bytes.
    expect(Buffer.compare(bytes, await tagOrderXlsx({ company: "Synthetic Rentals", batch: "synthetic-rentals/batch-1", version: "v1-0a1b2c3d", approval: "Approved in the app by Dana Ortiz", approvedOn: "2026-12-10", releasedOn: "2026-12-11", installer: "Customer", artworkReadyOn: "2026-12-11" }, rows))).toBe(0);
  });

  it("reads back the dates people type, as dates or as text, plus who attaches the tags and the notes", async () => {
    const blank = await tagOrderXlsx();
    expect(await readTagOrder(blank)).toEqual({ proof: null, proof_scan: null, ordered: null, shipped: null, delivered: null, installer: null, notes: null });
    const typed = await editWorkbook(await tagOrderXlsx({ installer: "Mulemark" }), (wb) => {
      const h = wb.getWorksheet("HANDOFF");
      h.getCell(rowOf(h, "Proof approved on"), 2).value = new Date("2026-12-12T00:00:00Z");
      h.getCell(rowOf(h, "Printed proof scanned with a phone on"), 2).value = "2026-12-14";
      h.getCell(rowOf(h, "Ordered on"), 2).value = "next week";
      h.getCell(rowOf(h, "Notes"), 2).value = "Proof re-sent once.";
    });
    expect(await readTagOrder(typed)).toEqual({ proof: "2026-12-12", proof_scan: "2026-12-14", ordered: null, shipped: null, delivered: null, installer: "Mulemark", notes: "Proof re-sent once." });
  });

  it("lists HANDOFF's queue dates in queue order, and the blank CSV has exactly the TAGS columns", () => {
    const labels = HANDOFF_FIELDS.map(([label]) => label);
    const at = QUEUE_DATES.map(([, label]) => labels.indexOf(label));
    expect(at.every((i) => i > labels.indexOf("Artwork ready on (tags command)"))).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(tagOrderCsv().split(/\r?\n/)[0]).toBe(TAG_COLUMNS.join(","));
  });
});

describe("the pilot verification sheet", () => {
  it("has the eleven lines; 9 and 10 need a person; the tool prefills only what it checked itself", async () => {
    expect(VERIFICATION_LINES.map((l) => l.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(VERIFICATION_LINES.filter((l) => l.physical).map((l) => l.n)).toEqual([9, 10]);
    const bytes = await verificationXlsx({ company: "Synthetic Rentals", version: "v1-0a1b2c3d", mode: "SIMULATED", prefill: { 8: { result: "Pass", evidence: "24 of 24 decode", by: "tags command", on: "2026-12-11" } } });
    const v = await readVerification(bytes);
    expect(v.mode).toBe("SIMULATED");
    expect(v.lines).toHaveLength(11);
    expect(v.lines.filter((l) => l.result).map((l) => l.n)).toEqual([8]);
    expect(v.lines[7]).toEqual({ n: 8, physical: false, result: "Pass", evidence: "24 of 24 decode", by: "tags command", on: "2026-12-11" });
    expect(v.lines[8]).toMatchObject({ n: 9, physical: true, result: null, by: null });
    const ws = (await load(bytes)).getWorksheet("VERIFICATION");
    expect(String(ws.getCell("A2").value)).toMatch(/a screenshot never closes them\. A SIMULATED sheet never counts\./);
    expect(String(ws.getCell(9 + 9, 2).value)).toBe("A sample physical tag scanned (needs a person)");
  });

  it("reads the mode as typed (any case), and a sheet without its tab as empty", async () => {
    const typed = await editWorkbook(await verificationXlsx({ mode: "" }), (wb) => {
      const ws = wb.getWorksheet("VERIFICATION");
      ws.getCell("C6").value = "real";
      ws.getCell(9 + 9, 5).value = "Pass";
      ws.getCell(9 + 9, 7).value = "Sam Yard";
      ws.getCell(9 + 9, 8).value = new Date("2026-12-22T00:00:00Z");
    });
    const v = await readVerification(typed);
    expect(v.mode).toBe("REAL");
    expect(v.lines[9]).toMatchObject({ n: 10, result: "Pass", by: "Sam Yard", on: "2026-12-22" });
    const other = new ExcelJS.Workbook();
    other.addWorksheet("Sheet1");
    expect(await readVerification(Buffer.from(await other.xlsx.writeBuffer()))).toEqual({ mode: null, lines: [] });
    expect(verificationCsv().split(/\r?\n/).filter(Boolean)).toHaveLength(12);
  });
});

describe("the baseline", () => {
  it("is observed numbers only: no estimate, money or ROI column, and each measure names its source", async () => {
    for (const [area, measure, source] of BASELINE_MEASURES) {
      expect(["Onboarding", "Use"]).toContain(area);
      expect(measure).not.toMatch(/estimat|\$|ROI|saving/i);
      expect(source.length).toBeGreaterThan(3);
    }
    const ws = (await load(await baselineXlsx())).getWorksheet("BASELINE");
    expect([1, 2, 3, 4, 5, 6].map((c) => ws.getCell(7, c).value)).toEqual(["Area", "Measure", "Source (query or record)", "Day 7", "Day 30", "Notes"]);
    expect(ws.getCell(8 + BASELINE_MEASURES.length - 1, 2).value).toBe(BASELINE_MEASURES.at(-1)[1]);
  });

  it("queries only read, each for one organization, and leave the test event out of the counts", () => {
    const statements = BASELINE_QUERIES.split(";")
      .map((s) => s.replace(/--[^\n]*\n/g, "").trim())
      .filter(Boolean);
    expect(statements).toHaveLength(5);
    for (const s of statements) {
      expect(s).toMatch(/^select\b/i);
      expect(s).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|grant|revoke|create)\b/i);
      expect(s).toMatch(/organization_id = :org/);
    }
    for (const s of statements.filter((x) => /form_submissions/.test(x))) expect(s).toMatch(/not \(f\.id = any\(:test_ids\)\)/);
    // Every measure that names a query names one that exists.
    const names = [...BASELINE_QUERIES.matchAll(/^-- (\w+):/gm)].map((m) => m[1]);
    for (const [, , source] of BASELINE_MEASURES) if (/^[a-z_]+( \(rows\))?$/.test(source)) expect(names).toContain(source.replace(" (rows)", ""));
  });
});

describe("how the three sheets print (E5B visual QA)", () => {
  it("writes every cell with text in Arial, gives the 14 pt title a row that fits it, and tops the note under it", async () => {
    const books = [
      await tagOrderXlsx({ company: "Example Rentals" }, [MANIFEST_ROW("00101")]),
      await verificationXlsx({ company: "Example Rentals", batch: "b1", version: "v1", mode: "SIMULATED" }),
      await baselineXlsx(),
    ];
    for (const bytes of books) {
      const wb = await load(bytes);
      wb.eachSheet((ws) => {
        ws.eachRow((row) =>
          row.eachCell((cell) => {
            if (cell.value === null || cell.value === "") return;
            expect(cell.font?.name, `${ws.name}!${cell.address}`).toBe("Arial");
          }),
        );
      });
      const first = wb.worksheets[0];
      expect(first.getRow(1).height).toBeGreaterThanOrEqual(20);
      expect(first.getCell("A2").alignment).toMatchObject({ wrapText: true, vertical: "top" });
    }
    const lines = (await load(books[1])).getWorksheet("VERIFICATION");
    const r = lines.getColumn(1).values.findIndex((v) => v === 1);
    expect(lines.getCell(r, 1).alignment?.vertical).toBe("top");
  });
});

describe("dates typed in a sheet", () => {
  it("read as YYYY-MM-DD from a date, a formula result or typed text; anything else is no date", () => {
    expect(cellDate(new Date("2026-12-12T00:00:00Z"))).toBe("2026-12-12");
    expect(cellDate({ formula: "TODAY()", result: new Date("2026-12-13T00:00:00Z") })).toBe("2026-12-13");
    expect(cellDate(" 2026-12-14 ")).toBe("2026-12-14");
    expect(cellDate("2026-12-15T08:00")).toBe("2026-12-15");
    for (const junk of [null, undefined, "", "next week", 45992, new Date("not a date")]) expect(cellDate(junk)).toBeNull();
  });
});
