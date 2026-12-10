/**
 * Engineering Phase E4B — the synthetic onboarding generator (scripts/onboarding/synthetic.mjs). Every package is
 * written to a temporary folder outside the repository: the shapes and unit numbers, byte-for-byte determinism, the
 * kit's batch layout (photos, PDFs, prepared.json, the list), unit numbers kept as text in the CSV and XLSX lists and
 * on ASSETS, the kit's own onboard:check on a clean package (every machine a draft, nothing to ask the customer), every
 * --dirty injection and the kit asking the customer about those only, the committed fixtures, and the output-folder
 * guard. The 250-machine size is only planned here, never written (it is measured by hand).
 * E5B: --concierge injects the concierge rehearsal's problems, and the kit asks the customer exactly the ones that are
 * theirs; the wrong manual and the dead link raise nothing (only the group review can see them), as the runbook says.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";

import { listUpload } from "../phase-e/intake/check.mjs";
import { decodeCsv, parseCsv } from "../phase-e/intake/csv.mjs";
import { PATHS, REPO, isEmail, telHref } from "../phase-e/intake/kit-config.mjs";
import { INBOX_FOLDERS, WORKBOOK, checkBatch, companyDir } from "../phase-e/intake/onboard.mjs";
import { readFleetExport, readWorkbook } from "../phase-e/intake/read.mjs";
import { allReasons, assessIntake } from "../phase-e/intake/readiness.mjs";
import { listZip } from "../phase-e/intake/zip.mjs";

import {
  BOMB,
  FIXTURES,
  FIXTURES_DIR,
  LIST_HEADERS,
  INVALID_LINK_HOST,
  MAX_ASSETS,
  MIN_CONCIERGE_ASSETS,
  MIN_DIRTY_ASSETS,
  SHAPES,
  SUMMARY_FILE,
  assertSafeOut,
  buildWorkbookBomb,
  generateBatch,
  modelCount,
  nearKey,
  planBatch,
  prng,
  summaryJson,
  writeFixtures,
} from "./synthetic.mjs";

vi.setConfig({ testTimeout: 180_000 });

const ExcelJS = createRequire(import.meta.url)("exceljs");
const SCRIPT = fileURLToPath(new URL("./synthetic.mjs", import.meta.url));
const CHECKED_AT = "2026-12-04T00:00:00.000Z";
const RLO = "\u202E";
const WIDE_ONE = "EX-\uFF11";

const temps = [];
function tempDir(label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), `mulemark-synthetic-test-${label}-`));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** Each package is written once, on first use, into its own temporary folder. */
const memo = new Map();
const once = (key, make) => {
  if (!memo.has(key)) memo.set(key, make());
  return memo.get(key);
};
const generated = (key, options) =>
  once(key, async () => {
    const out = tempDir(key);
    return { out, ...(await generateBatch({ ...options, out })) };
  });

const CLEAN = { company: "Synthetic Rentals 25", assets: 25, shape: "reuse", seed: 7 };
const DIRTY = { company: "Synthetic Rentals Dirty 25", assets: 25, shape: "many", seed: 7, list: "xlsx", dirty: true };
const clean = () => generated("clean", CLEAN);
const dirty = () => generated("dirty", DIRTY);

/** Every file under dir, as forward-slash paths in code-point order. */
function filesOf(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(dir, full).split(path.sep).join("/"));
    }
  };
  walk(dir);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
const at = (dir, rel) => path.join(dir, ...rel.split("/"));
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const isPhoto = (rel) => /^inbox\/(Photos|Model documents)\/.+\.jpe?g$/i.test(rel);
const isPdf = (rel) => /^inbox\/Model documents\/.+\.pdf$/i.test(rel);
const injected = (summary, kind, variant = null) => summary.injected.find((x) => x.kind === kind && (!variant || x.variant === variant));
const workbookOf = (batchDir) => readWorkbook(readFileSync(path.join(batchDir, WORKBOOK)), { file: WORKBOOK });
const byCode = (intake, code) => intake.assets.filter((a) => a.values["asset.code"] === code);
const valuesOf = (intake) => ({ company: intake.company.values, ...Object.fromEntries(["people", "models", "assets", "files", "notes"].map((k) => [k, intake[k].map((x) => x.values)])) });

async function listSheet(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(file));
  return wb.worksheets[0];
}

/** Inflate one ZIP part as a stream, counting its bytes and CRC without keeping what it inflates to. */
async function inflatePart(buf, entry) {
  const start = entry.offset + 30 + buf.readUInt16LE(entry.offset + 26) + buf.readUInt16LE(entry.offset + 28);
  const inflate = zlib.createInflateRaw({ chunkSize: 1 << 20 });
  let bytes = 0;
  let crc = 0;
  inflate.on("data", (chunk) => {
    bytes += chunk.length;
    crc = zlib.crc32(chunk, crc);
  });
  const done = new Promise((resolve, reject) => {
    inflate.on("end", resolve);
    inflate.on("error", reject);
  });
  inflate.end(buf.subarray(start, start + entry.compressedSize));
  await done;
  return { bytes, crc: crc >>> 0 };
}

