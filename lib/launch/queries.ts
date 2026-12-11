import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { diffVersions, type DiffItem, type MachineDiff } from "./diff";
import type { LaunchOrgSnapshot, LaunchSnapshot } from "./snapshot";
import type { LaunchApproval, LaunchEvent, LaunchExclusion, LaunchGroup, TagOrder } from "./view";

/**
 * Engineering Phase E5A: the launch pages' reads (migration 0044). Every read goes through the caller's own row-level
 * access: a customer's active Administrators and the platform owner see their versions; everyone else sees nothing.
 * Writes never happen here (the launch functions are the only writers; see lib/launch/actions.ts).
 */

export type LaunchReview = {
  id: string;
  organization_id: string;
  version: number;
  previous_review_id: string | null;
  status: string;
  label: string;
  content_sha256: string;
  org_snapshot: LaunchOrgSnapshot;
  included_count: number;
  included_codes_summary: string;
  excluded: LaunchExclusion[];
  excluded_note: string;
  warnings: string[];
  groups: LaunchGroup[];
  tag_order: Partial<TagOrder> & { new_tags?: number };
  company_name: string;
  prepared_by: string;
  release_started_at: string | null;
  release_finished_at: string | null;
  created_at: string;
  status_changed_at: string;
};

const REVIEW_COLUMNS =
  "id, organization_id, version, previous_review_id, status, label, content_sha256, org_snapshot, included_count, " +
  "included_codes_summary, excluded, excluded_note, warnings, groups, tag_order, company_name, prepared_by, " +
  "release_started_at, release_finished_at, created_at, status_changed_at";

export type LaunchItem = {
  asset_id: string;
  ordinal: number;
  asset_code: string;
  asset_name: string;
  group_key: string;
  state: "READY" | "READY_WITH_WARNINGS";
  tag_kind: "new" | "none";
  /** The batch's own notes for this machine (plain words). */
  warnings: string[];
  /** The snapshot's warning codes (lib/launch/snapshot.ts warningText). */
  snapshot_warnings: string[] | null;
  snapshot_sha256: string;
  release_status: "released" | "skipped_changed" | "stopped" | null;
  released_at: string | null;
  short_code: string | null;
};

// The list never loads the snapshots themselves (one per machine); only their warning codes.
const ITEM_COLUMNS =
  "asset_id, ordinal, asset_code, asset_name, group_key, state, tag_kind, warnings, snapshot_warnings:snapshot->warnings, " +
  "snapshot_sha256, release_status, released_at, short_code";

/** What launch_status reports: which machines no longer match their snapshot (before approval: stale; after: drift). */
export type LaunchStatus = {
  review_id: string;
  status: string;
  label: string;
  latest: boolean;
  changed: string[];
  org_changed: boolean;
  intact: boolean;
};

export type RenderedAck = { ack_version: string; ack_text: string; ack_sha256: string };

/** Per-machine release events are counted from the items instead of listed. */
const ASSET_EVENT_KINDS = "(asset_released,asset_skipped_changed,asset_stopped)";

// PostgREST puts `in` lists in the URL; keep each request comfortably short.
const CHUNK = 100;
async function inChunks<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await load(ids.slice(i, i + CHUNK))));
  return out;
}

function failed(what: string, error: { message?: string } | null): never {
  throw new Error(`Could not load ${what}${error?.message ? `: ${error.message}` : "."}`);
}

/** Every version of an organization, newest first. */
export async function listLaunchReviews(supabase: SupabaseClient, organizationId: string): Promise<LaunchReview[]> {
  const { data, error } = await supabase
    .from("launch_reviews")
    .select(REVIEW_COLUMNS)
    .eq("organization_id", organizationId)
    .order("version", { ascending: false })
    .limit(50);
  if (error) failed("the launch versions", error);
  return (data ?? []) as unknown as LaunchReview[];
}

/** One version, only if it belongs to the organization. */
export async function getLaunchReview(supabase: SupabaseClient, organizationId: string, reviewId: string): Promise<LaunchReview | null> {
  const { data, error } = await supabase
    .from("launch_reviews")
    .select(REVIEW_COLUMNS)
    .eq("id", reviewId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) failed("the launch version", error);
  return (data ?? null) as unknown as LaunchReview | null;
}

/** The open version, for the dashboard's "ready to check" notice (Administrators only, by the read rules). */
export async function openLaunchReview(
  supabase: SupabaseClient,
  organizationId: string
): Promise<Pick<LaunchReview, "id" | "label" | "included_count"> | null> {
  const { data } = await supabase
    .from("launch_reviews")
    .select("id, label, included_count")
    .eq("organization_id", organizationId)
    .eq("status", "open")
    .maybeSingle();
  return (data ?? null) as Pick<LaunchReview, "id" | "label" | "included_count"> | null;
}

/** A version's machines, in the order the version lists them. */
export async function launchItems(supabase: SupabaseClient, reviewId: string): Promise<LaunchItem[]> {
  const { data, error } = await supabase
    .from("launch_review_items")
    .select(ITEM_COLUMNS)
    .eq("review_id", reviewId)
    .order("ordinal", { ascending: true });
  if (error) failed("the machines of this version", error);
  return (data ?? []) as unknown as LaunchItem[];
}

