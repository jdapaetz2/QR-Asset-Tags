/**
 * Engineering Phase E4B: the onboarding batch executor (the operator's service-role worker).
 *
 * Applies an APPROVED plan (lib/onboarding/batch/plan.ts) as drafts, in bounded chunks, journaled per item in the
 * ledger (migration 0043), under a lease so only one operator runs it at a time. Every step is idempotent: ids are
 * deterministic, a row that already exists is read and adopted, a write that changes anything is compare-and-set
 * against what the batch last wrote, and nothing is ever published, invited, emailed or given a tag code.
 *
 * Re-running `apply` with the same plan resumes from the ledger. `abort` (status → aborted) stops a running apply at
 * the next chunk. `rollback` removes only the drafts this batch created that nobody has touched since.
 *
 * A model group's review is recorded on its ledger item with the group's fingerprint (carry.ts). Applying a new plan of
 * the same intake batch carries a review forward when nothing in that group changed since.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { COVER_BUCKET, coverObjectName, coverPathPrefix } from "@/lib/assets/cover";
import { COVER_OBJECT_RULES, coverStorage } from "@/lib/assets/cover-storage";
import { verifyClaimedObject } from "@/lib/storage/verify-object";
import { approveRevision, storeRevision } from "@/scripts/lib/content-store.mjs";
import { sha256 } from "@/scripts/lib/showcase-archive.mjs";

import { decideCarry, groupFingerprint, type CarryOutcome, type EarlierReview, type GroupReview } from "./carry";
import type { BatchPlan, PlannedAsset, PlannedDocument, PlannedModel } from "./types";

export type CoverResult =
  | { ok: true; bytes: Uint8Array; mime: "image/jpeg"; width: number; height: number; sha256: string }
  | { ok: false; reason: string; message: string };

export type ApplyDeps = {
  supabase: SupabaseClient;
  holder: string;
  /** Reads a file from the frozen package and re-verifies its SHA-256 (throws on a mismatch). */
  readPackageFile: (packagePath: string, sha: string) => Promise<Uint8Array>;
  convertCover: (bytes: Uint8Array, fileName: string) => Promise<CoverResult>;
  /** The content checks (both PDF parsers); [] when the file passes. */
  inspect: (bytes: Uint8Array, declaredType: string) => Promise<string[]>;
  log?: (line: string) => void;
  now?: () => Date;
  /** Test hook: stop with an error after this many item writes (an interrupted run). */
  failAfter?: number;
  /** Upload back-off waits, in ms (tests pass zeros). */
  backoffMs?: number[];
};

export type ApplyResult = {
  batchId: string;
  version: number;
  status: "applied" | "partial" | "aborted";
  counts: Record<string, number>;
  /** Group reviews carried from an earlier version, the groups that changed since theirs, and those with none to carry (carry.ts). */
  reviews: CarryOutcome;
};

export class BatchRefusal extends Error {
  override name = "BatchRefusal";
}

type ItemRow = {
  id: string;
  item_key: string;
  kind: string;
  status: string;
  attempts: number;
  target_id: string | null;
  last_written: Record<string, unknown> | null;
  result: Record<string, unknown>;
};

const LEASE_SECONDS = 300;
const MAX_CONSECUTIVE_FAILURES = 5;
const UPLOAD_CONCURRENCY = 3;

async function must<T>(promise: PromiseLike<{ data: T; error: { message: string; code?: string } | null }>, what: string): Promise<T> {
  const { data, error } = await promise;
  if (error) throw new Error(`${what} failed (${error.code ?? "error"}: ${error.message})`);
  return data;
}

const shortError = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 480);

/** Run `work` over `items` with at most `limit` at a time. */
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await work(item);
    }
  });
  await Promise.all(runners);
}

// ---------------------------------------------------------------------------------------------------------------------
// The batch row and the lease
// ---------------------------------------------------------------------------------------------------------------------

/** A plan has at most one live version (0043's onboarding_batches_one_live_per_plan); closed ones stay as history. */
const LIVE_BATCH_STATUSES = ["applying", "partial", "applied", "aborted"];

const OPEN_ELSEWHERE =
  "another onboarding batch is open for this organization (applying or stopped partway); finish, abort or roll it back first";

/** The batch of a plan: its live version if there is one, else the newest closed one (rolled back or superseded). */
export async function batchForPlan<T extends { status: string; version: number }>(
  supabase: SupabaseClient,
  org: string,
  planSha: string,
  columns: string
): Promise<T | null> {
  const rows = (await must(
    supabase.from("onboarding_batches").select(columns).eq("organization_id", org).eq("plan_sha256", planSha).order("version", { ascending: false }),
    "reading the batch"
  )) as unknown as T[] | null;
  return rows?.find((r) => LIVE_BATCH_STATUSES.includes(r.status)) ?? rows?.[0] ?? null;
}