describe("the plan", () => {
  it("sizes the shapes: reuse 25 → 3 models, 100 → 6, 250 → 10; many about one model per 2–3 machines", () => {
    expect([25, 100, 250].map((n) => modelCount(n, "reuse"))).toEqual([3, 6, 10]);
    expect([25, 100, 250].map((n) => modelCount(n, "many"))).toEqual([10, 40, 100]);
    for (const assets of [25, 100]) {
      for (const shape of SHAPES) {
        const plan = planBatch({ assets, shape, seed: 3 });
        expect(plan.machines).toHaveLength(assets);
        expect(plan.models).toHaveLength(modelCount(assets, shape));
        const per = plan.models.map((m) => plan.machines.filter((x) => x.model === m).length);
        expect(Math.min(...per)).toBeGreaterThanOrEqual(1);
        // reuse: few models, the first with the most machines; many: 2 or 3 machines per model
        if (shape === "many") expect(Math.max(...per)).toBeLessThanOrEqual(3);
        else expect(per[0]).toBe(Math.max(...per));
      }
    }
  });

  it("gives text unit numbers with leading zeros and punctuation, never a plain number, and no two alike", () => {
    for (const shape of SHAPES) {
      const codes = planBatch({ assets: 100, shape, seed: 5 }).machines.map((m) => m.code);
      expect(codes.every((c) => typeof c === "string")).toBe(true);
      expect(codes.some((c) => /^0\d+$/.test(c))).toBe(true);
      expect(codes.some((c) => /^[A-Z0-9]+[- ]\d+$/.test(c))).toBe(true);
      expect(codes.filter((c) => /^[1-9]\d*$/.test(c))).toEqual([]);
      // no near-duplicates either: case, width, punctuation and leading zeros folded away
      expect(new Set(codes.map(nearKey)).size).toBe(codes.length);
    }
    expect(["EX-001", "ex-1", WIDE_ONE, "EX 1"].map(nearKey)).toEqual(["ex1", "ex1", "ex1", "ex1"]);
  });

  it("is reproducible from the seed alone", () => {
    const view = (p) => p.machines.map((m) => [m.code, m.name, m.modelName, m.serial, m.year, m.photos.map((x) => `${x.file}:${x.orientation}`)]);
    expect(view(planBatch({ assets: 25, seed: 9 }))).toEqual(view(planBatch({ assets: 25, seed: 9 })));
    expect(view(planBatch({ assets: 25, seed: 10 }))).not.toEqual(view(planBatch({ assets: 25, seed: 9 })));
    const [a, b] = [prng(4, "x"), prng(4, "x")];
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
  });

  it("is fictional: example.com addresses, 555-01xx phones, DEMO- serials", () => {
    const plan = planBatch({ assets: 100, shape: "many", seed: 2 });
    const c = plan.company;
    const emails = [...plan.people.map((p) => p.email), c["company.support_email"], c["approver.email"], c["alerts.notification_email"], c["alerts.urgent_email"]].filter(Boolean);
    expect(emails.filter((e) => !/^[^@\s]+@example\.com$/.test(e))).toEqual([]);
    expect(c["company.support_phone"]).toMatch(/^604-555-01\d\d$/);
    expect(c["tags.contact"]).toMatch(/ 604-555-01\d\d$/);
    expect(c["tags.ship_to"]).toMatch(/ Example Street, Example City, /);
    const serials = plan.machines.map((m) => m.serial).filter(Boolean);
    expect(serials.length).toBeGreaterThan(0);
    expect(serials.filter((s) => !s.startsWith("DEMO-"))).toEqual([]);
  });
});

