"use server";

import { randomBytes } from "node:crypto";

import { createClient } from "@/lib/supabase/server";
import { requireCustomerAdmin } from "@/lib/auth/session";
import { publicEnv } from "@/lib/env";
import { shortCodeFromBytes, SHORT_CODE_LENGTH } from "@/lib/qr/short-code";
import { buildPublicQrUrl } from "@/lib/qr/url";
import { LAUNCH_HOLD_MESSAGE, isLaunchHoldError } from "@/lib/launch/errors";
import { parseImportRows } from "@/lib/onboarding/import";
import {
  assetRowValues,
  isValidImportRow,
  pageRowValues,
  returnTemplateAssignment,
  ROW_FOLLOW_UP_MESSAGES,
  type ImportPolicy,
} from "@/lib/onboarding/import-plan";
import {
  detectNewCategories,
  getOrgCategories,
  requiresCategoryConfirmation,
} from "@/lib/assets/categories";
import {
  resolveImportTemplate,
  type TemplateContent,
} from "@/lib/onboarding/org-templates";
import { getOrgCategoryDefaults } from "@/lib/inspections/category-defaults-data";
import {
  buildCategoryDefaultLookup,
  buildCategoryDefaultTargetLookup,
} from "@/lib/inspections/category-defaults";

export type ImportSummary = {
  created: number;
  skipped: number;
  qrCreated: number;
  pagesCreated: number;
  newCategories: string[];
  rowErrors: { row: number; assetCode: string; message: string }[];
};

export type ImportState = {
  error?: string;
  summary?: ImportSummary;
  /** Set when the import was blocked pending new-category confirmation. */
  needsCategoryConfirm?: boolean;
  newCategories?: string[];
  /** Set when one or more rows fall back to the Generic return inspection. */
  needsGenericReturnConfirm?: boolean;
  genericReturnCount?: number;
};

const MAX_QR_ATTEMPTS = 5;

/** The customer's own import honours their publish choices; the onboarding batch is the one that forces drafts. */
const DASHBOARD_POLICY: ImportPolicy = { forceDraft: false };

/**
 * Bulk-import assets for the signed-in organization from CSV text. The CSV is
 * RE-PARSED and RE-VALIDATED here (the client preview is convenience only).
 * organization_id always comes from the profile — the CSV's is ignored. Per-row
 * failures are collected; valid rows still import. No service-role.
 *
 * Engineering Phase E4B: the row → values mapping and the code key are shared with the operator's onboarding batch
 * (lib/onboarding/import-plan.ts, code-key.ts). A page or QR link that cannot be added is now reported as a row
 * error instead of being swallowed, a page is only ever inserted (never upserted over an existing one), and the
 * return inspection follows the organization's category default, custom templates included, as `createAsset` does.
 */