async function openBatch(plan: BatchPlan, planSha: string, deps: ApplyDeps): Promise<{ id: string; version: number }> {
  const { supabase } = deps;
  const org = plan.organization.id;
  const existing = await batchForPlan<{ id: string; version: number; status: string }>(supabase, org, planSha, "id, version, status");
  if (existing && LIVE_BATCH_STATUSES.includes(existing.status)) {
    // Stopped partway, aborted or applied: the same version continues from its ledger (a retry creates nothing twice).
    if (existing.status !== "applying") {
      const reopened = await supabase.from("onboarding_batches").update({ status: "applying", updated_at: new Date().toISOString() }).eq("id", existing.id).eq("organization_id", org);
      if (reopened.error) {
        if (reopened.error.code === "23505") throw new BatchRefusal(OPEN_ELSEWHERE);
        throw new Error(`reopening the batch failed (${reopened.error.message})`);
      }
    }
    return { id: existing.id, version: existing.version };
  }
  // No batch yet, or this plan's last version was rolled back or superseded: it runs again as a new version.

  const earlier = await must(
    supabase.from("onboarding_batches").select("id, version, status").eq("organization_id", org).eq("intake_ref", plan.intake_ref).order("version", { ascending: false }),
    "reading earlier versions"
  );
  // An earlier version of THIS intake batch that stopped partway is superseded by the new plan (its rows stay).
  for (const b of earlier ?? []) {
    if (b.status === "partial") {
      await must(
        supabase.from("onboarding_batches").update({ status: "superseded", updated_at: new Date().toISOString() }).eq("id", b.id).eq("organization_id", org).eq("status", "partial"),
        "superseding the earlier version"
      );
    }
  }
  const version = (earlier?.[0]?.version ?? 0) + 1;
  const inserted = await supabase
    .from("onboarding_batches")
    .insert({
      organization_id: org,
      intake_ref: plan.intake_ref,
      version,
      package_sha256: plan.package_sha256,
      plan_sha256: planSha,
      commit_sha: plan.commit,
      status: "applying",
      counts: plan.counts,
    })
    .select("id, version")
    .single();
  if (inserted.error) {
    if (inserted.error.code === "23505") throw new BatchRefusal(OPEN_ELSEWHERE);
    throw new Error(`creating the batch failed (${inserted.error.message})`);
  }
  return { id: inserted.data.id, version: inserted.data.version };
}

async function takeLease(deps: ApplyDeps, batchId: string): Promise<void> {
  const ok = await must(
    deps.supabase.rpc("onboarding_take_lease", { p_batch_id: batchId, p_holder: deps.holder, p_seconds: LEASE_SECONDS }),
    "taking the apply lease"
  );
  if (ok !== true) throw new BatchRefusal("another apply of this batch is running (its lease has not expired); wait for it or run `abort`");
}

// ---------------------------------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------------------------------

function plannedItems(plan: BatchPlan, batchId: string) {
  const org = plan.organization.id;
  // Every row carries every column: a bulk upsert sends the union of the rows' keys, and a key one row lacks would be
  // written as NULL (source_ref, reasons and desired are NOT NULL).
  const base = (item_key: string, kind: string, target_id: string | null, desired: object, extra: Partial<{ review_state: string | null; reasons: unknown[]; source_ref: object }> = {}) => ({
    batch_id: batchId,
    organization_id: org,
    item_key,
    kind,
    target_id,
    desired,
    status: "pending",
    review_state: extra.review_state ?? null,
    reasons: extra.reasons ?? [],
    source_ref: extra.source_ref ?? {},
  });
  const rows: ReturnType<typeof base>[] = [];
  for (const m of plan.models) {
    rows.push(base(m.item_key, "model", null, { manual: m.manual.kind, ingest_key: "ingest_key" in m.manual ? m.manual.ingest_key : null }, { review_state: m.review_state, reasons: m.reasons, source_ref: { model_key: m.model_key } }));
  }
  for (const a of plan.assets) {
    const status = a.action === "skip" ? "skipped" : a.action === "conflict" ? "conflict" : "pending";
    const source_ref = a.source_ref ?? {};
    rows.push({ ...base(a.item_key, "asset", a.target_id, { action: a.action, values: a.values, updates: a.updates, tag: a.tag }, { review_state: a.review_state, reasons: a.reasons, source_ref }), status });
    if (a.page) rows.push(base(a.page.item_key, "page", a.page.target_id, { template_key: a.page.template_key, values: a.page.values }, { source_ref }));
    if (a.cover) rows.push(base(a.cover.item_key, "cover", a.target_id, { package_path: a.cover.package_path, sha256: a.cover.sha256 }, { source_ref: { ...source_ref, file: a.cover.package_path, sha256: a.cover.sha256 } }));
  }
  for (const d of plan.documents) rows.push(base(d.item_key, "document", d.target_id, { asset_id: d.asset_id, model_key: d.model_key, title: d.title, visibility: d.visibility }, { source_ref: { model_key: d.model_key } }));
  return rows;
}

async function ensureItems(plan: BatchPlan, batchId: string, deps: ApplyDeps): Promise<Map<string, ItemRow>> {
  const rows = plannedItems(plan, batchId);
  for (let i = 0; i < rows.length; i += 500) {
    await must(
      deps.supabase.from("onboarding_batch_items").upsert(rows.slice(i, i + 500), { onConflict: "batch_id,item_key", ignoreDuplicates: true }),
      "recording the planned items"
    );
  }
  const items = new Map<string, ItemRow>();
  for (let from = 0; ; from += 1000) {
    const page = await must(
      deps.supabase
        .from("onboarding_batch_items")
        .select("id, item_key, kind, status, attempts, target_id, last_written, result")
        .eq("batch_id", batchId)
        .eq("organization_id", plan.organization.id)
        .order("item_key")
        .range(from, from + 999),
      "reading the ledger"
    );
    for (const row of (page ?? []) as ItemRow[]) items.set(row.item_key, row);
    if (!page || page.length < 1000) break;
  }
  return items;
}

