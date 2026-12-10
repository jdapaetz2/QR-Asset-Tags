import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadOrgSnapshot } from "@/lib/onboarding/batch/snapshot";
import { resolvePublicEquipment } from "@/lib/public/resolve";

import { decodeRaster } from "../../scripts/lib/qr-raster-decode.mjs";
import { generateBatch } from "../../scripts/onboarding/synthetic.mjs";
import { anonClient, count, db, runToolAsync, serviceClient, signIn, tempRoot } from "./support";

// Engineering Phase E5A — the launch, end to end on the LOCAL stack with a SYNTHETIC batch, through the real CLI and
// real signed-in identities: holds placed by the database; version 1 → ask for changes → correction → version 2 with
// its diff; a stale approval; mismatch, replay and role refusals; a withdrawn approval; the owner approving on the
// customer's instruction while a machine is edited; a capacity refusal; an interrupted release and its resume while
// another machine is being edited; guide, manual and photo changes after approval (those machines are skipped and stay
// held); a left-out machine; a "No tag for now" machine; replays that never make a second code; the tag files decoded
// and identical on a re-run; and the normal rules once a machine is live.

type Run = { status: number | null; out: string };
const onboard = (args: string[]): Promise<Run> => runToolAsync("scripts/onboarding/batch.mjs", ["--target=local", ...args]);

const ROOT = tempRoot("launch");
const RUN = randomUUID().slice(0, 6);
const PASSWORD = `${randomUUID()}Aa1!`;
const OPERATOR = "Synthetic Operator";
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

let client: pg.Client;
let service: SupabaseClient;
const createdOrgs: string[] = [];
const createdUsers: string[] = [];

type Person = { client: SupabaseClient; profileId: string; authId: string; email: string };

async function person(orgId: string | null, role: "customer_admin" | "customer_staff" | "platform_owner", status: "active" | "invited" | "disabled", name: string): Promise<Person> {
  const email = `${role.replace("_", "-")}-${status}-${RUN}-${randomUUID().slice(0, 4)}@launch.synthetic.test`;
  const { data, error } = await service.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !data.user) throw new Error(`creating a synthetic user failed: ${error?.message}`);
  createdUsers.push(data.user.id);
  const profileId = randomUUID();
  await client.query(
    "insert into public.profiles (id, auth_user_id, organization_id, name, email, role, status) values ($1, $2, $3, $4, $5, $6, $7)",
    [profileId, data.user.id, orgId, name, email, role, status]
  );
  return { client: await signIn(email, PASSWORD), profileId, authId: data.user.id, email };
}

async function createOrg(company: string, assetLimit: number): Promise<string> {
  const id = randomUUID();
  const slug = `${company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${RUN}`;
  const { error } = await service.from("organizations").insert({
    id,
    name: company,
    slug,
    status: "active",
    plan_key: "standard",
    asset_limit: assetLimit,
    support_phone: "604-555-0100",
    support_email: "rentals@example.com",
  });
  if (error) throw new Error(`creating ${company} failed: ${error.message}`);
  createdOrgs.push(id);
  return id;
}

function planFile(batchDir: string): string {
  const dir = path.join(batchDir, "check");
  const plans = readdirSync(dir).filter((f) => /^plan-v\d+\.json$/.test(f)).sort((a, b) => Number(a.slice(6, -5)) - Number(b.slice(6, -5)));
  return path.join(dir, plans.at(-1)!);
}

type Review = { id: string; version: number; label: string; status: string; content_sha256: string };
async function latest(orgId: string): Promise<Review> {
  const { rows } = await client.query<Review>(
    "select id, version, label, status, content_sha256 from public.launch_reviews where organization_id = $1 order by version desc limit 1",
    [orgId]
  );
  return rows[0];
}

