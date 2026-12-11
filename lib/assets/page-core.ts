import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { launchErrorMessage } from "@/lib/launch/errors";
import type { EquipmentPageInput } from "@/lib/assets/equipment";

/**
 * Create-or-update a machine's equipment page for one organization: the shared core of the customer's page editor
 * (lib/assets/equipment-actions.ts, their own organization) and the platform owner's (lib/owner/page-edit-actions.ts,
 * the organization in the URL). Never a server action: the organization comes from the caller's door. RLS
 * (`equipment_pages_rw`) and the launch gate (0044: a held machine's page can't be published) decide too.
 *
 * `publish: false` leaves the published flag as it is (the owner's editor never publishes or unpublishes); a page
 * created that way starts unpublished (the column's default).
 */
export async function writeEquipmentPage(
  supabase: SupabaseClient,
  organizationId: string,
  assetId: string,
  value: EquipmentPageInput,
  opts: { publish: boolean }
): Promise<{ error?: string }> {
  // A machine of this organization (and visible to the caller) → never a page for another organization's id.
  const { data: asset } = await supabase
    .from("assets")
    .select("id")
    .eq("id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!asset) return { error: "Asset not found." };

  const { is_published, ...text } = value;
  // Upsert on the unique asset_id: inserts if missing, updates the given columns otherwise.
  const { error } = await supabase.from("equipment_pages").upsert(
    {
      ...text,
      ...(opts.publish ? { is_published } : {}),
      asset_id: assetId,
      organization_id: organizationId,
    },
    { onConflict: "asset_id" }
  );
  if (error) {
    return { error: launchErrorMessage(error) ?? "Could not save the equipment page. Please try again." };
  }
  return {};
}
