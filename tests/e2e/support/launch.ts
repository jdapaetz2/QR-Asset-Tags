import { randomBytes, randomUUID } from "node:crypto";

import type { Browser, BrowserContext, Page } from "@playwright/test";
import { Client } from "pg";

import { getStackConfig } from "../../security/setup/stack";
import { serviceClient } from "../../security/setup/fixtures";
import { SHORT_CODE_LENGTH, shortCodeFromBytes } from "../../../lib/qr/short-code";
import { E2E_BASE_URL } from "./roles";

/**
 * Engineering Phase E5A — launch review data for the browser tests.
 *
 * Each spec makes its OWN disposable organization (never the shared A/B/C fixtures, whose dashboards other specs read),
 * its own users, and an applied onboarding batch whose drafts the database holds from their first row. The operator's
 * `launch_prepare` (the service role is the operator) then opens a version, exactly as the batch's launch command does.
 * Cleanup goes through a postgres connection: nobody, the service role included, may write the launch tables directly.
 */

const service = () => serviceClient();
const hex = () => randomBytes(32).toString("hex");

export type LaunchOrg = { id: string; name: string; run: string };
export type LaunchUser = { email: string; password: string; name: string };
export type LaunchGroupSpec = { key: string; label: string; count: number };
export type LaunchMachine = { assetId: string; code: string; name: string; group: string };
export type PreparedVersion = { reviewId: string; version: number; label: string; contentSha: string };

/** A disposable active organization of its own. */
export async function createLaunchOrg(prefix: string): Promise<LaunchOrg> {
  const run = randomUUID().slice(0, 8);
  const org: LaunchOrg = { id: randomUUID(), name: `${prefix} ${run}`, run };
  const { error } = await service()
    .from("organizations")
    .insert({ id: org.id, name: org.name, slug: `launch-e2e-${run}`, status: "active", asset_limit: null });
  if (error) throw new Error(`createLaunchOrg: ${error.message}`);
  return org;
}

/** A signed-up, active member of the organization (an Administrator or staff), with a password of its own. */
export async function createOrgUser(org: LaunchOrg, role: "customer_admin" | "customer_staff", name: string): Promise<LaunchUser> {
  const s = service();
  const email = `${role === "customer_admin" ? "admin" : "staff"}-${org.run}@launch.e2e.a3test`;
  const password = `Lx-${randomUUID()}`;
  const { data, error } = await s.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`createOrgUser: ${error?.message}`);
  const profile = await s
    .from("profiles")
    .insert({ auth_user_id: data.user.id, organization_id: org.id, name, email, role, status: "active" });
  if (profile.error) throw new Error(`createOrgUser profile: ${profile.error.message}`);
  return { email, password, name };
}

/**
 * An applied batch that planned these machines, and the drafts as the batch apply writes them: private machines with
 * unpublished pages. The database holds each one as its row is inserted.
 */
export async function createHeldDrafts(org: LaunchOrg, groups: LaunchGroupSpec[]): Promise<LaunchMachine[]> {
  const s = service();
  const machines: LaunchMachine[] = [];
  for (const g of groups) {
    for (let i = 0; i < g.count; i++) {
      const n = machines.length + 1;
      machines.push({ assetId: randomUUID(), code: `LE-${org.run.slice(0, 4).toUpperCase()}-${n}`, name: `${g.label} unit ${n}`, group: g.key });
    }
  }
  const batch = await s
    .from("onboarding_batches")
    .insert({
      organization_id: org.id,
      intake_ref: `launch-e2e-${org.run}/batch-1`,
      version: 1,
      package_sha256: hex(),
      plan_sha256: hex(),
      status: "applied",
    })
    .select("id")
    .single();
  if (batch.error) throw new Error(`createHeldDrafts batch: ${batch.error.message}`);
  const items = await s.from("onboarding_batch_items").insert(
    machines.map((m, i) => ({
      batch_id: batch.data.id,
      organization_id: org.id,
      item_key: `asset:launch-e2e-${org.run}-${i}`,
      kind: "asset",
      target_id: m.assetId,
      desired: { action: "create", tag: { kind: "new" } },
      status: "done",
    }))
  );
  if (items.error) throw new Error(`createHeldDrafts items: ${items.error.message}`);
  const assets = await s.from("assets").insert(
    machines.map((m) => ({
      id: m.assetId,
      organization_id: org.id,
      asset_code: m.code,
      asset_name: m.name,
      category: "Excavator",
      public_status: "private",
    }))
  );
  if (assets.error) throw new Error(`createHeldDrafts assets: ${assets.error.message}`);
  const pages = await s.from("equipment_pages").insert(
    machines.map((m) => ({
      asset_id: m.assetId,
      organization_id: org.id,
      headline: `${m.name}: read this first`,
      quick_start_text: "Check the fluids, then start the engine and let it warm up.",
      is_published: false,
    }))
  );
  if (pages.error) throw new Error(`createHeldDrafts pages: ${pages.error.message}`);
  return machines;
}