/** One machine of a version, with its stored snapshot. */
export async function launchItemWithSnapshot(
  supabase: SupabaseClient,
  reviewId: string,
  assetId: string
): Promise<(LaunchItem & { snapshot: LaunchSnapshot }) | null> {
  const { data, error } = await supabase
    .from("launch_review_items")
    .select(`${ITEM_COLUMNS}, snapshot`)
    .eq("review_id", reviewId)
    .eq("asset_id", assetId)
    .maybeSingle();
  if (error) failed("this machine's preview", error);
  return (data ?? null) as unknown as (LaunchItem & { snapshot: LaunchSnapshot }) | null;
}

/** The stored snapshots of some machines of a version. */
export async function launchSnapshots(supabase: SupabaseClient, reviewId: string, assetIds: string[]): Promise<Map<string, LaunchSnapshot>> {
  const rows = await inChunks(assetIds, async (chunk) => {
    const { data, error } = await supabase
      .from("launch_review_items")
      .select("asset_id, snapshot")
      .eq("review_id", reviewId)
      .in("asset_id", chunk);
    if (error) failed("the page previews", error);
    return (data ?? []) as { asset_id: string; snapshot: LaunchSnapshot }[];
  });
  return new Map(rows.map((r) => [r.asset_id, r.snapshot]));
}

/** The history of some versions, oldest first, without the per-machine release lines. */
export async function launchEvents(supabase: SupabaseClient, reviewIds: string[]): Promise<LaunchEvent[]> {
  if (!reviewIds.length) return [];
  const { data, error } = await supabase
    .from("launch_review_events")
    .select("id, review_id, kind, asset_id, actor_kind, actor_name, instructed, details, created_at")
    .in("review_id", reviewIds)
    .not("kind", "in", ASSET_EVENT_KINDS)
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) failed("the launch history", error);
  return (data ?? []) as LaunchEvent[];
}

/** The approvals of some versions (at most one each). */
export async function launchApprovals(supabase: SupabaseClient, reviewIds: string[]): Promise<Map<string, LaunchApproval>> {
  if (!reviewIds.length) return new Map();
  const { data, error } = await supabase
    .from("launch_approvals")
    .select(
      "id, review_id, approver_kind, typed_name, typed_title, recorded_by_name, instructed_channel, instructed_at, " +
        "instructed_reference, ack_version, ack_text, ack_sha256, content_sha256, review_label, created_at"
    )
    .in("review_id", reviewIds);
  if (error) failed("the approvals", error);
  return new Map(((data ?? []) as unknown as LaunchApproval[]).map((a) => [a.review_id, a]));
}

/** Live content against the stored snapshots. Null when the database refused (the page then offers no approval). */
export async function launchStatus(supabase: SupabaseClient, reviewId: string): Promise<LaunchStatus | null> {
  const { data, error } = await supabase.rpc("launch_status", { p_review_id: reviewId });
  if (error || !data) return null;
  return data as LaunchStatus;
}

/** The approval wording for a version, filled in on the server ("[your title]" until a title is typed). */
export async function renderLaunchAck(supabase: SupabaseClient, reviewId: string): Promise<RenderedAck | null> {
  const { data, error } = await supabase.rpc("launch_render_ack", { p_review_id: reviewId, p_title: null });
  if (error || !Array.isArray(data) || !data.length) return null;
  return data[0] as RenderedAck;
}

/** What changed between two versions, per machine; loads the snapshots of the changed machines only. */
export async function launchDiff(supabase: SupabaseClient, previousId: string, nextId: string): Promise<MachineDiff[]> {
  const load = async (reviewId: string): Promise<DiffItem[]> => {
    const { data, error } = await supabase
      .from("launch_review_items")
      // release_status: a machine the previous version put live stays live (lib/launch/diff.ts, `live`).
      .select("asset_id, asset_code, snapshot_sha256, release_status")
      .eq("review_id", reviewId)
      .order("ordinal", { ascending: true });
    if (error) failed("the previous version", error);
    return (data ?? []) as DiffItem[];
  };
  const [previous, next] = await Promise.all([load(previousId), load(nextId)]);
  const before = new Map(previous.map((i) => [i.asset_id, i]));
  const changed = next.filter((i) => before.get(i.asset_id) && before.get(i.asset_id)!.snapshot_sha256 !== i.snapshot_sha256).map((i) => i.asset_id);
  if (changed.length) {
    const [oldSnaps, newSnaps] = await Promise.all([launchSnapshots(supabase, previousId, changed), launchSnapshots(supabase, nextId, changed)]);
    for (const i of previous) i.snapshot = oldSnaps.get(i.asset_id);
    for (const i of next) i.snapshot = newSnaps.get(i.asset_id);
  }
  return diffVersions(previous, next);
}

/** Whether a machine is waiting for its launch approval (every member of its organization can read its hold). */
export async function launchHeld(supabase: SupabaseClient, assetId: string): Promise<boolean> {
  const { data } = await supabase.from("launch_holds").select("id").eq("asset_id", assetId).is("released_at", null).limit(1);
  return Boolean(data && data.length);
}