async function settle(
  deps: ApplyDeps,
  org: string,
  item: ItemRow,
  patch: { status: string; last_written?: Record<string, unknown> | null; result?: Record<string, unknown>; last_error?: string | null }
) {
  const values = {
    ...patch,
    attempts: patch.status === "failed" ? item.attempts + 1 : item.attempts,
    updated_at: new Date().toISOString(),
  };
  await must(deps.supabase.from("onboarding_batch_items").update(values).eq("id", item.id).eq("organization_id", org), "journaling an item");
  Object.assign(item, values);
}

// ---------------------------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------------------------

const ASSET_COLUMNS =
  "id, organization_id, asset_code, asset_name, category, make, model, serial_number, year, support_phone_override, support_email_override, public_status, cover_image_url, updated_at";

/**
 * E5B: machines a launch released (a released hold, none held now). Renters see the version the customer approved,
 * so applying a plan again (its first subset is live, the rest is still being finished) adds nothing renters would
 * see to them: no page, photo or public manual link. A re-plan adds their manual staff-only (plan.ts).
 */
async function liveMachineIds(supabase: SupabaseClient, org: string): Promise<Set<string>> {
  const released = new Set<string>();
  const held = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const page = (await must(
      supabase.from("launch_holds").select("asset_id, released_at").eq("organization_id", org).order("id").range(from, from + 999),
      "reading the launch holds"
    )) as { asset_id: string; released_at: string | null }[] | null;
    for (const h of page ?? []) (h.released_at ? released : held).add(h.asset_id);
    if (!page || page.length < 1000) break;
  }
  return new Set([...released].filter((id) => !held.has(id)));
}

const LIVE = "is live since its launch: a batch adds nothing renters see (change it in the dashboard)";

async function stepAsset(plan: BatchPlan, a: PlannedAsset, item: ItemRow, deps: ApplyDeps): Promise<"done" | "conflict"> {
  const { supabase } = deps;
  const org = plan.organization.id;
  const current = await must(supabase.from("assets").select(ASSET_COLUMNS).eq("id", a.target_id).eq("organization_id", org).maybeSingle(), "reading the machine");
  if (current) {
    // Created earlier (this or an earlier run) or adopted: apply only the approved field updates, compare-and-set.
    const last = item.last_written ?? {};
    const written: Record<string, unknown> = { ...last, updated_at: current.updated_at };
    for (const [field, value] of Object.entries(a.updates)) {
      const was = (current as Record<string, unknown>)[field] ?? null;
      if (field in last && last[field] !== was) {
        await settle(deps, org, item, { status: "conflict", last_error: `${field} was changed in the dashboard; not overwritten` });
        return "conflict";
      }
      const updated = await must(
        supabase.from("assets").update({ [field]: value }).eq("id", a.target_id).eq("organization_id", org).eq("updated_at", current.updated_at).select("updated_at"),
        "updating a field"
      );
      if (!updated?.length) {
        await settle(deps, org, item, { status: "conflict", last_error: "the machine changed meanwhile; nothing was overwritten" });
        return "conflict";
      }
      written[field] = value;
      written.updated_at = updated[0].updated_at;
      current.updated_at = updated[0].updated_at;
    }
    await settle(deps, org, item, { status: "done", last_written: written, result: { ...item.result, created: item.result.created ?? false, adopted: a.action === "adopt" } });
    return "done";
  }
  if (a.action !== "create") {
    await settle(deps, org, item, { status: "conflict", last_error: "the machine this batch adopted or created earlier is gone" });
    return "conflict";
  }
  const inserted = await supabase.from("assets").insert({ id: a.target_id, ...a.values }).select("updated_at").single();
  if (inserted.error) {
    if (inserted.error.code === "23505") {
      // Not our id (that was read above): the code exists now, created by someone else meanwhile.
      await settle(deps, org, item, { status: "conflict", last_error: `code ${a.code} was created in the organization meanwhile` });
      return "conflict";
    }
    throw new Error(`creating ${a.code} failed (${inserted.error.message})`);
  }
  await settle(deps, org, item, { status: "done", last_written: { ...a.values, updated_at: inserted.data.updated_at }, result: { created: true } });
  return "done";
}

async function stepPage(plan: BatchPlan, a: PlannedAsset, item: ItemRow, deps: ApplyDeps, live: ReadonlySet<string>): Promise<void> {
  if (!a.page) return;
  const { supabase } = deps;
  const org = plan.organization.id;
  const existing = await must(supabase.from("equipment_pages").select("id, updated_at").eq("asset_id", a.target_id).eq("organization_id", org).maybeSingle(), "reading the page");
  if (existing) {
    // Never overwrite a page: ours from an earlier run, or one the customer wrote.
    await settle(deps, org, item, { status: "done", result: { created: existing.id === a.page.target_id ? (item.result.created ?? false) : false, kept_existing: existing.id !== a.page.target_id } });
    return;
  }
  if (live.has(a.target_id)) {
    await settle(deps, org, item, { status: "skipped", last_error: `${a.code} ${LIVE}` });
    return;
  }
  const inserted = await supabase.from("equipment_pages").insert({ id: a.page.target_id, ...a.page.values }).select("id, updated_at").single();
  if (inserted.error && inserted.error.code !== "23505") throw new Error(`adding the page for ${a.code} failed (${inserted.error.message})`);
  await settle(deps, org, item, { status: "done", last_written: { ...a.page.values, updated_at: inserted.data?.updated_at ?? null }, result: { created: !inserted.error } });
}

