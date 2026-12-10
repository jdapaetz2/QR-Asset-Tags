/**
 * Engineering Phase E3 — Mulemark's trackers (kit 2.1 since E5B). Plain Excel-2007 formulas with cached results; no
 * macros, no links; Arial; byte-reproducible (normalizeOoxml with the kit's fixed date).
 *
 *   tag order (tagOrderXlsx)          the tag-production handoff for one released launch version. The batch tool's
 *                                     `tags` command writes it as tags\<label>\tag-order-<label>.xlsx from the version's
 *                                     manifest, with the approval record, version and dates already filled in: you
 *                                     type only the queue dates (proof → printed proof scanned → ordered → shipped →
 *                                     delivered), which `status` reads. The kit carries a blank copy.
 *   pilot verification (verification*) the go-live checklist (docs/ONBOARDING_OPERATIONS_RUNBOOK.md §8): 11 lines, each
 *                                     with its source, the evidence to record, who checked it and when. `tags` writes
 *                                     check\pilot-verification.xlsx once per batch; people fill it; `status` reads it. A
 *                                     SIMULATED sheet never counts, and a screenshot never closes a physical line.
 *   baseline (baselineXlsx)           observed numbers only, at day 7 and day 30 (no estimates, no ROI), with the
 *                                     read-only queries that produce them (BASELINE_QUERIES).
 */
import { createRequire } from "node:module";

import { BRAND, KIT, OFFICE_FONT } from "./kit-config.mjs";
import { toCsv } from "./csv.mjs";
import { normalizeOoxml } from "./zip.mjs";

const require = createRequire(import.meta.url);
const ExcelJS = require("exceljs");

const argb = (hex) => `FF${hex}`;
const font = (o = {}) => ({ name: OFFICE_FONT, size: 10, color: { argb: argb(BRAND.iron) }, ...o });
const solid = (hex) => ({ type: "pattern", pattern: "solid", fgColor: { argb: argb(hex) } });
/** E5B: a row tall enough for the 14 pt title, and the italic note under it aligned to the top of its row. */
const TITLE_ROW_HEIGHT = 22;
const NOTE_ALIGNMENT = { wrapText: true, vertical: "top" };

function newBook(title) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Mulemark";
  wb.lastModifiedBy = "Mulemark";
  wb.created = KIT.fixedDate;
  wb.modified = KIT.fixedDate;
  wb.title = title;
  wb.calcProperties.fullCalcOnLoad = true;
  return wb;
}

function headerRow(ws, row, labels, widths) {
  labels.forEach((label, i) => {
    const cell = ws.getCell(row, i + 1);
    cell.value = label;
    cell.font = font({ bold: true });
    cell.fill = solid(BRAND.bone);
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = { bottom: { style: "thin", color: { argb: argb(BRAND.iron200) } } };
    if (widths?.[i]) ws.getColumn(i + 1).width = widths[i];
  });
  ws.getRow(row).height = 30;
}

const list = (ws, ref, values, strict = true) =>
  ws.dataValidations.add(ref, {
    type: "list",
    allowBlank: true,
    formulae: [`"${values.join(",")}"`],
    showErrorMessage: strict,
    errorStyle: "warning",
    errorTitle: "Not one of the choices",
    error: "Pick from the list, or choose Yes to keep your own answer.",
  });

/** A date typed in a sheet, read back as YYYY-MM-DD (or null; a cell holding an invalid date is no date). */
export function cellDate(value) {
  const text = typeof value === "object" && value && !(value instanceof Date) && "result" in value ? value.result : value;
  if (text instanceof Date) return Number.isNaN(text.getTime()) ? null : text.toISOString().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text ?? "").trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

const cellText = (value) => {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object" && "richText" in value) return value.richText.map((r) => r.text).join("");
  if (typeof value === "object" && "result" in value) return String(value.result ?? "");
  if (typeof value === "object" && "text" in value) return String(value.text);
  return String(value);
};

// ------------------------------------------------------------------------------------------------ tag order

