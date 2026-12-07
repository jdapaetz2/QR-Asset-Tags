import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { getStackConfig } from "../setup/stack";
import { ASSET, ORG_A, ORG_B, QR, anonClient, serviceClient, signInAs, type ActorKey } from "../setup/fixtures";

// Executed — Engineering Phase E5A launch approval (migration 0044) against the real local database:
//   - who can see a launch version and call its functions (an active Administrator of the organization and the
//     platform owner; nobody else, whatever the id they send);
//   - nobody writes the launch tables directly, the service role included;
//   - the gate keeps a held machine off the public site for every role, the service role included;
//   - the anonymous backstop, should a held machine's flags ever be set behind the triggers' back;
//   - the hardening E5A depends on: same-organization keys, printed codes fixed for non-owners, the coverage limit
//     under concurrency. (The bucket listing rule, G4, lives with the other bucket tests in storage.test.ts.)

const RUN = randomUUID().slice(0, 8);
const hex = () => randomBytes(32).toString("hex");
const LAUNCH_TABLES = [
  "launch_ack_texts",
  "launch_holds",
  "launch_reviews",
  "launch_review_items",
  "launch_review_events",
  "launch_approvals",
] as const;

// Held drafts of ORG_A: [0] the gate's target and [1] the second machine of the version; [2] is deleted by the owner;
// [3] is the backstop's. LATE is planned but created in a test (an insert that tries to go public at once).
const HELD = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const LATE = randomUUID();

type Who = ActorKey | "invited_admin_a" | "disabled_admin_a";
const clients = {} as Record<Who, SupabaseClient>;
const extraUsers: string[] = [];
const extraOrgs: string[] = [];
const extraQr: string[] = [];
let db: Client;
let service: SupabaseClient;
let batchId: string;
let reviewId: string;
let contentSha: string;