describe("a clean package (25 machines, reuse, CSV list)", () => {
  it("is the same, byte for byte, every time for the same seed", async () => {
    const a = await clean();
    const b = await generated("clean-again", CLEAN);
    const hashes = (dir) => Object.fromEntries(filesOf(dir).map((rel) => [rel, sha256(at(dir, rel))]));
    const first = hashes(a.batchDir);
    expect(Object.keys(first).length).toBeGreaterThan(30);
    expect(hashes(b.batchDir)).toEqual(first);
    expect(b.summary).toEqual(a.summary);
  });

  it("is laid out as onboard:start lays out a batch, filled in: the list, photos, documents, logo and prepared.json", async () => {
    const { out, batchDir, summary } = await clean();
    expect(batchDir).toBe(path.join(companyDir(CLEAN.company, out), "batch-1"));
    expect(readdirSync(batchDir).sort()).toEqual(["email-1-welcome.txt", "inbox", "prepared.json", WORKBOOK, SUMMARY_FILE, "to-send"].sort());
    const inbox = readdirSync(path.join(batchDir, "inbox"));
    const lists = inbox.filter((f) => /\.(csv|xlsx)$/i.test(f));
    expect(lists).toEqual([path.basename(summary.list.file)]);
    expect(inbox.filter((f) => !lists.includes(f)).sort()).toEqual([...INBOX_FOLDERS].sort());

    const files = filesOf(batchDir);
    expect(summary).toMatchObject({ company: CLEAN.company, assets: 25, models: 3, shape: "reuse", dirty: false, seed: 7, injected: [], list: { format: "csv" } });
    expect(summary.files.photos).toBe(files.filter(isPhoto).length);
    expect(summary.files.pdfs).toBe(files.filter(isPdf).length);
    expect(summary.files.photos).toBeGreaterThan(10);
    expect(summary.files.pdfs).toBeGreaterThan(0);
    expect(summary.files.total).toBe(files.length - 1);
    expect(summary.files.bytes).toBe(files.filter((f) => f !== SUMMARY_FILE).reduce((n, f) => n + statSync(at(batchDir, f)).size, 0));
    expect(JSON.parse(readFileSync(path.join(batchDir, SUMMARY_FILE), "utf8"))).toEqual(summary);

    // Every photo folder is a unit number on ASSETS; the logo the CALL SHEET names is in Company.
    const intake = await workbookOf(batchDir);
    const codes = new Set(intake.assets.map((a) => a.values["asset.code"]));
    const folders = readdirSync(path.join(batchDir, "inbox", "Photos"));
    expect(folders.length).toBeGreaterThan(0);
    expect(folders.filter((f) => !codes.has(f))).toEqual([]);
    expect(readdirSync(path.join(batchDir, "inbox", "Company"))).toEqual([intake.company.values["company.logo_file"]]);
  });

  it("has 1600×1200 JPEG photos, a few stored sideways (1200×1600) with EXIF orientation 6", async () => {
    const { batchDir, summary } = await clean();
    let sideways = 0;
    for (const rel of filesOf(batchDir).filter(isPhoto)) {
      const bytes = readFileSync(at(batchDir, rel));
      const meta = await sharp(bytes).metadata();
      expect(meta.format, rel).toBe("jpeg");
      if (meta.orientation === 6) {
        sideways++;
        expect([meta.width, meta.height], rel).toEqual([1200, 1600]);
        const upright = await sharp(bytes).rotate().toBuffer({ resolveWithObject: true });
        expect([upright.info.width, upright.info.height], rel).toEqual([1600, 1200]);
      } else {
        expect([meta.width, meta.height], rel).toEqual([1600, 1200]);
      }
    }
    expect(sideways).toBeGreaterThan(0);
    expect(sideways).toBe(summary.files.exif_orientation_6);
  });

  it("has PDFs of 1–6 pages whose title page names the make and model", async () => {
    const { batchDir } = await clean();
    const models = new Map((await workbookOf(batchDir)).models.map((m) => [m.values["model.name"], m.values]));
    const pdfs = filesOf(batchDir).filter(isPdf);
    expect(pdfs.length).toBeGreaterThan(0);
    for (const rel of pdfs) {
      const doc = await PDFDocument.load(readFileSync(at(batchDir, rel)), { updateMetadata: false });
      const model = models.get(rel.split("/")[2]);
      expect(model, rel).toBeTruthy();
      expect(doc.getPageCount(), rel).toBeGreaterThanOrEqual(1);
      expect(doc.getPageCount(), rel).toBeLessThanOrEqual(6);
      expect(doc.getTitle().startsWith(`${model["model.make"]} ${model["model.model"]} `), doc.getTitle()).toBe(true);
      expect(doc.getTitle()).toMatch(/\(synthetic test document\)$/);
    }
  });

  it("names some models in prepared.json, by their reusable packs' keys", async () => {
    const { batchDir, summary } = await clean();
    const prepared = JSON.parse(readFileSync(path.join(batchDir, "prepared.json"), "utf8"));
    const names = new Set((await workbookOf(batchDir)).models.map((m) => m.values["model.name"]));
    expect(prepared.length).toBeGreaterThan(0);
    expect(prepared.length).toBeLessThan(summary.models);
    for (const p of prepared) {
      expect(names.has(p.model_name), p.model_name).toBe(true);
      expect(p.model_key).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      expect(p.content_version).toMatch(/^e2a-[0-9a-f]{12}$/);
    }
    expect(summary.prepared).toEqual(prepared.map((p) => p.model_name));
  });

  it("keeps unit numbers as text, zeros and all, in the CSV list and on ASSETS", async () => {
    const { batchDir, summary } = await clean();
    const bytes = readFileSync(at(batchDir, summary.list.file));
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = parseCsv(decodeCsv(bytes)).filter((r) => r.some((v) => v !== ""));
    expect(rows[0]).toEqual(LIST_HEADERS);
    const listCodes = rows.slice(1).map((r) => r[0]);
    expect(listCodes).toHaveLength(25);
    expect(listCodes.some((c) => /^0\d+$/.test(c))).toBe(true);
    const intake = await workbookOf(batchDir);
    expect(intake.assets.map((a) => a.values["asset.code"])).toEqual(listCodes);
    expect(intake.assets.filter((a) => a.numeric["asset.code"])).toEqual([]);
    const fleet = await readFleetExport(bytes, { file: path.basename(summary.list.file) });
    expect(fleet.assets.map((a) => a.values["asset.code"])).toEqual(listCodes);
    expect(fleet.assets.filter((a) => a.numeric["asset.code"])).toEqual([]);
  });

  it("keeps unit numbers as text cells in an XLSX list", async () => {
    const { batchDir, summary } = await generated("xlsx", { company: "Synthetic Rentals Xlsx 12", assets: 12, shape: "many", seed: 4, list: "xlsx", compact: true });
    expect(summary.list.format).toBe("xlsx");
    const ws = await listSheet(at(batchDir, summary.list.file));
    expect(ws.getRow(1).values.slice(1)).toEqual(LIST_HEADERS);
    const cells = Array.from({ length: 12 }, (_, i) => ws.getCell(i + 2, 1).value);
    expect(cells.filter((v) => typeof v !== "string")).toEqual([]);
    expect(cells.some((v) => /^0\d+$/.test(v))).toBe(true);
    expect((await workbookOf(batchDir)).assets.map((a) => a.values["asset.code"])).toEqual(cells);
    const fleet = await readFleetExport(readFileSync(at(batchDir, summary.list.file)), { file: path.basename(summary.list.file) });
    expect(fleet.assets.map((a) => a.values["asset.code"])).toEqual(cells);
    expect(fleet.assets.filter((a) => a.numeric["asset.code"])).toEqual([]);
  });

  it("passes the kit's onboard:check: every machine importable as a private draft, nothing to ask the customer", async () => {
    const { out } = await clean();
    const root = tempDir("clean-check");
    cpSync(out, root, { recursive: true });
    const { filled, run } = await checkBatch(CLEAN.company, { root, checkedAt: CHECKED_AT });
    expect(filled).toBeNull();
    expect(run.summary.total).toBe(25);
    expect(run.summary.draftImportable).toBe(25);
    expect(Object.values(run.summary.models).reduce((a, b) => a + b, 0)).toBe(3);
    expect(run.summary.assets.CUSTOMER_INPUT_REQUIRED).toBe(0);
    expect(run.items.customer).toBe(0);
    expect(run.manifest).toMatchObject({ written: true, valid: true, errors: [] });
  });
});