/** TAGS columns: the `tags` manifest's own (lib/onboarding/batch/launch.ts ManifestRow) plus the handoff checks. */
export const TAG_MANIFEST_COLUMNS = [
  "asset_code",
  "asset_name",
  "make",
  "model",
  "short_code",
  "url",
  "svg_file",
  "png_file",
  "size",
  "material",
  "mounting",
  "ship_to",
  "quantity",
  "artwork_ready",
  "manufacture_authorized",
  "test",
  "problems",
];
export const HANDOFF_EXTRA_COLUMNS = ["proof_checked", "first_article_scan_ok", "handoff_notes"];
export const TAG_COLUMNS = [...TAG_MANIFEST_COLUMNS, ...HANDOFF_EXTRA_COLUMNS];

/** The queue dates a person types on HANDOFF; `status` reads them (stage 10's step). */
export const QUEUE_DATES = [
  ["proof", "Proof approved on"],
  ["proof_scan", "Printed proof scanned with a phone on"],
  ["ordered", "Ordered on"],
  ["shipped", "Shipped on"],
  ["delivered", "Delivered on"],
];

/** HANDOFF rows: [label, kind, key in the values `tags` passes]. "typed" rows are filled by a person. */
export const HANDOFF_FIELDS = [
  ["Company", "text", "company"],
  ["Batch", "text", "batch"],
  ["Content version", "text", "version"],
  ["Approval record", "text", "approval"],
  ["Approved on", "date", "approvedOn"],
  ["Released on", "date", "releasedOn"],
  ["Tags in this run", "count"],
  ["Artwork ready (decoded to the exact URL)", "ready"],
  ["TEST files (never manufactured)", "text", "test"],
  ["Who puts the tags on", "text", "installer"],
  ["Ship to", "text", "shipTo"],
  ["Delivery contact", "text", "contact"],
  ["Tag size", "text", "size"],
  ["Material", "text", "material"],
  ["Mounting", "text", "mounting"],
  ["QR generator", "text", "generator"],
  // The manufacture and shipping queue (docs/phase-e/LAUNCH_APPROVAL.md): artwork ready → proof → the printed proof
  // scanned with a phone (an independent check; it records one scan) → ordered → shipped → delivered.
  ["Artwork ready on (tags command)", "date", "artworkReadyOn"],
  ...QUEUE_DATES.map(([, label]) => [label, "typed-date"]),
  ["Notes", "typed-text"],
];

const yesNo = (v) => (v === true ? "Yes" : v === false ? "No" : (v ?? ""));

/**
 * The tag order for one released version: HANDOFF (the version's facts, then the queue dates to type) and TAGS (one
 * row per tag, from the manifest). values: { company, batch, version, approval, approvedOn, releasedOn, test,
 * installer, shipTo, contact, size, material, mounting, generator, artworkReadyOn }; rows: the manifest's rows. With
 * neither, the kit's blank copy.
 */