type Item = { asset_id: string; asset_code: string; ordinal: number; tag_kind: string; release_status: string | null; short_code: string | null; snapshot: { cover: { kind: string; object?: { name: string } } } };
async function items(reviewId: string): Promise<Item[]> {
  return (
    await client.query<Item>(
      "select asset_id, asset_code, ordinal, tag_kind, release_status, short_code, snapshot from public.launch_review_items where review_id = $1 order by ordinal",
      [reviewId]
    )
  ).rows;
}

const held = (assetId: string) => count(client, "select count(*)::int as n from public.launch_holds where asset_id = $1 and released_at is null", [assetId]);

/** The database error a refused call carries (code and message), or null. */
const refusal = (r: { error: { code?: string; message: string } | null }) => (r.error ? { code: r.error.code, message: r.error.message } : null);

beforeAll(async () => {
  client = await db();
  service = serviceClient();
});

afterAll(async () => {
  try {
    await client.query("delete from public.profiles where auth_user_id = any($1::uuid[])", [createdUsers]);
    for (const id of createdUsers) await service.auth.admin.deleteUser(id);
    await client.query("delete from public.organizations where id = any($1::uuid[])", [createdOrgs]);
  } catch (error) {
    console.warn(`synthetic launch rows were left in the local database: ${(error as Error).message}`);
  }
  await client.end();
});