async function withBackoff<T>(deps: ApplyDeps, work: () => Promise<T>): Promise<T> {
  const waits = deps.backoffMs ?? [1000, 2000, 4000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const message = shortError(error);
      const transient = /\b(429|503|502|504|ECONNRESET|ETIMEDOUT|rate limit|too many requests)\b/i.test(message);
      if (!transient || attempt >= waits.length) throw error;
      await new Promise((r) => setTimeout(r, waits[attempt]));
    }
  }
}

async function stepCover(plan: BatchPlan, a: PlannedAsset, item: ItemRow, assetItem: ItemRow, deps: ApplyDeps, live: ReadonlySet<string>): Promise<{ uploaded: number }> {
  if (!a.cover) return { uploaded: 0 };
  const { supabase } = deps;
  const org = plan.organization.id;
  const asset = await must(supabase.from("assets").select("cover_image_url").eq("id", a.target_id).eq("organization_id", org).maybeSingle(), "reading the cover");
  if (!asset) throw new Error(`${a.code}: the machine is missing`);
  const lastCover = (item.last_written?.cover_image_url as string | undefined) ?? null;
  if (asset.cover_image_url && asset.cover_image_url !== lastCover) {
    // The customer (or an earlier run that was journaled) set a cover: keep it.
    await settle(deps, org, item, { status: "done", result: { kept_existing: asset.cover_image_url !== lastCover } });
    return { uploaded: 0 };
  }
  if (asset.cover_image_url && asset.cover_image_url === lastCover) {
    await settle(deps, org, item, { status: "done" });
    return { uploaded: 0 };
  }
  if (live.has(a.target_id)) {
    await settle(deps, org, item, { status: "skipped", last_error: `${a.code} ${LIVE}` });
    return { uploaded: 0 };
  }
  const source = await deps.readPackageFile(a.cover.package_path, a.cover.sha256);
  const converted = await deps.convertCover(source, a.cover.package_path.split("/").pop() ?? "photo");
  if (!converted.ok) {
    await settle(deps, org, item, { status: "skipped", last_error: `photo refused: ${converted.message}`, result: { refused: converted.reason } });
    return { uploaded: 0 };
  }
  // A new object name for every attempt: a stale or interrupted upload is never attached (the orphan process sees it).
  const prefix = coverPathPrefix(org, a.target_id);
  const objectPath = `${prefix}/${coverObjectName(randomUUID(), converted.mime)}`;
  const bucket = supabase.storage.from(COVER_BUCKET);
  await withBackoff(deps, async () => {
    const up = await bucket.upload(objectPath, converted.bytes, { contentType: converted.mime, upsert: false });
    if (up.error) throw new Error(`uploading ${a.code}'s photo failed (${up.error.message})`);
  });
  const verified = await verifyClaimedObject(coverStorage(bucket as never, prefix), objectPath, COVER_OBJECT_RULES);
  if (!verified.ok) throw new Error(`${a.code}'s uploaded photo failed verification (${verified.reason ?? "content"})`);
  const back = await bucket.download(objectPath);
  if (back.error) throw new Error(`reading ${a.code}'s photo back failed (${back.error.message})`);
  if (sha256(Buffer.from(await back.data.arrayBuffer())) !== converted.sha256) throw new Error(`${a.code}'s stored photo does not match what was uploaded`);
  const url = bucket.getPublicUrl(objectPath).data.publicUrl;
  const updated = await must(
    supabase.from("assets").update({ cover_image_url: url }).eq("id", a.target_id).eq("organization_id", org).is("cover_image_url", null).select("id, updated_at"),
    "attaching the photo"
  );
  if (!updated?.length) {
    await settle(deps, org, item, { status: "conflict", last_error: "a cover was set meanwhile; the uploaded photo is left for the orphan process", result: { orphaned_object: objectPath } });
    return { uploaded: converted.bytes.length };
  }
  // The machine's own ledger entry follows: its updated_at now includes the batch's cover (rollback compares it).
  await settle(deps, org, assetItem, {
    status: assetItem.status,
    last_written: { ...(assetItem.last_written ?? {}), cover_image_url: url, updated_at: updated[0].updated_at },
  });
  await settle(deps, org, item, { status: "done", last_written: { cover_image_url: url }, result: { object_path: objectPath, sha256: converted.sha256, bytes: converted.bytes.length, width: converted.width, height: converted.height } });
  return { uploaded: converted.bytes.length };
}

async function stepModel(plan: BatchPlan, m: PlannedModel, item: ItemRow, deps: ApplyDeps): Promise<{ uploaded: number }> {
  const org = plan.organization.id;
  if (m.manual.kind === "none") {
    // Keep what is already recorded (the group's human review, E5A).
    await settle(deps, org, item, { status: "done", result: { ...item.result, manual: "none" } });
    return { uploaded: 0 };
  }
  let bytes: Uint8Array | null = null;
  if (m.manual.kind === "hosted") {
    bytes = await deps.readPackageFile(m.manual.package_path, m.manual.sha256);
    const problems = await deps.inspect(bytes, m.manual.content_type);
    if (problems.length) {
      await settle(deps, org, item, { status: "skipped", last_error: `the manual fails the content checks: ${problems.join(", ")}`, result: { refused: problems } });
      return { uploaded: 0 };
    }
  }
  const stored = await storeRevision(deps.supabase, {
    entry: m.manual.entry,
    organizationId: org,
    bytes: bytes ? Buffer.from(bytes) : null,
    key: m.manual.ingest_key,
    log: (line: string) => deps.log?.(`${m.model_key}: ${line}`),
  });
  await settle(deps, org, item, {
    status: "done",
    result: { ...item.result, manual: m.manual.kind, revision_id: stored.revisionId, file_id: stored.fileId, stored: stored.state },
  });
  return { uploaded: m.manual.kind === "hosted" && stored.state === "new" ? m.manual.bytes : 0 };
}