describe("a dirty package (--dirty: 25 machines, many, XLSX list)", () => {
  it("lists every injected problem in summary.injected, in a fixed order", async () => {
    const { batchDir, summary } = await dirty();
    expect(summary.dirty).toBe(true);
    expect(summary.injected.map((x) => (x.variant ? `${x.kind}/${x.variant}` : x.kind))).toEqual([
      "manual-file-missing",
      "lost-leading-zeros",
      "duplicate-code",
      "near-duplicate-code/case",
      "near-duplicate-code/full-width digit",
      "formula-like-text",
      "ambiguous-model/Unknown",
      "ambiguous-model/make only",
      "missing-photos",
      "bidi-file-name",
      "invalid-support-email",
      "non-dialable-phone",
      "unsafe-file-link",
      "unsafe-file-link",
      "zip-bomb",
    ]);
    // The summary on disk keeps the hostile name as an escape, never the raw control character.
    const text = readFileSync(path.join(batchDir, SUMMARY_FILE), "utf8");
    expect(text).not.toContain(RLO);
    expect(text).toContain("\\u202E");
    expect(JSON.parse(text)).toEqual(summary);
    expect(summaryJson({ name: `IMG_1${RLO}fdp.jpg` })).toBe('{\n  "name": "IMG_1\\u202Efdp.jpg"\n}\n');
  });

  it("breaks unit numbers: zeros lost (a numeric cell), a duplicate, and near-duplicates by case and by width", async () => {
    const { batchDir, summary } = await dirty();
    const intake = await workbookOf(batchDir);
    const ws = await listSheet(at(batchDir, summary.list.file));
    const listCodes = Array.from({ length: 25 }, (_, i) => ws.getCell(i + 2, 1).value);

    const lost = injected(summary, "lost-leading-zeros");
    expect(lost.was).toMatch(/^0\d+$/);
    expect(lost.code).toBe(String(Number(lost.was)));
    expect(listCodes.filter((v) => typeof v !== "string")).toEqual([Number(lost.code)]);
    const numeric = intake.assets.filter((a) => a.numeric["asset.code"]);
    expect(numeric.map((a) => a.values["asset.code"])).toEqual([lost.code]);

    const dup = injected(summary, "duplicate-code");
    expect(byCode(intake, dup.code)).toHaveLength(2);
    expect(listCodes.filter((v) => v === dup.code)).toHaveLength(2);

    for (const code of ["EX-1", "ex-1", WIDE_ONE]) {
      expect(byCode(intake, code), code).toHaveLength(1);
      expect(listCodes.filter((v) => v === code), code).toHaveLength(1);
    }
    expect(new Set(["EX-1", "ex-1", WIDE_ONE].map(nearKey)).size).toBe(1);
    // ex-1 has no photo folder of its own: on Windows it would be EX-1's.
    expect(readdirSync(path.join(batchDir, "inbox", "Photos"))).not.toContain("ex-1");
  });

  it("breaks names and models: a description starting with =, an Unknown model and a make with no model", async () => {
    const { batchDir, summary } = await dirty();
    const intake = await workbookOf(batchDir);
    const ws = await listSheet(at(batchDir, summary.list.file));
    const rowOf = (code) => {
      for (let r = 2; r <= 26; r++) if (String(ws.getCell(r, 1).value) === code) return ws.getRow(r);
      throw new Error(`No list row for ${code}`);
    };

    const formula = injected(summary, "formula-like-text");
    expect(formula.value).toMatch(/^=/);
    expect(rowOf(formula.code).getCell(2).value).toBe(formula.value);
    const [held] = byCode(intake, formula.code);
    expect(held.values["asset.name"]).toBeNull();
    expect(intake.issues.some((i) => i.key === "asset.name" && i.kind === "held-back")).toBe(true);

    const unknown = injected(summary, "ambiguous-model", "Unknown");
    expect(rowOf(unknown.code).getCell(4).value).toBe("Unknown");
    expect(byCode(intake, unknown.code)[0].values["asset.model"]).toBe("Not sure");

    const makeOnly = injected(summary, "ambiguous-model", "make only");
    expect(rowOf(makeOnly.code).getCell(3).value).toBe(makeOnly.list.make);
    expect(rowOf(makeOnly.code).getCell(4).value).toBeNull();
    const [vague] = byCode(intake, makeOnly.code);
    expect(vague.values["asset.model"]).toBeNull();
    expect(vague.values["asset.notes"].split("\n")).toContain(`Make on their list: ${makeOnly.list.make}`);
  });

  it("breaks files: photos that never came, a manual that never came, a photo name with a right-to-left override", async () => {
    const { batchDir, summary } = await dirty();
    const intake = await workbookOf(batchDir);
    const folders = readdirSync(path.join(batchDir, "inbox", "Photos"));

    const missing = injected(summary, "missing-photos");
    expect(missing.codes.length).toBeGreaterThanOrEqual(2);
    for (const code of missing.codes) {
      expect(folders, code).not.toContain(code);
      expect(byCode(intake, code)[0].values["asset.photo"]).toBe("In Photos folder");
    }

    const manual = injected(summary, "manual-file-missing");
    expect(readdirSync(path.join(batchDir, "inbox", "Model documents"))).not.toContain(manual.model);
    expect(intake.models.find((m) => m.values["model.name"] === manual.model).values["model.manual"]).toBe(manual.file);

    const bidi = injected(summary, "bidi-file-name");
    expect(bidi.path).toContain(RLO);
    if (bidi.created) expect(existsSync(at(batchDir, bidi.path))).toBe(true);
    else expect(bidi.refused).toMatch(/refused/);
  });

  it("breaks the CALL SHEET and FILES & NOTES: a bad support email, a phone with words, javascript: and file:// links", async () => {
    const { batchDir, summary } = await dirty();
    const intake = await workbookOf(batchDir);
    const cv = intake.company.values;
    expect(cv["company.support_email"]).toBe(injected(summary, "invalid-support-email").value);
    expect(isEmail(cv["company.support_email"])).toBe(false);
    expect(cv["company.support_phone"]).toBe(injected(summary, "non-dialable-phone").value);
    expect(telHref(cv["company.support_phone"])).toBeFalsy();
    const links = summary.injected.filter((x) => x.kind === "unsafe-file-link").map((x) => x.value);
    expect(links).toEqual(["javascript:alert(document.domain)", "file:///C:/Users/Public/Documents/manual.pdf"]);
    expect(intake.files.map((f) => f.values["file.name"])).toEqual(expect.arrayContaining(links));
  });

  it("writes inbox\\Company\\bomb.xlsx: a valid ZIP whose sheet declares 2 KB and inflates past 120 MB", async () => {
    const { batchDir, summary } = await dirty();
    const bomb = injected(summary, "zip-bomb");
    expect(bomb).toMatchObject({ created: true, path: BOMB.path, part: BOMB.part, declared_bytes: 2048 });
    const buf = readFileSync(at(batchDir, BOMB.path));
    expect(buf.length).toBe(bomb.bytes);
    expect(buf.length).toBeLessThan(1024 * 1024);
    const entries = listZip(buf);
    expect(entries.map((e) => e.name)).toEqual(expect.arrayContaining(["[Content_Types].xml", "xl/workbook.xml", BOMB.part]));
    expect(entries.reduce((n, e) => n + e.size, 0)).toBeLessThan(10_000);
    const sheet = entries.find((e) => e.name === BOMB.part);
    expect(sheet.size).toBe(2048);
    const real = await inflatePart(buf, sheet);
    expect(real.bytes).toBe(bomb.inflates_to_bytes);
    expect(real.bytes).toBeGreaterThan(120e6);
    expect(real.crc).toBe(sheet.crc);
  });

  it("builds the bomb from one repeated deflate block, with every other part and the real CRC intact", async () => {
    const b = buildWorkbookBomb({ declaredBytes: 100, chunkBytes: 4096, chunks: 3 });
    const entries = listZip(b.bytes);
    for (const e of entries.filter((x) => x.name !== BOMB.part)) {
      const real = await inflatePart(b.bytes, e);
      expect([real.bytes, real.crc], e.name).toEqual([e.size, e.crc]);
    }
    const sheet = entries.find((e) => e.name === BOMB.part);
    expect(sheet.size).toBe(100);
    const real = await inflatePart(b.bytes, sheet);
    expect(real.bytes).toBe(b.inflatedBytes);
    expect(real.bytes).toBeGreaterThan(3 * 4096);
    expect(real.crc).toBe(sheet.crc);
  });

  it("makes the kit ask the customer about injected problems only; every other machine is still a draft", async () => {
    const { out, batchDir, summary } = await dirty();
    const intake = await workbookOf(batchDir);
    const upload = await listUpload(path.join(batchDir, "inbox"));
    const prepared = JSON.parse(readFileSync(path.join(batchDir, "prepared.json"), "utf8"));
    const result = assessIntake(intake, { upload, prepared });
    // Held back: the duplicate pair, EX-1 / ex-1, its full-width look-alike, the number that lost its zeros, and the
    // name held back as a formula.
    expect(result.summary.draftImportable).toBe(25 - 7);

    const codes = new Set([
      injected(summary, "lost-leading-zeros").code,
      injected(summary, "duplicate-code").code,
      ...injected(summary, "near-duplicate-code", "case").codes,
      ...injected(summary, "near-duplicate-code", "full-width digit").codes,
      injected(summary, "formula-like-text").code,
      ...summary.injected.filter((x) => x.kind === "ambiguous-model").map((x) => x.code),
    ]);
    const links = summary.injected.filter((x) => x.kind === "unsafe-file-link").map((x) => x.value);
    const isInjected = (r) => {
      if (r.level === "company") return ["company.support_email", "company.support_phone"].includes(r.key);
      if (r.level === "asset") return codes.has(String(r.ref));
      if (r.level === "model") return r.ref === injected(summary, "manual-file-missing").model;
      return [...links, "bomb.xlsx", RLO, "U+202E"].some((s) => String(r.ref).includes(s));
    };
    const customer = allReasons(result).filter((r) => r.who === "customer");
    expect(customer.filter((r) => !isInjected(r))).toEqual([]);
    expect(customer.map((r) => r.code)).toEqual(expect.arrayContaining(["duplicate-code", "code-lookalike", "code-number", "support-email-invalid"]));

    const root = tempDir("dirty-check");
    cpSync(out, root, { recursive: true });
    const { run } = await checkBatch(DIRTY.company, { root, checkedAt: CHECKED_AT });
    expect(run.summary).toMatchObject({ total: 25, draftImportable: 18 });
    expect(run.items.customer).toBeGreaterThan(0);
    expect(run.manifest).toMatchObject({ written: true, valid: true });
  });
});