export async function tagOrderXlsx(values = {}, rows = []) {
  const wb = newBook("Mulemark tag order");
  const h = wb.addWorksheet("HANDOFF", { properties: { tabColor: { argb: argb(BRAND.brass) } } });
  h.getColumn(1).width = 40;
  h.getColumn(2).width = 52;
  h.getCell("A1").value = "Tag order";
  h.getCell("A1").font = font({ size: 14, bold: true });
  h.getRow(1).height = TITLE_ROW_HEIGHT;
  h.getCell("A2").value = "Only machines the customer approved and the release published. The tags command fills this in from the version's manifest; type only the queue dates below, as they happen.";
  h.getCell("A2").font = font({ italic: true, color: { argb: argb(BRAND.iron600) } });
  h.getCell("A2").alignment = NOTE_ALIGNMENT;
  h.mergeCells("A2:B2");
  h.getRow(2).height = 40;   // two lines of note across A:B
  HANDOFF_FIELDS.forEach(([label, kind, key], i) => {
    const r = 4 + i;
    h.getCell(r, 1).value = label;
    h.getCell(r, 1).font = font({ bold: true });
    const cell = h.getCell(r, 2);
    cell.font = font();
    cell.border = { bottom: { style: "thin", color: { argb: argb(BRAND.iron200) } } };
    if (kind === "date" || kind === "typed-date") cell.numFmt = "yyyy-mm-dd";
    else if (kind === "text" || kind === "typed-text") cell.numFmt = "@";
    if (kind.startsWith("typed")) cell.fill = solid("FFF8E1");
    if (kind === "count") {
      cell.value = { formula: "COUNTA(TAGS!$A$2:$A$1001)", result: rows.length };
      cell.fill = solid(BRAND.bone);
    }
    if (kind === "ready") {
      cell.value = { formula: 'COUNTIF(TAGS!$N$2:$N$1001,"Yes")', result: rows.filter((x) => x.artwork_ready).length };
      cell.fill = solid(BRAND.bone);
    }
    const v = key ? values[key] : undefined;
    if (v !== undefined && v !== null && v !== "") cell.value = kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(`${v}T00:00:00Z`) : String(v === true ? "Yes" : v === false ? "No" : v);
  });
  const t = wb.addWorksheet("TAGS");
  headerRow(t, 1, TAG_COLUMNS, TAG_COLUMNS.map((c) => (c === "url" ? 40 : c === "asset_name" || c === "problems" || c === "handoff_notes" ? 26 : c === "svg_file" || c === "png_file" ? 30 : 14)));
  t.getColumn(1).numFmt = "@";
  rows.forEach((row, i) => {
    TAG_MANIFEST_COLUMNS.forEach((c, j) => {
      const v = row[c];
      const cell = t.getCell(i + 2, j + 1);
      cell.value = Array.isArray(v) ? v.join("; ") : typeof v === "boolean" ? yesNo(v) : (v ?? null);
      cell.font = font();
      if (c === "asset_code" || c === "short_code") cell.numFmt = "@";
    });
  });
  const extra = TAG_MANIFEST_COLUMNS.length;
  const col = (n) => String.fromCharCode(64 + n);
  list(t, `${col(extra + 1)}2:${col(extra + 2)}1001`, ["Yes", "No"]);
  t.views = [{ state: "frozen", ySplit: 1, xSplit: 1 }];
  return normalizeOoxml(Buffer.from(await wb.xlsx.writeBuffer()), { date: KIT.fixedDate });
}

export function tagOrderCsv() {
  return toCsv(TAG_COLUMNS, [], { mode: "machine" });
}