async function signIn(email: string, password: string): Promise<SupabaseClient> {
  const { apiUrl, anonKey } = getStackConfig();
  const client = createClient(apiUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in failed: ${error.message}`);
  return client;
}

/** An extra ORG_A Administrator whose profile is invited or disabled (the fixtures have neither). */
async function extraAdmin(status: "invited" | "disabled"): Promise<SupabaseClient> {
  const email = `admin-${status}-${RUN}@orga.launch.a3test`;
  const password = `Lx-${randomUUID()}`;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`creating the ${status} admin failed: ${error?.message}`);
  extraUsers.push(data.user.id);
  await db.query(
    "insert into public.profiles (id, auth_user_id, organization_id, name, email, role, status) values ($1, $2, $3, $4, $5, 'customer_admin', $6)",
    [randomUUID(), data.user.id, ORG_A, `Admin ${status}`, email, status]
  );
  return signIn(email, password);
}

async function heldActive(assetId: string): Promise<boolean> {
  const { rows } = await db.query("select 1 from public.launch_holds where asset_id = $1 and released_at is null", [assetId]);
  return rows.length === 1;
}

async function assetRow(assetId: string) {
  const { rows } = await db.query<{ id: string; organization_id: string; public_status: string }>(
    "select id, organization_id, public_status from public.assets where id = $1",
    [assetId]
  );
  return rows[0];
}

async function reviewStatus(): Promise<string> {
  const { rows } = await db.query<{ status: string }>("select status from public.launch_reviews where id = $1", [reviewId]);
  return rows[0]?.status;
}

beforeAll(async () => {
  service = serviceClient();
  db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();

  // A synthetic applied batch that planned five machines for ORG_A.
  const batch = await service
    .from("onboarding_batches")
    .insert({
      organization_id: ORG_A,
      intake_ref: `launch-security-${RUN}/batch-1`,
      version: 1,
      package_sha256: hex(),
      plan_sha256: hex(),
      status: "applied",
    })
    .select("id")
    .single();
  if (batch.error) throw new Error(`seed batch failed: ${batch.error.message}`);
  batchId = batch.data.id;
  const planned = [...HELD, LATE];
  const items = await service.from("onboarding_batch_items").insert(
    planned.map((id, i) => ({
      batch_id: batchId,
      organization_id: ORG_A,
      item_key: `asset:launch-${RUN}-${i}`,
      kind: "asset",
      target_id: id,
      desired: { action: "create", tag: { kind: "new" } },
      status: "done",
    }))
  );
  if (items.error) throw new Error(`seed batch items failed: ${items.error.message}`);

  // The drafts, as the batch apply writes them: private machines with unpublished pages.
  const assets = await service.from("assets").insert(
    HELD.map((id, i) => ({
      id,
      organization_id: ORG_A,
      asset_code: `L-${RUN}-${i}`,
      asset_name: `Launch draft ${i}`,
      category: "Excavator",
      public_status: "private",
    }))
  );
  if (assets.error) throw new Error(`seed held assets failed: ${assets.error.message}`);
  const pages = await service.from("equipment_pages").insert(
    HELD.map((id, i) => ({ asset_id: id, organization_id: ORG_A, headline: `Launch draft ${i}`, is_published: false }))
  );
  if (pages.error) throw new Error(`seed held pages failed: ${pages.error.message}`);

  // An open version of the first two (the operator prepares it; the service role is the operator).
  const prepared = await service.rpc("launch_prepare", {
    p_org: ORG_A,
    p_payload: {
      items: HELD.slice(0, 2).map((id) => ({ asset_id: id, group_key: "model-l", state: "READY", warnings: [] })),
      excluded: [],
      warnings: [],
      groups: [{ key: "model-l", label: "Model L" }],
      tag_order: { ship_to: "Main yard" },
      included_codes_summary: `L-${RUN}-0, L-${RUN}-1`,
      excluded_note: "",
      prepared_by: "Security suite",
      storage_origin: new URL(getStackConfig().apiUrl).origin,
      batch_ref: { intake_ref: `launch-security-${RUN}/batch-1` },
    },
  });
  if (prepared.error) throw new Error(`launch_prepare failed: ${prepared.error.message}`);
  reviewId = prepared.data.review_id;
  contentSha = prepared.data.content_sha256;

  for (const actor of ["owner", "admin_a", "staff_a", "admin_b", "staff_b", "disabled_a", "admin_c"] as const) {
    clients[actor] = await signInAs(actor);
  }
  clients.invited_admin_a = await extraAdmin("invited");
  clients.disabled_admin_a = await extraAdmin("disabled");
});

afterAll(async () => {
  // The launch tables have no write grants, so the suite's postgres connection removes what it made.
  await db.query("begin");
  try {
    await db.query("delete from public.launch_reviews where organization_id = $1", [ORG_A]);
    await db.query("delete from public.launch_holds where organization_id = $1", [ORG_A]);
    await db.query("delete from public.qr_links where asset_id = any($1) or id = any($2)", [[...HELD, LATE], extraQr]);
    await db.query("delete from public.equipment_pages where asset_id = any($1)", [[...HELD, LATE]]);
    await db.query("delete from public.assets where id = any($1)", [[...HELD, LATE]]);
    await db.query("delete from public.onboarding_batches where id = $1", [batchId]);
    await db.query("delete from public.profiles where auth_user_id = any($1)", [extraUsers]);
    if (extraOrgs.length) await db.query("delete from public.organizations where id = any($1)", [extraOrgs]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  for (const id of extraUsers) await service.auth.admin.deleteUser(id);
  await db.end();
});

describe("holds — placed by the database", () => {
  it("every machine the batch planned is held from its first row, with its batch", async () => {
    const { rows } = await db.query<{ asset_id: string; batch_id: string; released_at: string | null }>(
      "select asset_id, batch_id, released_at from public.launch_holds where asset_id = any($1) order by asset_id",
      [HELD]
    );
    expect(rows.map((r) => r.asset_id).sort()).toEqual([...HELD].sort());
    for (const row of rows) {
      expect(row.batch_id).toBe(batchId);
      expect(row.released_at).toBeNull();
    }
  });

  it("a planned machine inserted as public is refused, and the same insert as a draft is held", async () => {
    const asPublic = await service.from("assets").insert({
      id: LATE,
      organization_id: ORG_A,
      asset_code: `L-${RUN}-late`,
      asset_name: "Launch late",
      category: "Excavator",
      public_status: "public",
    });
    expect(asPublic.error?.code).toBe("MH001");
    expect(await assetRow(LATE)).toBeUndefined();
    expect(await heldActive(LATE)).toBe(false); // the refused statement left nothing behind

    const asDraft = await service.from("assets").insert({
      id: LATE,
      organization_id: ORG_A,
      asset_code: `L-${RUN}-late`,
      asset_name: "Launch late",
      category: "Excavator",
      public_status: "private",
    });
    expect(asDraft.error).toBeNull();
    expect(await heldActive(LATE)).toBe(true);
  });
});

describe("launch records — who can see them (migration 0044)", () => {
  const SEE_REVIEWS: Who[] = ["admin_a", "owner"];
  const NO_REVIEWS: Who[] = ["staff_a", "admin_b", "staff_b", "disabled_a", "admin_c", "invited_admin_a", "disabled_admin_a"];

  it("versions, machines and history: ORG_A's active Administrators and the owner only", async () => {
    for (const table of ["launch_reviews", "launch_review_items", "launch_review_events"]) {
      for (const who of SEE_REVIEWS) {
        const { data, error } = await clients[who].from(table).select("organization_id").eq("organization_id", ORG_A);
        expect(error?.message ?? null, `${who} ${table}`).toBeNull();
        expect((data ?? []).length, `${who} ${table}`).toBeGreaterThan(0);
      }
      for (const who of NO_REVIEWS) {
        const { data, error } = await clients[who].from(table).select("organization_id");
        expect(error?.message ?? null, `${who} ${table}`).toBeNull();
        expect(data ?? [], `${who} ${table} leaked rows`).toEqual([]);
      }
      const anon = await anonClient().from(table).select("organization_id").limit(1);
      expect(anon.error?.code, `anon ${table}`).toBe("42501");
    }
  });

  it("a foreign id returns nothing", async () => {
    const { data } = await clients.admin_b.from("launch_reviews").select("id").eq("id", reviewId);
    expect(data ?? []).toEqual([]);
    const items = await clients.admin_b.from("launch_review_items").select("asset_id").eq("review_id", reviewId);
    expect(items.data ?? []).toEqual([]);
  });

  it("holds: the organization's members (for the 'waiting for launch approval' label) and the owner", async () => {
    // Members as current_org_id() defines them: active or invited profiles of an active organization.
    for (const who of ["admin_a", "staff_a", "invited_admin_a", "owner"] as const) {
      const { data, error } = await clients[who].from("launch_holds").select("asset_id").in("asset_id", HELD);
      expect(error?.message ?? null, `${who} holds`).toBeNull();
      expect((data ?? []).length, `${who} holds`).toBe(HELD.length);
    }
    for (const who of ["admin_b", "staff_b", "disabled_a", "disabled_admin_a", "admin_c"] as const) {
      const { data } = await clients[who].from("launch_holds").select("asset_id");
      expect(data ?? [], `${who} holds leaked`).toEqual([]);
    }
    expect((await anonClient().from("launch_holds").select("asset_id").limit(1)).error?.code).toBe("42501");
  });

  it("the approval wording is readable by every signed-in user and nobody else", async () => {
    for (const who of ["admin_a", "staff_b", "admin_c"] as const) {
      const { data, error } = await clients[who].from("launch_ack_texts").select("version, is_current");
      expect(error?.message ?? null).toBeNull();
      expect(data).toContainEqual({ version: "pilot-1", is_current: true });
    }
    expect((await anonClient().from("launch_ack_texts").select("version")).error?.code).toBe("42501");
  });
});

describe("launch functions — who can call them", () => {
  const REFUSED: Who[] = ["staff_a", "admin_b", "staff_b", "disabled_a", "admin_c", "invited_admin_a", "disabled_admin_a"];
  const calls = (id: string) =>
    [
      ["launch_status", { p_review_id: id }],
      ["launch_render_ack", { p_review_id: id, p_title: null }],
      ["launch_request_changes", { p_review_id: id, p_text: "Change the headline." }],
      [
        "launch_approve",
        { p_review_id: id, p_content_sha256: contentSha, p_typed_name: "Someone", p_typed_title: "Manager", p_checked: true },
      ],
      ["launch_withdraw", { p_review_id: id, p_reason: "Not now." }],
    ] as const;

  it("everyone but the organization's active Administrators and the owner is refused, without effect", async () => {
    for (const who of REFUSED) {
      for (const [fn, args] of calls(reviewId)) {
        const { error } = await clients[who].rpc(fn, args);
        expect(error?.code, `${who} ${fn}`).toBe("42501");
      }
    }
    for (const [fn, args] of calls(reviewId)) {
      const { error } = await anonClient().rpc(fn, args);
      expect(error?.code, `anon ${fn}`).toBe("42501");
    }
    // An unknown id reads exactly like a foreign one.
    for (const [fn, args] of calls(randomUUID())) {
      const { error } = await clients.admin_a.rpc(fn, args);
      expect(error?.code, `admin_a ${fn} unknown id`).toBe("42501");
    }
    expect(await reviewStatus()).toBe("open");
    const { rows } = await db.query<{ kind: string }>("select kind from public.launch_review_events where review_id = $1", [reviewId]);
    expect(rows.map((r) => r.kind)).toEqual(["prepared"]);
  });

  it("the organization's active Administrator and the owner can read the status and the wording", async () => {
    for (const who of ["admin_a", "owner"] as const) {
      const status = await clients[who].rpc("launch_status", { p_review_id: reviewId });
      expect(status.error?.message ?? null, `${who} status`).toBeNull();
      expect(status.data).toMatchObject({ review_id: reviewId, status: "open", latest: true, changed: [], intact: true });
      const ack = await clients[who].rpc("launch_render_ack", { p_review_id: reviewId, p_title: null });
      expect(ack.error?.message ?? null, `${who} ack`).toBeNull();
      expect(ack.data[0].ack_version).toBe("pilot-1");
      expect(ack.data[0].ack_text).toContain("I confirm, as [your title], that I have reviewed the content");
    }
  });

  it("the operator's functions and the internal helpers are refused to every signed-in user", async () => {
    const operator = [
      ["launch_prepare", { p_org: ORG_A, p_payload: {} }],
      ["launch_start_release", { p_review_id: reviewId, p_holder: "x" }],
      ["launch_release_asset", { p_review_id: reviewId, p_asset_id: HELD[0], p_holder: "x", p_short_code: "x", p_public_url: "x" }],
      ["launch_finish_release", { p_review_id: reviewId, p_holder: "x" }],
      ["launch_asset_snapshot", { p_asset_id: HELD[0], p_storage_origin: "http://127.0.0.1" }],
      ["launch_version_hash", { p_review_id: reviewId }],
      ["launch_instruction", { p: {}, p_need_person: false }],
    ] as const;
    for (const who of ["admin_a", "staff_a", "owner"] as const) {
      for (const [fn, args] of operator) {
        const { error } = await clients[who].rpc(fn, args);
        expect(error?.code, `${who} ${fn}`).toBe("42501");
      }
    }
  });

  it("the service role cannot ask for changes, approve or withdraw", async () => {
    for (const [fn, args] of calls(reviewId).slice(2)) {
      const { error } = await service.rpc(fn, args);
      expect(error?.code, `service ${fn}`).toBe("42501");
    }
    expect(await reviewStatus()).toBe("open");
  });

  it("an approval is visible to the organization's Administrators and the owner only, and cannot be replayed", async () => {
    const approved = await clients.admin_a.rpc("launch_approve", {
      p_review_id: reviewId,
      p_content_sha256: contentSha,
      p_typed_name: "Alex Admin",
      p_typed_title: "Operations manager",
      p_checked: true,
    });
    expect(approved.error?.message ?? null).toBeNull();
    for (const who of ["admin_a", "owner"] as const) {
      const { data } = await clients[who].from("launch_approvals").select("review_id, approver_kind, ack_version").eq("review_id", reviewId);
      expect(data, who).toEqual([{ review_id: reviewId, approver_kind: "customer", ack_version: "pilot-1" }]);
    }
    for (const who of ["staff_a", "admin_b", "invited_admin_a", "disabled_admin_a"] as const) {
      const { data } = await clients[who].from("launch_approvals").select("review_id");
      expect(data ?? [], `${who} approvals leaked`).toEqual([]);
    }
    const replay = await clients.admin_a.rpc("launch_approve", {
      p_review_id: reviewId,
      p_content_sha256: contentSha,
      p_typed_name: "Alex Admin",
      p_typed_title: "Operations manager",
      p_checked: true,
    });
    expect(replay.error?.code).toBe("ML003");
    expect((await clients.staff_a.rpc("launch_withdraw", { p_review_id: reviewId, p_reason: "No." })).error?.code).toBe("42501");
    expect(await reviewStatus()).toBe("approved");
  });
});

describe("launch tables — nobody writes them directly", () => {
  it("the service role, an Administrator and the owner are all refused", async () => {
    const writers: [string, SupabaseClient][] = [
      ["service", service],
      ["admin_a", clients.admin_a],
      ["owner", clients.owner],
    ];
    for (const [label, client] of writers) {
      const attempts = [
        ["insert launch_reviews", client.from("launch_reviews").insert({ organization_id: ORG_A, version: 99, status: "approved" })],
        ["update launch_reviews", client.from("launch_reviews").update({ status: "released" }).eq("id", reviewId)],
        ["delete launch_reviews", client.from("launch_reviews").delete().eq("id", reviewId)],
        ["update launch_review_items", client.from("launch_review_items").update({ snapshot_sha256: "0".repeat(64) }).eq("review_id", reviewId)],
        ["insert launch_review_events", client.from("launch_review_events").insert({ review_id: reviewId, organization_id: ORG_A, kind: "approved", actor_kind: "customer" })],
        ["delete launch_review_events", client.from("launch_review_events").delete().eq("review_id", reviewId)],
        ["update launch_approvals", client.from("launch_approvals").update({ typed_name: "Someone else" }).eq("review_id", reviewId)],
        ["delete launch_approvals", client.from("launch_approvals").delete().eq("review_id", reviewId)],
        ["update launch_holds", client.from("launch_holds").update({ released_at: new Date().toISOString() }).eq("asset_id", HELD[0])],
        ["delete launch_holds", client.from("launch_holds").delete().eq("asset_id", HELD[0])],
        ["insert launch_holds", client.from("launch_holds").insert({ asset_id: randomUUID(), organization_id: ORG_A })],
        ["update launch_ack_texts", client.from("launch_ack_texts").update({ body: "x".repeat(200) }).eq("version", "pilot-1")],
      ] as const;
      for (const [what, attempt] of attempts) {
        const { error } = await attempt;
        expect(error?.code, `${label} ${what}`).toBe("42501");
      }
    }
    expect(await reviewStatus()).toBe("approved");
    expect(await heldActive(HELD[0])).toBe(true);
    const { rows } = await db.query("select typed_name from public.launch_approvals where review_id = $1", [reviewId]);
    expect(rows).toEqual([{ typed_name: "Alex Admin" }]);
  });

  it("privileges: read-only for signed-in users and the service role, nothing for anon", async () => {
    for (const table of LAUNCH_TABLES) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
        const { rows } = await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
          `select has_table_privilege('anon', $1, $2) as anon, has_table_privilege('authenticated', $1, $2) as auth,
                  has_table_privilege('service_role', $1, $2) as svc`,
          [`public.${table}`, privilege]
        );
        const readable = privilege === "SELECT";
        expect(rows[0], `${table} ${privilege}`).toEqual({ anon: false, auth: readable, svc: readable });
      }
    }
  });

  it("RLS is on, and the only policies are the read rules", async () => {
    const { rows } = await db.query<{ relname: string; rls: boolean; policies: string }>(
      `select c.relname, c.relrowsecurity as rls,
              coalesce((select string_agg(p.policyname || ':' || p.cmd || ':' || array_to_string(p.roles, ','), ' ' order by p.policyname)
                          from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname), '') as policies
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1)`,
      [[...LAUNCH_TABLES]]
    );
    rows.sort((a, b) => (a.relname < b.relname ? -1 : 1));
    expect(rows).toEqual(
      [...LAUNCH_TABLES].sort().map((t) => ({ relname: t, rls: true, policies: `${t}_read:SELECT:authenticated` }))
    );
  });

  it("functions: anon runs only the hold check; signed-in users only the review functions", async () => {
    const { rows } = await db.query<{ fn: string; anon: boolean; auth: boolean; svc: boolean }>(
      `select p.proname as fn, has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname like 'launch\\_%' order by 1`
    );
    const anon = rows.filter((r) => r.anon).map((r) => r.fn);
    const auth = rows.filter((r) => r.auth).map((r) => r.fn);
    const notService = rows.filter((r) => !r.svc).map((r) => r.fn);
    expect(anon).toEqual(["launch_hold_active"]);
    expect(auth).toEqual([
      "launch_admin_org",
      "launch_approve",
      "launch_hold_active",
      "launch_render_ack",
      "launch_request_changes",
      "launch_status",
      "launch_withdraw",
    ]);
    expect(notService).toEqual(["launch_approve", "launch_request_changes", "launch_withdraw"]);
  });
});

describe("the gate — a held machine stays off the public site, for every role", () => {
  const roles = () =>
    [
      ["admin_a", clients.admin_a],
      ["staff_a", clients.staff_a],
      ["owner", clients.owner],
      ["service", service],
    ] as [string, SupabaseClient][];

  it("making it public, publishing its page, giving it a code, or changing its id or organization: refused", async () => {
    for (const [label, client] of roles()) {
      const code = `l-${RUN}-${label.replace("_", "")}`;
      const attempts = [
        ["make public", client.from("assets").update({ public_status: "public" }).eq("id", HELD[0])],
        ["publish page", client.from("equipment_pages").update({ is_published: true }).eq("asset_id", HELD[0])],
        [
          "insert a code",
          client.from("qr_links").insert({
            organization_id: ORG_A,
            asset_id: HELD[0],
            short_code: code,
            public_url: `http://127.0.0.1/t/${code}`,
            status: "active",
          }),
        ],
        ["move a code onto it", client.from("qr_links").update({ asset_id: HELD[0] }).eq("id", QR.A)],
        ["change its id", client.from("assets").update({ id: randomUUID() }).eq("id", HELD[0])],
        ["change its organization", client.from("assets").update({ organization_id: ORG_B }).eq("id", HELD[0])],
      ] as const;
      for (const [what, attempt] of attempts) {
        const { error } = await attempt;
        expect(error?.code, `${label} ${what}`).toBe("MH001");
        expect(error?.message ?? "", `${label} ${what}`).toMatch(/^launch_hold_active:/);
      }
    }
    expect(await assetRow(HELD[0])).toEqual({ id: HELD[0], organization_id: ORG_A, public_status: "private" });
    const page = await db.query("select is_published from public.equipment_pages where asset_id = $1", [HELD[0]]);
    expect(page.rows).toEqual([{ is_published: false }]);
    expect((await db.query("select 1 from public.qr_links where asset_id = $1", [HELD[0]])).rows).toEqual([]);
    const qrA = await db.query("select asset_id from public.qr_links where id = $1", [QR.A]);
    expect(qrA.rows).toEqual([{ asset_id: ASSET.A_PUBLIC }]);
    expect(await heldActive(HELD[0])).toBe(true);
  });

  it("members of the organization cannot delete it", async () => {
    // An Administrator reaches the gate (MH001); staff never do, because only Administrators delete a machine at all
    // (0046), which the database answers with 0 rows rather than an error.
    const admin = await clients.admin_a.from("assets").delete().eq("id", HELD[0]);
    expect(admin.error?.code, "admin_a delete").toBe("MH001");
    const staff = await clients.staff_a.from("assets").delete({ count: "exact" }).eq("id", HELD[0]);
    expect(staff.error?.message ?? null, "staff_a delete").toBeNull();
    expect(staff.count, "staff_a delete").toBe(0);
    expect(await assetRow(HELD[0])).toBeDefined();
  });

  it("the owner can delete a draft; the hold stays, so the same draft made again is still held", async () => {
    const { error, count } = await clients.owner.from("assets").delete({ count: "exact" }).eq("id", HELD[2]);
    expect(error?.message ?? null).toBeNull();
    expect(count).toBe(1);
    expect(await assetRow(HELD[2])).toBeUndefined();
    expect(await heldActive(HELD[2])).toBe(true);
    const again = await service.from("assets").insert({
      id: HELD[2],
      organization_id: ORG_A,
      asset_code: `L-${RUN}-2`,
      asset_name: "Launch draft 2",
      category: "Excavator",
      public_status: "private",
    });
    expect(again.error).toBeNull();
    expect((await clients.admin_a.from("assets").update({ public_status: "public" }).eq("id", HELD[2])).error?.code).toBe("MH001");
  });

  it("machines that never came from a batch work exactly as before", async () => {
    const admin = clients.admin_a;
    expect((await admin.from("assets").update({ public_status: "public" }).eq("id", ASSET.A_PRIVATE)).error).toBeNull();
    expect((await admin.from("assets").update({ public_status: "private" }).eq("id", ASSET.A_PRIVATE)).error).toBeNull();
    expect((await admin.from("equipment_pages").update({ is_published: false }).eq("asset_id", ASSET.A_PUBLIC)).error).toBeNull();
    expect((await admin.from("equipment_pages").update({ is_published: true }).eq("asset_id", ASSET.A_PUBLIC)).error).toBeNull();
    const code = `l-${RUN}-legacy`;
    const qr = await admin
      .from("qr_links")
      .insert({ organization_id: ORG_A, asset_id: ASSET.A_PRIVATE, short_code: code, public_url: `http://127.0.0.1/t/${code}`, status: "active" })
      .select("id")
      .single();
    expect(qr.error?.message ?? null).toBeNull();
    extraQr.push(qr.data!.id);
    expect(await assetRow(ASSET.A_PRIVATE)).toMatchObject({ public_status: "private" });
  });
});