describe("a concierge package (--concierge: 25 machines, many, CSV list)", () => {
  const CONCIERGE = { company: "Synthetic Concierge 25", assets: 25, shape: "many", seed: 25, list: "csv", concierge: true, compact: true };
  const concierge = () => generated("concierge", CONCIERGE);

  it("injects each problem once, names what should catch it, and never combines with --dirty", async () => {
    const { summary } = await concierge();
    expect(summary.concierge).toBe(true);
    expect(summary.injected.map((x) => x.kind)).toEqual([
      "wrong-manual",
      "unavailable-link",
      "applicability-unsure",
      "serial-needed",
      "missing-photo",
      "ambiguous-model",
      "duplicate-code",
      "invalid-person-email",
      "invalid-approver-email",
      "invalid-unit-support",
    ]);
    expect(injected(summary, "unavailable-link").url).toMatch(new RegExp(`^https://${INVALID_LINK_HOST.replace(/\./g, "\.")}/`));
    for (const kind of ["wrong-manual", "unavailable-link"]) expect(injected(summary, kind).caught_by, kind).toMatch(/group's review/);
    expect(() => planBatch({ ...CONCIERGE, dirty: true })).toThrow(/pick one/);
    expect(() => planBatch({ ...CONCIERGE, assets: MIN_CONCIERGE_ASSETS - 1 })).toThrow(/at least 12/);
    // Without the flag, nothing changes: the same plan as a package that never heard of it.
    const { concierge: _flag, ...plain } = CONCIERGE;
    expect(JSON.stringify(planBatch(plain))).toBe(JSON.stringify(planBatch({ ...plain, concierge: false })));
  });

  it("draws the wrong manual as the other model's: its title page names that model", async () => {
    const { batchDir, summary } = await concierge();
    const wrong = injected(summary, "wrong-manual");
    const doc = await PDFDocument.load(readFileSync(at(batchDir, `inbox/Model documents/${wrong.model}/${wrong.file}`)), { updateMetadata: false });
    expect(doc.getTitle().startsWith(`${wrong.drawn_as} `), doc.getTitle()).toBe(true);
  });

  it("makes the kit ask the customer exactly their six questions, and raise nothing for the wrong manual or the dead link", async () => {
    const { out, summary } = await concierge();
    const root = tempDir("concierge-check");
    cpSync(out, root, { recursive: true });
    const { run } = await checkBatch(CONCIERGE.company, { root, checkedAt: CHECKED_AT });
    expect(run.items.customer).toBe(6);
    const todo = readFileSync(path.join(companyDir(CONCIERGE.company, root), "batch-1", "check", "to-do.md"), "utf8");
    const ask = todo.slice(todo.indexOf("## Ask the customer"), todo.indexOf("## Your work"));
    expect(ask).toContain(injected(summary, "invalid-approver-email").value);
    expect(ask).toContain(injected(summary, "invalid-person-email").value);
    expect(ask).toContain(`${injected(summary, "invalid-unit-support").code} (row`);
    expect(ask).toContain(`${injected(summary, "serial-needed").code} (row`);
    expect(ask).toContain(`(${injected(summary, "duplicate-code").code}, ${injected(summary, "duplicate-code").code};`);
    expect(ask).toContain(`${injected(summary, "ambiguous-model").code} (`);
    const work = todo.slice(todo.indexOf("## Your work"), todo.indexOf("## Warnings"));
    expect(work).toContain(`${injected(summary, "applicability-unsure").model}: check whether the manual changes by year or serial.`);
    expect(work).toContain(`${injected(summary, "missing-photo").code}: no photos in inbox\\Photos\\`);
    expect(todo).not.toMatch(/example\.invalid/);
  });
});

describe("the committed fixtures (scripts/onboarding/fixtures)", () => {
  const fresh = () =>
    once("fixtures", async () => {
      const dir = tempDir("fixtures");
      return { dir, written: await writeFixtures({ dir }) };
    });

  it("are what the generator writes now: the same files, list, prepared.json, summary, workbook, PDFs and photos", async () => {
    const { dir, written } = await fresh();
    expect(written.map((w) => w.name)).toEqual(FIXTURES.map((f) => f.name));
    const stale = "regenerate them: node scripts/onboarding/synthetic.mjs --fixtures";
    for (const { name, summary } of written) {
      expect(filesOf(path.join(FIXTURES_DIR, name)), `${name}: ${stale}`).toEqual(filesOf(path.join(dir, name)));
      const [a, b] = [FIXTURES_DIR, dir].map((root) => path.join(companyDir(summary.company, path.join(root, name)), "batch-1"));
      const text = (d, rel) => readFileSync(at(d, rel), "utf8");
      // The generator's own text, exactly (the welcome email is the kit's: it follows the kit's templates).
      for (const rel of [summary.list.file, "prepared.json"].filter((r) => /\.(csv|json)$/.test(r))) expect(text(a, rel), `${name} ${rel}: ${stale}`).toBe(text(b, rel));
      const noBytes = (s) => ({ ...s, files: { ...s.files, bytes: null } });
      expect(noBytes(JSON.parse(text(a, SUMMARY_FILE))), `${name}: ${stale}`).toEqual(noBytes(summary));
      // ZIP, JPEG bytes may differ between zlib and libjpeg builds: compare what they hold.
      expect(valuesOf(await workbookOf(a)), `${name}: ${stale}`).toEqual(valuesOf(await workbookOf(b)));
      if (summary.list.format === "xlsx") {
        const [la, lb] = await Promise.all([a, b].map((d) => readFleetExport(readFileSync(at(d, summary.list.file)), { file: path.basename(summary.list.file) })));
        expect(la.assets.map((x) => x.values)).toEqual(lb.assets.map((x) => x.values));
      }
      const files = filesOf(b);
      for (const rel of files.filter(isPdf)) {
        const [pa, pb] = await Promise.all([a, b].map((d) => PDFDocument.load(readFileSync(at(d, rel)), { updateMetadata: false })));
        expect([pa.getPageCount(), pa.getTitle()], rel).toEqual([pb.getPageCount(), pb.getTitle()]);
      }
      for (const rel of files.filter(isPhoto)) {
        const [ma, mb] = await Promise.all([a, b].map((d) => sharp(readFileSync(at(d, rel))).metadata()));
        expect([ma.width, ma.height, ma.orientation], rel).toEqual([mb.width, mb.height, mb.orientation]);
      }
    }
  });

  it("stay small and harmless to commit: photos ≤ 40 KB, PDFs ≤ 20 KB, no bomb, no to-send folder", () => {
    for (const { name } of FIXTURES) {
      const root = path.join(FIXTURES_DIR, name);
      const files = filesOf(root);
      expect(files.length).toBeGreaterThan(10);
      for (const rel of files) {
        const size = statSync(at(root, rel)).size;
        if (/\.jpe?g$/i.test(rel)) expect(size, rel).toBeLessThanOrEqual(40 * 1024);
        if (/\.pdf$/i.test(rel)) expect(size, rel).toBeLessThanOrEqual(20 * 1024);
      }
      expect(files.filter((rel) => rel.includes("/to-send/") || rel.endsWith("bomb.xlsx"))).toEqual([]);
    }
  });

  it("check like real batches: clean-12 imports all 12 as drafts, messy-12 holds back its seven broken machines", async () => {
    for (const { name, company, assets, dirty: isDirty } of FIXTURES) {
      const root = tempDir(`${name}-check`);
      cpSync(path.join(FIXTURES_DIR, name), root, { recursive: true });
      const { run } = await checkBatch(company, { root, checkedAt: CHECKED_AT });
      expect(run.summary.total, name).toBe(assets);
      expect(run.summary.draftImportable, name).toBe(isDirty ? assets - 7 : assets);
      expect(run.items.customer > 0, name).toBe(isDirty);
      expect(run.manifest, name).toMatchObject({ written: true, valid: true });
    }
  });
});

describe("where it writes, and what it refuses", () => {
  it("refuses an --out that is relative, in the repository, in OneDrive or in the real customer folder", () => {
    const ok = path.join(os.tmpdir(), "mulemark-synthetic-ok");
    expect(assertSafeOut(ok)).toBe(ok);
    expect(() => assertSafeOut(undefined)).toThrow(/--out=/);
    expect(() => assertSafeOut(path.join("relative", "folder"))).toThrow(/absolute/);
    expect(() => assertSafeOut(REPO)).toThrow(/inside the repository/);
    expect(() => assertSafeOut(path.join(FIXTURES_DIR, "x"))).toThrow(/inside the repository/);
    expect(() => assertSafeOut(path.join(os.tmpdir(), "OneDrive - Example", "x"))).toThrow(/OneDrive/);
    expect(() => assertSafeOut(path.join(PATHS.privateRoot, "synthetic"))).toThrow(/real customer folder/);
    const was = process.env.OneDrive;
    process.env.OneDrive = path.join(os.tmpdir(), "synced-drive");
    try {
      expect(() => assertSafeOut(path.join(os.tmpdir(), "synced-drive", "x"))).toThrow(/OneDrive/);
    } finally {
      if (was === undefined) delete process.env.OneDrive;
      else process.env.OneDrive = was;
    }
  });

  it("refuses options it can't honour, before writing anything", async () => {
    const out = tempDir("options");
    const cases = [
      [{ assets: 0 }, /--assets/],
      [{ assets: MAX_ASSETS + 1 }, /--assets/],
      [{ assets: 2.5 }, /--assets/],
      [{ shape: "few" }, /--shape/],
      [{ list: "xls" }, /--list/],
      [{ seed: "seven" }, /--seed/],
      [{ dirty: true, assets: MIN_DIRTY_ASSETS - 1 }, /--dirty needs at least 12/],
      [{ company: "!!!" }, /--company/],
    ];
    for (const [options, message] of cases) await expect(generateBatch({ out, ...options })).rejects.toThrow(message);
    expect(readdirSync(out)).toEqual([]);
  });

  it("never overwrites a batch it already wrote", async () => {
    const out = tempDir("twice");
    await generateBatch({ out, assets: 2, seed: 1, compact: true });
    await expect(generateBatch({ out, assets: 2, seed: 1, compact: true })).rejects.toThrow(/already exists/);
  });

  it("runs from the command line: refuses unknown arguments and the repository, and writes a package elsewhere", () => {
    const node = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, encoding: "utf8" });
    const bad = node("--bogus");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('Unknown argument "--bogus"');
    const inside = path.join(REPO, "synthetic-out-test");
    const refused = node(`--out=${inside}`, "--assets=3");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("inside the repository");
    expect(existsSync(inside)).toBe(false);
    const out = tempDir("cli");
    const ok = node(`--out=${out}`, "--assets=3", "--seed=2", "--compact", "--company", "Synthetic CLI Rentals");
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('"assets": 3');
    expect(ok.stdout).toContain("onboard:check");
    expect(existsSync(path.join(companyDir("Synthetic CLI Rentals", out), "batch-1", SUMMARY_FILE))).toBe(true);
  });
});