/** What a tag order's HANDOFF says: the queue dates typed so far, who puts the tags on, and the notes. */
export async function readTagOrder(bytes) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const h = wb.getWorksheet("HANDOFF");
  const out = { proof: null, proof_scan: null, ordered: null, shipped: null, delivered: null, installer: null, notes: null };
  if (!h) return out;
  const byLabel = new Map(QUEUE_DATES.map(([key, label]) => [label, key]));
  for (let r = 1; r <= 60; r++) {
    const label = cellText(h.getCell(r, 1).value).trim();
    if (byLabel.has(label)) out[byLabel.get(label)] = cellDate(h.getCell(r, 2).value);
    if (label === "Who puts the tags on") out.installer = cellText(h.getCell(r, 2).value).trim() || null;
    if (label === "Notes") out.notes = cellText(h.getCell(r, 2).value).trim() || null;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ pilot verification

/** The pilot launch verification lines (runbook §8). physical: only a named person at the machine can close it. */
export const VERIFICATION_LINES = [
  { n: 1, check: "The invited Administrator signed in", source: "Owner console › Organizations › Users", evidence: "Their status shows active" },
  { n: 2, check: "Roles are right", source: "Owner console › Users, against the CALL SHEET", evidence: "Each person's role matches" },
  { n: 3, check: "Company contact is right", source: "Owner console › Settings, against the CALL SHEET", evidence: "Support phone and email as agreed" },
  { n: 4, check: "Notifications reach the mailbox", source: "The customer's reply", evidence: "They confirm the test report's email arrived (or say where it went)" },
  { n: 5, check: "One labelled test event", source: "A damage report from one live page", evidence: "Titled TEST – Mulemark go-live check, no action needed; its id (left out of the baseline)" },
  { n: 6, check: "Nothing sent from staging", source: "Staging's dry-run log line, if staging was used", evidence: "The log line, or Not applicable" },
  { n: 7, check: "Pages and manuals match the equipment", source: "Release output and a phone", evidence: "Version released as approved; 3 pages checked on a phone" },
  { n: 8, check: "The exact QR files decode", source: "The tags command (manifest)", evidence: "Every SVG and PNG decoded to its exact URL" },
  { n: 9, check: "Where tags go is approved", source: "A named person at the customer", evidence: "Their name and the date", physical: true },
  { n: 10, check: "A sample physical tag scanned", source: "A person at the machine, and the app's scan record", evidence: "Who scanned it, the unit number and the time", physical: true },
  { n: 11, check: "Remaining unknowns disclosed", source: "The sent go-live email (04)", evidence: "Machines not live, and why, are named" },
];

export const VERIFICATION_RESULTS = ["Pass", "Fail", "Not yet", "Not applicable"];
export const VERIFICATION_COLUMNS = ["#", "Check", "Source", "Evidence to record", "Result", "Evidence", "Checked by", "Checked on"];
const FIRST_LINE_ROW = 9;

/**
 * The pilot verification sheet. values: { company, batch, version, mode ("REAL" | "SIMULATED"), prefill: { [n]:
 * { result, evidence, by, on } } }. The tool prefills only what it verified itself (line 8, the decode).
 */
export async function verificationXlsx(values = {}) {
  const wb = newBook("Mulemark pilot launch verification");
  const ws = wb.addWorksheet("VERIFICATION", { properties: { tabColor: { argb: argb(BRAND.brass) } } });
  ws.getCell("A1").value = "Pilot launch verification";
  ws.getCell("A1").font = font({ size: 14, bold: true });
  ws.getRow(1).height = TITLE_ROW_HEIGHT;
  ws.getCell("A2").value = "One line at a time, with its evidence. Lines 9 and 10 need a named person at the machine: a screenshot never closes them. A SIMULATED sheet never counts.";
  ws.getCell("A2").font = font({ italic: true, color: { argb: argb(BRAND.iron600) } });
  ws.getCell("A2").alignment = NOTE_ALIGNMENT;
  ws.mergeCells("A2:H2");
  ws.getRow(2).height = 30;
  const facts = [
    ["Company", values.company],
    ["Batch", values.batch],
    ["Content version", values.version],
    ["Mode", values.mode ?? ""],
  ];
  facts.forEach(([label, v], i) => {
    ws.getCell(3 + i, 2).value = label;
    ws.getCell(3 + i, 2).font = font({ bold: true });
    ws.getCell(3 + i, 3).value = v ?? null;
    ws.getCell(3 + i, 3).font = font();
    ws.getCell(3 + i, 3).numFmt = "@";
  });
  list(ws, "C6", ["REAL", "SIMULATED"]);
  headerRow(ws, FIRST_LINE_ROW - 1, VERIFICATION_COLUMNS, [5, 34, 34, 40, 14, 40, 20, 14]);
  for (const line of VERIFICATION_LINES) {
    const r = FIRST_LINE_ROW + line.n - 1;
    const pre = values.prefill?.[line.n] ?? {};
    ws.getCell(r, 1).value = line.n;
    ws.getCell(r, 2).value = line.physical ? `${line.check} (needs a person)` : line.check;
    ws.getCell(r, 3).value = line.source;
    ws.getCell(r, 4).value = line.evidence;
    ws.getCell(r, 5).value = pre.result ?? null;
    ws.getCell(r, 6).value = pre.evidence ?? null;
    ws.getCell(r, 7).value = pre.by ?? null;
    ws.getCell(r, 8).value = pre.on ? new Date(`${pre.on}T00:00:00Z`) : null;
    ws.getCell(r, 8).numFmt = "yyyy-mm-dd";
    for (const c of [5, 6, 7, 8]) ws.getCell(r, c).fill = solid("FFF8E1");
    // Every cell of the line in Arial, top-aligned, so the number sits beside its check.
    for (let c = 1; c <= VERIFICATION_COLUMNS.length; c++) {
      ws.getCell(r, c).font = font();
      ws.getCell(r, c).alignment = { wrapText: true, vertical: "top" };
    }
    ws.getRow(r).height = 30;
  }
  list(ws, `E${FIRST_LINE_ROW}:E${FIRST_LINE_ROW + VERIFICATION_LINES.length - 1}`, VERIFICATION_RESULTS);
  ws.views = [{ state: "frozen", ySplit: FIRST_LINE_ROW - 1 }];
  return normalizeOoxml(Buffer.from(await wb.xlsx.writeBuffer()), { date: KIT.fixedDate });
}

export function verificationCsv() {
  return toCsv(VERIFICATION_COLUMNS, VERIFICATION_LINES.map((l) => [String(l.n), l.physical ? `${l.check} (needs a person)` : l.check, l.source, l.evidence, "", "", "", ""]), { mode: "machine" });
}

/** Read a verification sheet: { mode, lines: [{ n, result, evidence, by, on }] }. */
export async function readVerification(bytes) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const ws = wb.getWorksheet("VERIFICATION");
  if (!ws) return { mode: null, lines: [] };
  const mode = cellText(ws.getCell("C6").value).trim().toUpperCase() || null;
  const lines = VERIFICATION_LINES.map((l) => {
    const r = FIRST_LINE_ROW + l.n - 1;
    return { n: l.n, physical: Boolean(l.physical), result: cellText(ws.getCell(r, 5).value).trim() || null, evidence: cellText(ws.getCell(r, 6).value).trim() || null, by: cellText(ws.getCell(r, 7).value).trim() || null, on: cellDate(ws.getCell(r, 8).value) };
  });
  return { mode, lines };
}