async function stepDocument(
  plan: BatchPlan,
  d: PlannedDocument,
  item: ItemRow,
  revisionId: string | null,
  deps: ApplyDeps,
  live: ReadonlySet<string>
): Promise<"done" | "waiting" | "skipped"> {
  const { supabase } = deps;
  const org = plan.organization.id;
  if (!revisionId) return "waiting";
  const rev = await must(supabase.from("content_revisions").select("id, review_status").eq("id", revisionId).maybeSingle(), "reading the revision");
  if (!rev || rev.review_status !== "approved") return "waiting";
  const existing = await must(supabase.from("documents").select("id").eq("id", d.target_id).eq("organization_id", org).maybeSingle(), "reading the document");
  if (!existing && live.has(d.asset_id) && d.visibility !== "private") {
    await settle(deps, org, item, { status: "skipped", last_error: `the machine ${LIVE}; a new plan adds its manual staff-only` });
    return "skipped";
  }
  if (!existing) {
    const inserted = await supabase.from("documents").insert({
      id: d.target_id,
      organization_id: org,
      asset_id: d.asset_id,
      title: d.title,
      document_type: d.document_type,
      visibility: d.visibility,
      content_revision_id: revisionId,
    });
    if (inserted.error && inserted.error.code !== "23505") throw new Error(`linking the manual for ${d.asset_id} failed (${inserted.error.message})`);
  }
  await settle(deps, org, item, { status: "done", last_written: { content_revision_id: revisionId, visibility: d.visibility }, result: { created: !existing } });
  return "done";
}

// ---------------------------------------------------------------------------------------------------------------------
// Carried reviews (carry.ts)
// ---------------------------------------------------------------------------------------------------------------------

async function writeResult(deps: Pick<ApplyDeps, "supabase">, org: string, item: ItemRow, result: Record<string, unknown>) {
  await must(
    deps.supabase.from("onboarding_batch_items").update({ result, updated_at: new Date().toISOString() }).eq("id", item.id).eq("organization_id", org),
    "recording the review"
  );
  item.result = result;
}

/**
 * Give each group of this version that has no review yet its last review from an earlier version of the same intake
 * batch, when nothing in the group changed since (carry.ts). A rolled-back version is never a source. Runs after the
 * model steps, so a carried group's manual is approved in time to link on this same apply; the manual's approval
 * names the original reviewer and says it was carried.
 */
async function carryReviews(plan: BatchPlan, batchId: string, items: Map<string, ItemRow>, deps: ApplyDeps): Promise<CarryOutcome> {
  const { supabase } = deps;
  const org = plan.organization.id;
  const outcome: CarryOutcome = { carried: [], changed: [], unreviewed: [] };
  const open = plan.models.filter((m) => {
    const item = items.get(m.item_key);
    return item?.status === "done" && !item.result?.review;
  });
  if (!open.length) return outcome;
  const versions = (await must(
    supabase.from("onboarding_batches").select("id, version, status").eq("organization_id", org).eq("intake_ref", plan.intake_ref).neq("id", batchId),
    "reading earlier versions"
  )) as { id: string; version: number; status: string }[] | null;
  if (!versions?.length) return { ...outcome, unreviewed: open.map((m) => m.model_key) };
  const versionOf = new Map(versions.map((v) => [v.id, v]));
  const earlier = new Map<string, EarlierReview[]>();
  const keys = open.map((m) => m.item_key);
  for (let k = 0; k < keys.length; k += 200) {
    for (let from = 0; ; from += 1000) {
      const page = (await must(
        supabase
          .from("onboarding_batch_items")
          .select("id, batch_id, item_key, result")
          .eq("organization_id", org)
          .in("batch_id", [...versionOf.keys()])
          .in("item_key", keys.slice(k, k + 200))
          .order("id")
          .range(from, from + 999),
        "reading earlier reviews"
      )) as { batch_id: string; item_key: string; result: Record<string, unknown> | null }[] | null;
      for (const row of page ?? []) {
        const v = versionOf.get(row.batch_id);
        if (!v || !row.result?.review) continue;
        earlier.set(row.item_key, [...(earlier.get(row.item_key) ?? []), { batch_version: v.version, batch_status: v.status, review: row.result.review }]);
      }
      if (!page || page.length < 1000) break;
    }
  }
  const codeOf = new Map(plan.assets.map((a) => [a.item_key, a.code]));
  const at = (deps.now?.() ?? new Date()).toISOString();
  for (const m of open) {
    const item = items.get(m.item_key)!;
    const decision = decideCarry(groupFingerprint(plan, m), earlier.get(m.item_key) ?? [], (key) => codeOf.get(key) ?? key, at);
    if (decision.kind === "none") {
      outcome.unreviewed.push(m.model_key);
      continue;
    }
    if (decision.kind === "changed") {
      outcome.changed.push({ model_key: m.model_key, since: decision.since, changes: decision.changes });
      const changedSince = { since: decision.since, changes: decision.changes };
      if (JSON.stringify(item.result?.changed_since ?? null) !== JSON.stringify(changedSince)) {
        await writeResult(deps, org, item, { ...item.result, changed_since: changedSince });
      }
      continue;
    }
    // The same manual in a new package is a new revision row with the same file: approve it as the person did.
    const revisionId = (item.result?.revision_id as string | undefined) ?? null;
    if (revisionId) {
      try {
        await approveRevision(supabase, {
          revisionId,
          reviewer: decision.review.reviewer,
          note: `Carried from ${decision.from} (reviewed by ${decision.review.reviewer} at ${decision.review.at}): nothing in this model group changed.`,
        });
      } catch (error) {
        deps.log?.(`${m.model_key}: its review was not carried (${shortError(error)}); review it as usual`);
        outcome.unreviewed.push(m.model_key);
        continue;
      }
    }
    const result: Record<string, unknown> = { ...item.result, review: decision.review };
    delete result.changed_since;
    await writeResult(deps, org, item, result);
    outcome.carried.push({ model_key: m.model_key, from: decision.from });
  }
  return outcome;
}

