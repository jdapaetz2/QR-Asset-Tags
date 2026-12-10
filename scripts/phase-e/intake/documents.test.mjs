/**
 * Engineering Phase E3 — the kit's documents (2.1 since E5B): placeholders, DRAFT marks, no signature lines, no promise
 * the service can't keep, each customer sheet's word budget and single page, Word text equal to the PDF source text,
 * the customer folder holding only what may be sent, MANIFEST.json hashes, no secrets, the ZIP utilities and the
 * private-storage guard (repository and OneDrive).
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { visibleWords } from "../packs/text-policy.mjs";
import { assertPrivateOut } from "./check.mjs";
import { APPROVAL_LINES, CUSTOMER_SHEETS, DRAFT_COMMERCIAL, EMAILS, PLACEHOLDERS, REVIEWED, SCOPE, WHAT_TO_EXPECT, emailReviewNote } from "./documents.mjs";
import { KIT, PATHS, REPO } from "./kit-config.mjs";
import { documentHtml } from "./render-html.mjs";
import { emailDraftText, emailMarkdown } from "./render-docx.mjs";
import { inspectWorkbookZip, normalizeOoxml, readZip, writeZip } from "./zip.mjs";

const KIT_DIR = PATHS.kit;
vi.setConfig({ testTimeout: 30_000 });
const manifest = JSON.parse(readFileSync(path.join(KIT_DIR, "MANIFEST.json"), "utf8"));
const placeholderKeys = new Set(PLACEHOLDERS.map(([k]) => k));
const used = (text) => [...String(text).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}
const docxText = (file) =>
  readZip(readFileSync(file))
    .find((f) => f.name === "word/document.xml")
    .data.toString("utf8")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:tab\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
const blockTexts = (doc) =>
  doc.blocks.flatMap((b) => [b.title, b.subtitle, b.text, ...(b.items ?? []).flatMap((i) => (typeof i === "string" ? [i] : [i.title, i.text, i.caption])), ...(b.rows ?? []).flat(), ...(b.lines ?? []).flat(), ...(b.head ?? [])]).filter(Boolean).map((t) => t.replace(/\*\*/g, ""));