describe("the anonymous backstop", () => {
  it("a held machine whose flags were set behind the triggers' back is still invisible to renters", async () => {
    const code = `l-${RUN}-backstop`;
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.assets set public_status = 'public' where id = $1", [HELD[3]]);
    await db.query("update public.equipment_pages set is_published = true where asset_id = $1", [HELD[3]]);
    await db.query(
      "insert into public.qr_links (organization_id, asset_id, short_code, public_url, status) values ($1, $2, $3, $4, 'active')",
      [ORG_A, HELD[3], code, `http://127.0.0.1/t/${code}`]
    );
    await db.query("commit");
    try {
      const anon = anonClient();
      expect((await anon.from("assets").select("id").eq("id", HELD[3])).data ?? []).toEqual([]);
      expect((await anon.from("equipment_pages").select("asset_id").eq("asset_id", HELD[3])).data ?? []).toEqual([]);
      const { rows } = await db.query<{ held: boolean; legacy: boolean }>(
        "select public.asset_publicly_eligible($1) as held, public.asset_publicly_eligible($2) as legacy",
        [HELD[3], ASSET.A_PUBLIC]
      );
      expect(rows[0]).toEqual({ held: false, legacy: true });
      expect((await anon.rpc("launch_hold_active", { p_asset_id: HELD[3] })).data).toBe(true);
    } finally {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query("delete from public.qr_links where asset_id = $1", [HELD[3]]);
      await db.query("update public.equipment_pages set is_published = false where asset_id = $1", [HELD[3]]);
      await db.query("update public.assets set public_status = 'private' where id = $1", [HELD[3]]);
      await db.query("commit");
    }
  });
});

