/**
 * Engineering Phase E3 — readiness of an intake, under the content contract's §3 rules
 * (docs/phase-e/ONBOARDING_DATA_CONTRACT.md): row- and field-specific reasons, each with who acts.
 *
 * A reason is a blocker (who = "customer" or "mulemark") or a warning (who = null). Status, worst first:
 *   CUSTOMER_INPUT_REQUIRED  any customer blocker (a fact only the customer has: asked on the call, or once by email)
 *   MULEMARK_REVIEW          otherwise any Mulemark blocker (manuals, authoring, bounded research, rights, review)
 *   READY_WITH_WARNINGS      otherwise any warning (accepted by the approver later)
 *   READY                    nothing at all
 *   LEFT_OUT                 the customer chose to wait on this machine (ASSETS › This batch: Leave out for now): it
 *                            isn't asked about, imported or drafted, and its reasons wait with it (`deferred`); a model
 *                            whose every machine is left out waits too
 * Assets inherit their model's reasons (and the company's support blocker when they have no support contact of their
 * own), so an asset is never better than its model. No count or percentage ever clears a blocker.
 *
 * Kit 2.0 asks the customer less: finding the maker's manual is Mulemark's job, a blank tag means New tag, a manual
 * file with no sharing answer is linked from the maker's official copy (the file stays private), and photos are
 * optional everywhere. Draft import (the "start" tier) needs only a unique code that is confirmed text, and a name.
 *
 * A machine's own reasons also carry their parts (subject, subjectName, text, sep: message = subject [(name)] sep text),
 * so the questions email can merge identical questions and point at the customer's own row (outputs.mjs). Inbox
 * entries the listing refused (links, unsafe names: check.mjs listUpload) are Mulemark's to sort out, never read.
 */
import { codeSummary, isPlainNumber, listRowOf } from "./codes.mjs";
import { TABS, allFields } from "./field-mapping.mjs";
import {
  DOCUMENT_EXTENSIONS,
  DOCUMENT_MAX_BYTES,
  KIT,
  LISTS,
  LOGO_EXTENSIONS,
  PHOTO_EXTENSIONS,
  PHOTO_MAX_BYTES,
  isEmail,
  isHexColor,
  returnTemplateForCategory,
  telHref,
  yearProblem,
} from "./kit-config.mjs";
import { isUnknown } from "./read.mjs";