// ------------------------------------------------------------------------------------------------ baseline

/** Observed measures, each from a named read-only query (BASELINE_QUERIES) or a batch record. Never an estimate. */
export const BASELINE_MEASURES = [
  ["Onboarding", "Day 0 (everything in)", "CALL SHEET: Everything in"],
  ["Onboarding", "Preview prepared", "launch_dates"],
  ["Onboarding", "Approved", "launch_dates"],
  ["Onboarding", "Live (release finished)", "launch_dates"],
  ["Onboarding", "Working days, Day 0 to preview", "Count by hand (Monday to Friday)"],
  ["Onboarding", "Questions email versions", "check\\run.json (questions_email_version)"],
  ["Onboarding", "Launch versions", "launch_dates (rows)"],
  ["Onboarding", "Hands-on minutes, by activity", "check\\time-log.jsonl (the time command)"],
  ["Onboarding", "Machine time, by command", "check\\run-log.jsonl"],
  ["Use", "Machines live", "machines_live"],
  ["Use", "Scans since go-live", "scans"],
  ["Use", "Live machines scanned at least once", "scans"],
  ["Use", "Damage reports", "submissions"],
  ["Use", "Support requests", "submissions"],
  ["Use", "Return checklists (renters)", "submissions"],
  ["Use", "Return checklists (staff)", "submissions"],
  ["Use", "Outbound inspections (staff)", "submissions"],
  ["Use", "Reports still new after 2 days", "open_reports"],
  ["Use", "Test events left out (ids)", "Verification sheet, line 5"],
];

