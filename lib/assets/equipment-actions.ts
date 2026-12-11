"use server";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth/session";
import { writeEquipmentPage } from "@/lib/assets/page-core";
import { normalizeEquipmentPageForm, readEquipmentForm } from "@/lib/assets/equipment";

export type EquipmentFormState = { error?: string };

/**
 * Create-or-update the equipment page for an asset the caller owns. `asset_id`
 * comes from the route and `organization_id` from the signed-in profile — never
 * from form input. The shared core (lib/assets/page-core.ts) does the write; RLS
 * (`equipment_pages_rw`) is the real boundary.
 */
export async function saveEquipmentPage(
  assetId: string,
  _prev: EquipmentFormState,
  formData: FormData
): Promise<EquipmentFormState> {
  const profile = await requireProfile();
  if (!profile.organization_id) {
    return { error: "Your account is not attached to an organization." };
  }

  const { value } = normalizeEquipmentPageForm(readEquipmentForm(formData));
  const result = await writeEquipmentPage(await createClient(), profile.organization_id, assetId, value, { publish: true });
  if (result.error) return { error: result.error };

  redirect(`/dashboard/assets/${assetId}/page`);
}
