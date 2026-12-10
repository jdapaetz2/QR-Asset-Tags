/**
 * Engineering Phase E3 — everything `onboard:check` writes from an assessed intake (kit 2.1):
 *
 *  - the current-import CSV for lib/onboarding/import.ts (draft-importable assets only; publish and QR flags off; no
 *    template key, so no category text is ever seeded as page content);
 *  - the content-contract manifest (schema 1.3.0, kind customer-onboarding) for E4: one model per MODELS row, assets
 *    pointing at it, sources with conservative rights, never shareable across organizations, no real names, and the
 *    batch's measurements from the CALL SHEET's dates and time;
 *  - the to-do list (Markdown: what to ask the customer, Mulemark's own work, warnings, then the details), a
 *    formula-guarded readiness XLSX, and the one consolidated questions email (customer items only).
 *
 * Stable keys (E4B): a model's key follows its make, model and configuration, never its row; every item has a stable
 * question id (questionId), so a later version of the questions email can say what's new, still open or answered.
 * Identical questions about several machines of one model are asked once, and a machine is named by its row in the
 * customer's own list when the fill recorded it.
 */
import { hash } from "node:crypto";
import { createRequire } from "node:module";

import { codeSummary, rangeSummary } from "./codes.mjs";
import { toCsv } from "./csv.mjs";
import { COMPANY_SECTIONS, allFields } from "./field-mapping.mjs";
import { BRAND, KIT, OFFICE_FONT, PLANNING, RETURN_MODE_BY_LABEL, isEmail, returnTemplateForCategory, yearProblem } from "./kit-config.mjs";
import { isUnknown } from "./read.mjs";
import { STATUSES, allReasons, isoDate, nonNegative, statusOf } from "./readiness.mjs";
import { normalizeOoxml } from "./zip.mjs";

const require = createRequire(import.meta.url);

/** lib/onboarding/import.ts IMPORT_COLUMNS (the parity test compares the two). */
export const IMPORT_COLUMNS = [
  "asset_code",
  "asset_name",
  "category",
  "make",
  "model",
  "serial_number",
  "year",
  "support_phone_override",
  "support_email_override",
  "cover_image_url",
  "template_key",
  "create_qr_link",
  "publish_asset",
  "publish_equipment_page",
  "return_inspection_template_key",
];

export function slug(text, max = 40) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

const known = (v) => (v && !isUnknown(v) ? v : null);
const norm = (s) => String(s ?? "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");

// ------------------------------------------------------------------------------------------------ stable keys

/** A question's stable id: "Q-" and the first 6 hex digits of SHA-256 of "scope|key|code" (scope: company, model, asset or file). */
export function questionId(scope, key, reasonCode) {
  return `Q-${sha256(`${scope}|${key}|${reasonCode}`).slice(0, 6)}`;
}

/** What a model's key stands for: its make, model and configuration as normalized text (unknown answers blank), and its MODELS name. */
export function modelIdentity(model) {
  const v = model.values ?? {};
  return [...["model.make", "model.model", "model.version"].map((k) => norm(known(v[k]) ?? "")), norm(model.name)].join("|");
}

/**
 * Stable model_key per model: Map(normalized MODELS name → key). A prepared pack's key is used as given and never
 * changed. Otherwise make.model.configuration, each part slugged from the normalized value (an unknown answer reads
 * "unknown", a blank configuration "std"), so a key follows the model, never its row. Keys that two or more models
 * would share each get "-" and a short hash of that model's normalized identity (not a number by row order), longer
 * only if a hash still meets another key. The schema's pattern (^[a-z0-9-]+(\.[a-z0-9-]+)+$) always holds.
 */
export function stableModelKeys(models) {
  const base = models.map((m) => {
    const v = m.values ?? {};
    const prepared = m.prepared?.model_key ?? null;
    const key = prepared ?? [slug(known(v["model.make"])) || "unknown", slug(known(v["model.model"])) || "unknown", slug(known(v["model.version"])) || "std"].join(".");
    return { name: norm(m.name), key, prepared: Boolean(prepared), digest: sha256(modelIdentity(m)), len: 6 };
  });
  const claims = new Map();
  for (const b of base) claims.set(b.key, (claims.get(b.key) ?? 0) + 1);
  const shared = (b) => !b.prepared && claims.get(b.key) > 1;
  const keyOf = (b) => (shared(b) ? `${b.key}-${b.digest.slice(0, b.len)}` : b.key);
  for (;;) {
    const byKey = new Map();
    for (const b of base) byKey.set(keyOf(b), [...(byKey.get(keyOf(b)) ?? []), b]);
    const clash = [...byKey.values()].flatMap((g) => (g.length > 1 ? g.filter((b) => shared(b) && b.len < 64) : []));
    if (!clash.length) break;
    for (const b of clash) b.len = Math.min(64, b.len + 2);
  }
  return new Map(base.map((b) => [b.name, keyOf(b)]));
}

// ------------------------------------------------------------------------------------------------ CSV

/** A blank tag answer means New tag (kit 2.0). */
export const wantsNewTag = (values) => !values["asset.tag"] || values["asset.tag"] === "New tag";

