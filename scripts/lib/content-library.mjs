/**
 * Engineering Phase E4A — pure helpers for the content-library operator tool (scripts/content/content-library.mjs).
 * No I/O here: manifest validation, the ingest key, the rows the tool writes, the applicability check, and plan
 * identity. Everything a write does is first expressed as a plan, so a hosted target applies exactly what the operator
 * reviewed (docs/phase-e/CONTENT_LIBRARY.md).
 */
import path from "node:path";

import { canonicalJson, sha256 } from "./showcase-archive.mjs";

export const MANIFEST_SCHEMA = "mulemark-content-library-manifest/1.0";
export const PLAN_SCHEMA = "mulemark-content-library-plan/1.0";
export const LIBRARY_BUCKET = "content-library";

const CONTENT_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);
const DOCUMENT_TYPES = new Set(["manual", "startup_guide", "safety_sheet", "video", "return_checklist", "other"]);
const RIGHTS = new Set(["owned", "cc0", "cc-by", "cc-by-sa", "oem-permission", "customer-supplied", "purchased-private", "unknown"]);
const REDISTRIBUTION = new Set(["public-host", "link-only", "private-only", "blocked"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The revision columns an entry provides, in table order (migration 0042). */
export const REVISION_FIELDS = Object.freeze([
  "manufacturer",
  "model",
  "configuration",
  "serial_from",
  "serial_to",
  "model_years",
  "applicability_notes",
  "document_type",
  "title",
  "edition",
  "language",
  "part_number",
  "version_label",
  "source_url",
  "retrieved_at",
  "source_last_modified",
  "rights_status",
  "redistribution",
  "shareable_across_orgs",
  "license_url",
  "attribution",
  "permission_ref",
]);

export const isUuid = (value) => typeof value === "string" && UUID.test(value);

/**
 * Why a manifest entry cannot be ingested, or [] when it can. Mirrors the database's CHECK constraints so a bad entry
 * is refused before anything is written, and adds the manifest-only rules (a hosted entry names its exact bytes).
 */
/**
 * @param {any} entry
 * @param {{ organizationId?: string | null, pathKey?: string }} [options]
 * @returns {string[]}
 */
export function entryProblems(entry, { organizationId = null, pathKey = "vault_path" } = {}) {
  const problems = [];
  if (!entry || typeof entry !== "object") return ["the entry is missing"];
  const r = entry.revision ?? {};
  if (!/^[a-z0-9][a-z0-9.-]{2,80}$/.test(entry.entry_id ?? "")) problems.push("entry_id must be a short lowercase slug");
  if (!["library", "tenant"].includes(entry.scope)) problems.push("scope must be library or tenant");
  if (entry.scope === "tenant" && !isUuid(organizationId)) problems.push("a tenant entry needs --org=<organization uuid>");
  if (entry.scope === "library" && organizationId) problems.push("a library entry belongs to no organization (drop --org)");
  if (!["hosted", "link"].includes(entry.delivery)) problems.push("delivery must be hosted or link");
  for (const key of REVISION_FIELDS) if (!(key in r)) problems.push(`revision.${key} is missing (use null when unknown)`);
  if (!r.manufacturer?.trim?.()) problems.push("revision.manufacturer is required");
  if (!r.title?.trim?.()) problems.push("revision.title is required");
  if (!DOCUMENT_TYPES.has(r.document_type)) problems.push("revision.document_type is not a known type");
  if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(r.language ?? "")) problems.push("revision.language must look like en or en-US");
  if (!RIGHTS.has(r.rights_status)) problems.push("revision.rights_status is not a known status");
  if (!REDISTRIBUTION.has(r.redistribution)) problems.push("revision.redistribution is not a known value");
  for (const key of ["source_url", "license_url"]) {
    if (r[key] !== null && r[key] !== undefined && !/^https:\/\//i.test(r[key])) problems.push(`revision.${key} must be an https URL`);
  }
  if (r.retrieved_at && Number.isNaN(Date.parse(r.retrieved_at))) problems.push("revision.retrieved_at is not a date");
  // The database's rights rules, checked early.
  if (r.shareable_across_orgs && entry.scope !== "library") problems.push("only library content can be shared across organizations");
  if (entry.scope === "library" && !["public-host", "link-only"].includes(r.redistribution)) {
    problems.push("library content is public-host or link-only");
  }
  if (entry.delivery === "hosted" && entry.scope === "library" && r.redistribution !== "public-host") {
    problems.push("hosted library content needs public-host rights");
  }
  if (r.redistribution === "public-host" && ["unknown", "purchased-private"].includes(r.rights_status)) {
    problems.push("public-host needs a rights basis (not unknown or purchased-private)");
  }
  if (["cc-by", "cc-by-sa"].includes(r.rights_status) && !(r.attribution && r.license_url)) {
    problems.push("Creative Commons content needs an attribution and a licence URL");
  }
  if (r.rights_status === "oem-permission" && !r.permission_ref) problems.push("oem-permission needs a permission_ref");
  if (r.redistribution === "blocked") problems.push("blocked content is never ingested");
  if (entry.delivery === "hosted") {
    const f = entry.file ?? {};
    // The library manifest names a file in the operator's source vault; an onboarding batch (E4B) names one inside its
    // frozen intake package (pathKey "package_path"). Either way it is relative and never leaves its root.
    const where = f[pathKey];
    if (!where || path.isAbsolute(where) || where.split(/[\\/]/).includes("..")) {
      problems.push(`file.${pathKey} must be a relative path inside the ${pathKey === "vault_path" ? "source vault" : "package"}`);
    }
    if (!/^[0-9a-f]{64}$/.test(f.sha256 ?? "")) problems.push("file.sha256 must be 64 lowercase hex characters");
    if (!Number.isInteger(f.bytes) || f.bytes <= 0 || f.bytes > 52428800) problems.push("file.bytes must be 1 byte to 50 MB");
    if (!CONTENT_TYPES.has(f.content_type)) problems.push("file.content_type must be PDF, PNG, JPEG or WebP");
  } else if (entry.delivery === "link") {
    if (entry.file) problems.push("a link entry uploads nothing (file must be null)");
    if (!r.source_url) problems.push("a link entry needs revision.source_url");
  }
  return problems;
}

/**
 * The ingest key: SHA-256 of the entry's canonical content and its organization, so an edited entry is a new key.
 * @param {any} entry
 * @param {{ organizationId?: string | null }} [options]
 * @returns {string}
 */
export function ingestKey(entry, { organizationId = null } = {}) {
  return sha256(
    canonicalJson({
      entry_id: entry.entry_id,
      scope: entry.scope,
      organization_id: organizationId,
      delivery: entry.delivery,
      file: entry.delivery === "hosted" ? { sha256: entry.file.sha256, bytes: entry.file.bytes, content_type: entry.file.content_type } : null,
      revision: Object.fromEntries(REVISION_FIELDS.map((key) => [key, entry.revision[key] ?? null])),
    })
  );
}

/** The content_revisions row the ingest inserts (always review_required: approval is a separate, later step). */
export function revisionRow(entry, { organizationId = null, sourceFileId = null, key }) {
  return {
    scope: entry.scope,
    organization_id: entry.scope === "tenant" ? organizationId : null,
    ...Object.fromEntries(REVISION_FIELDS.map((field) => [field, entry.revision[field] ?? (field === "shareable_across_orgs" ? false : null)])),
    delivery: entry.delivery,
    source_file_id: entry.delivery === "hosted" ? sourceFileId : null,
    presentation_file_id: null,
    review_status: "review_required",
    ingest_key: key,
  };
}

/**
 * The full path of a vault file, refusing anything that would leave the vault. `root` replaces the operator's vault
 * (%USERPROFILE%\Mulemark-Sources); the tool accepts it on the local stack only (synthetic rehearsals).
 */
export function vaultFile(vaultPath, { env = process.env, root: rootOverride = null } = {}) {
  const home = env.USERPROFILE || env.HOME;
  if (!rootOverride && !home) throw new Error("USERPROFILE is not set; the source vault cannot be located");
  const root = rootOverride ? path.resolve(rootOverride) : path.resolve(home, "Mulemark-Sources");
  const file = path.resolve(root, vaultPath);
  const rel = path.relative(root, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("the vault path leaves the source vault");
  return file;
}

const norm = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .trim();

/**
 * Does a revision apply to an asset? A manufacturer must match the asset's make (either contains the other), and a
 * model, when the revision names one, must match the asset's model. Returns the reason it does not, or null. A
 * fictional serial is never evidence either way, so serials are not compared here (the revision's notes say which).
 */
export function applicabilityProblem(asset, revision) {
  const make = norm(asset.make);
  const manufacturer = norm(revision.manufacturer);
  if (!make) return "the asset has no make recorded";
  if (!(make.includes(manufacturer) || manufacturer.includes(make))) {
    return `the asset's make (${asset.make}) is not the revision's manufacturer (${revision.manufacturer})`;
  }
  if (revision.model) {
    const model = norm(asset.model);
    const wanted = norm(revision.model);
    if (!model) return "the asset has no model recorded, and the revision names one";
    if (!(model.includes(wanted) || wanted.includes(model))) {
      return `the asset's model (${asset.model}) is not the revision's model (${revision.model})`;
    }
  }
  return null;
}

/** A plan's identity: the SHA-256 of its canonical form. An approved plan applies only if it is identical. */
export const planHash = (plan) => sha256(canonicalJson(plan));

export function samePlan(approved, current) {
  return planHash(approved) === planHash(current);
}