export async function importAssets(
  _prev: ImportState,
  formData: FormData
): Promise<ImportState> {
  const { profile } = await requireCustomerAdmin();
  if (!profile.organization_id) {
    return { error: "Your account is not attached to an organization." };
  }
  const organizationId = profile.organization_id;

  const csvText = formData.get("csv");
  if (typeof csvText !== "string" || csvText.trim() === "") {
    return { error: "Upload a CSV file first." };
  }

  const supabase = await createClient();

  // The org's active custom templates (RLS-scoped). These override same-key system
  // templates and add new keys that import should accept.
  const { data: orgTemplates } = await supabase
    .from("equipment_page_templates")
    .select(
      "key, headline, quick_start_text, safety_notes, fuel_power_notes, return_notes, troubleshooting_notes, emergency_notes"
    )
    .eq("organization_id", organizationId)
    .eq("is_active", true);
  const orgByKey = new Map<string, TemplateContent>();
  for (const t of (orgTemplates ?? []) as ({ key: string } & TemplateContent)[]) {
    orgByKey.set(t.key, {
      headline: t.headline,
      quick_start_text: t.quick_start_text,
      safety_notes: t.safety_notes,
      fuel_power_notes: t.fuel_power_notes,
      return_notes: t.return_notes,
      troubleshooting_notes: t.troubleshooting_notes,
      emergency_notes: t.emergency_notes,
    });
  }

  // Organization category defaults feed the same pure resolver the browser preview uses; the target lookup adds
  // the custom template ids the system-key lookup leaves out.
  const categoryDefaultRows = await getOrgCategoryDefaults(supabase);
  const categoryDefaults = buildCategoryDefaultLookup(categoryDefaultRows);
  const categoryTargets = buildCategoryDefaultTargetLookup(categoryDefaultRows);
  const { rows } = parseImportRows(csvText, new Set(orgByKey.keys()), categoryDefaults);
  const validRows = rows.filter(isValidImportRow);
  if (validRows.length === 0) {
    return { error: "No valid rows to import. Fix the highlighted errors first." };
  }

  // New categories this import would introduce.
  const existingCategories = await getOrgCategories(supabase);
  const newCategories = detectNewCategories(
    validRows.map((r) => r.asset.category),
    existingCategories
  );

  // Server-side gate: creating new categories requires explicit confirmation.
  // (The client preview is convenience only — never trust it.)
  const confirmed = formData.get("confirm_new_categories") === "true";
  if (requiresCategoryConfirmation(newCategories, confirmed)) {
    return {
      needsCategoryConfirm: true,
      newCategories,
      error:
        "These categories are new for this organization. Confirm to create them, or change the CSV.",
    };
  }

  // Server-side gate: rows with no matching return inspection fall back to Generic.
  // Require an explicit decision (Proceed / Review assignments) before importing.
  const assignments = validRows.map((row) => returnTemplateAssignment(row, categoryTargets));
  const genericReturnCount = assignments.filter((a) => a.generic).length;
  const confirmGenericReturn = formData.get("confirm_generic_return") === "true";
  if (genericReturnCount > 0 && !confirmGenericReturn) {
    return {
      needsGenericReturnConfirm: true,
      genericReturnCount,
      error:
        "Some rows have no matching return inspection and will use the Generic template. Confirm to proceed, or set a return_inspection_template_key.",
    };
  }

  const summary: ImportSummary = {
    created: 0,
    skipped: 0,
    qrCreated: 0,
    pagesCreated: 0,
    newCategories,
    rowErrors: [],
  };

  for (const [i, row] of validRows.entries()) {
    const flags = row.flags;
    const followUp = (message: string) =>
      summary.rowErrors.push({ row: row.index, assetCode: row.assetCode, message });

    // Insert the asset. organization_id is from the profile, never the CSV.
    const { data: created, error: insertError } = await supabase
      .from("assets")
      .insert(assetRowValues(row, organizationId, assignments[i], DASHBOARD_POLICY))
      .select("id")
      .single();

    if (insertError || !created) {
      summary.skipped += 1;
      followUp(
        insertError?.code === "23505"
          ? "asset_code already exists in your organization."
          : "Could not create this asset."
      );
      continue;
    }
    summary.created += 1;
    const assetId = created.id as string;

    // Optional equipment page from a template (org custom overrides same-key
    // system template). Draft unless explicitly published. The asset is new, so the page is inserted.
    if (flags.templateKey) {
      const tpl = resolveImportTemplate(flags.templateKey, orgByKey);
      if (tpl) {
        const { error: pageError } = await supabase
          .from("equipment_pages")
          .insert(pageRowValues(tpl, assetId, organizationId, flags.publishEquipmentPage, DASHBOARD_POLICY));
        if (pageError) followUp(isLaunchHoldError(pageError) ? LAUNCH_HOLD_MESSAGE : ROW_FOLLOW_UP_MESSAGES.page);
        else summary.pagesCreated += 1;
      }
    }

    // Optional QR link (retry on the unlikely short_code collision; report anything else).
    if (flags.createQrLink) {
      for (let attempt = 0; attempt < MAX_QR_ATTEMPTS; attempt++) {
        const shortCode = shortCodeFromBytes(randomBytes(SHORT_CODE_LENGTH));
        const { error: qrError } = await supabase.from("qr_links").insert({
          organization_id: organizationId,
          asset_id: assetId,
          short_code: shortCode,
          public_url: buildPublicQrUrl(publicEnv.siteUrl, shortCode),
          status: "active",
        });
        if (!qrError) {
          summary.qrCreated += 1;
          break;
        }
        if (qrError.code === "23505" && attempt < MAX_QR_ATTEMPTS - 1) continue;
        followUp(
          isLaunchHoldError(qrError)
            ? LAUNCH_HOLD_MESSAGE
            : qrError.code === "23514"
              ? ROW_FOLLOW_UP_MESSAGES.qrCoverage
              : ROW_FOLLOW_UP_MESSAGES.qr
        );
        break;
      }
    }
  }

  return { summary };
}