/** A calendar date written YYYY-MM-DD (the reader writes Excel dates this way), or null. */
export function isoDate(value) {
  const s = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** A non-negative number (minutes or hours), or null. */
export function nonNegative(value) {
  const s = String(value ?? "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  return Number(s);
}

export const STATUSES = ["READY", "READY_WITH_WARNINGS", "CUSTOMER_INPUT_REQUIRED", "MULEMARK_REVIEW", "LEFT_OUT"];

/** ASSETS › This batch: blank or Include → "include"; Leave out for now → "left-out"; anything else → "unclear". */
export function scopeOf(value) {
  const s = String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s || s === "include") return "include";
  if (s === "leave out for now") return "left-out";
  return "unclear";
}

/** Word-processor files: the app can't show them, but their text usually belongs on the CALL SHEET or MODELS. */
const WORD_EXTENSIONS = [".doc", ".docx", ".rtf", ".odt", ".pages", ".txt"];

const LABEL = new Map(allFields().map((f) => [f.key, f.label]));
const norm = (s) => String(s ?? "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
/** Also folds look-alike forms (full-width digits, ligatures): equal here but not under `norm` is a look-alike. */
const lookalike = (s) => String(s ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
// The unit-number keys, for the parity test with the app's lib/onboarding/code-key.ts (they must stay equal).
export { norm as kitCodeKey, lookalike as kitLookalikeKey };
const isUrl = (s) => typeof s === "string" && /^https?:\/\/\S+$/i.test(s);
const extOf = (s) => (String(s).match(/\.([a-z0-9]{2,5})$/i)?.[0] ?? "").toLowerCase();
const looksLikeFile = (s) => typeof s === "string" && !isUrl(s) && extOf(s) !== "" && !/\s{2,}/.test(s);
const baseName = (p) => String(p).split(/[\\/]/).pop();

export function statusOf(reasons) {
  if (reasons.some((r) => r.severity === "blocker" && r.who === "customer")) return "CUSTOMER_INPUT_REQUIRED";
  if (reasons.some((r) => r.severity === "blocker")) return "MULEMARK_REVIEW";
  if (reasons.some((r) => r.severity === "warning")) return "READY_WITH_WARNINGS";
  return "READY";
}

function reason({ level, ref, tab, row = null, cell = null, key = null, who = null, severity, code, message, parts = null }) {
  return { level, ref, tab, row, cell, field: key ? (LABEL.get(key) ?? key) : null, key, who: severity === "warning" ? null : who, severity, code, message, ...(parts ?? {}) };
}

/**
 * Index an upload listing [{ path, bytes }] by folder convention and by file name. Entries the listing refused
 * ({ refused }) are not indexed: they don't count as files that are there.
 */
export function indexUpload(upload) {
  if (!upload) return null;
  const byAsset = new Map();
  const byModel = new Map();
  const company = [];
  const byName = new Map();
  for (const item of upload) {
    if (item.refused) continue;
    const parts = String(item.path).normalize("NFC").split(/[\\/]/).filter(Boolean);
    const name = parts[parts.length - 1];
    const key = norm(name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(item);
    if (parts.length >= 3 && norm(parts[0]) === "photos") {
      const k = norm(parts[1]);
      if (!byAsset.has(k)) byAsset.set(k, { folder: parts[1], items: [] });
      byAsset.get(k).items.push(item);
    } else if (parts.length >= 3 && norm(parts[0]) === "model documents") {
      const k = norm(parts[1]);
      if (!byModel.has(k)) byModel.set(k, { folder: parts[1], items: [] });
      byModel.get(k).items.push(item);
    } else if (parts.length >= 2 && norm(parts[0]) === "company") {
      company.push(item);
    }
  }
  return { items: upload, byAsset, byModel, company, has: (fileName) => byName.has(norm(baseName(fileName))) };
}

/**
 * Assess an intake (read.mjs). options.upload: [{ path, bytes }] or null (file presence is then not checked).
 * options.prepared: [{ model_name, model_key, content_version?, manual_cleared? }] for models with an approved reusable
 * pack; manual_cleared means the pack's manual and its rights were reviewed, so the manual answer needs no check.
 */
export function assessIntake(intake, { upload = null, prepared = [] } = {}) {
  const up = indexUpload(upload);
  const preparedBy = new Map(prepared.map((p) => [norm(p.model_name), p]));
  const companyReasons = [];
  const general = [];
  const cv = intake.company.values;
  const cRef = (key) => ({ level: "company", ref: "Company", tab: TABS.company, cell: intake.company.cells[key] ?? null, key });

  // ---------------------------------------------------------------- company and people
  const add = (list, r) => list.push(reason(r));
  if (!cv["company.name"]) add(companyReasons, { ...cRef("company.name"), who: "customer", severity: "blocker", code: "company-name", message: "What's your company name, as renters should see it?" });
  const phone = cv["company.support_phone"];
  const email = cv["company.support_email"];
  const phoneGiven = phone && !isUnknown(phone);
  const emailValid = email && !isUnknown(email) && isEmail(email);
  const supportMissing = !phoneGiven && !emailValid;
  if (supportMissing) add(companyReasons, { ...cRef("company.support_phone"), who: "customer", severity: "blocker", code: "support-missing", message: "Which phone number or email should renters use to reach you?" });
  if (email && !isUnknown(email) && !isEmail(email)) add(companyReasons, { ...cRef("company.support_email"), who: "customer", severity: "blocker", code: "support-email-invalid", message: `The support email "${email}" doesn't look like an email address.` });
  if (phoneGiven && !telHref(phone)) add(companyReasons, { ...cRef("company.support_phone"), severity: "warning", code: "support-phone-not-dialable", message: `The support phone "${phone}" isn't a plain phone number, so pages won't show a Call button.` });
  const approverMissing = ["approver.name", "approver.title", "approver.email"].filter((k) => !cv[k] || isUnknown(cv[k]));
  const APPROVER_WORD = { "approver.name": "name", "approver.title": "job title", "approver.email": "email" };
  if (approverMissing.length) add(companyReasons, { ...cRef(approverMissing[0]), who: "customer", severity: "blocker", code: "approver-missing", message: `Who approves your pages before they go live? Their ${approverMissing.map((k) => APPROVER_WORD[k]).join(", ")}.` });
  if (cv["approver.email"] && !isUnknown(cv["approver.email"]) && !isEmail(cv["approver.email"])) add(companyReasons, { ...cRef("approver.email"), who: "customer", severity: "blocker", code: "approver-email-invalid", message: `The approver's email "${cv["approver.email"]}" doesn't look like an email address. What's the right one?` });
  // Kit 2.1 (E5B): only the customer's Administrator can set where renter reports go (Settings › Notifications), so a
  // missing address never holds the batch; email 3 asks them to set it and the go-live email reports what is stored.
  const notif = cv["alerts.notification_email"];
  if (notif && !isUnknown(notif) && !isEmail(notif)) add(companyReasons, { ...cRef("alerts.notification_email"), severity: "warning", code: "notification-email-invalid", message: `The notification email "${notif}" doesn't look like an email address; their Administrator enters the right one in Settings › Notifications.` });
  const urgent = cv["alerts.urgent_email"];
  if (urgent && !isUnknown(urgent) && !isEmail(urgent)) add(companyReasons, { ...cRef("alerts.urgent_email"), who: "customer", severity: "blocker", code: "urgent-email-invalid", message: `The urgent email "${urgent}" doesn't look like one email address.` });
  const returnMode = cv["alerts.return_mode"];
  if (returnMode && !LISTS.returnEmails.includes(returnMode)) add(companyReasons, { ...cRef("alerts.return_mode"), who: "mulemark", severity: "blocker", code: "return-mode", message: `Return emails: pick one of ${LISTS.returnEmails.join(" / ")}, or leave it blank.` });
  const color = cv["company.brand_color"];
  if (color === "Match our logo") add(companyReasons, { ...cRef("company.brand_color"), who: "mulemark", severity: "blocker", code: "brand-color-from-logo", message: "Pick the brand color from the logo." });
  else if (color && !isUnknown(color) && !isHexColor(color)) add(companyReasons, { ...cRef("company.brand_color"), who: "mulemark", severity: "blocker", code: "brand-color", message: `Brand color "${color}": use a color like #1D4ED8, or Match our logo.` });
  const logo = cv["company.logo_file"];
  if (logo && !isUnknown(logo)) {
    if (up && !up.has(logo)) add(companyReasons, { ...cRef("company.logo_file"), who: "mulemark", severity: "blocker", code: "logo-missing", message: `The logo "${logo}" isn't in inbox\\Company\\. Save it there (from their website or their email).` });
    if ([".svg", ".pdf", ".ai", ".eps"].includes(extOf(logo))) add(companyReasons, { ...cRef("company.logo_file"), who: "mulemark", severity: "blocker", code: "logo-convert", message: `Convert the vector logo "${logo}" to PNG for the app.` });
    else if (!LOGO_EXTENSIONS.includes(extOf(logo))) add(companyReasons, { ...cRef("company.logo_file"), who: "mulemark", severity: "blocker", code: "logo-type", message: `The logo "${logo}" isn't an image the app can use: take a PNG or JPG from their website, or ask for one.` });
  }
  const people = intake.people;
  const seenEmails = new Map();
  for (const p of people) {
    const pv = p.values;
    const ref = pv["people.name"] ?? pv["people.email"] ?? `row ${p.row}`;
    const base = { level: "company", ref, tab: TABS.company, row: p.row };
    if (!pv["people.email"]) add(companyReasons, { ...base, cell: p.cells["people.email"], key: "people.email", who: "customer", severity: "blocker", code: "person-email", message: `${ref}: what's their email? Each person signs in with their own.` });
    else if (!isEmail(pv["people.email"])) add(companyReasons, { ...base, cell: p.cells["people.email"], key: "people.email", who: "customer", severity: "blocker", code: "person-email-invalid", message: `${ref}: "${pv["people.email"]}" doesn't look like an email address. What's the right one?` });
    else {
      const k = norm(pv["people.email"]);
      if (seenEmails.has(k)) add(companyReasons, { ...base, cell: p.cells["people.email"], key: "people.email", who: "mulemark", severity: "blocker", code: "person-email-duplicate", message: `${ref}: the email ${pv["people.email"]} is listed twice (rows ${seenEmails.get(k)} and ${p.row}).` });
      else seenEmails.set(k, p.row);
    }
    if (!LISTS.role.includes(pv["people.role"])) add(companyReasons, { ...base, cell: p.cells["people.role"], key: "people.role", who: "mulemark", severity: "blocker", code: "person-role", message: `${ref}: pick Administrator or Staff.` });
  }
  if (!people.some((p) => p.values["people.role"] === "Administrator")) add(companyReasons, { level: "company", ref: "Company", tab: TABS.company, key: "people.role", who: "customer", severity: "blocker", code: "no-admin", message: "Who should get the first sign-in, as Administrator? Their name and email." });
  // Tags need somewhere to go: asked once, like everything else the customer knows.
  if (!cv["tags.ship_to"] || isUnknown(cv["tags.ship_to"])) add(companyReasons, { ...cRef("tags.ship_to"), who: "customer", severity: "blocker", code: "tags-ship-to", message: "Where should we ship the tags, and who will sign for them?" });

  // The fill's note on plain-number unit numbers (prefill.mjs): asked once, cleared by deleting the note.
  const codesNote = intake.notes.find((n) => norm(n.values["note.about"]) === "unit numbers");
  if (codesNote) {
    const plain = intake.assets.map((a) => a.values["asset.code"]).filter(isPlainNumber);
    const which = plain.length ? `Your list has unit numbers like ${codeSummary(plain.slice(0, 40))}` : "Some unit numbers on your list are plain numbers";
    add(companyReasons, { level: "company", ref: "Company", tab: TABS.files, row: codesNote.row, cell: codesNote.cells["note.about"] ?? null, key: "note.about", who: "customer", severity: "blocker", code: "codes-confirm", message: `${which}. Are they exactly like that on your machines, or do they start with zeros (like 00401)?` });
  }

  // Day 0 (CALL SHEET): Mulemark's own record, so only warnings, and only for values the manifest can't use. The other
  // dates and the minutes are recorded by the tools since kit 2.1 (RETIRED_KEYS in field-mapping.mjs).
  for (const key of ["batch.complete_on"]) {
    const d = cv[key];
    if (d && !isoDate(d)) add(companyReasons, { ...cRef(key), severity: "warning", code: "batch-date", message: `${LABEL.get(key)}: "${d}" isn't a date like 2026-11-24, so it isn't recorded.` });
  }
  for (const key of ["batch.customer_wait_hours"]) {
    const n = cv[key];
    if (n && nonNegative(n) === null) add(companyReasons, { ...cRef(key), severity: "warning", code: "batch-number", message: `${LABEL.get(key)}: "${n}" isn't a number, so it isn't recorded.` });
  }

  // ---------------------------------------------------------------- models
  const models = new Map();
  const modelDupes = new Map();
  for (const m of intake.models) {
    const name = m.values["model.name"];
    if (!name) continue;
    const k = norm(name);
    modelDupes.set(k, [...(modelDupes.get(k) ?? []), m.row]);
    if (!models.has(k)) models.set(k, { record: m, name, reasons: [], assets: [], prepared: preparedBy.get(k) ?? null });
  }
  const assetCodes = new Set(intake.assets.map((a) => norm(a.values["asset.code"])).filter(Boolean));
  for (const [k, model] of models) {
    const m = model.record;
    const v = m.values;
    const name = model.name;
    const mr = (key, who, severity, code, message) => model.reasons.push(reason({ level: "model", ref: name, tab: TABS.models, row: m.row, cell: m.cells[key] ?? null, key, who, severity, code, message }));
    if (modelDupes.get(k).length > 1) mr("model.name", "mulemark", "blocker", "model-name-duplicate", `"${name}" is on more than one MODELS row (rows ${modelDupes.get(k).join(", ")}). Keep one row per model.`);
    const hasMake = v["model.make"] && !isUnknown(v["model.make"]);
    const hasModel = v["model.model"] && !isUnknown(v["model.model"]);
    if (!hasMake || !hasModel) mr("model.make", "customer", "blocker", "model-identity", `${name}: ${hasModel ? "which make is it?" : hasMake ? "which model is it?" : "what are its make and model?"} A photo of the model plate is enough.`);
    const manual = v["model.manual"];
    const share = v["model.manual_share"];
    // Manuals are Mulemark's job (kit 2.0). Blank or Please review: search first (bounded). Not sure: the search found
    // nothing, so the customer is asked once. Not available: there is none to be had; the page has no manual button.
    if (model.prepared?.manual_cleared) {
      // An approved reusable pack whose manual and its rights were already reviewed settles the manual question.
    } else if (!manual || manual === "Please review") {
      mr("model.manual", "mulemark", "blocker", "manual-search", `${name}: find the maker's official manual (up to ${KIT.researchMinutesPerModel} minutes, official sources, no purchases). Not found? Set Manual to Not sure, and it's asked in the one request.`);
    } else if (manual === "Not sure") {
      mr("model.manual", "customer", "blocker", "manual-ask", `${name}: we couldn't find the maker's manual online. Do you have one (paper or PDF)? Phone photos of the pages are fine. If there isn't one, just say so.`);
    } else if (manual === "Not available") {
      mr("model.manual", null, "warning", "manual-unavailable", `${name}: no manual, so its pages have no manual button.`);
    } else if (isUrl(manual)) {
      if (share === "Show our copy") mr("model.manual_share", "mulemark", "blocker", "manual-host-rights", `${name}: keep the maker's permission on record before renters see a hosted copy.`);
      else if (share === "Staff only") mr("model.manual_share", null, "warning", "manual-staff-only", `${name}: the manual won't be shown to renters.`);
      else mr("model.manual", null, "warning", "manual-link-only", `${name}: manual by link only.`);
    } else if (looksLikeFile(manual)) {
      if (up && !up.has(manual)) mr("model.manual", "mulemark", "blocker", "manual-file-missing", `${name}: "${manual}" isn't in inbox\\. Save the file the customer sent there.`);
      // Blank or Not sure means the conservative default: renters get the maker's official link; the file stays private.
      if (share === "Show our copy") mr("model.manual_share", "mulemark", "blocker", "manual-host-rights", `${name}: keep the maker's permission on record before renters see a hosted copy.`);
      else if (share === "Staff only") mr("model.manual_share", null, "warning", "manual-staff-only", `${name}: the manual won't be shown to renters.`);
      else mr("model.manual", "mulemark", "blocker", "manual-find-link", `${name}: find the maker's official link for the manual (the file they sent stays private).`);
    } else mr("model.manual", "mulemark", "blocker", "manual-unclear", `${name}: the manual "${manual}" isn't a file name or a web link.`);
    if (v["model.manual_depends"] === "Not sure") mr("model.manual_depends", "mulemark", "blocker", "applicability", `${name}: check whether the manual changes by year or serial.`);
    const photo = v["model.photo"];
    if (photo === "Please review") mr("model.photo", "mulemark", "blocker", "model-photo-search", `${name}: look for a permitted photo of this exact model (bounded; no photo work is included).`);
    else if (photo && !isUnknown(photo) && photo !== "Use asset photos") {
      if (up && !up.has(photo)) mr("model.photo", "mulemark", "blocker", "model-photo-missing", `${name}: the photo "${photo}" isn't in inbox\\. Save the one they sent there.`);
      const perm = v["model.photo_permission"];
      if (!perm || perm === "Not sure") mr("model.photo_permission", "customer", "blocker", "photo-permission", `${name}: who took the model photo, or who allowed its use? (It's shown on your pages only.)`);
      else if (perm === "Maker's photo, permitted") mr("model.photo_permission", "mulemark", "blocker", "photo-permission-record", `${name}: keep the maker's permission for the photo on record before it's shown.`);
    }
    const instructions = v["model.instructions"];
    if (instructions && !isUnknown(instructions) && norm(instructions) !== "none" && looksLikeFile(instructions) && up && !up.has(instructions)) mr("model.instructions", "mulemark", "blocker", "instructions-missing", `${name}: "${instructions}" isn't in inbox\\. Save the file they sent there.`);
    if (v["model.fuel"] === "Not sure") mr("model.fuel", "mulemark", "blocker", "fuel", `${name}: confirm fuel or power from the manual.`);
    if (!v["model.accessories"] || isUnknown(v["model.accessories"])) mr("model.accessories", null, "warning", "accessories-unknown", `${name}: accessories sent out aren't listed.`);
    // The return checklist comes from the category (model first, else its first asset's), as the app resolves it.
    const own = v["model.category"] && !isUnknown(v["model.category"]) ? v["model.category"] : null;
    const fromAsset = intake.assets.find((a) => norm(a.values["asset.model"]) === k && a.values["asset.category"] && !isUnknown(a.values["asset.category"]))?.values["asset.category"] ?? null;
    model.category = own ?? fromAsset;
    if (!returnTemplateForCategory(model.category)) mr("model.category", null, "warning", "generic-return", model.category ? `${name}: no specific return checklist for "${model.category}", so the generic one applies. A plain category (e.g. Utility trailer) gets its own.` : `${name}: no category, so the generic return checklist applies. Set a plain category on MODELS (e.g. Utility trailer).`);
    // Files they sent for this model but that MODELS doesn't name yet: say which file is what.
    const folder = up?.byModel.get(k);
    if (folder) {
      const named = new Set([manual, v["model.instructions"], v["model.photo"], ...intake.files.map((f) => f.values["file.name"])].filter(Boolean).map((x) => norm(baseName(x))));
      const loose = folder.items.map((i) => baseName(i.path)).filter((n) => !named.has(norm(n)));
      if (loose.length) mr("model.manual", "mulemark", "blocker", "model-files-unfiled", `${name}: inbox\\Model documents\\${folder.folder}\\ has ${loose.length === 1 ? "a file" : `${loose.length} files`} not on MODELS yet (${loose.join(", ")}). Put the manual's file name under Manual, a handout under Customer's instructions, or a photo under Model photo.`);
    }
    if (!model.prepared) mr(null, "mulemark", "blocker", "content-to-prepare", `${name}: prepare the equipment page from the manual and their rules, then review it.`);
  }

  // ---------------------------------------------------------------- assets
  const codeRows = new Map();
  const codeLookalikes = new Map(); // look-alike key -> Map(norm key -> the unit number as typed)
  for (const a of intake.assets) {
    const code = a.values["asset.code"];
    if (!code) continue;
    codeRows.set(norm(code), [...(codeRows.get(norm(code)) ?? []), a.row]);
    const group = codeLookalikes.get(lookalike(code)) ?? new Map();
    if (!group.has(norm(code))) group.set(norm(code), String(code));
    codeLookalikes.set(lookalike(code), group);
  }
  // A unit number typed with a look-alike character (EX-１ with a full-width digit beside EX-1). Only the odd one is
  // asked about, and it stays out of the draft import until the customer answers.
  const lookalikeOf = (code) => {
    const text = String(code);
    if (text.normalize("NFKC") === text.normalize("NFC")) return [];
    const group = codeLookalikes.get(lookalike(text));
    return group ? [...group.entries()].filter(([key]) => key !== norm(text)).map(([, typed]) => typed) : [];
  };
  const assets = [];
  for (const a of intake.assets) {
    const v = a.values;
    const code = v["asset.code"];
    const ref = code ?? `ASSETS row ${a.row}`;
    // The customer's choice for this machine in this batch (the questions email offers "Or: leave it out for now").
    const scope = scopeOf(v["asset.scope"]);
    const own = [];
    // message = subject [(name)] sep text; the parts travel with the reason (outputs.mjs rebuilds the customer's line).
    const ar = (key, who, severity, rc, text, { subject = ref, name = null, sep = ": " } = {}) =>
      own.push(reason({ level: "asset", ref, tab: TABS.assets, row: a.row, cell: a.cells[key] ?? null, key, who, severity, code: rc, message: `${name ? `${subject} (${name})` : subject}${sep}${text}`, parts: { subject, subjectName: name, text, sep } }));
    if (!code) ar("asset.code", "customer", "blocker", "code-missing", "has no unit number. What is it?", { subject: v["asset.name"] ? `"${v["asset.name"]}"` : "A machine on your list", sep: " " });
    const dupRows = code ? codeRows.get(norm(code)) : [];
    if (code && dupRows.length > 1) ar("asset.code", "customer", "blocker", "duplicate-code", `this unit number is on your list ${dupRows.length} times. Each machine needs its own; which is which?`);
    const lookalikes = code ? lookalikeOf(code) : [];
    if (lookalikes.length) {
      ar("asset.code", "customer", "blocker", "code-lookalike", `looks like ${lookalikes.join(" and ")} on your list, but one of its characters is a different symbol that only looks the same. Is it the same machine or a different one?`);
    }
    if (code && code.length > 64) ar("asset.code", "customer", "blocker", "code-too-long", "unit numbers can be up to 64 characters. What's the short form?");
    if (code && a.numeric["asset.code"]) ar("asset.code", "customer", "blocker", "code-number", "is this the exact unit number on the machine, or has it lost leading zeros (like 00412)?");
    if (!v["asset.name"]) ar("asset.name", "customer", "blocker", "name-missing", "what do renters call it? For example, Dump trailer 14 ft.");

    const modelValue = v["asset.model"];
    let model = null;
    // The customer's question names the machine, and the make when their list gave one (prefill.mjs keeps it in notes).
    const make = /^Make on their list: (.+)$/m.exec(v["asset.notes"] ?? "")?.[1] ?? null;
    const named = { name: v["asset.name"] && v["asset.name"] !== ref ? v["asset.name"] : null };
    const plateHelp = "A photo of the model plate is enough; if it's worn off, a photo of the whole machine helps.";
    if (!modelValue) ar("asset.model", "customer", "blocker", "model-missing", `${make ? `which ${make} model is it?` : "which make and model is it?"} ${plateHelp}`, named);
    else if (modelValue === "Not sure" || modelValue === "Not available") ar("asset.model", "customer", "blocker", "model-unknown", `which model is it? ${plateHelp}`, named);
    else if (modelValue === "Please review") ar("asset.model", "mulemark", "blocker", "model-identify", "identify the model from the photos.");
    else if (!models.has(norm(modelValue))) ar("asset.model", "mulemark", "blocker", "model-unmatched", `"${modelValue}" isn't on MODELS. Add a row for it, or pick an existing model.`);
    else {
      model = models.get(norm(modelValue));
      // A machine left out for now is no work for its model in this batch (the first subset counts models' machines).
      if (scope === "left-out") model.leftOut = [...(model.leftOut ?? []), ref];
      else model.assets.push(ref);
    }

    const year = v["asset.year"];
    const serial = v["asset.serial"];
    if (year && !isUnknown(year) && yearProblem(year)) ar("asset.year", "customer", "blocker", "year-invalid", `"${year}" isn't a year. ${yearProblem(year)}`);
    const hasSerialOrYear = (serial && !isUnknown(serial)) || (year && !isUnknown(year) && !yearProblem(year));
    if (model && model.record.values["model.manual_depends"] === "Yes" && !hasSerialOrYear) {
      if (serial === "Please review" || year === "Please review") ar("asset.serial", "mulemark", "blocker", "serial-read", "read the serial from the model plate photo.");
      else ar("asset.serial", "customer", "blocker", "serial-needed", `the ${model.name} manual changes by year or serial. What's its serial number or year? A photo of the model plate is enough.`);
    } else if (!hasSerialOrYear) ar("asset.serial", null, "warning", "no-serial-year", "no serial number or year.");

    // A blank Photo answer counts the photos saved in inbox\Photos\<code>\ (nothing to type for them).
    const photo = !v["asset.photo"] && up && code && up.byAsset.has(norm(code)) ? "In Photos folder" : v["asset.photo"];
    if (!photo || photo === "No photo yet" || isUnknown(photo)) ar("asset.photo", null, "warning", "no-photo", "no photo yet.");
    else if (photo === "In Photos folder") {
      if (up && code && !up.byAsset.has(norm(code))) ar("asset.photo", "mulemark", "blocker", "photo-folder-empty", `no photos in inbox\\Photos\\${code}\\. Save them there, or leave Photo blank.`);
    } else if (photo === "Use model photo") {
      const mp = model?.record.values["model.photo"];
      if (model && (!mp || isUnknown(mp) || mp === "Use asset photos")) ar("asset.photo", null, "warning", "no-model-photo", `uses the model photo, but ${model.name} has none yet.`);
    } else if (up && !up.has(photo)) ar("asset.photo", "mulemark", "blocker", "photo-missing", `the photo "${photo}" isn't in inbox\\. Save it there, or leave Photo blank.`);

    // Kit 2.0: a blank tag answer means New tag (every machine on a new customer's list gets one).
    const tag = v["asset.tag"];
    if (!tag) {
      // New tag: nothing to ask.
    } else if (tag === "Already has a Mulemark tag") ar("asset.tag", "mulemark", "blocker", "tag-existing", "match it to its existing Mulemark tag record.");
    else if (!LISTS.tag.includes(tag)) ar("asset.tag", "customer", "blocker", "tag-unclear", "for the tag, pick New tag, Already has a Mulemark tag or No tag for now.");

    const unit = v["asset.unit_support"];
    let unitContact = false;
    if (unit && !isUnknown(unit)) {
      if (isEmail(unit)) unitContact = true;
      else if (/^\+?[\d\s().-]+(?:\s*(?:ext\.?|extension|x|#)\s*\d{1,6})?$/i.test(unit)) {
        unitContact = true;
        if (!telHref(unit)) ar("asset.unit_support", null, "warning", "unit-phone-not-dialable", `"${unit}" isn't a plain phone number, so no Call button.`);
      } else ar("asset.unit_support", "customer", "blocker", "unit-support-invalid", `"${unit}" isn't a phone number or an email address. Which one should renters of this machine use?`);
    }
    const differences = v["asset.differences"];
    if (differences) ar("asset.differences", "mulemark", "blocker", "difference-review", `review "${differences}" before it's used on the page.`);

    if (scope === "unclear") ar("asset.scope", "mulemark", "blocker", "scope-unclear", `This batch says "${v["asset.scope"]}". Pick Include or Leave out for now (blank means Include); it isn't drafted until then.`);

    const inherited = [];
    if (supportMissing && !unitContact) inherited.push({ ...companyReasons.find((r) => r.code === "support-missing"), inherited: true });
    if (model) for (const r of model.reasons) inherited.push({ ...r, inherited: true });
    // Left out for now: nothing about it is asked or worked on in this batch. Its reasons wait with it (deferred), for
    // the day This batch says Include again.
    const leftOut = scope === "left-out";
    const deferred = leftOut ? own.splice(0) : [];
    if (leftOut) own.push(reason({ level: "asset", ref, tab: TABS.assets, row: a.row, cell: a.cells["asset.scope"] ?? null, key: "asset.scope", severity: "warning", code: "left-out", message: `${ref}: left out for now, at the customer's request. It isn't drafted until This batch says Include.` }));
    const all = leftOut ? [...own] : [...own, ...inherited];
    const draftImport = scope === "include" && Boolean(code) && dupRows.length === 1 && !lookalikes.length && Boolean(v["asset.name"]) && code.length <= 64 && !a.numeric["asset.code"];
    // Its row in the customer's own list, when the fill wrote it into the notes (prefill.mjs): { row, sheet } or null.
    const listRow = listRowOf(v["asset.notes"]);
    assets.push({ code: code ?? null, row: a.row, values: v, photo: photo ?? null, modelName: model?.name ?? null, modelKey: null, listRow, reasons: all, own, deferred, leftOut, status: leftOut ? "LEFT_OUT" : statusOf(all), draftImport });
  }
  for (const [, model] of models) {
    if (model.assets.length > 0) continue;
    const at = { level: "model", ref: model.name, tab: TABS.models, row: model.record.row, key: "model.name", severity: "warning" };
    if (model.leftOut?.length) {
      // Every machine of this model is left out for now: the model's own items wait with them.
      model.deferred = model.reasons.splice(0);
      model.reasons.push(reason({ ...at, code: "model-left-out", message: `${model.name}: every machine of this model is left out for now, so nothing about it is asked or prepared in this batch.` }));
    } else model.reasons.push(reason({ ...at, code: "model-unused", message: `${model.name}: no asset uses this model yet.` }));
  }

  // ---------------------------------------------------------------- files tab and upload
  const fileReasons = [];
  for (const f of intake.files) {
    const v = f.values;
    const name = v["file.name"] ?? `FILES row ${f.row}`;
    const fr = (key, who, severity, code, message) => fileReasons.push(reason({ level: "file", ref: name, tab: TABS.files, row: f.row, cell: f.cells[key] ?? null, key, who, severity, code, message }));
    // Kit 2.0: the FILES rows are Mulemark's bookkeeping; only who may see a file, and where it's from, are the customer's.
    if (!v["file.name"]) fr("file.name", "mulemark", "blocker", "file-name-missing", `FILES row ${f.row}: add the file or folder name.`);
    if (!v["file.kind"]) fr("file.kind", "mulemark", "blocker", "file-kind", `"${name}": what is it? Photo, Manual, Your instructions, Logo or Other.`);
    const target = v["file.for"];
    if (!target) fr("file.for", "mulemark", "blocker", "file-for", `"${name}": which asset code, model or Company is it for?`);
    else if (norm(target) !== "company" && !assetCodes.has(norm(target)) && !models.has(norm(target))) fr("file.for", "mulemark", "blocker", "file-for-unknown", `"${name}": "${target}" isn't an asset code, a model name or Company.`);
    // Two separate questions: who may see it (only ever on the customer's own pages), and where it is from.
    const audience = v["file.audience"];
    const source = v["file.source"];
    const audienceKnown = LISTS.fileAudience.includes(audience) && audience !== "Not sure";
    if (!audienceKnown && v["file.kind"] !== "Other") fr("file.audience", "customer", "blocker", "file-audience", `"${name}": who may see it? Renters on your pages, or staff only. Until then it stays staff-only.`);
    else if (audience === "Renters, on our pages") {
      if (!LISTS.fileSource.includes(source) || source === "Not sure") fr("file.source", "customer", "blocker", "file-source", `"${name}": where is it from? Renters see only files you made or took, or the maker's.`);
      else if (source === "From the maker") fr("file.source", "mulemark", "blocker", "file-rights-record", `"${name}": the maker's file. Link to the maker's own copy, or keep their permission on record, before renters see it.`);
    }
    if (up && v["file.name"] && !up.has(v["file.name"]) && !up.byAsset.has(norm(v["file.name"])) && !up.byModel.has(norm(v["file.name"]))) fr("file.name", "mulemark", "blocker", "file-not-uploaded", `"${name}" isn't in inbox\\. Save the file they sent there.`);
  }
  // The inbox holds what the customer emailed, saved by Mulemark: anything wrong here is Mulemark's to sort out.
  const uploadReasons = [];
  if (up) {
    for (const item of up.items) {
      const ur = (code, message) => uploadReasons.push(reason({ level: "file", ref: item.path, tab: "inbox", who: "mulemark", severity: "blocker", code, message }));
      const shown = `inbox\\${String(item.path).replace(/\//g, "\\")}`;
      // Refused by the listing (check.mjs listUpload): never read, never copied into a package.
      if (item.refused) {
        if (item.refused === "inbox-link") ur(item.refused, `${shown} is a link to somewhere else (a shortcut, junction or symbolic link), so it wasn't read. Save the real file in inbox\\ instead.`);
        else if (item.refused === "inbox-not-a-file") ur(item.refused, `${shown} isn't a normal file or folder, so it wasn't read. Remove it from inbox\\.`);
        else ur(item.refused, `${shown}: its name has ${item.why ?? "characters Windows can't use safely"}, so it wasn't read. Rename it to a plain name, then run the check again.`);
        continue;
      }
      // The customer's own equipment list is read separately; an old Excel or text export needs saving as .xlsx first.
      if (item.list === "unreadable") {
        ur("list-format", `${shown}: an old Excel or text export the check can't read. Open it in Excel, Save As .xlsx into inbox\\, then run the check again.`);
        continue;
      }
      if (item.list) continue;
      const ext = extOf(item.path);
      const isPhoto = PHOTO_EXTENSIONS.includes(ext);
      const isDoc = DOCUMENT_EXTENSIONS.includes(ext);
      if (WORD_EXTENSIONS.includes(ext)) ur("file-type", `${shown}: a document the app can't show. Copy what renters need onto the CALL SHEET (their rules) or MODELS, or save it as PDF.`);
      else if (!isPhoto && !isDoc && !LOGO_EXTENSIONS.includes(ext)) ur("file-type", `${shown}: this file type can't be used. Convert it, or ask for a JPG, PNG, HEIC or PDF.`);
      else if (isPhoto && item.bytes > PHOTO_MAX_BYTES) ur("file-too-large", `${shown} is over 100 MB: shrink it, or ask for a smaller copy.`);
      else if (!isPhoto && isDoc && item.bytes > DOCUMENT_MAX_BYTES) ur("file-too-large", `${shown} is over 50 MB: ask for a smaller copy.`);
    }
    for (const [k, folder] of up.byAsset) if (!assetCodes.has(k)) uploadReasons.push(reason({ level: "file", ref: `Photos/${folder.folder}/`, tab: "inbox", who: "mulemark", severity: "blocker", code: "photo-folder-unknown", message: `inbox\\Photos\\${folder.folder}\\ doesn't match an asset code on ASSETS.` }));
    for (const [k, folder] of up.byModel) if (!models.has(k)) uploadReasons.push(reason({ level: "file", ref: `Model documents/${folder.folder}/`, tab: "inbox", who: "mulemark", severity: "blocker", code: "model-folder-unknown", message: `inbox\\Model documents\\${folder.folder}\\ doesn't match a model name on MODELS.` }));
  }

  // ---------------------------------------------------------------- reader issues
  for (const issue of intake.issues) {
    const where = [issue.tab, issue.cell].filter(Boolean).join(" ");
    const r = { level: "general", ref: where || "Workbook", tab: issue.tab ?? null, row: issue.row ?? null, cell: issue.cell ?? null, key: issue.key ?? null };
    if (issue.kind === "formula") general.push(reason({ ...r, who: "mulemark", severity: "blocker", code: "formula-in-input", message: `${where}: a formula was in an input cell; it wasn't run. Type the value instead.` }));
    else if (issue.kind === "held-back") general.push(reason({ ...r, who: "mulemark", severity: "blocker", code: "formula-like-value", message: `${where}: the value starts with = + - or @, so it was held back. Check their list and type it without that first character.` }));
    else if (issue.kind === "error") general.push(reason({ ...r, who: "mulemark", severity: "blocker", code: "cell-error", message: `${where}: the cell shows an error. Type the value instead.` }));
    else if (issue.kind === "card-number" || issue.kind === "password") general.push(reason({ ...r, who: "mulemark", severity: "blocker", code: "sensitive-data", message: `${where}: ${issue.kind === "card-number" ? "looks like a card number" : "looks like a password"}. It was not copied; delete the received file and ask for it to be removed.` }));
    else if (issue.kind === "missing-tab" || issue.kind === "missing-table") general.push(reason({ ...r, who: "mulemark", severity: "blocker", code: issue.kind, message: issue.detail }));
    else general.push(reason({ ...r, severity: "warning", code: issue.kind, message: `${where ? `${where}: ` : ""}${issue.detail}` }));
  }

  const modelList = [...models.values()].map((m) => {
    const leftOut = m.assets.length === 0 && Boolean(m.leftOut?.length);
    return { name: m.name, row: m.record.row, values: m.record.values, assets: m.assets, leftOut: m.leftOut ?? [], deferred: m.deferred ?? [], prepared: m.prepared, category: m.category, reasons: m.reasons, status: leftOut ? "LEFT_OUT" : statusOf(m.reasons) };
  });
  const count = (list) => Object.fromEntries(STATUSES.map((s) => [s, list.filter((x) => x.status === s).length]));
  const leftOut = assets.filter((a) => a.leftOut).length;
  return {
    company: { reasons: companyReasons, status: statusOf(companyReasons) },
    models: modelList,
    assets,
    files: fileReasons,
    upload: { checked: Boolean(up), count: up?.items.length ?? 0, reasons: uploadReasons },
    general,
    // total: every machine on ASSETS; inBatch: the ones this batch works on (not left out for now).
    summary: { assets: count(assets), models: count(modelList), draftImportable: assets.filter((a) => a.draftImport).length, total: assets.length, leftOut, inBatch: assets.length - leftOut },
  };
}

/** Every reason someone must act on, without inherited duplicates. */
export function allReasons(result) {
  return [
    ...result.general,
    ...result.company.reasons,
    ...result.models.flatMap((m) => m.reasons),
    ...result.assets.flatMap((a) => a.own),
    ...result.files,
    ...result.upload.reasons,
  ];
}

/** Return template for a model or asset category (mirror of the app's exact aliases), or "generic". */
export function returnTemplate(category) {
  return returnTemplateForCategory(category) ?? "generic";
}
