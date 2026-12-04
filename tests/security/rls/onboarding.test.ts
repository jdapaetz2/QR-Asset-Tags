import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getStackConfig } from "../setup/stack";
import { ORG_A, ORG_B, anonClient, serviceClient, signInAs } from "../setup/fixtures";

// Executed — Engineering Phase E4B onboarding batch ledger (migration 0043) against the real local database: private
// to the service role, the apply lease on the database clock, one open batch per organization, and an item that can
// never belong to another organization's batch.

const HASH = (n: number) => n.toString(16).padStart(64, "0");
const created: string[] = [];
let db: Client;
let service: SupabaseClient;

async function newBatch(organizationId: string, opts: { status?: string; version?: number; ref?: string } = {}) {
  const { data, error } = await service
    .from("onboarding_batches")
    .insert({
      organization_id: organizationId,
      intake_ref: opts.ref ?? `security-test-${randomUUID().slice(0, 8)}/batch-1`,
      version: opts.version ?? 1,
      package_sha256: HASH(created.length + 1),
      plan_sha256: HASH(1000 + created.length),
      status: opts.status ?? "applied",
    })
    .select("id")
    .single();
  if (error) throw new Error(`seed batch failed: ${error.message} (${error.code})`);
  created.push(data.id);
  return data.id as string;
}

beforeAll(async () => {
  service = serviceClient();
  db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();
});

afterAll(async () => {
  if (created.length) await service.from("onboarding_batches").delete().in("id", created);
  await db.end();
});

describe("onboarding ledger — private to the service role (migration 0043)", () => {
  it("anon, members and even the platform owner can neither read nor write it", async () => {
    const batch = await newBatch(ORG_A);
    const clients: [string, SupabaseClient][] = [
      ["anon", anonClient()],
      ["admin_a", await signInAs("admin_a")],
      ["staff_a", await signInAs("staff_a")],
      ["owner", await signInAs("owner")],
    ];
    for (const [label, client] of clients) {
      for (const table of ["onboarding_batches", "onboarding_batch_items"]) {
        const read = await client.from(table).select("id").limit(1);
        expect(read.error, `${label} select ${table}`).toBeTruthy();
      }
      const write = await client.from("onboarding_batch_items").insert({
        batch_id: batch,
        organization_id: ORG_A,
        item_key: "asset:x",
        kind: "asset",
        status: "pending",
      });
      expect(write.error, `${label} insert item`).toBeTruthy();
      const lease = await client.rpc("onboarding_take_lease", { p_batch_id: batch, p_holder: label, p_seconds: 60 });
      expect(lease.error, `${label} take lease`).toBeTruthy();
    }
  });

  it("privileges are exactly service-role only", async () => {
    for (const table of ["onboarding_batches", "onboarding_batch_items"]) {
      for (const role of ["anon", "authenticated"]) {
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
          const { rows } = await db.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) as ok", [role, `public.${table}`, privilege]);
          expect(rows[0].ok, `${role} ${privilege} ${table}`).toBe(false);
        }
      }
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const { rows } = await db.query<{ ok: boolean }>("select has_table_privilege('service_role', $1, $2) as ok", [`public.${table}`, privilege]);
        expect(rows[0].ok, `service_role ${privilege} ${table}`).toBe(true);
      }
    }
    for (const fn of ["public.onboarding_take_lease(uuid, text, integer)", "public.onboarding_release_lease(uuid, text)"]) {
      for (const role of ["anon", "authenticated"]) {
        const { rows } = await db.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, fn]);
        expect(rows[0].ok, `${role} execute ${fn}`).toBe(false);
      }
      const { rows } = await db.query<{ ok: boolean }>("select has_function_privilege('service_role', $1, 'execute') as ok", [fn]);
      expect(rows[0].ok, `service_role execute ${fn}`).toBe(true);
    }
  });

  it("RLS is on and there are no policies", async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean; policies: number }>(
      `select c.relname, c.relrowsecurity, (select count(*)::int from pg_policies p where p.tablename = c.relname) as policies
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('onboarding_batches', 'onboarding_batch_items') order by 1`
    );
    expect(rows).toEqual([
      { relname: "onboarding_batch_items", relrowsecurity: true, policies: 0 },
      { relname: "onboarding_batches", relrowsecurity: true, policies: 0 },
    ]);
  });
});