function splitSupport(value) {
  const v = known(value);
  if (!v) return { phone: "", email: "" };
  if (isEmail(v)) return { phone: "", email: v.trim() };
  if (/^\+?[\d\s().-]+(?:\s*(?:ext\.?|extension|x|#)\s*\d{1,6})?$/i.test(v)) return { phone: v.trim(), email: "" };
  return { phone: "", email: "" };
}

/** CSV for today's importer: draft-importable assets only, everything private, no template text. */
export function currentImportCsv(result) {
  const models = new Map(result.models.map((m) => [norm(m.name), m]));
  const rows = result.assets
    .filter((a) => a.draftImport)
    .map((a) => {
      const v = a.values;
      const model = a.modelName ? models.get(norm(a.modelName)) : null;
      const year = known(v["asset.year"]);
      const support = splitSupport(v["asset.unit_support"]);
      return [
        v["asset.code"],
        v["asset.name"],
        known(v["asset.category"]) ?? model?.category ?? "",
        known(model?.values["model.make"]) ?? "",
        known(model?.values["model.model"]) ?? "",
        known(v["asset.serial"]) ?? "",
        year && !yearProblem(year) ? year : "",
        support.phone,
        support.email,
        "",
        "",
        "false",
        "false",
        "false",
        "",
      ];
    });
  return toCsv(IMPORT_COLUMNS, rows, { mode: "machine" });
}

// ------------------------------------------------------------------------------------------------ manifest

function review(reasons) {
  const uniq = (xs) => [...new Set(xs)];
  return {
    status: statusOf(reasons),
    blockers: uniq(reasons.filter((r) => r.severity === "blocker").map((r) => r.message)),
    warnings: uniq(reasons.filter((r) => r.severity === "warning").map((r) => r.message)),
    missing_facts: uniq(reasons.filter((r) => r.severity === "blocker" && r.who === "customer").map((r) => r.message)),
  };
}

/** Rights of a manual given by web link. Blank or Not sure means the default: renters get the maker's official link. */
const MANUAL_RIGHTS = {
  "Link to the maker's copy": { status: "unknown", redistribution: "link-only" },
  "Show our copy": { status: "customer-supplied", redistribution: "private-only" },
  "Staff only": { status: "customer-supplied", redistribution: "private-only" },
};
const manualRights = (share) => MANUAL_RIGHTS[share] ?? MANUAL_RIGHTS["Link to the maker's copy"];
const PHOTO_RIGHTS = {
  "We took it": { status: "customer-supplied", redistribution: "public-host" },
  "Maker's photo, permitted": { status: "oem-permission", redistribution: "private-only" },
  "Not sure": { status: "unknown", redistribution: "private-only" },
};
const OPENNESS = { blocked: 0, "private-only": 1, "link-only": 2, "public-host": 3 };

/**
 * Rights from a FILES & NOTES row's two answers. Only "we made it" and "renters" together allow hosting; a maker's
 * file for renters is link-only until Mulemark records the maker's permission; anything unsure stays private.
 */
export function fileRowRights(values) {
  const source = values["file.source"];
  const status = source === "We made it or took it" ? "customer-supplied" : "unknown";
  if (values["file.audience"] !== "Renters, on our pages") return { status, redistribution: "private-only" };
  if (source === "We made it or took it") return { status, redistribution: "public-host" };
  return { status, redistribution: source === "From the maker" ? "link-only" : "private-only" };
}

/**
 * The CALL SHEET's Day 0 and customer wait as contract batch.measurements (valid values only; nothing when none). Since
 * kit 2.1 the other dates come from the app's records and the minutes from the batch tool's time log.
 */
export function batchMeasurements(cv) {
  const m = {};
  const complete = isoDate(cv["batch.complete_on"]);
  const wait = nonNegative(cv["batch.customer_wait_hours"]);
  if (complete) m.batch_complete_at = complete;
  if (wait !== null) m.customer_wait_hours = wait;
  return Object.keys(m).length ? { measurements: m } : {};
}

/**
 * The content-contract manifest for E4. Returns { manifest, excluded } or { manifest: null, reason } when the company
 * name (the one "start" fact at company level) is missing.
 */
export function buildManifest(intake, result, { batchId, fictional = false } = {}) {
  const cv = intake.company.values;
  if (!known(cv["company.name"])) return { manifest: null, reason: "The company name is missing, so no manifest was written." };
  // A FILES & NOTES row about a file can only narrow what its folder default allows (the stricter answer wins).
  const fileRows = new Map();
  for (const f of intake.files) {
    const name = known(f.values["file.name"]);
    if (name && !fileRows.has(norm(name))) fileRows.set(norm(name), f.values);
  }
  const listed = new Set();
  const sources = new Map();
  const addSource = (id, s) => {
    let sid = `src-${slug(id, 50) || "x"}`;
    for (let n = 2; sources.has(sid); n++) sid = `src-${slug(id, 46) || "x"}-${n}`;
    let rights = s.rights;
    const row = fileRows.get(norm(s.title));
    if (row) {
      listed.add(norm(s.title));
      const fromRow = fileRowRights(row);
      if (OPENNESS[fromRow.redistribution] < OPENNESS[rights.redistribution]) rights = fromRow;
    }
    sources.set(sid, { source_id: sid, ...s, rights: { ...rights, shareable_across_orgs: false } });
    return sid;
  };

  const policies = [];
  for (const f of COMPANY_SECTIONS.flatMap((s) => s.fields).filter((x) => x.key.startsWith("rules."))) {
    const text = known(cv[f.key]);
    if (text) policies.push({ policy_id: `pol-${slug(f.key.split(".")[1])}`, text, owner: "customer" });
  }
  const organization = {
    name: cv["company.name"],
    ...(fictional ? { fictional: true } : {}),
    support: {
      ...(known(cv["company.support_phone"]) ? { phone: cv["company.support_phone"] } : {}),
      ...(known(cv["company.support_email"]) && isEmail(cv["company.support_email"]) ? { email: cv["company.support_email"] } : {}),
    },
    notifications: {
      ...(RETURN_MODE_BY_LABEL[cv["alerts.return_mode"]] ? { return_mode: RETURN_MODE_BY_LABEL[cv["alerts.return_mode"]] } : {}),
      address_role: "set by the customer's Administrator in Settings › Notifications",
    },
    policies,
    approver: { ...(known(cv["approver.title"]) ? { role: cv["approver.title"] } : {}), name_ref: "setup workbook, CALL SHEET, approver's name (private storage)" },
  };
  if (/^#[0-9A-Fa-f]{6}$/.test(cv["company.brand_color"] ?? "")) organization.primary_color = cv["company.brand_color"];
  if (known(cv["company.logo_file"])) organization.logo = { source_id: addSource(`logo-${cv["company.logo_file"]}`, { kind: "customer-file", title: cv["company.logo_file"], rights: { status: "customer-supplied", redistribution: "public-host" }, verification: "unverified" }) };

  const stableKeys = stableModelKeys(result.models);
  const modelKeyByName = new Map();
  const models = result.models.filter((m) => m.status !== "LEFT_OUT").map((m) => {
    const v = m.values;
    const key = stableKeys.get(norm(m.name));
    modelKeyByName.set(norm(m.name), key);
    const make = known(v["model.make"]) ?? "Unknown make";
    const model = known(v["model.model"]) ?? "Unknown model";
    const manual = v["model.manual"];
    const share = v["model.manual_share"];
    let manualRef;
    if (manual && /^https?:\/\//i.test(manual)) {
      manualRef = { source_id: addSource(`${key}-manual`, { kind: "oem-manual", title: `${make} ${model} manual`, url: manual, rights: manualRights(share), verification: "unverified" }), delivery: "link" };
    } else if (manual && !isUnknown(manual)) {
      // A file the customer sent. Hosted only for "Show our copy" (once permission is on record) or "Staff only";
      // otherwise renters get the maker's official link and the file itself stays private.
      const hosted = share === "Show our copy" || share === "Staff only";
      const rights = hosted ? MANUAL_RIGHTS[share] : { status: "unknown", redistribution: "private-only" };
      manualRef = { source_id: addSource(`${key}-manual`, { kind: "oem-manual", title: manual, rights, verification: "unverified", availability: "in-hand" }), delivery: hosted ? "hosted" : "link" };
    } else {
      manualRef = { source_id: addSource(`${key}-manual`, { kind: "oem-manual", title: `${make} ${model} manual (not established)`, rights: { status: "unknown", redistribution: "blocked" }, verification: "unverified", ...(manual === "Not available" ? { availability: "unavailable" } : {}) }), delivery: "link" };
    }
    // "Your instructions for renters": the customer's own file, for their own pages, unless a FILES row narrows it.
    const instructions = known(v["model.instructions"]);
    if (instructions && norm(instructions) !== "none") addSource(`${key}-instructions`, { kind: "customer-file", title: instructions, rights: { status: "customer-supplied", redistribution: "public-host" }, verification: "unverified" });
    const returnRules = known(v["model.return_rules"]);
    if (returnRules) policies.push({ policy_id: `pol-${slug(key, 50)}-return`, text: returnRules, owner: "customer" });
    const template = returnTemplateForCategory(m.category) ?? "generic";
    const photo = known(v["model.photo"]);
    const out = {
      model_key: key,
      manufacturer: make,
      model,
      category: m.category ?? "",
      configuration: { version: known(v["model.version"]), fuel_or_power: known(v["model.fuel"]) },
      ...(v["model.manual_depends"] ? { applicability: { notes: `Manual changes by year or serial: ${v["model.manual_depends"]} (customer).` } } : {}),
      manual: manualRef,
      templates: { return: template, outbound: template, equipment_page_seed: null },
      common_accessories: (known(v["model.accessories"]) ?? "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean),
      review: review(m.reasons),
    };
    if (photo && photo !== "Use asset photos") out.photo = { source_id: addSource(`${key}-photo`, { kind: "photo", title: photo, rights: PHOTO_RIGHTS[v["model.photo_permission"]] ?? PHOTO_RIGHTS["Not sure"], verification: "unverified" }) };
    return out;
  });

  const excluded = [];
  const assets = [];
  for (const a of result.assets) {
    if (!a.draftImport) {
      excluded.push({ code: a.code, row: a.row, status: a.status });
      continue;
    }
    const v = a.values;
    const key = a.modelName ? modelKeyByName.get(norm(a.modelName)) : null;
    const year = known(v["asset.year"]);
    const support = splitSupport(v["asset.unit_support"]);
    const out = {
      asset_code: v["asset.code"],
      asset_name: v["asset.name"],
      model_key: key ?? null,
      ...(known(v["asset.category"]) ? { category: v["asset.category"] } : {}),
      year: year && !yearProblem(year) ? Number(year) : null,
      serial_number: known(v["asset.serial"]),
      fitted_options: (known(v["asset.fitted"]) ?? "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean),
      qr: { create: wantsNewTag(v) },
      publish_intent: false,
      review: review(a.reasons),
    };
    // The photo as the check sees it: a blank answer with photos saved in inbox\Photos\<code>\ counts as that folder.
    const photo = a.photo ?? v["asset.photo"];
    if (photo === "In Photos folder") out.photo = { source_id: addSource(`photos-${v["asset.code"]}`, { kind: "photo", title: `Photos/${v["asset.code"]}/`, rights: { status: "customer-supplied", redistribution: "public-host" }, verification: "unverified" }) };
    else if (photo === "Use model photo" && key && models.find((m) => m.model_key === key)?.photo) out.photo = { source_id: models.find((m) => m.model_key === key).photo.source_id };
    if (support.phone || support.email) out.support_overrides = { ...(support.phone ? { phone: support.phone } : {}), ...(support.email ? { email: support.email } : {}) };
    const diff = known(v["asset.differences"]);
    if (diff) {
      const sid = addSource(`${v["asset.code"]}-statement`, { kind: "customer-statement", title: `Customer statement, ASSETS row ${a.row}`, rights: { status: "customer-supplied", redistribution: "private-only" }, verification: "unverified" });
      out.exceptions = [{ step_id: "exception-1", text: diff, source_refs: [{ source_id: sid }], safety_critical: false, status: "REVIEW_REQUIRED", status_reason: "Customer statement; reviewed before any use." }];
    }
    assets.push(out);
  }

  // FILES & NOTES rows no other answer refers to become sources of their own, with the rights their two answers give.
  for (const f of intake.files) {
    const v = f.values;
    const name = known(v["file.name"]);
    if (!name || listed.has(norm(name))) continue;
    const maker = v["file.source"] === "From the maker";
    const kind = v["file.kind"] === "Photo" ? "photo" : maker ? (v["file.kind"] === "Manual" ? "oem-manual" : "oem-document") : "customer-file";
    addSource(`file-${name}`, { kind, title: name, ...(known(v["file.for"]) ? { applicability: `For ${v["file.for"]}` } : {}), rights: fileRowRights(v), verification: "unverified" });
  }

  const companySlug = slug(cv["company.name"], 28) || "company";
  // The batch id usually starts with the company's slug (onboard.mjs); drop the repeat so the batch number survives.
  const fullSlug = slug(cv["company.name"], 60);
  const batchPart = slug(fullSlug && String(batchId).startsWith(`${fullSlug}-`) ? String(batchId).slice(fullSlug.length + 1) : batchId, 28) || "batch";
  const manifest = {
    schema_version: "1.3.0",
    manifest_id: `intake-${companySlug}-${batchPart}`.slice(0, 64).replace(/-+$/, ""),
    kind: "customer-onboarding",
    batch: { batch_id: batchId, launch_scope: "all", research_minutes_per_model_cap: KIT.researchMinutesPerModel, ...batchMeasurements(cv) },
    organization,
    sources: [...sources.values()],
    models,
    assets,
    approval: { status: "not_requested" },
  };
  return { manifest, excluded };
}

/** Validate with ajv 6 (installed with ESLint, as the pack tests use it); draft-07 needs nothing else. */
export function validateManifest(manifest, schema) {
  const Ajv = require("ajv");
  const ajv = new Ajv({ allErrors: true });
  const ok = ajv.validate(schema, manifest);
  return { ok, errors: ok ? [] : ajv.errors.map((e) => `${e.dataPath} ${e.message}`) };
}

// ------------------------------------------------------------------------------------------------ report

const WHO = { customer: "Customer", mulemark: "Mulemark", null: "Warning" };
const where = (r) => [r.tab, r.cell ?? (r.row ? `row ${r.row}` : null), r.field].filter(Boolean).join(" · ");
const md = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n+/g, " ");

/** Warnings grouped by what they say (e.g. "no photo yet" on 40 machines is one line), with a few examples each. */
export function warningSummary(reasons) {
  const groups = new Map();
  for (const r of reasons.filter((x) => x.severity === "warning")) {
    if (!groups.has(r.code)) groups.set(r.code, { code: r.code, example: r.message, refs: [] });
    const g = groups.get(r.code);
    if (!g.refs.includes(r.ref)) g.refs.push(r.ref);
  }
  return [...groups.values()].map((g) => {
    if (g.refs.length === 1) return g.example;
    const shown = g.refs.slice(0, 4).join(", ");
    const generic = g.example.replace(/^[^:]+:\s*/, "");
    return `${generic.charAt(0).toUpperCase()}${generic.slice(1)} (${g.refs.length}: ${shown}${g.refs.length > 4 ? ", …" : ""})`;
  });
}

/**
 * The to-do list for Mulemark: what to ask the customer (on the call, or once by email), Mulemark's own work, the
 * warnings in one line each, then the details by company, model and machine.
 */
export function todoMarkdown(intake, result, { batchId, checkedAt, sourceSha256 }) {
  const lines = [];
  const company = intake.company.values["company.name"] ?? "(company name missing)";
  const reasons = allReasons(result);
  const ask = missingItemsMarkdown(missingItems(result, "customer"), { refs: true });
  const mine = missingItemsMarkdown(missingItems(result, "mulemark"), { refs: true });
  const warnings = warningSummary(reasons);
  const s = result.summary.assets;
  const checked = /T\d\d:\d\d/.test(checkedAt) ? `${checkedAt.slice(0, 10)} ${checkedAt.slice(11, 16)} UTC` : checkedAt;
  lines.push(`# To do: ${md(company)}`, "");
  lines.push(`Batch \`${batchId}\` · checked ${checked} · setup workbook ${intake.meta.workbook_version ?? "unknown"} · field mapping ${KIT.mappingVersion}`);
  lines.push(`Source: \`${md(intake.meta.file)}\`${sourceSha256 ? ` (SHA-256 \`${sourceSha256.slice(0, 16)}…\`)` : ""} · inbox ${result.upload.checked ? `${result.upload.count} files checked` : "not checked"}`, "");
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (result.summary.total === 0) lines.push("**No machines yet.** Save the customer's equipment list in `inbox\\` and run the check again; it fills MODELS and ASSETS from it.", "");
  else
    lines.push(
      `**${plural(result.summary.inBatch, "machine")}, ${plural(result.models.filter((m) => m.status !== "LEFT_OUT").length, "model")}${result.summary.leftOut ? ` (and ${result.summary.leftOut} left out for now)` : ""}.** To ask the customer: ${plural(ask.count, "item")}. Your work: ${plural(mine.count, "item")}. ` +
        `Ready for the preview: ${plural(s.READY + s.READY_WITH_WARNINGS, "machine")}. ${result.summary.draftImportable} can be imported now as private drafts.`,
      "",
    );
  lines.push(`## Ask the customer (${ask.count})`, "");
  lines.push(ask.count ? "Ask on the call. Anything still open afterwards is in `questions-email.txt`, the one email of questions." : "Nothing to ask.", "");
  if (ask.count) lines.push(ask.text, "");
  lines.push(`## Your work (${mine.count})`, "");
  if (mine.count) lines.push(mine.text, "");
  else lines.push("Nothing.", "");
  const leftOut = result.assets.filter((a) => a.leftOut);
  if (leftOut.length) {
    lines.push(`## Left out for now (${leftOut.length})`, "", "The customer chose to wait on these: they aren't asked about, imported or drafted in this batch. To add one, set This batch to Include on ASSETS and run the check again.", "");
    for (const a of leftOut) lines.push(`- ${md(a.code ?? "(no code)")} (ASSETS row ${a.row})${a.deferred.length ? `: ${plural(a.deferred.length, "item")} to settle when it comes back (${md([...new Set(a.deferred.map((r) => r.code))].join(", "))})` : ""}`);
    lines.push("");
  }
  lines.push(`## Warnings (${warnings.length})`, "", ...(warnings.length ? warnings.map((w) => `- ${md(w)}`) : ["None."]), "");

  const list = (rs) => rs.map((r) => `- **${WHO[r.severity === "warning" ? null : r.who]}** · ${md(where(r))}: ${md(r.message)}`);
  lines.push("## Details", "", `| | ${STATUSES.join(" | ")} |`, `|---|${STATUSES.map(() => "---").join("|")}|`);
  lines.push(`| Machines | ${STATUSES.map((x) => result.summary.assets[x]).join(" | ")} |`);
  lines.push(`| Models | ${STATUSES.map((x) => result.summary.models[x]).join(" | ")} |`, "");
  lines.push(`### Company and people: ${result.company.status}`, "", ...(result.company.reasons.length ? list(result.company.reasons) : ["- Nothing to do."]), "");
  if (result.general.length) lines.push("### Workbook", "", ...list(result.general), "");
  for (const model of result.models) {
    lines.push(`### ${md(model.name)}: ${model.status}`, "", `${model.assets.length} machine${model.assets.length === 1 ? "" : "s"}${model.prepared ? ` · prepared pack \`${model.prepared.model_key}\`${model.prepared.content_version ? ` (${model.prepared.content_version})` : ""}` : ""}`, "");
    lines.push(...(model.reasons.length ? list(model.reasons) : ["- Nothing to do."]), "");
  }
  lines.push("### Machines", "", "Each machine also carries its model's items. Own items only below.", "", "| Code | Row | Model | Status | Draft import | Own items |", "|---|---|---|---|---|---|");
  for (const a of result.assets) {
    const items = a.own.map((r) => `${WHO[r.severity === "warning" ? null : r.who]}: ${r.message}`).join(" ") || "—";
    lines.push(`| ${md(a.code ?? "(none)")} | ${a.row} | ${md(a.modelName ?? a.values["asset.model"] ?? "")} | ${a.status} | ${a.draftImport ? "yes" : "no"} | ${md(items)} |`);
  }
  lines.push("");
  if (result.files.length || result.upload.reasons.length) lines.push("### Files and inbox", "", ...list([...result.files, ...result.upload.reasons]), "");
  if (intake.notes.length) lines.push("### Notes", "", ...intake.notes.map((n) => `- **${md(n.values["note.about"] ?? "General")}:** ${md(n.values["note.text"] ?? "")}`), "");
  if (intake.meta.notes?.length) lines.push("### Reader notes", "", ...intake.meta.notes.map((n) => `- ${md(n)}`), "");
  return `${lines.join("\n")}\n`;
}

const guard = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

/** Readiness workbook: SUMMARY, ITEMS and ASSETS tabs; every text cell guarded like lib/export/csv.ts. */
export async function reportWorkbook(intake, result, { batchId, checkedAt }) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Mulemark";
  wb.created = KIT.fixedDate;
  wb.modified = KIT.fixedDate;
  const head = (ws, labels, widths) => {
    ws.addRow(labels.map(guard));
    ws.getRow(1).font = { name: OFFICE_FONT, bold: true };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${BRAND.bone}` } };
    widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };
  const summary = wb.addWorksheet("SUMMARY");
  head(summary, ["Item", "Value"], [40, 60]);
  [
    ["Company", intake.company.values["company.name"] ?? ""],
    ["Batch", batchId],
    ["Checked", checkedAt],
    ["Field mapping", KIT.mappingVersion],
    ["Assets", result.summary.total],
    ["Draft-importable assets", result.summary.draftImportable],
    ...STATUSES.map((s) => [`Assets ${s}`, result.summary.assets[s]]),
    ...STATUSES.map((s) => [`Models ${s}`, result.summary.models[s]]),
  ].forEach((row) => summary.addRow(row.map((v) => (typeof v === "number" ? v : guard(v)))));
  const items = wb.addWorksheet("ITEMS");
  head(items, ["Level", "About", "Who", "Severity", "Tab", "Row", "Cell", "Field", "Message"], [10, 28, 11, 10, 18, 6, 10, 32, 90]);
  for (const r of allReasons(result)) items.addRow([r.level, r.ref, WHO[r.severity === "warning" ? null : r.who], r.severity, r.tab ?? "", r.row ?? "", r.cell ?? "", r.field ?? "", r.message].map((v) => (typeof v === "number" ? v : guard(v))));
  const assets = wb.addWorksheet("ASSETS");
  head(assets, ["Code", "Row", "Model", "Status", "Draft import", "Own items", "Items with model"], [14, 6, 28, 30, 15, 12, 19]);
  for (const a of result.assets) assets.addRow([guard(a.code ?? ""), a.row, guard(a.modelName ?? ""), a.status, a.draftImport ? "yes" : "no", a.own.length, a.reasons.length]);
  // E5B visual QA: the rows under each heading in Arial too, like the rest of the kit.
  for (const ws of [summary, items, assets]) ws.eachRow((row, n) => n > 1 && (row.font = { name: OFFICE_FONT }));
  return normalizeOoxml(Buffer.from(await wb.xlsx.writeBuffer()), { date: KIT.fixedDate });
}

// ------------------------------------------------------------------------------------------------ the one request

/** "row 12 of your list", "rows 4–6 of your list", or on a named sheet when their file had more than one. */
function listPhrase(rows, sheet) {
  return `${rows.length === 1 ? "row" : "rows"} ${rangeSummary(rows)} ${sheet ? `on the "${sheet}" sheet of your list` : "of your list"}`;
}

/**
 * One machine's question as the customer reads it: their unit number (and the machine's name where the question
 * gives it), with its row in their own list when the fill recorded it; otherwise the setup workbook's reference, as
 * the reason words it (the unit number, or the ASSETS row of a machine without one).
 */
function askedAbout(r, a) {
  if (!a?.listRow || r.text === undefined) return r.message;
  const list = listPhrase([a.listRow.row], a.listRow.sheet);
  if (r.code === "code-missing") return `${r.subject === "A machine on your list" ? `The machine on ${list}` : `${r.subject} (${list})`}${r.sep}${r.text}`;
  if (!a.code) return `${list.charAt(0).toUpperCase()}${list.slice(1)}${r.subjectName ? ` (${r.subjectName})` : ""}${r.sep}${r.text}`;
  return `${r.subject} (${[r.subjectName, list].filter(Boolean).join(", ")})${r.sep}${r.text}`;
}

/** The key a machine's own items are filed under: its unit number, or its ASSETS row when it has none. */
const machineKey = (a) => (a.code ? norm(a.code) : `row ${a.row}`);

/**
 * Blockers for one party ("customer": the one consolidated request; "mulemark": the to-do list's own work), numbered,
 * grouped company → each model with its machines → machines without a model → files. Never warnings.
 *
 * Every item carries a stable question id (`id`, questionId): company items by their subject, a model's by its stable
 * model key, a machine's by its unit number (or ASSETS row), files by name. For the customer, identical questions about
 * machines of one model (same reason, same words, each with a unit number) become one item, "<count> machines
 * (<unit numbers>): <question>", whose id is the model's (scope model, its key, the reason code), so it keeps its id as
 * machines are answered. A machine's question names its row in the customer's own list when the fill recorded it.
 * Company and file items stay as they are.
 */
export function missingItems(result, who = "customer") {
  const mine = (r) => r.severity === "blocker" && r.who === who;
  const keys = stableModelKeys(result.models);
  const item = (r, scope, key, extra = {}) => ({ ...r, id: questionId(scope, key, extra.code ?? r.code), ...extra, code: r.code });
  const forMachine = (a, r) => item(r, "asset", machineKey(a), who === "customer" ? { message: askedAbout(r, a) } : {});
  const groups = [];
  const companyItems = [...result.general, ...result.company.reasons].filter(mine).map((r) => item(r, "company", norm(r.ref)));
  if (companyItems.length) groups.push({ title: who === "customer" ? "Your company and team" : "Company, people and the workbook", items: companyItems });
  for (const model of result.models) {
    const modelKey = keys.get(norm(model.name));
    const own = model.reasons.filter(mine).map((r) => item(r, "model", modelKey));
    const entries = result.assets.filter((a) => a.modelName === model.name).flatMap((a) => a.own.filter(mine).map((r) => ({ a, r })));
    const mergeable = ({ a, r }) => who === "customer" && Boolean(a.code) && typeof r.text === "string" && r.sep === ": ";
    // Several wordings of one reason in one model (a value in the question) keep their ids apart by a hash of the words.
    const wordings = new Map();
    for (const e of entries.filter(mergeable)) wordings.set(e.r.code, new Set([...(wordings.get(e.r.code) ?? []), e.r.text]));
    const machineItems = [];
    const merged = new Map();
    for (const e of entries) {
      if (!mergeable(e)) {
        machineItems.push(forMachine(e.a, e.r));
        continue;
      }
      const k = `${e.r.code}\u0000${e.r.text}`;
      if (!merged.has(k)) {
        merged.set(k, []);
        machineItems.push(k);
      }
      merged.get(k).push(e);
    }
    const assetItems = machineItems.map((x) => {
      if (typeof x !== "string") return x;
      const members = merged.get(x);
      const { a, r } = members[0];
      const code = wordings.get(r.code).size > 1 ? `${r.code}#${sha256(r.text).slice(0, 6)}` : r.code;
      if (members.length === 1) return item(r, "model", modelKey, { code, message: askedAbout(r, a) });
      const codes = members.map((m) => m.a.code);
      const rows = members.map((m) => m.a.listRow?.row).filter(Boolean);
      const sheets = new Set(members.map((m) => m.a.listRow?.sheet ?? null));
      const list = rows.length === members.length && sheets.size === 1 ? `; ${listPhrase(rows, [...sheets][0])}` : "";
      return item(r, "model", modelKey, {
        code,
        message: `${members.length} machines (${codeSummary(codes)}${list}): ${r.text}`,
        cell: null,
        row: null,
        at: `${r.tab}, rows ${rangeSummary(members.map((m) => m.a.row))}`,
        machines: codes,
      });
    });
    if (own.length || assetItems.length) groups.push({ title: `${model.name} (${model.assets.length} machine${model.assets.length === 1 ? "" : "s"})`, items: [...own, ...assetItems] });
  }
  const loose = result.assets.filter((a) => !a.modelName).flatMap((a) => a.own.filter(mine).map((r) => forMachine(a, r)));
  if (loose.length) groups.push({ title: "Machines without a model yet", items: loose });
  const files = [...result.files, ...result.upload.reasons].filter(mine).map((r) => item(r, "file", norm(r.ref)));
  if (files.length) groups.push({ title: "Files", items: files });
  return groups;
}

/** Field keys whose facts page guidance depends on (field-mapping.mjs `safety: true`): never guessed, never omitted. */
export const SAFETY_KEYS = new Set(allFields().filter((x) => x.safety).map((x) => x.key));
/** Optional parts a machine can go live without, once the customer says so (the version lists it as a warning). */
const OPTIONAL_PART_CODES = new Set(["photo-permission", "unit-support-invalid"]);

/**
 * The customer's choices for one question (E5B, docs/ONBOARDING_OPERATIONS_RUNBOOK.md §4): "supply" for a company
 * question (it holds every machine); "supply-or-leave-out" for a safety fact or a machine's identity (never guessed,
 * never omitted from a machine that goes live); "supply-skip-or-leave-out" for an optional part.
 */
export function questionChoices(item) {
  if (item.level === "company" || item.level === "file") return "supply";
  if (OPTIONAL_PART_CODES.has(item.code) && !SAFETY_KEYS.has(item.key)) return "supply-skip-or-leave-out";
  return "supply-or-leave-out";
}

const CHOICE_WORDS = {
  supply: "",
  "supply-or-leave-out": " Or: leave it out for now.",
  "supply-skip-or-leave-out": " Or: go live without it, or leave it out for now.",
};

/**
 * Numbered Markdown. refs adds the workbook location and the question id (for Mulemark only: the customer never sees
 * the workbook). marks (Map id → "New" | "Still open") prefixes each item, for a later version of the questions email.
 * choices adds each machine question's choices (the customer's email only).
 */
export function missingItemsMarkdown(groups, { refs = false, marks = null, choices = false } = {}) {
  let n = 0;
  const out = [];
  for (const g of groups) {
    out.push(`**${g.title}**`, "");
    for (const r of g.items) {
      const where = r.tab && r.tab !== "inbox" ? (r.at ?? [r.tab, r.cell ?? (r.row ? `row ${r.row}` : null)].filter(Boolean).join(", ")) : null;
      const at = refs ? ` _(${[where, r.id].filter(Boolean).join(" · ")})_` : "";
      const mark = marks?.get(r.id) ? `[${marks.get(r.id)}] ` : "";
      const choice = choices ? CHOICE_WORDS[questionChoices(r)] : "";
      out.push(`${++n}. ${mark}${r.message}${choice}${at}`);
    }
    out.push("");
  }
  return { text: out.join("\n").trim(), count: n };
}

/** A question in brief: up to its first question mark, or all of it. */
export const briefQuestion = (text) => /^.*?\?(?=\s|$)/s.exec(String(text))?.[0] ?? String(text);

/**
 * The questions email's list, against the previous version of the email (null for the first). With a previous
 * version, each question is marked [New] or [Still open] by its question id, and the previous questions that are gone
 * are listed briefly at the end as answered. Returns { text, count, questions: [{ id, status, text }], resolved:
 * [{ id, text }] }; status is "new" or "still open" (resolved ones are "resolved").
 */
export function questionsEmailList(groups, previous = null) {
  const asked = groups.flatMap((g) => g.items.map((r) => ({ id: r.id, text: r.message })));
  const before = new Set((previous?.questions ?? []).map((q) => q.id));
  const now = new Set(asked.map((q) => q.id));
  const status = (id) => (previous && before.has(id) ? "still open" : "new");
  const marks = previous ? new Map(asked.map((q) => [q.id, status(q.id) === "new" ? "New" : "Still open"])) : null;
  const resolved = (previous?.questions ?? []).filter((q) => !now.has(q.id)).map((q) => ({ id: q.id, text: q.text }));
  const { text, count } = missingItemsMarkdown(groups, { marks, choices: true });
  const answered = resolved.length ? `\n\nAnswered since our last email, thank you:\n\n${resolved.map((q) => `- ${briefQuestion(q.text)}`).join("\n")}` : "";
  return { text: `${text}${answered}`, count, questions: asked.map((q) => ({ id: q.id, status: status(q.id), text: q.text })), resolved };
}

export { codeSummary };

/**
 * Values the check's email drafts (02-questions, 02-received) can fill from the setup workbook. The sender fills the
 * rest ({{…}} stays in place). Email 03 is written by `launch` and email 04 by `release`, from what they include.
 */
export function emailValues(intake, result) {
  const cv = intake.company.values;
  const first = (name) => (known(name) ? String(name).trim().split(/\s+/)[0] : null);
  const admin = intake.people.find((p) => p.values["people.role"] === "Administrator");
  return {
    company_name: known(cv["company.name"]) ?? null,
    contact_first_name: first(admin?.values["people.name"]) ?? first(cv["approver.name"]),
    asset_count: result.summary.inBatch ?? result.summary.total,
    model_count: result.models.filter((m) => m.status !== "LEFT_OUT").length,
  };
}

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function zonedDate(instant, timeZone = KIT.timeZone) {
  const d = typeof instant === "string" && /^\d{4}-\d{2}-\d{2}$/.test(instant) ? new Date(`${instant}T12:00:00Z`) : new Date(instant);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Day 0 plus n working days (Monday to Friday; public holidays are the sender's to check), as { iso, words }, e.g.
 * { iso: "2026-12-14", words: "Monday, December 14" }. Day 0 is the day the complete batch is in, in Pacific Time.
 */
export function targetDate(day0, n = KIT.reviewReadyBusinessDays) {
  const d = new Date(`${zonedDate(day0)}T12:00:00Z`);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left -= 1;
  }
  const iso = d.toISOString().slice(0, 10);
  const words = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(d);
  return { iso, words };
}

/**
 * Whether the batch's model groups fit the build days of the target (PLANNING: provisional estimates), and if not, the
 * first subset to propose: the model groups that cover the most machines, while they fit. Returns { fits,
 * estimate_minutes, capacity_minutes, subset: [{ model, machines }], subset_machines, total_machines }.
 */
export function firstSubset(result) {
  const groups = result.models
    .map((m) => ({ model: m.name, machines: m.assets.length, minutes: PLANNING.groupCheckMinutes + (m.reasons.some((r) => r.code === "manual-search") ? PLANNING.manualSearchMinutes : 0) }))
    .filter((g) => g.machines > 0);
  const capacity = PLANNING.workdayMinutes * PLANNING.buildDays;
  const estimate = groups.reduce((n, g) => n + g.minutes, 0);
  const total = groups.reduce((n, g) => n + g.machines, 0);
  if (estimate <= capacity) return { fits: true, estimate_minutes: estimate, capacity_minutes: capacity, subset: [], subset_machines: total, total_machines: total };
  const subset = [];
  let used = 0;
  for (const g of [...groups].sort((a, b) => b.machines - a.machines || a.model.localeCompare(b.model))) {
    if (used + g.minutes > capacity) continue;
    subset.push({ model: g.model, machines: g.machines });
    used += g.minutes;
  }
  return { fits: false, estimate_minutes: estimate, capacity_minutes: capacity, subset, subset_machines: subset.reduce((n, g) => n + g.machines, 0), total_machines: total };
}

/** The scope sentence of email 02-received: empty when everything fits the target. */
export function scopeNote(subset) {
  if (subset.fits) return "";
  const n = subset.subset.length;
  return `To keep to that date, we suggest a first preview of the ${n} model${n === 1 ? "" : "s"} with the most machines (${subset.subset_machines} of your ${subset.total_machines} machines), with the rest in a second preview. Prefer to wait for everything? Just say so.`;
}

/** The received email's sentence about machines the customer chose to leave out for now: empty when none. */
export function leftOutNote(result) {
  const codes = result.assets.filter((a) => a.leftOut).map((a) => a.code ?? `row ${a.row}`);
  if (!codes.length) return "";
  const one = codes.length === 1;
  return `As you asked, ${codeSummary(codes)} ${one ? "is" : "are"} left out for now. Tell us when you'd like ${one ? "it" : "them"} added.`;
}

/** Fill {{placeholders}}; unknown ones are left in place for the sender. */
export function fillTemplate(template, values) {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (m, key) => (values[key] === undefined || values[key] === null ? m : String(values[key])));
}

export const sha256 = (buf) => hash("sha256", buf);