/** The operator prepares the next version of these machines (a newer one supersedes an open one). */
export async function prepareVersion(org: LaunchOrg, machines: LaunchMachine[], groups: LaunchGroupSpec[]): Promise<PreparedVersion> {
  const s = service();
  const { data, error } = await s.rpc("launch_prepare", {
    p_org: org.id,
    p_payload: {
      items: machines.map((m) => ({ asset_id: m.assetId, group_key: m.group, state: "READY", warnings: [] })),
      excluded: [],
      warnings: [],
      groups: groups.map((g) => {
        const mine = machines.filter((m) => m.group === g.key);
        return {
          key: g.key,
          label: g.label,
          make: null,
          model: g.label,
          count: mine.length,
          codes_summary: mine.map((m) => m.code).join(", "),
          preview_asset_id: mine[0].assetId,
          manual: "none",
          reviewed_by: "Launch E2E",
          reviewed_at: new Date().toISOString(),
        };
      }),
      tag_order: { size: null, material: null, mounting: null, ship_to: "Main yard, 12 Yard Rd", contact: null },
      included_codes_summary: machines.map((m) => m.code).join(", "),
      excluded_note: "",
      prepared_by: "Launch E2E",
      storage_origin: new URL(getStackConfig().apiUrl).origin,
      batch_ref: { intake_ref: `launch-e2e-${org.run}/batch-1` },
    },
  });
  if (error) throw new Error(`launch_prepare: ${error.message}`);
  const result = data as { review_id: string; version: number; label: string; content_sha256: string };
  return { reviewId: result.review_id, version: result.version, label: result.label, contentSha: result.content_sha256 };
}

/**
 * The operator's release of an approved version: the same database calls, in the same order, as the batch's `release`
 * (lib/onboarding/batch/launch.ts releaseLaunch). A machine changed since the approval is held back ("skipped_changed").
 */
export async function releaseVersion(reviewId: string): Promise<{ status: string }> {
  const s = service();
  const holder = "Launch E2E";
  const start = await s.rpc("launch_start_release", { p_review_id: reviewId, p_holder: holder, p_seconds: 600 });
  if (start.error) throw new Error(`launch_start_release: ${start.error.message}`);
  const items = (start.data as { items: { asset_id: string; tag_kind: string; release_status: string | null }[] }).items;
  for (const item of items) {
    if (item.release_status) continue;
    const code = item.tag_kind === "new" ? shortCodeFromBytes(randomBytes(SHORT_CODE_LENGTH)) : null;
    const released = await s.rpc("launch_release_asset", {
      p_review_id: reviewId,
      p_asset_id: item.asset_id,
      p_holder: holder,
      p_short_code: code,
      p_public_url: code ? `${E2E_BASE_URL.replace(/\/+$/, "")}/t/${code}` : null,
    });
    if (released.error) throw new Error(`launch_release_asset: ${released.error.message}`);
  }
  const finish = await s.rpc("launch_finish_release", { p_review_id: reviewId, p_holder: holder });
  if (finish.error) throw new Error(`launch_finish_release: ${finish.error.message}`);
  return { status: (finish.data as { status: string }).status };
}

/** A correction the operator makes to a held draft (its page stays unpublished). */
export async function setHeadline(assetId: string, headline: string): Promise<void> {
  const { error } = await service().from("equipment_pages").update({ headline }).eq("asset_id", assetId);
  if (error) throw new Error(`setHeadline: ${error.message}`);
}

export type StoredApproval = {
  approver_kind: string;
  typed_name: string;
  typed_title: string;
  recorded_by_name: string | null;
  instructed_channel: string | null;
  ack_version: string;
  content_sha256: string;
  review_label: string;
};

/** A version's approval as the database stored it (the service role may read the launch tables). */
export async function readApproval(reviewId: string): Promise<StoredApproval | null> {
  const { data, error } = await service()
    .from("launch_approvals")
    .select("approver_kind, typed_name, typed_title, recorded_by_name, instructed_channel, ack_version, content_sha256, review_label")
    .eq("review_id", reviewId)
    .maybeSingle();
  if (error) throw new Error(`readApproval: ${error.message}`);
  return (data ?? null) as StoredApproval | null;
}

/** A version's status. */
export async function readReviewStatus(reviewId: string): Promise<string | null> {
  const { data } = await service().from("launch_reviews").select("status").eq("id", reviewId).maybeSingle();
  return (data?.status as string | undefined) ?? null;
}

/** Whether the machine is still held (no release ran in these tests). */
export async function isHeld(assetId: string): Promise<boolean> {
  const { data } = await service().from("launch_holds").select("id").eq("asset_id", assetId).is("released_at", null);
  return Boolean(data && data.length);
}

/**
 * Remove the organization and everything in it (the launch rows go with it), then its sign-ins. The postgres
 * connection runs as the table owner, which the gate lets delete a held draft (only a signed-in member is refused).
 */
export async function removeLaunchOrg(org: LaunchOrg): Promise<void> {
  const db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();
  let authUserIds: string[] = [];
  try {
    const { rows } = await db.query<{ auth_user_id: string }>("select auth_user_id from public.profiles where organization_id = $1", [org.id]);
    authUserIds = rows.map((r) => r.auth_user_id);
    await db.query("begin");
    // Holds first: a released hold names the version that released it (launch_holds_review_fkey).
    await db.query("delete from public.launch_holds where organization_id = $1", [org.id]);
    await db.query("delete from public.launch_reviews where organization_id = $1", [org.id]);
    await db.query("delete from public.organizations where id = $1", [org.id]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback").catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
  const s = service();
  for (const id of authUserIds) await s.auth.admin.deleteUser(id);
}

/** A fresh browser context signed in through the real login form. */
export async function signInAs(browser: Browser, user: LaunchUser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: E2E_BASE_URL });
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/dashboard");
  return { context, page };
}