describe("the apply lease", () => {
  it("one holder at a time; renewal, release and expiry follow the database clock", async () => {
    const batch = await newBatch(ORG_A, { status: "aborted" });
    const take = async (holder: string) =>
      (await service.rpc("onboarding_take_lease", { p_batch_id: batch, p_holder: holder, p_seconds: 60 })).data;
    const release = async (holder: string) =>
      (await service.rpc("onboarding_release_lease", { p_batch_id: batch, p_holder: holder })).data;

    expect(await take("operator-1")).toBe(true);
    expect(await take("operator-1")).toBe(true); // renewal
    expect(await take("operator-2")).toBe(false);
    expect(await release("operator-2")).toBe(false);
    expect(await release("operator-1")).toBe(true);
    expect(await take("operator-2")).toBe(true);

    await db.query("update public.onboarding_batches set lease_expires_at = now() - interval '1 second' where id = $1", [batch]);
    expect(await take("operator-3")).toBe(true); // an expired lease can be taken over
  });
});

describe("batch integrity", () => {
  it("only one open batch per organization", async () => {
    const ref = `one-open-${randomUUID().slice(0, 8)}`;
    await newBatch(ORG_B, { status: "applying", ref: `${ref}/batch-1` });
    const second = await service.from("onboarding_batches").insert({
      organization_id: ORG_B,
      intake_ref: `${ref}/batch-2`,
      version: 1,
      package_sha256: HASH(77),
      plan_sha256: HASH(78),
      status: "partial",
    });
    expect(second.error?.code).toBe("23505");
    // A finished batch does not block the next one.
    await newBatch(ORG_B, { status: "applied", ref: `${ref}/batch-3` });
    await service.from("onboarding_batches").update({ status: "applied" }).eq("intake_ref", `${ref}/batch-1`);
  });

  it("one live batch per approved plan; a rolled-back plan may run again as a new version", async () => {
    const ref = `one-live-${randomUUID().slice(0, 8)}/batch-1`;
    const plan = HASH(4242);
    const insert = (version: number, status: string) =>
      service
        .from("onboarding_batches")
        .insert({ organization_id: ORG_A, intake_ref: ref, version, package_sha256: HASH(41), plan_sha256: plan, status })
        .select("id")
        .single();
    const first = await insert(1, "applied");
    expect(first.error).toBeNull();
    created.push(first.data!.id);
    // A second live version of the same plan (applying, partial, applied or aborted) is refused.
    expect((await insert(2, "aborted")).error?.code).toBe("23505");
    await service.from("onboarding_batches").update({ status: "rolled_back" }).eq("id", first.data!.id);
    const again = await insert(2, "applied");
    expect(again.error).toBeNull();
    created.push(again.data!.id);
  });

  it("an item can never belong to another organization's batch", async () => {
    const batch = await newBatch(ORG_A);
    const wrong = await service.from("onboarding_batch_items").insert({
      batch_id: batch,
      organization_id: ORG_B,
      item_key: "asset:00101",
      kind: "asset",
      status: "pending",
    });
    expect(wrong.error?.code).toBe("23503");
    const right = await service.from("onboarding_batch_items").insert({
      batch_id: batch,
      organization_id: ORG_A,
      item_key: "asset:00101",
      kind: "asset",
      status: "pending",
    });
    expect(right.error).toBeNull();
  });

  it("refuses malformed references and states", async () => {
    const bad = await service.from("onboarding_batches").insert({
      organization_id: ORG_A,
      intake_ref: "../etc/batch-1",
      version: 1,
      package_sha256: HASH(5),
      plan_sha256: HASH(6),
      status: "applied",
    });
    expect(bad.error?.code).toBe("23514");
    const batch = await newBatch(ORG_A);
    const state = await service.from("onboarding_batch_items").insert({
      batch_id: batch,
      organization_id: ORG_A,
      item_key: "asset:1",
      kind: "asset",
      status: "pending",
      review_state: "GREEN",
    });
    expect(state.error?.code).toBe("23514");
  });
});
