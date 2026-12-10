/**
 * Engineering Phase E4B: the onboarding batch planner. Pure; no I/O.
 *
 * Inputs: the frozen intake package (file list with hashes), the kit's contract manifest and import CSV (written by
 * `onboard:check`), and a snapshot of the target organization. Output: the DESIRED end state of the batch, with
 * deterministic ids, so an approved plan is reproducible and a resume after a partial apply still matches it.
 *
 * Rows go through the app's own importer validation (`parseImportRows`) and mapping (`import-plan.ts`) with the
 * draft-only policy; codes are compared with the one shared key (`code-key.ts`). Nothing here decides publication:
 * every machine is private, every page unpublished, and no tag code is created (E5A).
 */
import { assetCodeKey, assetCodeLookalikeKey, indexCodes, matchCode } from "@/lib/onboarding/code-key";
import { parseImportRows } from "@/lib/onboarding/import";
import {
  assetRowValues,
  isValidImportRow,
  pageRowValues,
  returnTemplateAssignment,
  type ImportPolicy,
} from "@/lib/onboarding/import-plan";
import { resolveImportTemplate } from "@/lib/onboarding/org-templates";
import { isTemplateKey } from "@/lib/onboarding/templates";
import { detectNewCategories, normalizeCategoryKey } from "@/lib/assets/categories";
import { buildCategoryDefaultLookup, buildCategoryDefaultTargetLookup } from "@/lib/inspections/category-defaults";
import { suggestTemplateKeyFromCategory } from "@/lib/inspections/resolve";
import { countCoveredAssets, remainingCoverage } from "@/lib/plans/coverage";
import { entryProblems, ingestKey } from "@/scripts/lib/content-library.mjs";

import { assetIdFor, documentIdFor, pageIdFor } from "./ids";
import type { OrgSnapshot } from "./snapshot";
import {
  PLAN_SCHEMA,
  worstState,
  type BatchPlan,
  type ManualPlan,
  type PlannedAsset,
  type PlannedDocument,
  type PlannedModel,
  type Reason,
  type ReviewState,
  type TagIntent,
} from "./types";

const DRAFT: ImportPolicy = { forceDraft: true };
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|tiff?|heic|heif|avif)$/i;
const MANUAL_TYPES: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

// ---------------------------------------------------------------------------------------------------------------------
// The contract manifest (docs/phase-e/schema/equipment-content.schema.json 1.3.0), as far as the batch reads it
// ---------------------------------------------------------------------------------------------------------------------

type ManifestReview = { status?: ReviewState; blockers?: string[]; warnings?: string[]; missing_facts?: string[] };
export type ManifestSource = {
  source_id: string;
  kind: string;
  title?: string;
  url?: string;
  rights?: { status?: string; redistribution?: string };
};
export type ManifestModel = {
  model_key: string;
  manufacturer?: string | null;
  model?: string | null;
  category?: string | null;
  configuration?: { version?: string | null } | null;
  manual?: { source_id?: string; delivery?: string } | null;
  templates?: { equipment_page_seed?: string | null } | null;
  review?: ManifestReview;
  photo?: { source_id?: string } | null;
};
export type ManifestAsset = {
  asset_code: string;
  model_key?: string | null;
  qr?: { create?: boolean } | null;
  review?: ManifestReview;
  photo?: { source_id?: string } | null;
};
export type ContractManifest = {
  organization?: { name?: string; support?: { phone?: string | null; email?: string | null } | null };
  sources?: ManifestSource[];
  models?: ManifestModel[];
  assets?: ManifestAsset[];
};

export type PackageFile = { path: string; role: string; bytes: number; sha256: string };
export type Person = { name: string | null; email: string | null; role: string | null };