describe("a synthetic launch, from held drafts to tag files", () => {
  const company = "Synthetic Launch Rentals";
  let org: string;
  let batchDir: string;
  let plan: { counts: { create: number }; assets: { code: string; action: string; target_id: string; tag: { kind: string } }[]; models: { model_key: string }[] };
  let admin: Person;
  let staff: Person;
  let invited: Person;
  let owner: Person;
  let leftOut: { code: string; id: string };

  beforeAll(async () => {
    org = await createOrg(company, 100);
    ({ batchDir } = await generateBatch({ out: ROOT, company, assets: 25, shape: "reuse", dirty: false, seed: 51, list: "csv" }));
    admin = await person(org, "customer_admin", "active", "Synthetic Approver");
    staff = await person(org, "customer_staff", "active", "Synthetic Staff");
    invited = await person(org, "customer_admin", "invited", "Synthetic Invitee");
    owner = await person(null, "platform_owner", "active", "Synthetic Owner");
  });

  it("the database holds every draft the batch creates, and a rolled-back draft re-created by the batch is held again", async () => {
    expect((await onboard(["plan", company, `--root=${ROOT}`, `--org=${org}`])).status).toBe(0);
    const file = planFile(batchDir);
    plan = JSON.parse(readFileSync(file, "utf8"));
    const applied = await onboard(["apply", company, `--root=${ROOT}`, `--approved-plan=${file}`]);
    expect([0, 3], applied.out).toContain(applied.status);
    const creates = plan.assets.filter((a) => a.action === "create");
    expect(await count(client, "select count(*)::int as n from public.launch_holds where organization_id = $1 and released_at is null", [org])).toBe(creates.length);

    // Roll every draft back (the operator, through the batch), then apply the same plan again as a new version.
    expect((await onboard(["rollback", company, `--root=${ROOT}`])).status).toBe(0);
    const undo = await onboard(["rollback", company, `--root=${ROOT}`, "--apply", `--approved-plan=${path.join(batchDir, "check", "rollback-plan.json")}`]);
    expect(undo.status, undo.out).toBe(0);
    expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1", [org])).toBe(0);
    const again = await onboard(["apply", company, `--root=${ROOT}`, `--approved-plan=${file}`]);
    // Partial (3) until the model groups are reviewed: their manuals' document links wait for that review.
    expect([0, 3], again.out).toContain(again.status);
    expect(again.out).toMatch(/batch v2: (applied|partial)/);
    for (const a of creates) expect(await held(a.target_id), a.code).toBe(1);
    expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1 and public_status = 'public'", [org])).toBe(0);
  });

  it("every model group is reviewed (with or without a manual); the review is recorded in the ledger", async () => {
    for (const m of plan.models) {
      const r = await onboard(["review", company, `--root=${ROOT}`, `--model=${m.model_key}`, "--approve", "--reviewer=Synthetic Reviewer"]);
      expect(r.status, r.out).toBe(0);
    }
    expect((await onboard(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`])).status).toBe(0);
    const reviewed = await count(
      client,
      `select count(*)::int as n from public.onboarding_batch_items i join public.onboarding_batches b on b.id = i.batch_id
        where b.organization_id = $1 and b.status = 'applied' and i.kind = 'model' and i.result ? 'review'`,
      [org]
    );
    expect(reviewed).toBe(plan.models.length);
  });

  it("nobody can publish a held machine or make its code: not the Administrator, not the owner, not the service role", async () => {
    const target = plan.assets.find((a) => a.action === "create")!.target_id;
    for (const who of [admin.client, owner.client, service]) {
      expect(refusal(await who.from("assets").update({ public_status: "public" }).eq("id", target))?.code).toBe("MH001");
      expect(refusal(await who.from("equipment_pages").update({ is_published: true }).eq("asset_id", target))?.code).toBe("MH001");
      const qr = await who.from("qr_links").insert({ organization_id: org, asset_id: target, short_code: `hold${RUN.replace(/[^a-z2-9]/g, "x")}`.slice(0, 8), public_url: "http://localhost:3000/t/x", status: "active" });
      expect(refusal(qr)?.code).toBe("MH001");
    }
    expect(refusal(await admin.client.from("assets").delete().eq("id", target))?.code).toBe("MH001");
    expect((await anonClient().from("assets").select("id").eq("id", target)).data).toEqual([]);
  });

  it("version 1: prepared for review; the Administrator sees it, asks for changes; staff and an invited admin are refused", async () => {
    leftOut = { code: plan.assets.filter((a) => a.action === "create")[1].code, id: plan.assets.filter((a) => a.action === "create")[1].target_id };
    const run = await onboard(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, `--exclude=${leftOut.code}`]);
    expect(run.status, run.out).toBe(0);
    const v1 = await latest(org);
    expect(v1).toMatchObject({ version: 1, status: "open" });
    expect(v1.label).toMatch(/^v1-[0-9a-f]{8}$/);
    expect(existsSync(path.join(batchDir, "check", "launch-v1.html"))).toBe(true);
    const email = readFileSync(path.join(batchDir, "check", "email-03-v1.txt"), "utf8");
    expect(email).toContain(`content version ${v1.label}`);
    expect(email).toContain("/dashboard/launch");
    expect(email).toContain(`${leftOut.code} (left out at your request)`);
    expect(email).not.toMatch(/DRAFT/);

    expect((await admin.client.from("launch_reviews").select("id").eq("organization_id", org)).data).toHaveLength(1);
    expect((await staff.client.from("launch_reviews").select("id").eq("organization_id", org)).data).toEqual([]);
    expect((await invited.client.from("launch_reviews").select("id").eq("organization_id", org)).data).toEqual([]);
    const ack = await admin.client.rpc("launch_render_ack", { p_review_id: v1.id, p_title: null });
    expect(ack.error).toBeNull();
    expect(ack.data[0]).toMatchObject({ ack_version: "pilot-1" });
    expect(ack.data[0].ack_text).toContain(`content version ${v1.label}`);
    expect(ack.data[0].ack_text).toContain("as [your title],");
    expect(refusal(await staff.client.rpc("launch_render_ack", { p_review_id: v1.id, p_title: null }))?.code).toBe("42501");

    for (const who of [staff, invited]) {
      const r = await who.client.rpc("launch_approve", { p_review_id: v1.id, p_content_sha256: v1.content_sha256, p_typed_name: "X", p_typed_title: "Y", p_checked: true });
      expect(refusal(r)?.code, who.email).toBe("42501");
    }
    const asked = await admin.client.rpc("launch_request_changes", { p_review_id: v1.id, p_text: "Please fix the quick start on the first machine.", p_groups: [] });
    expect(asked.error).toBeNull();
    expect((await latest(org)).status).toBe("changes_requested");
    const late = await admin.client.rpc("launch_approve", { p_review_id: v1.id, p_content_sha256: v1.content_sha256, p_typed_name: "Synthetic Approver", p_typed_title: "Operations Manager", p_checked: true });
    expect(refusal(late)?.code).toBe("ML002");
  });

  it("version 2 carries the correction and its diff; an edit after it was prepared makes its approval stale", async () => {
    const v1 = await latest(org);
    const first = (await items(v1.id))[0];
    await client.query("update public.equipment_pages set quick_start_text = coalesce(quick_start_text, '') || ' Check the hitch pin.' where asset_id = $1", [first.asset_id]);
    const run = await onboard(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, `--exclude=${leftOut.code}`]);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toMatch(/replaces v1-[0-9a-f]{8} \(changes requested\) · 1 machines changed/);
    const v2 = await latest(org);
    expect(v2.version).toBe(2);
    expect((await client.query("select status from public.launch_reviews where id = $1", [v1.id])).rows[0].status).toBe("superseded");
    expect(readFileSync(path.join(batchDir, "check", "launch-v2.html"), "utf8")).toContain("Quick start");

    const second = (await items(v2.id))[1];
    await client.query("update public.assets set asset_name = asset_name || ' (renamed)' where id = $1", [second.asset_id]);
    const status = await admin.client.rpc("launch_status", { p_review_id: v2.id });
    expect(status.data).toMatchObject({ intact: true, latest: true, changed: [second.asset_id] });
    const stale = await admin.client.rpc("launch_approve", { p_review_id: v2.id, p_content_sha256: v2.content_sha256, p_typed_name: "Synthetic Approver", p_typed_title: "Operations Manager", p_checked: true });
    expect(refusal(stale)?.code).toBe("ML001");
    expect(await count(client, "select count(*)::int as n from public.launch_approvals where review_id = $1", [v2.id])).toBe(0);
  });

  it("version 3: a wrong hash, an unticked box and a replay are refused; the approval records the wording; then it is withdrawn", async () => {
    expect((await onboard(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, `--exclude=${leftOut.code}`])).status).toBe(0);
    const v3 = await latest(org);
    // The operator's report names each machine as the version stores it: the machine renamed after version 2 shows its new name.
    expect(readFileSync(path.join(batchDir, "check", "launch-v3.html"), "utf8")).toContain(" (renamed)");
    const approve = (over: Record<string, unknown> = {}) =>
      admin.client.rpc("launch_approve", { p_review_id: v3.id, p_content_sha256: v3.content_sha256, p_typed_name: "Synthetic Approver", p_typed_title: "Operations Manager", p_checked: true, ...over });
    expect(refusal(await approve({ p_content_sha256: "0".repeat(64) }))?.code).toBe("ML004");
    expect(refusal(await approve({ p_checked: false }))?.code).toBe("22023");
    expect(refusal(await approve({ p_instructed: { channel: "email", at: new Date().toISOString() } }))?.code).toBe("22023");
    expect((await approve()).error).toBeNull();
    expect(refusal(await approve())?.code).toBe("ML003");
    const { rows } = await client.query("select approver_kind, typed_title, ack_version, ack_text, ack_sha256, content_sha256 from public.launch_approvals where review_id = $1", [v3.id]);
    expect(rows[0]).toMatchObject({ approver_kind: "customer", typed_title: "Operations Manager", ack_version: "pilot-1", content_sha256: v3.content_sha256 });
    expect(rows[0].ack_text).toContain("I confirm, as Operations Manager,");
    expect(rows[0].ack_sha256).toBe(sha256(rows[0].ack_text));
    // Approvals and the event log are append-only, for everyone.
    for (const who of [admin.client, owner.client, service]) {
      expect(refusal(await who.from("launch_approvals").update({ typed_title: "CEO" }).eq("review_id", v3.id))).not.toBeNull();
      expect(refusal(await who.from("launch_review_events").delete().eq("review_id", v3.id))).not.toBeNull();
    }

    const withdrawn = await admin.client.rpc("launch_withdraw", { p_review_id: v3.id, p_reason: "We want to add two more machines first." });
    expect(withdrawn.error).toBeNull();
    const release = await onboard(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]);
    expect(release.status).toBe(1);
    expect(release.out).toMatch(/nothing to release: the newest version \(v3-[0-9a-f]{8}\) is withdrawn/);
  });

  it("version 4: the owner records the customer's approval on their instruction while a machine is being edited", async () => {
    expect((await onboard(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, `--exclude=${leftOut.code}`])).status).toBe(0);
    const v4 = await latest(org);
    const list = await items(v4.id);
    const editedDuringApproval = list.filter((i) => i.tag_kind === "new").slice(5)[2];
    const other = await db();
    try {
      await other.query("begin");
      await other.query("update public.equipment_pages set safety_notes = coalesce(safety_notes, '') || ' Wear gloves.' where asset_id = $1", [editedDuringApproval.asset_id]);
      const missing = await owner.client.rpc("launch_approve", { p_review_id: v4.id, p_content_sha256: v4.content_sha256, p_typed_name: "Synthetic Approver", p_typed_title: "Operations Manager", p_checked: true });
      expect(refusal(missing)?.code).toBe("22023");
      const ok = await owner.client.rpc("launch_approve", {
        p_review_id: v4.id,
        p_content_sha256: v4.content_sha256,
        p_typed_name: "Synthetic Approver",
        p_typed_title: "Operations Manager",
        p_checked: true,
        p_instructed: { channel: "email", at: new Date().toISOString(), reference: "Reply \"Approved\", 2026-12-04" },
      });
      expect(ok.error).toBeNull();
      await other.query("commit");
    } finally {
      await other.end();
    }
    const { rows } = await client.query("select approver_kind, typed_name, recorded_by_name, instructed_channel from public.launch_approvals where review_id = $1", [v4.id]);
    expect(rows[0]).toMatchObject({ approver_kind: "owner_on_instruction", typed_name: "Synthetic Approver", recorded_by_name: "Synthetic Owner", instructed_channel: "email" });
  });

  it("the release stops at the plan's limit with the numbers, before anything changes", async () => {
    const covered = await count(client, "select count(distinct asset_id)::int as n from public.qr_links where organization_id = $1", [org]);
    // The plan's limit is the owner's to change (protect_commercial_fields): the owner lowers it, then restores it.
    expect((await owner.client.from("organizations").update({ asset_limit: covered + 3 }).eq("id", org)).error).toBeNull();
    expect(await count(client, "select asset_limit as n from public.organizations where id = $1", [org])).toBe(covered + 3);
    try {
      const run = await onboard(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]);
      expect(run.status).toBe(1);
      expect(run.out).toMatch(/the plan covers \d+ machines; \d+ are covered and this release adds \d+/);
      expect(await count(client, "select count(*)::int as n from public.qr_links where organization_id = $1", [org])).toBe(covered);
    } finally {
      expect((await owner.client.from("organizations").update({ asset_limit: 100 }).eq("id", org)).error).toBeNull();
    }
  });

  it("an interrupted release resumes; changes after approval (guide, manual, photo, an edit mid-release) are skipped and stay held", async () => {
    const v4 = await latest(org);
    const list = await items(v4.id);
    const pool = list.filter((i) => i.tag_kind === "new").slice(5);
    const [lockedDuringRelease, manualChanged, editedDuringApproval] = pool;
    const photoChanged = pool.slice(3).find((i) => i.snapshot.cover.kind === "stored")!;
    expect(photoChanged, "a machine with a stored photo").toBeTruthy();

    // A manual (its document row) and a photo (the stored object's bytes) change after the approval.
    await client.query("update public.documents set title = title || ' (rev B)' where asset_id = $1", [manualChanged.asset_id]);
    const objectName = photoChanged.snapshot.cover.object!.name;
    const current = await service.storage.from("public-assets").download(objectName);
    expect(current.error).toBeNull();
    const reupload = await service.storage.from("public-assets").upload(objectName, Buffer.from(await current.data!.arrayBuffer()), { upsert: true, contentType: current.data!.type });
    expect(reupload.error).toBeNull();

    const stopped = await onboard(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, "--fail-after=5"]);
    expect(stopped.status, stopped.out).toBe(3);
    expect((await latest(org)).status).toBe("releasing");
    expect(await count(client, "select count(*)::int as n from public.launch_review_items where review_id = $1 and release_status = 'released'", [v4.id])).toBe(5);
    expect(await count(client, "select count(*)::int as n from public.launch_reviews where id = $1 and lease_holder is null", [v4.id])).toBe(1);

    // Resume while another connection holds an uncommitted edit of a machine still to release: the release waits for
    // it under its locks, then sees the edit and skips that machine.
    const other = await db();
    let sawWait = false;
    try {
      await other.query("begin");
      await other.query("update public.equipment_pages set return_notes = coalesce(return_notes, '') || ' Sweep it out.' where asset_id = $1", [lockedDuringRelease.asset_id]);
      const resumed = onboard(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]);
      for (let i = 0; i < 100 && !sawWait; i++) {
        await new Promise((r) => setTimeout(r, 200));
        sawWait = (await count(client, "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()")) > 0;
      }
      await other.query("commit");
      const done = await resumed;
      expect(done.status, done.out).toBe(1);
      expect(done.out).toMatch(/partly released/);
    } finally {
      await other.end();
    }
    expect(sawWait, "the release waited for the other connection's lock").toBe(true);

    const after = await items(v4.id);
    const statusOf = (id: string) => after.find((i) => i.asset_id === id)!.release_status;
    for (const changed of [lockedDuringRelease, manualChanged, editedDuringApproval, photoChanged]) {
      expect(statusOf(changed.asset_id), changed.asset_code).toBe("skipped_changed");
      expect(await held(changed.asset_id)).toBe(1);
      expect(await count(client, "select count(*)::int as n from public.qr_links where asset_id = $1", [changed.asset_id])).toBe(0);
      expect(await count(client, "select count(*)::int as n from public.assets where id = $1 and public_status = 'private'", [changed.asset_id])).toBe(1);
    }
    // Every released machine that wanted a tag has exactly one code; the "No tag for now" machine has none.
    for (const i of after.filter((x) => x.release_status === "released")) {
      const codes = await client.query<{ short_code: string }>("select short_code from public.qr_links where asset_id = $1", [i.asset_id]);
      if (i.tag_kind === "new") expect(codes.rows.map((r) => r.short_code), i.asset_code).toEqual([i.short_code]);
      else expect(codes.rows, i.asset_code).toEqual([]);
      expect(await held(i.asset_id)).toBe(0);
    }
    expect(after.some((i) => i.tag_kind === "none" && i.release_status === "released")).toBe(true);
    // The machine left out of every version stays held, private and without a code.
    expect(after.some((i) => i.asset_id === leftOut.id)).toBe(false);
    expect(await held(leftOut.id)).toBe(1);
    expect(await count(client, "select count(*)::int as n from public.assets where id = $1 and public_status = 'private'", [leftOut.id])).toBe(1);
    const kinds = (await client.query<{ kind: string }>("select distinct kind from public.launch_review_events where review_id = $1", [v4.id])).rows.map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(["prepared", "approved", "release_started", "asset_released", "asset_skipped_changed", "release_finished"]));
  });

  it("a replayed release makes no second code", async () => {
    const v4 = await latest(org);
    const codes = await count(client, "select count(*)::int as n from public.qr_links where organization_id = $1", [org]);
    const again = await onboard(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]);
    expect(again.status).toBe(1);
    expect(again.out).toMatch(/is partly released/);
    const released = (await items(v4.id)).find((i) => i.release_status === "released" && i.tag_kind === "new")!;
    const replay = await service.rpc("launch_release_asset", { p_review_id: v4.id, p_asset_id: released.asset_id, p_holder: "replay", p_short_code: "zzzzzzzz", p_public_url: "http://localhost:3000/t/zzzzzzzz" });
    expect(refusal(replay)?.code).toBe("ML002");
    for (const who of [admin.client, owner.client]) {
      expect(refusal(await who.rpc("launch_start_release", { p_review_id: v4.id, p_holder: "x" }))).not.toBeNull();
    }
    expect(await count(client, "select count(*)::int as n from public.qr_links where organization_id = $1", [org])).toBe(codes);
  });

  it("renters reach a released machine by its code and never a held one", async () => {
    const v4 = await latest(org);
    const list = await items(v4.id);
    const live = list.find((i) => i.release_status === "released" && i.short_code)!;
    expect((await resolvePublicEquipment(anonClient(), live.short_code!))?.assetId).toBe(live.asset_id);
    const skipped = list.find((i) => i.release_status === "skipped_changed")!;
    expect((await anonClient().from("assets").select("id").eq("id", skipped.asset_id)).data).toEqual([]);
    const snapshot = await loadOrgSnapshot(service, org);
    expect(snapshot.heldAssetIds).toEqual(expect.arrayContaining([leftOut.id, skipped.asset_id]));
    expect(snapshot.heldAssetIds).not.toContain(live.asset_id);
  });

  it("tags: SVG and PNG per released code, each decoded to the exact URL; TEST files; identical on a re-run", async () => {
    const v4 = await latest(org);
    const run = await onboard(["tags", company, `--root=${ROOT}`]);
    expect(run.status, run.out).toBe(0);
    const dir = path.join(batchDir, "tags", `TEST-${v4.label}`);
    const manifest = JSON.parse(readFileSync(path.join(dir, "TEST-manifest.json"), "utf8"));
    const released = (await items(v4.id)).filter((i) => i.release_status === "released" && i.tag_kind === "new");
    expect(manifest.rows).toHaveLength(released.length);
    expect(manifest.test).toBe(true);
    for (const row of manifest.rows) {
      expect(row).toMatchObject({ artwork_ready: true, manufacture_authorized: false, quantity: 1, replacement: "no", test: true });
      expect(row.url).toBe(`http://localhost:3000/t/${row.short_code}`);
      expect(sha256(readFileSync(path.join(dir, row.svg_file)))).toBe(row.svg_sha256);
      expect(sha256(readFileSync(path.join(dir, row.png_file)))).toBe(row.png_sha256);
    }
    // An independent read of one PNG's pixels.
    const one = manifest.rows[0];
    const raw = await sharp(readFileSync(path.join(dir, one.png_file))).raw().toBuffer({ resolveWithObject: true });
    const decoded = decodeRaster({ width: raw.info.width, height: raw.info.height, channels: raw.info.channels, data: raw.data });
    expect(decoded.result).toMatchObject({ ok: true, text: one.url });
    expect(decoded.matrixSha256).toBe(one.matrix_sha256);
    // Files only for the released codes: one SVG and one PNG each.
    const files = readdirSync(dir);
    expect(new Set(manifest.rows.map((r: { asset_code: string }) => r.asset_code))).toEqual(new Set(released.map((i) => i.asset_code)));
    expect(files.filter((f) => f.endsWith(".svg"))).toHaveLength(released.length);
    expect(files.filter((f) => f.endsWith(".png"))).toHaveLength(released.length);

    const before = Object.fromEntries(files.map((f) => [f, sha256(readFileSync(path.join(dir, f)))]));
    expect((await onboard(["tags", company, `--root=${ROOT}`])).status).toBe(0);
    const after = Object.fromEntries(readdirSync(dir).map((f) => [f, sha256(readFileSync(path.join(dir, f)))]));
    expect(after).toEqual(before);
  });

  it("E5B: the same plan applies again once its launch is live, and adds nothing renters see to a released machine", async () => {
    const v4 = await latest(org);
    const target = (await items(v4.id)).find((i) => i.release_status === "released" && i.snapshot.cover.kind === "stored")!;
    expect(target, "a released machine with a stored photo").toBeTruthy();
    // As if an earlier apply had failed on them: its photo and a public manual link are still owed in the ledger.
    const batch = (await client.query<{ id: string }>("select id from public.onboarding_batches where organization_id = $1 and status = 'applied' order by version desc limit 1", [org])).rows[0];
    const doc = (
      await client.query<{ item_key: string; target_id: string }>(
        "select item_key, target_id from public.onboarding_batch_items where batch_id = $1 and kind = 'document' and desired->>'asset_id' = $2 and desired->>'visibility' = 'public' limit 1",
        [batch.id, target.asset_id]
      )
    ).rows[0];
    await client.query("update public.assets set cover_image_url = null where id = $1", [target.asset_id]);
    await client.query("update public.onboarding_batch_items set status = 'pending' where batch_id = $1 and kind = 'cover' and target_id = $2", [batch.id, target.asset_id]);
    if (doc) {
      await client.query("delete from public.documents where id = $1", [doc.target_id]);
      await client.query("update public.onboarding_batch_items set status = 'pending' where batch_id = $1 and item_key = $2", [batch.id, doc.item_key]);
    }

    const again = await onboard(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]);
    expect(again.status, again.out).toBe(0);
    expect(again.out).toMatch(/\d+ machines are live since this plan's launch/);
    expect(await count(client, "select count(*)::int as n from public.assets where id = $1 and cover_image_url is null", [target.asset_id])).toBe(1);
    const skipped = await client.query<{ kind: string; last_error: string }>(
      "select kind, last_error from public.onboarding_batch_items where batch_id = $1 and status = 'skipped' and (target_id = $2 or desired->>'asset_id' = $2::text)",
      [batch.id, target.asset_id]
    );
    expect(skipped.rows.map((r) => r.kind).sort()).toEqual(doc ? ["cover", "document"] : ["cover"]);
    for (const r of skipped.rows) expect(r.last_error).toMatch(/is live since its launch/);
    if (doc) expect(await count(client, "select count(*)::int as n from public.documents where id = $1", [doc.target_id])).toBe(0);
    // The report's machine checks pass the released machines as live (public, with their codes).
    const report = await onboard(["report", company, `--root=${ROOT}`]);
    expect(report.status, report.out).toBe(0);
  });

  it("once live, a machine follows the normal rules; a machine made in the dashboard was never held", async () => {
    const v4 = await latest(org);
    const live = (await items(v4.id)).find((i) => i.release_status === "released")!;
    expect((await admin.client.from("assets").update({ public_status: "private" }).eq("id", live.asset_id)).error).toBeNull();
    expect((await admin.client.from("assets").update({ public_status: "public" }).eq("id", live.asset_id)).error).toBeNull();

    const legacy = randomUUID();
    const made = await admin.client.from("assets").insert({ id: legacy, organization_id: org, asset_code: `DASH-${RUN}`, asset_name: "Dashboard machine", public_status: "private" });
    expect(made.error).toBeNull();
    expect(await held(legacy)).toBe(0);
    expect((await admin.client.from("assets").update({ public_status: "public" }).eq("id", legacy)).error).toBeNull();
  });
});