export async function baselineXlsx() {
  const wb = newBook("Mulemark pilot baseline");
  const ws = wb.addWorksheet("BASELINE", { properties: { tabColor: { argb: argb(BRAND.brass) } } });
  ws.getCell("A1").value = "Pilot baseline (observed only)";
  ws.getCell("A1").font = font({ size: 14, bold: true });
  ws.getRow(1).height = TITLE_ROW_HEIGHT;
  ws.getCell("A2").value = "What the app and the batch records show, at day 7 and day 30 after go-live. Observed numbers only: no estimates, no money, no ROI. Leave the test event out.";
  ws.getCell("A2").font = font({ italic: true, color: { argb: argb(BRAND.iron600) } });
  ws.getCell("A2").alignment = NOTE_ALIGNMENT;
  ws.mergeCells("A2:F2");
  ws.getRow(2).height = 30;
  const facts = [["Company"], ["Content version(s)"], ["Go-live date"]];
  facts.forEach(([label], i) => {
    ws.getCell(3 + i, 1).value = label;
    ws.getCell(3 + i, 1).font = font({ bold: true });
    ws.getCell(3 + i, 2).fill = solid("FFF8E1");
    ws.getCell(3 + i, 2).font = font();
  });
  headerRow(ws, 7, ["Area", "Measure", "Source (query or record)", "Day 7", "Day 30", "Notes"], [20, 38, 38, 14, 14, 30]);
  BASELINE_MEASURES.forEach(([area, measure, source], i) => {
    const r = 8 + i;
    ws.getCell(r, 1).value = area;
    ws.getCell(r, 2).value = measure;
    ws.getCell(r, 3).value = source;
    for (const c of [4, 5, 6]) ws.getCell(r, c).fill = solid("FFF8E1");
    for (let c = 1; c <= 6; c++) ws.getCell(r, c).font = font();
  });
  ws.views = [{ state: "frozen", ySplit: 7 }];
  return normalizeOoxml(Buffer.from(await wb.xlsx.writeBuffer()), { date: KIT.fixedDate });
}

/**
 * Read-only queries for the baseline (Postgres; run them in the Supabase SQL editor of the target, read-only).
 * Replace :org with the organization's id, :since with the go-live time and :test_ids with the test event's id.
 */
export const BASELINE_QUERIES = `-- Mulemark pilot baseline: read-only queries (kit ${KIT.workbookVersion}). Observed numbers only.
-- Replace :org with the organization id, :since with the go-live time (release finished, UTC),
-- and :test_ids with the labelled test event's id(s) from the verification sheet (line 5).
-- Every statement is a SELECT: nothing here changes data.

-- launch_dates: each launch version's prepared, approved and released times.
select r.label, r.status, r.included_count, r.created_at as prepared_at,
       a.created_at as approved_at, a.approver_kind, r.release_finished_at as live_at
  from public.launch_reviews r
  left join public.launch_approvals a on a.review_id = r.id
 where r.organization_id = :org
 order by r.version;

-- machines_live: public, not archived, with an active tag.
select count(*) filter (where a.public_status = 'public' and a.archived_at is null) as machines_live,
       count(distinct q.asset_id) filter (where q.status = 'active') as machines_with_active_tag
  from public.assets a
  left join public.qr_links q on q.asset_id = a.id
 where a.organization_id = :org;

-- scans: scans since go-live, and live machines scanned at least once.
select count(*) as scans, count(distinct s.asset_id) as machines_scanned
  from public.scan_events s
 where s.organization_id = :org and s.scanned_at >= :since;

-- submissions: by kind and origin since go-live, the test event left out.
select f.form_type, f.submission_origin, count(*) as submissions
  from public.form_submissions f
 where f.organization_id = :org and f.created_at >= :since and not (f.id = any(:test_ids))
 group by f.form_type, f.submission_origin
 order by f.form_type, f.submission_origin;

-- open_reports: damage and support reports still new more than 2 days after they came in.
select count(*) as still_new_after_2_days
  from public.form_submissions f
 where f.organization_id = :org and f.created_at >= :since and not (f.id = any(:test_ids))
   and f.form_type in ('damage_report', 'support_request') and f.status = 'new'
   and f.created_at < now() - interval '2 days';
`;
