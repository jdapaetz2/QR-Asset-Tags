/**
 * Engineering Phase E4B: the shared "what does one import row become" mapping. Pure; no I/O.
 *
 * Both executors use it: the dashboard's `importAssets` (a customer admin, the RLS client, one request) and the
 * operator's onboarding batch (lib/onboarding/batch, the service role, a resumable ledger). They differ only in how
 * they write and in policy: the batch always forces drafts (`forceDraft`), the dashboard honours the customer's own
 * publish choices as before.
 */

import type { AssetInput } from "@/lib/assets/validate";
import {
  categoryDefaultTargetForCategory,
  type CategoryDefaultTargetLookup,
} from "@/lib/inspections/category-defaults";
import type { ImportRow, ImportRowFlags } from "@/lib/onboarding/import";
import type { TemplateContent } from "@/lib/onboarding/org-templates";

export type ImportPolicy = {
  /** Every asset private and every page unpublished, whatever the row says (the onboarding batch). */
  forceDraft: boolean;
};

export type ValidImportRow = ImportRow & { asset: AssetInput; flags: ImportRowFlags };

export function isValidImportRow(row: ImportRow): row is ValidImportRow {
  return row.errors.length === 0 && row.asset !== undefined && row.flags !== undefined;
}

export type ReturnTemplateAssignment = {
  return_inspection_template_id: string | null;
  return_inspection_template_key: string | null;
  /** True when the row ends on the Generic return inspection (the dashboard asks before importing those). */
  generic: boolean;
};

/**
 * Same order as `createAsset`: an explicit key in the row wins; otherwise the organization's category default
 * (which may be a custom template id); otherwise the row's resolved system key (default, suggestion or generic).
 */
export function returnTemplateAssignment(
  row: ValidImportRow,
  targets: CategoryDefaultTargetLookup
): ReturnTemplateAssignment {
  if (row.flags.returnInspectionSource !== "assigned") {
    const target = categoryDefaultTargetForCategory(row.asset.category, targets);
    if (target && "templateId" in target && target.templateId) {
      return { return_inspection_template_id: target.templateId, return_inspection_template_key: null, generic: false };
    }
  }
  return {
    return_inspection_template_id: null,
    return_inspection_template_key: row.flags.returnInspectionTemplateKey,
    generic: row.flags.returnInspectionSource === "generic",
  };
}

/** The `assets` insert values. `organization_id` always comes from the caller, never from the file. */
export function assetRowValues(
  row: ValidImportRow,
  organizationId: string,
  assignment: ReturnTemplateAssignment,
  policy: ImportPolicy
): Record<string, string | number | null> {
  const a = row.asset;
  return {
    asset_code: a.asset_code,
    asset_name: a.asset_name,
    category: a.category,
    make: a.make,
    model: a.model,
    serial_number: a.serial_number,
    year: a.year,
    support_phone_override: a.support_phone_override,
    support_email_override: a.support_email_override,
    cover_image_url: a.cover_image_url,
    return_inspection_template_key: assignment.return_inspection_template_key,
    return_inspection_template_id: assignment.return_inspection_template_id,
    public_status: !policy.forceDraft && row.flags.publishAsset ? "public" : "private",
    organization_id: organizationId,
  };
}

/** The `equipment_pages` insert values seeded from a template (draft text only; never upserted over a page). */
export function pageRowValues(
  template: TemplateContent,
  assetId: string,
  organizationId: string,
  publish: boolean,
  policy: ImportPolicy
): Record<string, string | boolean | null> {
  return {
    asset_id: assetId,
    organization_id: organizationId,
    headline: template.headline,
    quick_start_text: template.quick_start_text,
    safety_notes: template.safety_notes,
    fuel_power_notes: template.fuel_power_notes,
    return_notes: template.return_notes,
    troubleshooting_notes: template.troubleshooting_notes,
    emergency_notes: template.emergency_notes,
    is_published: !policy.forceDraft && publish,
  };
}

/** Customer-facing words for a write that failed after the asset itself was created. */
export const ROW_FOLLOW_UP_MESSAGES = {
  page: "The asset was created, but its equipment page could not be added.",
  qrCoverage: "The asset was created without a QR link: your plan's QR coverage is used up.",
  qr: "The asset was created, but its QR link could not be added.",
} as const;
