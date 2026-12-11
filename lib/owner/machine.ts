import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { launchHeld } from "@/lib/launch/queries";
import { isUuid } from "@/lib/storage/direct-upload";
import { machineState, OWNER_PAGE_EDIT_ACTION, readPageEditRecord, type MachineState, type PageEditRecord } from "./page-edit";

/**
 * One machine of one organization, as the platform owner's page editor reads it (lib/owner/page-edit-actions.ts and
 * the pages under /owner/organizations/[organizationId]/assets/[assetId]/edit). The owner's own client reads every
 * organization, so every read here is filtered by the organization in the URL: a machine of another organization is
 * not found.
 */

const ORG_COLUMNS = "id, name, plan_key, status, logo_url, primary_color, support_phone, support_email, powered_by_label";
const ASSET_COLUMNS =
  "id, organization_id, asset_code, asset_name, category, make, model, cover_image_url, public_status, archived_at, support_phone_override, support_email_override, return_inspection_template_key, return_inspection_template_id";

export type OwnerMachineOrg = {
  id: string;
  name: string;
  plan_key: string | null;
  status: string;
  logo_url: string | null;
  primary_color: string | null;
  support_phone: string | null;
  support_email: string | null;
  powered_by_label: string | null;
};

export type OwnerMachineAsset = {
  id: string;
  organization_id: string;
  asset_code: string;
  asset_name: string;
  category: string | null;
  make: string | null;
  model: string | null;
  cover_image_url: string | null;
  public_status: string;
  archived_at: string | null;
  support_phone_override: string | null;
  support_email_override: string | null;
  return_inspection_template_key: string | null;
  return_inspection_template_id: string | null;
};

export type OwnerMachine = {
  org: OwnerMachineOrg;
  asset: OwnerMachineAsset;
  held: boolean;
  state: MachineState;
  /** The showcase organization (plan "demo"): its pages come from the reviewed showcase dataset, so no editing. */
  showcase: boolean;
};

export async function loadOwnerMachine(
  supabase: SupabaseClient,
  organizationId: string,
  assetId: string
): Promise<OwnerMachine | null> {
  if (!isUuid(organizationId) || !isUuid(assetId)) return null;
  const [{ data: org }, { data: asset }] = await Promise.all([
    supabase.from("organizations").select(ORG_COLUMNS).eq("id", organizationId).maybeSingle(),
    supabase.from("assets").select(ASSET_COLUMNS).eq("id", assetId).eq("organization_id", organizationId).maybeSingle(),
  ]);
  if (!org || !asset) return null;
  const a = asset as OwnerMachineAsset;
  // Defence in depth: the row must be this organization's whatever the filter did.
  if (a.organization_id !== organizationId) return null;
  const held = await launchHeld(supabase, assetId);
  return {
    org: org as OwnerMachineOrg,
    asset: a,
    held,
    state: machineState({ archived_at: a.archived_at, public_status: a.public_status, held }),
    showcase: (org as OwnerMachineOrg).plan_key === "demo",
  };
}

/** The machine's earlier Mulemark changes, newest first. */
export async function loadPageEditHistory(
  supabase: SupabaseClient,
  organizationId: string,
  assetId: string
): Promise<PageEditRecord[]> {
  const { data } = await supabase
    .from("activity_log")
    .select("created_at, metadata_json")
    .eq("organization_id", organizationId)
    .eq("entity_type", "asset")
    .eq("entity_id", assetId)
    .eq("action", OWNER_PAGE_EDIT_ACTION)
    .order("created_at", { ascending: false })
    .limit(50);
  return ((data ?? []) as { created_at: string; metadata_json: unknown }[])
    .map(readPageEditRecord)
    .filter((r): r is PageEditRecord => r !== null);
}