const squash = (s) => s.replace(/\s+/g, " ").trim();
const pdfPages = (file) => (readFileSync(file).toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

describe("email templates and the approval wording", () => {
  it("use only documented placeholders, and every documented one is used", () => {
    const all = new Set();
    for (const e of EMAILS) for (const k of used(emailMarkdown(e))) {
      expect(placeholderKeys.has(k), `${e.file}: {{${k}}}`).toBe(true);
      all.add(k);
    }
    expect([...all].sort()).toEqual([...placeholderKeys].sort());
  });

  it("are six, one per moment of the service, and none asks for an upload link or invents a link", () => {
    expect(EMAILS.map((e) => e.file)).toEqual(["01-welcome", "02-questions", "02-received", "03-preview-ready", "04-live", "05-check-in"]);
    for (const e of EMAILS) {
      expect(/https?:\/\//.test(emailMarkdown(e)), e.file).toBe(false);
      expect(/upload (link|folder)|upload-only|\{\{upload_link\}\}/i.test(JSON.stringify(e.body)), e.file).toBe(false);
    }
  });

  it("keep the welcome short: the three things we need and the next milestone, in 140 words or fewer", () => {
    const welcome = emailDraftText(EMAILS[0]);
    expect(welcome.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(140);
    expect(welcome).toMatch(/equipment list/);
    expect(welcome).toMatch(/30-minute call/);
    expect(welcome).toMatch(/Next: /);
  });

  it("promise nothing the service can't keep: no guarantee, no emergency or round-the-clock response, email never the record", () => {
    const customerText = [...EMAILS.map((e) => `${e.subject}\n${JSON.stringify(e.body)}`), ...CUSTOMER_SHEETS.map((d) => JSON.stringify(d))].join("\n");
    for (const banned of [/24\s*\/\s*7/, /around the clock|round[- ]the[- ]clock/i, /emergency (response|line|support|number)/i, /\bwe guarantee|guaranteed|\bpromise you\b/i, /within \d+ (minutes|hours)/i, /never miss/i])
      expect(banned.test(customerText), String(banned)).toBe(false);
    const received = emailDraftText(EMAILS.find((e) => e.file === "02-received"));
    expect(received).toMatch(/target, not a guarantee/);
    const live = emailDraftText(EMAILS.find((e) => e.file === "04-live"));
    expect(live).toMatch(/not an emergency service/);
    expect(live).toMatch(/delayed or filtered/);
    expect(live).toMatch(/Submissions page in the app is the record/);
    expect(live).toContain("{{notification_line}}");
    expect(emailDraftText(EMAILS.find((e) => e.file === "03-preview-ready"))).toMatch(/Settings › Notifications/);
  });

  it("name the version and the machines in the preview and the go-live email, and keep the check-in to observed counts", () => {
    const preview = emailMarkdown(EMAILS.find((e) => e.file === "03-preview-ready"));
    for (const k of ["content_version", "included_codes_summary", "excluded_note"]) expect(preview).toContain(`{{${k}}}`);
    const live = emailMarkdown(EMAILS.find((e) => e.file === "04-live"));
    for (const k of ["content_version", "live_count", "live_codes_summary", "not_live_note", "tag_status"]) expect(live).toContain(`{{${k}}}`);
    const checkIn = EMAILS.find((e) => e.file === "05-check-in");
    expect(checkIn.when).toMatch(/observed counts only/);
    expect(/saved|hours saved|ROI|\$\d/i.test(JSON.stringify(checkIn.body))).toBe(false);
  });

  it("carry the approval wording in the preview email: approve in the app, or reply \"Approved\" for the owner to record", () => {
    const preview = EMAILS.find((e) => e.file === "03-preview-ready");
    for (const line of APPROVAL_LINES) expect(preview.body).toContain(line);
    expect(emailMarkdown(preview)).toContain("Choose Approve on that page");
    expect(emailMarkdown(preview)).toContain('reply "Approved"');
  });
});

describe("customer files", () => {
  const customerFiles = walk(PATHS.customer).map((f) => path.relative(PATHS.customer, f).split(path.sep).join("/")).sort();

  it("are exactly what may be sent: the four one-page sheets and the list template", () => {
    expect(customerFiles).toEqual(["equipment-list-template.xlsx", ...CUSTOMER_SHEETS.map((d) => `${d.file}.pdf`)].sort());
    expect(CUSTOMER_SHEETS.map((d) => d.id)).toEqual(["what-to-expect", "photos-and-files", "staff-scan", "tag-install"]);
  });

  it("contain no placeholders", () => {
    for (const d of CUSTOMER_SHEETS) {
      expect(used(documentHtml(d)), d.id).toEqual([]);
      expect(used(docxText(path.join(PATHS.internal, `${d.file}.docx`))), d.id).toEqual([]);
    }
  });

  it("keep every sheet picture-first and on one page: at most 220 visible words for what to expect, 140 for the others", () => {
    for (const d of CUSTOMER_SHEETS) {
      expect(visibleWords(documentHtml(d)), d.id).toBeLessThanOrEqual(d === WHAT_TO_EXPECT ? 220 : 140);
      expect(pdfPages(path.join(PATHS.customer, `${d.file}.pdf`)), d.id).toBe(1);
      const steps = d.blocks.filter((b) => b.t === "steps")[0].items;
      expect(steps.length, d.id).toBeGreaterThanOrEqual(4);
      for (const step of steps) expect(step.art, `${d.id} ${step.title}`).toBeTruthy();
    }
    expect(WHAT_TO_EXPECT.blocks.filter((b) => b.t === "steps")[0].items).toHaveLength(5);
  });

  it("never mention an upload, a workbook or folders to the customer, nor a tag fixing method the kit can't know", () => {
    const words = CUSTOMER_SHEETS.map((d) => JSON.stringify(d)).join(" ") + EMAILS.map((e) => `${e.subject} ${JSON.stringify(e.body)}`).join(" ");
    for (const banned of [/upload/i, /workbook/i, /folder/i, /START HERE/, /Not sure|Please review/]) expect(banned.test(words), String(banned)).toBe(false);
    // Who attaches the tags, and how, is the agreement's and the tag's own: the sheet invents no method or measurement.
    const install = JSON.stringify(CUSTOMER_SHEETS.find((d) => d.id === "tag-install"));
    expect(install).toMatch(/As the tag's own instructions say/);
    expect(/\b(rivet|screw|drill|adhesive|glue|epoxy|torque|cure|\d+\s*(in|mm|cm|°))\b/i.test(install)).toBe(false);
  });

  it("use the app's own words for the staff steps", () => {
    const staff = JSON.stringify(CUSTOMER_SHEETS.find((d) => d.id === "staff-scan"));
    for (const label of ["Open staff workflow", "Start outbound inspection", "Complete return checklist", "Submissions"]) expect(staff).toContain(label);
  });
});

/**
 * The approval wording the database renders (launch_ack_texts, version pilot-1, migration 0044): the SQL string
 * literals between "from (select" and "as b) s;" concatenated, with the E-string escapes for a line break read.
 */
function migrationAckBody() {
  const sql = readFileSync(path.join(REPO, "supabase", "migrations", "0044_launch_approval.sql"), "utf8");
  const start = sql.indexOf("insert into public.launch_ack_texts");
  const from = sql.indexOf("from (select", start);
  const end = sql.indexOf(" as b) s;", from);
  if (start < 0 || from < 0 || end < 0) throw new Error("the pilot-1 seed is not where it was");
  const literals = [...sql.slice(from, end).matchAll(/(E?)'((?:[^']|'')*)'/g)];
  return literals.map(([, e, body]) => (e ? body.replace(/\\n/g, "\n") : body.replace(/''/g, "'"))).join("");
}

describe("approval wording (E5A)", () => {
  it("the kit's text and the database's pilot-1 text are identical", () => {
    expect(migrationAckBody()).toBe(APPROVAL_LINES.join("\n\n"));
    expect(readFileSync(path.join(REPO, "supabase", "migrations", "0044_launch_approval.sql"), "utf8")).toContain("select 'pilot-1', b,");
    expect(REVIEWED.approval).toBe("pilot-1");
  });

  it("the wording's placeholders are exactly the ones the server fills in", () => {
    const used = new Set([...APPROVAL_LINES.join(" ").matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1]));
    expect([...used].sort()).toEqual(["approver_title", "asset_count", "company_name", "content_version", "excluded_note", "included_codes_summary"]);
    const sql = readFileSync(path.join(REPO, "supabase", "migrations", "0044_launch_approval.sql"), "utf8");
    const render = sql.slice(sql.indexOf("create or replace function public.launch_render_ack("), sql.indexOf("$$;", sql.indexOf("create or replace function public.launch_render_ack(")));
    for (const name of used) expect(render, name).toContain(`'{{${name}}}'`);
  });
});

describe("drafts and signatures", () => {
  it("marks commercial and legal wording as DRAFT until reviewed", () => {
    if (!REVIEWED.commercial) expect(JSON.stringify(WHAT_TO_EXPECT)).toContain(DRAFT_COMMERCIAL);
    if (!(REVIEWED.commercial && REVIEWED.legal)) {
      expect(JSON.stringify(SCOPE)).toMatch(/DRAFT for commercial and legal review/);
      expect(readdirSync(PATHS.internal)).toContain("scope-and-assumptions-DRAFT.pdf");
    }
    // The approval wording is reviewed as version pilot-1 (E5A): email 3 carries no DRAFT mark; the scope still does.
    const preview = EMAILS.find((e) => e.file === "03-preview-ready");
    expect(preview.review).toBe("approval");
    expect(REVIEWED.approval).toBe("pilot-1");
    expect(emailReviewNote(preview)).toBeNull();
    expect(emailDraftText(preview).startsWith("Subject: ")).toBe(true);
    expect(emailReviewNote(EMAILS[0])).toBeNull();
    // The received and go-live emails carry service wording (target, support): DRAFT until the commercial review.
    for (const file of ["02-received", "04-live"]) {
      const email = EMAILS.find((e) => e.file === file);
      expect(email.review, file).toBe("commercial");
      if (!REVIEWED.commercial) expect(emailDraftText(email).startsWith(`[${DRAFT_COMMERCIAL}`), file).toBe(true);
    }
  });

  it("has no signature lines, in any document", () => {
    const all = [...CUSTOMER_SHEETS, SCOPE].map((d) => JSON.stringify(d)).join(" ") + EMAILS.map(emailMarkdown).join(" ");
    expect(/sign here|signature:|_{5,}/i.test(all)).toBe(false);
  });

  it("gives the Word copies the same text as the PDFs", () => {
    for (const [doc, file] of [
      ...CUSTOMER_SHEETS.map((d) => [d, path.join(PATHS.internal, `${d.file}.docx`)]),
      [SCOPE, path.join(PATHS.internal, readdirSync(PATHS.internal).find((n) => n.startsWith(SCOPE.file) && n.endsWith(".docx")))],
    ]) {
      const text = squash(docxText(file));
      for (const t of blockTexts(doc)) expect(text.includes(squash(t)), `${doc.id}: "${t}"`).toBe(true);
    }
  });
});

describe("kit integrity", () => {
  it("matches MANIFEST.json: every generated file present with its recorded SHA-256", () => {
    expect(manifest.workbook_version).toBe(KIT.workbookVersion);
    // Kit 2.1: 5 customer files, 30 internal (4 sheet Word copies, the scope PDF and Word, 2 workbooks, 6 emails as
    // Markdown and Word plus PLACEHOLDERS.md, the tag order, the pilot verification and the baseline, each with its
    // CSV or SQL, the mapping JSON and CSV, the intake schema) and the example run's 10.
    expect(manifest.files.length).toBe(45);
    for (const f of manifest.files) {
      const data = readFileSync(path.join(KIT_DIR, f.file));
      expect(createHash("sha256").update(data).digest("hex"), f.file).toBe(f.sha256);
    }
  });

  it("contains no secrets or credentials", () => {
    const patterns = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, /postgres(ql)?:\/\/[^\s"]+@/, /\b(sk|rk)_(live|test)_[A-Za-z0-9]{10,}/, /\bre_[A-Za-z0-9]{20,}/, /SUPABASE_SERVICE_ROLE/];
    for (const f of walk(KIT_DIR).filter((x) => /\.(md|json|csv|txt)$/.test(x))) {
      const text = readFileSync(f, "utf8");
      for (const p of patterns) expect(p.test(text), `${f} ${p}`).toBe(false);
    }
  });
});

describe("zip utilities and private storage", () => {
  const date = KIT.fixedDate;

  it("round-trips and writes the same bytes every time", () => {
    const files = [{ name: "a.txt", data: Buffer.from("hello") }, { name: "dir/b.bin", data: Buffer.alloc(1000, 7) }, { name: "café.txt", data: Buffer.from("é") }];
    const one = writeZip(files, { date });
    expect(Buffer.compare(one, writeZip(files, { date }))).toBe(0);
    expect(readZip(one).map((f) => [f.name, f.data.toString("hex")])).toEqual(files.map((f) => [f.name, f.data.toString("hex")]));
    expect(Buffer.compare(normalizeOoxml(one, { date }), normalizeOoxml(normalizeOoxml(one, { date }), { date }))).toBe(0);
  });

  it("refuses macros and non-workbooks, and notes links to other workbooks without opening them", () => {
    const wb = (extra) => writeZip([{ name: "xl/workbook.xml", data: Buffer.from("<workbook/>") }, ...extra], { date });
    expect(inspectWorkbookZip(wb([])).ok).toBe(true);
    expect(inspectWorkbookZip(wb([{ name: "xl/vbaProject.bin", data: Buffer.from("x") }])).ok).toBe(false);
    const linked = inspectWorkbookZip(wb([{ name: "xl/externalLinks/externalLink1.xml", data: Buffer.from("<x/>") }]));
    expect(linked.ok).toBe(true);
    expect(linked.notes.join(" ")).toMatch(/never opened/);
    expect(inspectWorkbookZip(writeZip([{ name: "word/document.xml", data: Buffer.from("x") }], { date })).ok).toBe(false);
    expect(inspectWorkbookZip(Buffer.from("not a zip")).ok).toBe(false);
  });

  it("never writes customer outputs inside the repository, except the example's own folder", () => {
    expect(() => assertPrivateOut(path.join(REPO, "docs"))).toThrow(/Refusing/);
    expect(() => assertPrivateOut(REPO)).toThrow(/Refusing/);
    expect(() => assertPrivateOut(PATHS.exampleRun)).toThrow(/Refusing/);
    expect(assertPrivateOut(PATHS.exampleRun, { allowInside: PATHS.exampleRun })).toBe(path.resolve(PATHS.exampleRun));
    expect(assertPrivateOut(path.join(os.tmpdir(), "intake-test"))).toBe(path.resolve(os.tmpdir(), "intake-test"));
  });

  it("never writes customer outputs inside OneDrive, by its variables or by its folder name, links resolved", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "mulemark-sync-"));
    try {
      const sync = path.join(tmp, "Sync root");
      const env = { OneDriveCommercial: sync };
      expect(() => assertPrivateOut(path.join(sync, "Customers", "batch-1"), { env })).toThrow(/inside OneDrive/);
      expect(() => assertPrivateOut(path.join(tmp, "OneDrive - Example Org", "batch-1"), { env: {} })).toThrow(/inside OneDrive/);
      // A junction into it is caught: its real location is checked.
      mkdirSync(sync, { recursive: true });
      symlinkSync(sync, path.join(tmp, "looks-local"), "junction");
      expect(() => assertPrivateOut(path.join(tmp, "looks-local", "batch-1"), { env })).toThrow(/inside OneDrive/);
      // A customer folder that only mentions OneDrive in lower case (a slug) is fine.
      expect(assertPrivateOut(path.join(tmp, "onedrive-rentals", "batch-1"), { env })).toBe(path.join(tmp, "onedrive-rentals", "batch-1"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