// ---------------------------------------------------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------------------------------------------------

export async function applyPlan(plan: BatchPlan, planSha: string, deps: ApplyDeps): Promise<ApplyResult> {
  const blockers = plan.organization_reasons.filter((r) => r.severity === "blocker");
  if (blockers.length) throw new BatchRefusal(`organization blockers stop this batch:\n  - ${blockers.map((b) => b.message).join("\n  - ")}`);
  const org = plan.organization.id;
  const log = deps.log ?? (() => {});
  const { id: batchId, version } = await openBatch(plan, planSha, deps);
  await takeLease(deps, batchId);
  let writes = 0;
  let consecutiveFailures = 0;
  const counts: Record<string, number> = { assets_created: 0, pages_created: 0, covers_attached: 0, manuals_stored: 0, documents_linked: 0, uploaded_bytes: 0, failed: 0, conflicts: 0 };

  const tick = () => {
    writes += 1;
    if (deps.failAfter !== undefined && writes >= deps.failAfter) throw new Error(`--fail-after ${deps.failAfter}: stopping on purpose`);
  };

  const run = async (item: ItemRow | undefined, work: (item: ItemRow) => Promise<void>) => {
    if (!item || ["done", "skipped", "conflict"].includes(item.status)) return;
    try {
      await work(item);
      consecutiveFailures = 0;
    } catch (error) {
      if (error instanceof BatchRefusal || /stopping on purpose/.test(shortError(error))) throw error;
      counts.failed += 1;
      consecutiveFailures += 1;
      await settle(deps, org, item, { status: "failed", last_error: shortError(error) });
      log(`failed: ${item.item_key}: ${shortError(error)}`);
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) throw new Error(`${MAX_CONSECUTIVE_FAILURES} failures in a row; stopping (run apply again to resume)`);
    }
  };

  let status: ApplyResult["status"] = "partial";
  let reviews: CarryOutcome = { carried: [], changed: [], unreviewed: [] };
  try {
    const items = await ensureItems(plan, batchId, deps);
    const liveIds = await liveMachineIds(deps.supabase, org);

    // Model groups first: one stored manual per model, reused by every machine of the model.
    for (const m of plan.models) {
      await run(items.get(m.item_key), async (item) => {
        const { uploaded } = await stepModel(plan, m, item, deps);
        counts.uploaded_bytes += uploaded;
        if (item.status === "done" && m.manual.kind !== "none") counts.manuals_stored += 1;
        tick();
      });
    }

    // Groups unchanged since their last review keep it (carry.ts), so their manuals link below on this same apply. A
    // failure here stops nothing: those groups are reviewed as usual, and the next apply tries again.
    try {
      reviews = await carryReviews(plan, batchId, items, deps);
    } catch (error) {
      log(`carrying earlier reviews failed: ${shortError(error)} (review those groups as usual, or run apply again)`);
    }
    if (reviews.carried.length) counts.reviews_carried = reviews.carried.length;

    const assets = plan.assets.filter((a) => ["create", "adopt"].includes(a.action));
    for (let i = 0; i < assets.length; i += plan.policy.chunkSize) {
      const chunk = assets.slice(i, i + plan.policy.chunkSize);
      const live = await must(deps.supabase.from("onboarding_batches").select("status").eq("id", batchId).eq("organization_id", org).single(), "reading the batch status");
      if (live?.status === "aborted") {
        log("aborted: stopping at the chunk boundary");
        status = "aborted";
        break;
      }
      await takeLease(deps, batchId);
      for (const a of chunk) {
        await run(items.get(a.item_key), async (item) => {
          const outcome = await stepAsset(plan, a, item, deps);
          if (outcome === "done" && item.result.created && a.action === "create") counts.assets_created += 1;
          if (outcome === "conflict") counts.conflicts += 1;
          tick();
        });
        if (items.get(a.item_key)?.status !== "done") continue;
        await run(a.page ? items.get(a.page.item_key) : undefined, async (item) => {
          await stepPage(plan, a, item, deps, liveIds);
          if (item.result.created) counts.pages_created += 1;
          tick();
        });
      }
      await pool(
        chunk.filter((a) => a.cover && items.get(a.item_key)?.status === "done"),
        UPLOAD_CONCURRENCY,
        async (a) =>
          run(items.get(a.cover!.item_key), async (item) => {
            const { uploaded } = await stepCover(plan, a, item, items.get(a.item_key)!, deps, liveIds);
            counts.uploaded_bytes += uploaded;
            if (item.status === "done" && item.result.object_path) counts.covers_attached += 1;
            tick();
          })
      );
      log(`chunk ${i / plan.policy.chunkSize + 1}: ${Math.min(i + chunk.length, assets.length)} of ${assets.length} machines`);
    }

    // Document links: only for model groups whose manual a person has approved (`review`).
    if (status !== "aborted") {
      const revisionOf = new Map<string, string | null>();
      for (const m of plan.models) revisionOf.set(m.model_key, (items.get(m.item_key)?.result.revision_id as string | undefined) ?? null);
      let waiting = 0;
      for (const d of plan.documents) {
        if (items.get(d.asset_item_key)?.status !== "done") continue;
        await run(items.get(d.item_key), async (item) => {
          const outcome = await stepDocument(plan, d, item, revisionOf.get(d.model_key) ?? null, deps, liveIds);
          if (outcome === "waiting") waiting += 1;
          else if (outcome === "done" && item.result.created) counts.documents_linked += 1;
          tick();
        });
      }
      counts.documents_waiting_for_review = waiting;
      const all = await ensureItems(plan, batchId, deps);
      const open = [...all.values()].filter((it) => it.status === "pending" || it.status === "failed").length;
      status = open === 0 ? "applied" : "partial";
      counts.open_items = open;
    }
  } finally {
    const finalStatus = status === "aborted" ? "aborted" : status;
    await deps.supabase
      .from("onboarding_batches")
      .update({ status: finalStatus === "aborted" ? "aborted" : status, counts: { ...plan.counts, ...counts }, updated_at: new Date().toISOString() })
      .eq("id", batchId)
      .eq("organization_id", org)
      .neq("status", "aborted");
    await deps.supabase.rpc("onboarding_release_lease", { p_batch_id: batchId, p_holder: deps.holder });
    await deps.supabase.from("activity_log").insert({
      organization_id: org,
      actor_user_id: null,
      action: "onboarding.batch_applied",
      entity_type: "onboarding_batch",
      entity_id: batchId,
      metadata_json: { version, status, ...counts },
    });
  }
  return { batchId, version, status, counts, reviews };
}