export type PlanInputs = {
  target: BatchPlan["target"];
  organizationId: string;
  intakeRef: string;
  packageSha256: string;
  packageFiles: PackageFile[];
  manifest: ContractManifest;
  importCsv: string;
  snapshot: OrgSnapshot;
  commit: string | null;
  people?: Person[];
  /** Codes the operator confirmed are the existing machine (`--adopt=<code>`). */
  adopt?: string[];
  /** Codes the operator confirmed are different from a near-matching existing code (`--distinct=<code>`). */
  distinct?: string[];
  /** Approved field updates for machines this batch created earlier (`--update=<code>.<field>`). */
  updates?: string[];
  chunkSize?: number;
  retrievedAt?: string;
  /**
   * E5B: the SHA-256 of the approved plan being applied. Machines that a launch version built from that same plan has
   * released are planned as they were when it was approved (held, no code yet), so the plan does not change when its
   * first subset goes live and the rest of the batch is applied. The executor still adds nothing renters would see to
   * a released machine (apply.ts). `plan` and `preflight` never pass it: a new plan sees those machines as live.
   */
  asOfPlan?: string;
};

const INVITABLE_ROLES = new Set(["customer_admin", "customer_staff", "admin", "staff", "administrator"]);
/** The machine fields a batch updates on a machine it drafted earlier (`--update=<code>.<field>`); nothing else. */
export const UPDATABLE_FIELDS = new Set(["asset_name", "category", "make", "model", "serial_number", "year", "support_phone_override", "support_email_override"]);

/**
 * E5B cold read: the `--update` values a batch can't apply (not `<code>.<field>`, or a field it doesn't update), so the
 * command refuses them up front instead of planning a blocker that only `launch` would show.
 */
export function updateProblems(updates: readonly string[]): string[] {
  return updates.filter((u) => {
    const dot = u.lastIndexOf(".");
    return dot <= 0 || !UPDATABLE_FIELDS.has(u.slice(dot + 1));
  });
}

