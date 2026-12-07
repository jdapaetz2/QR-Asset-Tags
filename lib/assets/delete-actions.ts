"use server";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireCustomerAdmin } from "@/lib/auth/session";
import { isLaunchHoldError } from "@/lib/launch/errors";
import { deleteEligibility, type DeleteDeps } from "@/lib/assets/list";
import { COVER_BUCKET, managedCoverObjectPath } from "@/lib/assets/cover";
import { backHref } from "@/lib/nav/return-to";
import type { AssetFormState } from "@/lib/assets/actions";

// What the dashboard checks before deleting, by table (all keyed by asset_id). The database refuses the same history
// on its own (migration 0046); documents and the equipment page are the dashboard's stricter rule.
const DEPENDENTS: Record<keyof DeleteDeps, string> = {
  qr: "qr_links",
  scans: "scan_events",
  submissions: "form_submissions",
  acknowledgements: "asset_acknowledgements",
  rentals: "asset_rental_sessions",
  tagRequests: "tag_request_assets",
  documents: "documents",
  page: "equipment_pages",
};

/**
 * Permanently delete an asset added by mistake: Administrators only (staff archive instead), and only
 * before it has any history. Archive and restore stay staff-callable in lib/assets/actions.ts.
 *
 * The check is re-run here (never trust the UI) so the error can say why; the database enforces the
 * same rule for every signed-in caller (0046: assets_delete_admin_only, assets_delete_without_history)
 * and answers a refused delete with zero rows, not an error.
 */
export async function deleteAsset(
  assetId: string,
  returnTo: string | undefined,
  _prev: AssetFormState,
  _formData: FormData
): Promise<AssetFormState> {
  const { orgId } = await requireCustomerAdmin();
  const supabase = await createClient();

  // Confirm the asset is the caller's before counting what it has.
  const { data: asset } = await supabase
    .from("assets")
    .select("id, organization_id, cover_image_url")
    .eq("id", assetId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (!asset) return { error: "Asset not found." };

  // Fail closed: a count that could not be read never counts as zero.
  const keys = Object.keys(DEPENDENTS) as (keyof DeleteDeps)[];
  const counts = await Promise.all(
    keys.map(async (key) => {
      const { count, error } = await supabase
        .from(DEPENDENTS[key])
        .select("id", { count: "exact", head: true })
        .eq("asset_id", assetId);
      return error ? null : (count ?? 0);
    })
  );
  if (counts.some((n) => n === null)) return { error: "Could not check this asset's history. Try again." };
  const deps = Object.fromEntries(keys.map((key, i) => [key, counts[i]])) as DeleteDeps;
  const { canDelete, reason } = deleteEligibility(deps);
  if (!canDelete) return { error: reason };

  const { data: deleted, error } = await supabase
    .from("assets")
    .delete()
    .eq("id", assetId)
    .eq("organization_id", orgId)
    .select("id");
  if (isLaunchHoldError(error)) {
    return { error: "This machine is waiting for its launch approval, so it can't be deleted here. Ask Mulemark to remove it." };
  }
  if (error) return { error: "Could not delete the asset." };
  // Zero rows: the database refused (history written since the check above, or no longer an Administrator).
  if (deleted?.length !== 1) return { error: "This asset can't be deleted. Archive it instead to keep its history." };

  // Best-effort: the app-managed cover object would otherwise outlive its asset (never external URLs or demo art).
  // A leftover is found by the abandoned-upload report; the log never carries the path.
  const coverPath = managedCoverObjectPath(asset.cover_image_url, asset.organization_id, assetId);
  if (coverPath) {
    const { data: removed, error: removeError } = await supabase.storage.from(COVER_BUCKET).remove([coverPath]);
    if (removeError || !removed?.length) {
      console.warn("[storage]", JSON.stringify({ event: "asset_cover_orphaned", assetId }));
    }
  }

  // The asset is gone → return to the (filtered) list the operator came from (Wave 3N.2).
  redirect(backHref(returnTo, "/dashboard/assets"));
}