// ---------------------------------------------------------------------------------------------------------------------
// review, abort, rollback
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Record that a person checked one model group (photo, page text, manual, return checklist, support contact) and
 * approve its manual when it has one. The review is recorded in the ledger even without a manual: the launch (E5A)
 * includes a machine only when its model group's review is recorded. It stores the group's fingerprint, so a later
 * plan in which nothing in the group changed keeps the review (carry.ts).
 */
export async function reviewModel(
  plan: BatchPlan,
  planSha: string,
  modelKey: string,
  reviewer: string,
  note: string | null,
  deps: Pick<ApplyDeps, "supabase">,
  opts: { planVersion?: number | null } = {}
): Promise<{ revisionId: string | null; state: string }> {
  const org = plan.organization.id;
  const model = plan.models.find((m) => m.model_key === modelKey);
  if (!model) throw new BatchRefusal(`no model group ${modelKey} in this plan`);
  const batch = await batchForPlan<{ id: string; version: number; status: string }>(deps.supabase, org, planSha, "id, version, status");
  if (!batch) throw new BatchRefusal("this plan has not been applied yet: run apply first");
  const item = await must(
    deps.supabase
      .from("onboarding_batch_items")
      .select("id, result, attempts, status, item_key, kind, target_id, last_written, last_error")
      .eq("batch_id", batch.id)
      .eq("organization_id", org)
      .eq("item_key", `model:${modelKey}`)
      .maybeSingle(),
    "reading the model group"
  );
  if (!item) throw new BatchRefusal(`no model group ${modelKey} in this batch`);
  if (item.status !== "done") {
    throw new BatchRefusal(`model group ${modelKey} is ${item.status}${item.last_error ? ` (${item.last_error})` : ""}: run apply first, or fix the manual`);
  }
  const revisionId = (item.result?.revision_id as string | undefined) ?? null;
  const out = revisionId ? await approveRevision(deps.supabase, { revisionId, reviewer, note }) : { state: "no-manual" };
  const review: GroupReview = {
    reviewer,
    note,
    at: new Date().toISOString(),
    fingerprint: groupFingerprint(plan, model),
    plan_version: opts.planVersion ?? null,
    batch_version: batch.version,
  };
  const result: Record<string, unknown> = { ...item.result, review };
  delete result.changed_since;
  await must(
    deps.supabase.from("onboarding_batch_items").update({ result, updated_at: new Date().toISOString() }).eq("id", item.id).eq("organization_id", org),
    "recording the review"
  );
  return { revisionId, state: out.state };
}

/** Stop a running apply at its next chunk (and keep everything it wrote). */
export async function abortBatch(plan: BatchPlan, planSha: string, deps: Pick<ApplyDeps, "supabase">): Promise<string> {
  const org = plan.organization.id;
  const batch = await batchForPlan<{ id: string; version: number; status: string }>(deps.supabase, org, planSha, "id, version, status");
  if (!batch) throw new BatchRefusal("this plan has not been applied");
  if (!["applying", "partial"].includes(batch.status)) return batch.status;
  await must(deps.supabase.from("onboarding_batches").update({ status: "aborted", updated_at: new Date().toISOString() }).eq("id", batch.id).eq("organization_id", org), "aborting");
  return "aborted";
}