describe("hardening E5A depends on (every organization)", () => {
  it("G1: a page or a code cannot be attached to another organization's machine", async () => {
    const page = await clients.admin_b
      .from("equipment_pages")
      .insert({ asset_id: ASSET.A_PRIVATE, organization_id: ORG_B, headline: "Injected", is_published: true });
    expect(page.error?.code).toBe("23503");
    const code = `l-${RUN}-inject`;
    const qr = await clients.admin_b.from("qr_links").insert({
      organization_id: ORG_B,
      asset_id: ASSET.A_PRIVATE,
      short_code: code,
      public_url: `http://127.0.0.1/t/${code}`,
      status: "active",
    });
    expect(qr.error?.code).toBe("23503");
    expect((await db.query("select 1 from public.equipment_pages where asset_id = $1", [ASSET.A_PRIVATE])).rows).toEqual([]);
  });

  it("G2: printed codes stay fixed for everyone but the owner, and only the owner deletes a code", async () => {
    for (const who of ["admin_a", "staff_a"] as const) {
      for (const change of [{ short_code: `l-${RUN}-moved` }, { public_url: "http://127.0.0.1/t/elsewhere" }]) {
        const { error } = await clients[who].from("qr_links").update(change).eq("id", QR.A);
        expect(error?.code, `${who} ${Object.keys(change)[0]}`).toBe("42501");
        expect(error?.message ?? "").toMatch(/^qr_code_fixed:/);
      }
      const removed = await clients[who].from("qr_links").delete({ count: "exact" }).eq("id", QR.A);
      expect(removed.error?.message ?? null).toBeNull();
      expect(removed.count, `${who} delete`).toBe(0);
    }
    const kept = await db.query("select short_code, public_url from public.qr_links where id = $1", [QR.A]);
    expect(kept.rows).toEqual([{ short_code: "a3-a-pub", public_url: "http://127.0.0.1/t/a3-a-pub" }]);

    // The owner still can (put back at once).
    const owner = clients.owner;
    expect((await owner.from("qr_links").update({ short_code: `l-${RUN}-owner` }).eq("id", QR.A)).error).toBeNull();
    expect((await owner.from("qr_links").update({ short_code: "a3-a-pub" }).eq("id", QR.A)).error).toBeNull();
  });

  it("G3: two requests cannot both take the last covered slot", async () => {
    const org = randomUUID();
    const created = await service.from("organizations").insert({
      id: org,
      name: `Launch coverage ${RUN}`,
      slug: `launch-coverage-${RUN}`,
      status: "active",
      asset_limit: 1,
    });
    if (created.error) throw new Error(`creating the coverage org failed: ${created.error.message}`);
    extraOrgs.push(org);
    const machines = [randomUUID(), randomUUID()];
    const inserted = await service.from("assets").insert(
      machines.map((id, i) => ({ id, organization_id: org, asset_code: `G3-${i}`, asset_name: `Coverage ${i}`, category: "Trailer" }))
    );
    expect(inserted.error).toBeNull();

    const first = new Client({ connectionString: getStackConfig().dbUrl });
    const second = new Client({ connectionString: getStackConfig().dbUrl });
    await first.connect();
    await second.connect();
    const insertQr = (client: Client, asset: string, i: number) =>
      client.query(
        "insert into public.qr_links (organization_id, asset_id, short_code, public_url, status) values ($1, $2, $3, $4, 'active')",
        [org, asset, `g3-${RUN}-${i}`, `http://127.0.0.1/t/g3-${RUN}-${i}`]
      );
    try {
      await first.query("begin");
      await insertQr(first, machines[0], 0); // takes the last slot, not yet committed
      const secondPid = (await second.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid;
      await second.query("begin");
      const racing = insertQr(second, machines[1], 1).then(
        () => null,
        (error: { code?: string }) => error
      );
      let waiting = false;
      for (let i = 0; i < 50 && !waiting; i++) {
        const { rows } = await db.query<{ wait_event_type: string | null }>(
          "select wait_event_type from pg_stat_activity where pid = $1",
          [secondPid]
        );
        waiting = rows[0]?.wait_event_type === "Lock";
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(waiting, "the second request waits for the organization row").toBe(true);
      await first.query("commit");
      const error = await racing;
      expect(error?.code).toBe("23514");
      await second.query("rollback");
    } finally {
      await first.end();
      await second.end();
    }
    const { rows } = await db.query("select asset_id from public.qr_links where organization_id = $1", [org]);
    expect(rows).toEqual([{ asset_id: machines[0] }]);
  });
});