const posix = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
const basename = (p: string) => posix(p).split("/").pop() ?? p;
const byKey = <T>(items: T[], key: (t: T) => string) => [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

function reason(
  level: Reason["level"],
  code: string,
  severity: Reason["severity"],
  who: Reason["who"],
  message: string,
  action?: string,
  ref?: Reason["ref"]
): Reason {
  return { level, code, severity, who, message, ...(action ? { action } : {}), ...(ref ? { ref } : {}) };
}

function stateOf(base: ReviewState | undefined, reasons: Reason[]): ReviewState {
  const states: ReviewState[] = [base ?? "READY"];
  for (const r of reasons) {
    if (r.severity === "warning") states.push("READY_WITH_WARNINGS");
    else states.push(r.who === "customer" ? "CUSTOMER_INPUT_REQUIRED" : "MULEMARK_REVIEW");
  }
  return worstState(states);
}

/** A page template suggested by the category: the return-template aliases plus the page-only keys. */
export function pageTemplateForCategory(category: string | null | undefined): string | null {
  if (!category) return null;
  const normalized = normalizeCategoryKey(category).replace(/\s+/g, "_");
  if (isTemplateKey(normalized)) return normalized;
  const suggested = suggestTemplateKeyFromCategory(category);
  if (!suggested || suggested === "generic") return null;
  if (suggested === "mini_excavator_skid_steer") return /skid/i.test(category) ? "skid_steer" : "mini_excavator";
  return isTemplateKey(suggested) ? suggested : null;
}

/** The first image in `inbox/Photos/<code>/` of the package (by path), or null. */
function assetPhoto(files: PackageFile[], code: string): PackageFile | null {
  const key = assetCodeKey(code);
  const candidates = files.filter((f) => {
    const parts = posix(f.path).split("/");
    const i = parts.indexOf("Photos");
    return i >= 0 && parts.length === i + 3 && assetCodeKey(parts[i + 1]) === key && IMAGE_EXT.test(parts[i + 2]);
  });
  return byKey(candidates, (f) => posix(f.path))[0] ?? null;
}

/** A package file by its exact base name (case-insensitive); null when none or ambiguous. */
function fileNamed(files: PackageFile[], name: string | undefined): { file: PackageFile | null; ambiguous: boolean } {
  if (!name) return { file: null, ambiguous: false };
  const wanted = basename(name).toLowerCase();
  const hits = files.filter((f) => f.role === "inbox" && basename(f.path).toLowerCase() === wanted);
  return { file: hits.length === 1 ? hits[0] : null, ambiguous: hits.length > 1 };
}

function manualEntry(
  model: ManifestModel,
  source: ManifestSource,
  delivery: "hosted" | "link",
  file: PackageFile | null,
  retrievedAt: string
): Record<string, unknown> {
  const rights = source.rights ?? {};
  // A customer's copy of a maker's manual is staff-only unless a rights basis exists (public-host needs one).
  let redistribution = rights.redistribution ?? (delivery === "link" ? "link-only" : "private-only");
  const status = rights.status ?? "unknown";
  if (redistribution === "public-host" && ["unknown", "purchased-private"].includes(status)) redistribution = "private-only";
  if (delivery === "link") redistribution = redistribution === "public-host" ? "public-host" : "link-only";
  const ext = file ? (basename(file.path).split(".").pop() ?? "").toLowerCase() : "";
  return {
    entry_id: `onb-${model.model_key}`.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").slice(0, 80),
    scope: "tenant",
    delivery,
    file: delivery === "hosted" && file ? { package_path: posix(file.path), sha256: file.sha256, bytes: file.bytes, content_type: MANUAL_TYPES[ext] ?? "application/octet-stream" } : null,
    revision: {
      manufacturer: model.manufacturer ?? null,
      model: model.model ?? null,
      configuration: model.configuration?.version ?? null,
      serial_from: null,
      serial_to: null,
      model_years: null,
      applicability_notes: "Onboarding batch: from the customer's package; reviewed per model group before it is linked.",
      document_type: "manual",
      title: (source.title ?? `${model.manufacturer ?? ""} ${model.model ?? ""} manual`).trim().slice(0, 200) || "Manual",
      edition: null,
      language: "en",
      part_number: null,
      version_label: null,
      source_url: delivery === "link" ? (source.url ?? null) : null,
      retrieved_at: retrievedAt,
      source_last_modified: null,
      rights_status: status,
      redistribution,
      shareable_across_orgs: false,
      license_url: null,
      attribution: null,
      permission_ref: null,
    },
  };
}

export function buildPlan(inputs: PlanInputs): BatchPlan {
  const { snapshot, manifest, organizationId: org } = inputs;
  const files = inputs.packageFiles.map((f) => ({ ...f, path: posix(f.path) }));
  const retrievedAt = inputs.retrievedAt ?? new Date(0).toISOString();
  const sources = new Map((manifest.sources ?? []).map((s) => [s.source_id, s]));
  const manifestAssets = new Map((manifest.assets ?? []).map((a) => [a.asset_code, a]));
  const manifestModels = new Map((manifest.models ?? []).map((m) => [m.model_key, m]));
  const adopt = new Set((inputs.adopt ?? []).map(assetCodeKey));
  const distinct = new Set((inputs.distinct ?? []).map(assetCodeKey));
  const updatesWanted = new Map<string, Set<string>>();
  for (const u of inputs.updates ?? []) {
    const dot = u.lastIndexOf(".");
    if (dot <= 0) continue;
    const key = assetCodeKey(u.slice(0, dot));
    if (!updatesWanted.has(key)) updatesWanted.set(key, new Set());
    updatesWanted.get(key)!.add(u.slice(dot + 1));
  }

  const categoryDefaults = buildCategoryDefaultLookup(snapshot.categoryDefaults);
  const categoryTargets = buildCategoryDefaultTargetLookup(snapshot.categoryDefaults);
  const { rows, fileWarnings } = parseImportRows(inputs.importCsv, new Set(snapshot.orgTemplates.keys()), categoryDefaults);

  const existingById = new Map(snapshot.assets.map((a) => [a.id, a]));
  // Machines this batch could have created (deterministic ids) are not "someone else's": they never collide with
  // their own rows and never count as existing categories, so the plan is the same before and after an apply.
  const ownIds = new Set(rows.map((r) => assetIdFor(org, assetCodeKey(r.assetCode || `row-${r.index}`))));
  const foreign = snapshot.assets.filter((a) => !ownIds.has(a.id));
  const foreignCodes = indexCodes(foreign.map((a) => a.asset_code));
  const existingByCode = new Map(foreign.map((a) => [a.asset_code, a]));
  const pagesByAsset = new Map(snapshot.pages.map((p) => [p.asset_id, p]));
  // E5B: machines released by a launch of the plan being applied count as they did when it was approved (see asOfPlan).
  const asApproved = new Set(
    inputs.asOfPlan ? Object.entries(snapshot.releasedBy ?? {}).filter(([, sha]) => sha === inputs.asOfPlan).map(([id]) => id) : []
  );
  const qrAssetIds = snapshot.qrAssetIds.filter((id) => !asApproved.has(id));
  const covered = new Set(qrAssetIds);
  // E5A: the launch gate holds the drafts a batch creates until their launch is released. A machine that exists and is
  // not held (adopted, released by an earlier launch, or older than the gate) is live, and a batch never changes what
  // renters see on it.
  const held = new Set([...snapshot.heldAssetIds, ...asApproved]);
  const liveTargets = new Set<string>();
  // Look-alike codes inside the list itself (EX-１ with a full-width digit beside EX-1). The kit already asks the
  // customer and holds the odd one back; this keeps the planner safe on its own. Depends on the list only, so the plan
  // stays the same before and after an apply.
  const listLookalikes = new Map<string, Map<string, string>>();
  for (const r of rows) {
    if (!isValidImportRow(r)) continue;
    const look = assetCodeLookalikeKey(r.assetCode);
    const group = listLookalikes.get(look) ?? new Map<string, string>();
    if (!group.has(assetCodeKey(r.assetCode))) group.set(assetCodeKey(r.assetCode), r.assetCode);
    listLookalikes.set(look, group);
  }

  const orgReasons: Reason[] = fileWarnings.map((w) => reason("organization", "import-file", "blocker", "operator", w, "Re-run onboard:check; the import CSV is the kit's own output."));
  const pkgName = (manifest.organization?.name ?? "").trim();
  if (pkgName && pkgName.toLowerCase() !== snapshot.organization.name.trim().toLowerCase()) {
    orgReasons.push(
      reason("organization", "organization-mismatch", "blocker", "operator", `The package is for "${pkgName}", but the organization is "${snapshot.organization.name}".`, "Check --org, or correct the company name on the CALL SHEET.")
    );
  }
  if (snapshot.organization.status !== "active") {
    orgReasons.push(reason("organization", "organization-suspended", "warning", "operator", "The organization is suspended: drafts can be prepared, nothing is visible until it is active again."));
  }

  // ------------------------------------------------------------------- machines
  const assets: PlannedAsset[] = [];
  for (const row of rows) {
    const code = row.assetCode;
    const codeKey = assetCodeKey(code);
    const m = manifestAssets.get(code);
    const reasons: Reason[] = [];
    const ref = { sheet: "ASSETS", row: row.index };
    if (!isValidImportRow(row)) {
      for (const e of row.errors) reasons.push(reason("row", "row-invalid", "blocker", "customer", e, "Correct this row in the list.", ref));
      assets.push({
        item_key: `asset:${codeKey || `row-${row.index}`}`,
        code,
        code_key: codeKey,
        model_key: m?.model_key ?? null,
        action: "skip",
        target_id: assetIdFor(org, codeKey || `row-${row.index}`),
        values: {},
        page: null,
        cover: null,
        tag: { kind: "none" },
        updates: {},
        review_state: stateOf(m?.review?.status, reasons),
        reasons,
        source_ref: { workbook_row: row.index },
      });
      continue;
    }

    // The plan is the DESIRED end state: a machine this batch already created (its deterministic id exists) is still
    // "create", so the plan hash does not change when a partial apply is resumed. The executor reads by id first.
    let action: PlannedAsset["action"] = "create";
    let targetId = assetIdFor(org, codeKey);
    const own = existingById.get(targetId);
    if (!own) {
      const match = matchCode(code, foreignCodes);
      if (match.kind === "exact" || (match.kind === "near" && adopt.has(codeKey))) {
        if (adopt.has(codeKey)) {
          action = "adopt";
          targetId = (existingByCode.get(match.code) ?? existingByCode.get(code))!.id;
        } else {
          action = "conflict";
          reasons.push(
            reason("row", "code-exists", "blocker", "operator", `A machine with code ${match.code} already exists in this organization and was not created by this batch.`, `If it is the same machine, re-run with --adopt=${code}; otherwise change the code.`, ref)
          );
        }
      } else if (match.kind === "near" && !distinct.has(codeKey)) {
        action = "skip";
        reasons.push(
          reason("row", "code-near-match", "blocker", "mulemark", `Code ${code} looks like the existing ${match.code} (same letters, different case, spacing or digit form).`, `Confirm with the customer: same machine (--adopt=${code}) or a different one (--distinct=${code}).`, ref)
        );
      }
    }
    const listTwins = [...(listLookalikes.get(assetCodeLookalikeKey(code)) ?? new Map<string, string>()).entries()].filter(([key]) => key !== codeKey).map(([, typed]) => typed);
    if (action === "create" && listTwins.length && code.normalize("NFKC") !== code.normalize("NFC") && !distinct.has(codeKey)) {
      action = "skip";
      reasons.push(
        reason("row", "code-lookalike", "blocker", "customer", `Code ${code} looks like ${listTwins.join(" and ")} elsewhere in the list (a different digit or letter form).`, `Ask the customer: the same machine (remove one row) or a different one (correct the code, or re-run with --distinct=${code}).`, ref)
      );
    }

    const assignment = returnTemplateAssignment(row, categoryTargets);
    const values = assetRowValues(row, org, assignment, DRAFT);
    const live = (action === "create" || action === "adopt") && existingById.has(targetId) && !held.has(targetId);
    if (live) {
      liveTargets.add(targetId);
      reasons.push(
        reason("row", "machine-live", "warning", null, `${code} is already live: this batch does not change what renters see on it (no field updates, no photo, no tag; its manual is added staff-only).`, "Change it in the dashboard if it needs changing; make its tag there too.", ref)
      );
    }

    // Approved field updates for a machine this batch created earlier (a later version of the list). The plan records
    // the request; the executor applies it only where the current value still equals what the batch last wrote, so a
    // customer's edit is never overwritten (it becomes a conflict with a field diff).
    const updates: Record<string, string | number | null> = {};
    for (const field of updatesWanted.get(codeKey) ?? []) {
      if (!UPDATABLE_FIELDS.has(field)) {
        reasons.push(reason("row", "update-field-unknown", "blocker", "operator", `--update=${code}.${field}: that field is not updated by a batch.`));
        continue;
      }
      if (live) {
        reasons.push(reason("row", "update-live", "warning", "operator", `--update=${code}.${field}: ${code} is live, so a batch does not change it.`));
        continue;
      }
      if (!own) {
        reasons.push(reason("row", "update-not-ours", "warning", "operator", `--update=${code}.${field}: ${code} is new in this version, so there is nothing to update.`));
        continue;
      }
      updates[field] = values[field] ?? null;
    }

    // The page: an explicit seed from the manifest, else the category's suggestion. Template text is draft text only.
    let page: PlannedAsset["page"] = null;
    const model = m?.model_key ? manifestModels.get(m.model_key) : undefined;
    const templateKey = model?.templates?.equipment_page_seed ?? pageTemplateForCategory(values.category as string | null);
    // Planned unless the machine already has a page that is not ours (a page this batch wrote stays in the plan).
    const existingPage = pagesByAsset.get(targetId);
    const foreignPage = existingPage !== undefined && existingPage.id !== pageIdFor(org, codeKey);
    if (action !== "skip" && action !== "conflict" && templateKey && !foreignPage) {
      const tpl = resolveImportTemplate(templateKey, snapshot.orgTemplates);
      if (tpl) {
        page = { item_key: `page:${codeKey}`, target_id: pageIdFor(org, codeKey), template_key: templateKey, values: pageRowValues(tpl, targetId, org, false, DRAFT) };
        reasons.push(reason("model", "page-seeded", "blocker", "mulemark", `${code}: the page text is a category template (draft text only).`, "Prepare the page from the manual and the customer's rules, then review it."));
      }
    }

    // The cover photo: the machine's own folder first, else the model photo; only with a rights basis to host it.
    let cover: PlannedAsset["cover"] = null;
    if (action === "create" && !live) {
      const photoSource = m?.photo?.source_id ? sources.get(m.photo.source_id) : undefined;
      const ownPhoto = assetPhoto(files, code);
      const modelPhoto =
        !ownPhoto && photoSource && photoSource.title && !photoSource.title.endsWith("/") ? fileNamed(files, photoSource.title) : null;
      const chosen = ownPhoto ?? modelPhoto?.file ?? null;
      if (modelPhoto?.ambiguous) reasons.push(reason("row", "photo-ambiguous", "blocker", "mulemark", `${code}: more than one file is named "${photoSource?.title}".`, "Rename one of them in inbox\\."));
      if (chosen) {
        const hostable =
          (photoSource?.rights?.redistribution ?? "public-host") === "public-host" &&
          !["unknown", "purchased-private"].includes(photoSource?.rights?.status ?? "customer-supplied");
        if (hostable) cover = { item_key: `cover:${codeKey}`, package_path: chosen.path, sha256: chosen.sha256, bytes: chosen.bytes };
        else reasons.push(reason("row", "photo-rights", "blocker", "mulemark", `${code}: the photo has no basis for showing it publicly.`, "Ask who took it, or use the customer's own photo."));
      }
    }

    const alreadyCovered = covered.has(targetId);
    const tag: TagIntent = alreadyCovered || live ? { kind: "none" } : m?.qr?.create ? { kind: "new" } : { kind: "none" };

    assets.push({
      item_key: `asset:${codeKey}`,
      code,
      code_key: codeKey,
      model_key: m?.model_key ?? null,
      action,
      target_id: targetId,
      values,
      page,
      cover,
      tag,
      updates,
      review_state: stateOf(m?.review?.status, reasons),
      reasons,
      source_ref: { workbook_row: row.index },
    });
  }

  // ------------------------------------------------------------------- model groups and their manuals
  const models: PlannedModel[] = [];
  for (const mm of byKey(manifest.models ?? [], (m) => m.model_key)) {
    const reasons: Reason[] = [];
    const codes = byKey(assets.filter((a) => a.model_key === mm.model_key), (a) => a.code_key).map((a) => a.code);
    let manual: ManualPlan = { kind: "none" };
    const source = mm.manual?.source_id ? sources.get(mm.manual.source_id) : undefined;
    if (source) {
      if (source.url && /^https:\/\//i.test(source.url) && (mm.manual?.delivery === "link" || !source.title || source.kind === "oem-manual")) {
        const entry = manualEntry(mm, source, "link", null, retrievedAt);
        const problems = entryProblems(entry, { organizationId: org, pathKey: "package_path" });
        if (problems.length) reasons.push(reason("model", "manual-invalid", "blocker", "mulemark", `${mm.model_key}: ${problems.join("; ")}`));
        else manual = { kind: "link", entry, ingest_key: ingestKey(entry, { organizationId: org }), url: source.url, visibility: "public" };
      } else {
        const { file, ambiguous } = fileNamed(files, source.title);
        if (ambiguous) reasons.push(reason("model", "manual-ambiguous", "blocker", "mulemark", `${mm.model_key}: more than one file is named "${source.title}".`, "Rename one of them in inbox\\."));
        else if (!file) reasons.push(reason("model", "manual-missing", "blocker", "customer", `${mm.model_key}: the manual file "${source.title ?? ""}" is not in the package.`, "Ask the customer for the file, or the link they use."));
        else {
          const entry = manualEntry(mm, source, "hosted", file, retrievedAt);
          const problems = entryProblems(entry, { organizationId: org, pathKey: "package_path" });
          const r = entry.revision as { redistribution: string };
          if (problems.length) reasons.push(reason("model", "manual-invalid", "blocker", "mulemark", `${mm.model_key}: ${problems.join("; ")}`, "Convert it to PDF, PNG, JPEG or WebP."));
          else
            manual = {
              kind: "hosted",
              entry,
              ingest_key: ingestKey(entry, { organizationId: org }),
              package_path: file.path,
              sha256: file.sha256,
              bytes: file.bytes,
              content_type: (entry.file as { content_type: string }).content_type,
              visibility: r.redistribution === "public-host" ? "public" : "private",
            };
          if (r.redistribution !== "public-host") {
            reasons.push(reason("model", "manual-staff-only", "warning", null, `${mm.model_key}: the customer's copy stays staff-only (no rights basis for renters).`, "Link the maker's copy, or record the permission."));
          }
        }
      }
    }
    models.push({
      item_key: `model:${mm.model_key}`,
      model_key: mm.model_key,
      make: mm.manufacturer ?? null,
      model: mm.model ?? null,
      configuration: mm.configuration?.version ?? null,
      asset_codes: codes,
      manual,
      review_state: stateOf(mm.review?.status, reasons),
      reasons,
    });
  }

  // ------------------------------------------------------------------- document links (made after review)
  const documents: PlannedDocument[] = [];
  for (const model of models) {
    if (model.manual.kind === "none") continue;
    const title = String((model.manual.entry.revision as { title: string }).title);
    for (const a of assets) {
      if (a.model_key !== model.model_key || !["create", "adopt"].includes(a.action)) continue;
      documents.push({
        item_key: `document:${a.code_key}:${model.model_key}`,
        target_id: documentIdFor(org, a.code_key, model.model_key),
        asset_item_key: a.item_key,
        asset_id: a.target_id,
        model_key: model.model_key,
        title,
        document_type: "manual",
        visibility: liveTargets.has(a.target_id) ? "private" : model.manual.visibility,
      });
    }
  }

  // ------------------------------------------------------------------- plan coverage (tag intent only; no codes)
  const nonArchived = snapshot.assets.filter((a) => a.archived_at === null).map((a) => a.id);
  const coveredCount = countCoveredAssets(nonArchived, qrAssetIds);
  const limit = snapshot.organization.asset_limit ?? null;
  const remaining = remainingCoverage(coveredCount, limit);
  const requested = assets.filter((a) => a.tag.kind === "new" && a.action !== "skip" && a.action !== "conflict").length;
  const shortfall = remaining === null ? 0 : Math.max(0, requested - remaining);
  if (shortfall > 0) {
    orgReasons.push(
      reason("organization", "plan-coverage-short", "blocker", "operator", `This batch needs ${requested} new tags; the plan covers ${remaining} more (${shortfall} short).`, `Raise the plan in the owner console, or mark ${shortfall} machines "No tag for now".`)
    );
  }

  // ------------------------------------------------------------------- people (listed for the manual owner invite)
  for (const p of inputs.people ?? []) {
    if (!p.email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
      orgReasons.push(reason("organization", "person-email", "blocker", "customer", `The email for ${p.name ?? "a person"} is not valid: ${p.email}.`, "Ask the customer for the right address."));
    }
    if (p.role && !INVITABLE_ROLES.has(p.role.toLowerCase().replace(/\s+/g, "_"))) {
      orgReasons.push(reason("organization", "person-role", "warning", "operator", `${p.name ?? p.email}: role "${p.role}" is invited as staff unless you choose otherwise.`));
    }
  }

  const foreignCategories = [...new Set(foreign.map((a) => a.category).filter((c): c is string => Boolean(c && c.trim())))];
  const newCategories = detectNewCategories(
    assets.filter((a) => a.action === "create").map((a) => (a.values.category as string | null) ?? null),
    foreignCategories
  );

  const allStates = [...assets.map((a) => a.review_state), ...models.map((m) => m.review_state), stateOf(undefined, orgReasons)];
  const count = (action: PlannedAsset["action"]) => assets.filter((a) => a.action === action).length;
  return {
    schema: PLAN_SCHEMA,
    target: inputs.target,
    organization: { id: org, slug: snapshot.organization.slug, name: snapshot.organization.name },
    intake_ref: inputs.intakeRef,
    package_sha256: inputs.packageSha256,
    commit: inputs.commit,
    policy: { forceDraft: true, chunkSize: inputs.chunkSize ?? 25 },
    assets: byKey(assets, (a) => a.item_key),
    models,
    documents: byKey(documents, (d) => d.item_key),
    tags: { requested, limit, covered: coveredCount, remaining, shortfall },
    new_categories: newCategories,
    organization_reasons: orgReasons,
    review_state: worstState(allStates),
    counts: {
      machines: assets.length,
      create: count("create"),
      adopt: count("adopt"),
      conflict: count("conflict"),
      skip: count("skip"),
      models: models.length,
      pages: assets.filter((a) => a.page).length,
      covers: assets.filter((a) => a.cover).length,
      documents: documents.length,
      manuals_hosted: models.filter((m) => m.manual.kind === "hosted").length,
      manuals_linked: models.filter((m) => m.manual.kind === "link").length,
      updates: assets.reduce((n, a) => n + Object.keys(a.updates).length, 0),
    },
  };
}

/** True when the organization-level blockers stop the whole batch (nothing applies). */
export function organizationBlocked(plan: BatchPlan): Reason[] {
  return plan.organization_reasons.filter((r) => r.severity === "blocker");
}