/**
 * Remove the drafts this batch created that nobody has touched since: the machine is still private, its `updated_at`
 * is what the batch wrote, and no row the batch did not create points at it (tags, submissions, scans, rentals,
 * documents). Library rows stay; uploaded photos become unreferenced and go to the orphan process.
 */
export async function rollbackBatch(
  plan: BatchPlan,
  planSha: string,
  deps: Pick<ApplyDeps, "supabase" | "log">,
  { dryRun }: { dryRun: boolean }
): Promise<{ remove: string[]; kept: { code: string; why: string }[] }> {
  const { supabase } = deps;
  const org = plan.organization.id;
  const batch = await batchForPlan<{ id: string; version: number; status: string; lease_holder: string | null; lease_expires_at: string | null }>(
    supabase,
    org,
    planSha,
    "id, version, status, lease_holder, lease_expires_at"
  );
  if (!batch) throw new BatchRefusal("this plan has not been applied");
  if (batch.status === "rolled_back") throw new BatchRefusal(`this plan's batch (v${batch.version}) is already rolled back`);
  if (batch.status === "superseded") {
    throw new BatchRefusal(`this plan's batch (v${batch.version}) was superseded by a newer version of the list; roll back that version instead`);
  }
  if (batch.status === "applying" && batch.lease_expires_at && Date.parse(batch.lease_expires_at) > Date.now()) {
    throw new BatchRefusal("an apply of this batch is running; run abort and wait for it to stop first");
  }
  const items = await must(
    supabase.from("onboarding_batch_items").select("id, item_key, kind, status, target_id, last_written, result").eq("batch_id", batch.id).eq("organization_id", org),
    "reading the ledger"
  );
  const byKey = new Map((items ?? []).map((i) => [i.item_key as string, i]));
  const kept: { code: string; why: string }[] = [];
  const remove: string[] = [];
  for (const a of plan.assets) {
    const item = byKey.get(a.item_key);
    if (!item || item.status !== "done" || !item.result?.created) continue;
    const asset = await must(supabase.from("assets").select("id, public_status, updated_at").eq("id", a.target_id).eq("organization_id", org).maybeSingle(), "reading the machine");
    if (!asset) continue;
    const why: string[] = [];
    if (asset.public_status !== "private") why.push("it was made public");
    if (asset.updated_at !== (item.last_written?.updated_at ?? null)) why.push("it was edited after the batch");
    for (const [table, label] of [
      ["qr_links", "it has a QR link"],
      ["form_submissions", "it has submissions"],
      ["scan_events", "it has scans"],
      ["asset_rental_sessions", "it has rentals"],
    ] as const) {
      const { count } = await supabase.from(table).select("id", { count: "exact", head: true }).eq("asset_id", a.target_id).eq("organization_id", org);
      if ((count ?? 0) > 0) why.push(label);
    }
    const ourDocs = plan.documents.filter((d) => d.asset_id === a.target_id).map((d) => d.target_id);
    const docs = await must(supabase.from("documents").select("id").eq("asset_id", a.target_id).eq("organization_id", org), "reading documents");
    if ((docs ?? []).some((d) => !ourDocs.includes(d.id))) why.push("it has documents the batch did not add");
    if (why.length) {
      kept.push({ code: a.code, why: why.join("; ") });
      continue;
    }
    remove.push(a.code);
    if (dryRun) continue;
    if (ourDocs.length) await must(supabase.from("documents").delete().in("id", ourDocs).eq("organization_id", org), "removing document links");
    await must(supabase.from("equipment_pages").delete().eq("asset_id", a.target_id).eq("organization_id", org), "removing the page");
    await must(supabase.from("assets").delete().eq("id", a.target_id).eq("organization_id", org), "removing the machine");
    await must(
      supabase.from("onboarding_batch_items").update({ status: "skipped", result: { ...item.result, rolled_back: true }, updated_at: new Date().toISOString() }).eq("id", item.id).eq("organization_id", org),
      "journaling the rollback"
    );
    // The machine's page, photo and manual-link items went with it: journal them too, so checks and a later apply
    // never look for rows the rollback removed.
    const companions = [a.page?.item_key, a.cover?.item_key, ...plan.documents.filter((d) => d.asset_id === a.target_id).map((d) => d.item_key)].filter(
      (k): k is string => typeof k === "string"
    );
    for (const key of companions) {
      const companion = byKey.get(key);
      if (!companion) continue;
      await must(
        supabase
          .from("onboarding_batch_items")
          .update({ status: "skipped", result: { ...(companion.result ?? {}), rolled_back: true }, updated_at: new Date().toISOString() })
          .eq("id", companion.id)
          .eq("organization_id", org),
        "journaling the rollback"
      );
    }
  }
  if (dryRun) return { remove, kept };
  await must(supabase.from("onboarding_batches").update({ status: "rolled_back", updated_at: new Date().toISOString() }).eq("id", batch.id).eq("organization_id", org), "closing the batch");
  await supabase.from("activity_log").insert({
    organization_id: org,
    actor_user_id: null,
    action: "onboarding.batch_rolled_back",
    entity_type: "onboarding_batch",
    entity_id: batch.id,
    metadata_json: { version: batch.version, removed: remove.length, kept: kept.length },
  });
  return { remove, kept };
}

export type LedgerSummary = { id: string; version: number; status: string; counts: Record<string, number> };
