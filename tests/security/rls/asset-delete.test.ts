import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getStackConfig } from "../setup/stack";
import {
  ORG_A,
  ORG_B,
  ORG_C_SUSPENDED,
  anonClient,
  serviceClient,
  signInAs,
  type ActorKey,
} from "../setup/fixtures";

// Executed — migration 0046 (deleting a machine keeps its history) against the real local database:
//   - only the platform owner or an active Administrator deletes a machine, and an Administrator only one with no
//     history: no QR row of any status, scan, submission, renter acknowledgement, rental session or tag-request line;
//   - a refused delete through the API removes 0 rows without an error, and the history is intact afterwards;
//   - what still deletes: the owner's deliberate deletes, the service role (operator tools, the onboarding rollback)
//     and deleting a whole organization;
//   - archiving and restoring stay open to staff and Administrators;
//   - single scans, submissions, renter acknowledgements and rental sessions: only the owner deletes one directly;
//   - the history check (asset_has_history): no anonymous use, and it fails closed outside the organization.
// Every row this file uses is its own (inserted as postgres, removed in afterAll); the shared fixtures stay as seeded.

const RUN = randomUUID().slice(0, 8);

// Machines of ORG_A, each with exactly the history its name says.
const M = {
  clean: randomUUID(), // none; never deleted here (the refusals, the history check's "false")
  none: randomUUID(), // none, but a page and a document: an Administrator deletes it and they go with it
  qr: randomUUID(), // a disabled QR row
  scan: randomUUID(), // a scan made through the QR row of M.qr (a tag the owner moved to another machine)
  submission: randomUUID(),
  acknowledgement: randomUUID(),
  rental: randomUUID(), // a returned rental session
  tagRequest: randomUUID(),
  owner: randomUUID(), // a QR row and two scans: the owner deletes it
  service: randomUUID(), // a submission: the service role deletes it
  rows: randomUUID(), // one row of each kind, for the direct deletes
} as const;
const C_CLEAN = randomUUID(); // ORG_C_SUSPENDED, no history
const TEMP_ORG = randomUUID(); // a throwaway organization the owner deletes
const TEMP_MACHINE = randomUUID();

const QR_OF = { qr: randomUUID(), owner: randomUUID(), rows: randomUUID(), temp: randomUUID() };
const ROW = { scan: randomUUID(), submission: randomUUID(), acknowledgement: randomUUID(), rental: randomUUID() };
const DOCUMENT_OF_NONE = randomUUID();
const TAG_REQUEST = randomUUID();

const HISTORY_TABLES = [
  "qr_links",
  "scan_events",
  "form_submissions",
  "asset_acknowledgements",
  "asset_rental_sessions",
  "tag_request_assets",
] as const;

const clients = {} as Record<ActorKey, SupabaseClient>;
let db: Client;
let service: SupabaseClient;

async function exists(table: string, id: string): Promise<boolean> {
  return (await db.query(`select 1 from public.${table} where id = $1`, [id])).rows.length === 1;
}

/** Every history row of a machine, whatever its organization. */
async function historyCount(assetId: string): Promise<number> {
  let total = 0;
  for (const table of HISTORY_TABLES) {
    const { rows } = await db.query<{ n: string }>(`select count(*) as n from public.${table} where asset_id = $1`, [
      assetId,
    ]);
    total += Number(rows[0].n);
  }
  return total;
}

async function deleteAsset(client: SupabaseClient, assetId: string) {
  const { error, count } = await client.from("assets").delete({ count: "exact" }).eq("id", assetId);
  return { error: error?.message ?? null, count };
}

beforeAll(async () => {
  service = serviceClient();
  db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();

  const org = await service
    .from("organizations")
    .insert({ id: TEMP_ORG, name: `Delete guard ${RUN}`, slug: `delete-guard-${RUN}`, status: "active" });
  if (org.error) throw new Error(`creating the throwaway organization failed: ${org.error.message}`);

  await db.query("begin");
  try {
    const machines: [string, string][] = [
      ...Object.values(M).map((id): [string, string] => [id, ORG_A]),
      [C_CLEAN, ORG_C_SUSPENDED],
      [TEMP_MACHINE, TEMP_ORG],
    ];
    for (const [i, [id, organization]] of machines.entries()) {
      await db.query(
        `insert into public.assets (id, organization_id, asset_code, asset_name, category, public_status)
         values ($1, $2, $3, $4, 'Trailer', 'private')`,
        [id, organization, `DG-${RUN}-${i}`, `Delete guard ${i}`]
      );
    }
    await db.query(
      `insert into public.equipment_pages (asset_id, organization_id, headline) values ($1, $2, 'Delete guard page')`,
      [M.none, ORG_A]
    );
    await db.query(
      `insert into public.documents (id, organization_id, asset_id, title, document_type, url, visibility)
       values ($1, $2, $3, 'Delete guard manual', 'manual', 'https://example.com/delete-guard.pdf', 'private')`,
      [DOCUMENT_OF_NONE, ORG_A, M.none]
    );
    const codes: [string, string, string][] = [
      [QR_OF.qr, M.qr, ORG_A],
      [QR_OF.owner, M.owner, ORG_A],
      [QR_OF.rows, M.rows, ORG_A],
      [QR_OF.temp, TEMP_MACHINE, TEMP_ORG],
    ];
    for (const [i, [id, asset, organization]] of codes.entries()) {
      await db.query(
        `insert into public.qr_links (id, organization_id, asset_id, short_code, public_url, status)
         values ($1, $2, $3, $4, $5, 'disabled')`,
        [id, organization, asset, `dg-${RUN}-${i}`, `http://localhost:3000/t/dg-${RUN}-${i}`]
      );
    }
    const scans: [string, string, string, string][] = [
      [randomUUID(), M.scan, QR_OF.qr, ORG_A],
      [randomUUID(), M.owner, QR_OF.owner, ORG_A],
      [randomUUID(), M.owner, QR_OF.owner, ORG_A],
      [ROW.scan, M.rows, QR_OF.rows, ORG_A],
      [randomUUID(), TEMP_MACHINE, QR_OF.temp, TEMP_ORG],
    ];
    for (const [id, asset, qr, organization] of scans) {
      await db.query(
        `insert into public.scan_events (id, organization_id, asset_id, qr_link_id) values ($1, $2, $3, $4)`,
        [id, organization, asset, qr]
      );
    }
    const submissions: [string, string, string][] = [
      [randomUUID(), M.submission, ORG_A],
      [randomUUID(), M.service, ORG_A],
      [ROW.submission, M.rows, ORG_A],
      [randomUUID(), TEMP_MACHINE, TEMP_ORG],
    ];
    for (const [id, asset, organization] of submissions) {
      await db.query(
        `insert into public.form_submissions (id, organization_id, asset_id, form_type, submitted_by_name)
         values ($1, $2, $3, 'support_request', 'Delete guard')`,
        [id, organization, asset]
      );
    }
    for (const [id, asset] of [
      [randomUUID(), M.acknowledgement],
      [ROW.acknowledgement, M.rows],
    ]) {
      await db.query(
        `insert into public.asset_acknowledgements (id, organization_id, asset_id, name, statement)
         values ($1, $2, $3, 'Delete guard', 'I read the safety notes.')`,
        [id, ORG_A, asset]
      );
    }
    for (const [id, asset] of [
      [randomUUID(), M.rental],
      [ROW.rental, M.rows],
    ]) {
      await db.query(
        `insert into public.asset_rental_sessions (id, organization_id, asset_id, status, returned_at)
         values ($1, $2, $3, 'returned', now())`,
        [id, ORG_A, asset]
      );
    }
    await db.query(`insert into public.tag_requests (id, organization_id) values ($1, $2)`, [TAG_REQUEST, ORG_A]);
    await db.query(`insert into public.tag_request_assets (tag_request_id, asset_id) values ($1, $2)`, [
      TAG_REQUEST,
      M.tagRequest,
    ]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  for (const actor of ["owner", "admin_a", "staff_a", "admin_b", "staff_b", "disabled_a", "admin_c"] as const) {
    clients[actor] = await signInAs(actor);
  }
});

afterAll(async () => {
  await db.query("begin");
  try {
    await db.query("delete from public.organizations where id = $1", [TEMP_ORG]);
    await db.query("delete from public.tag_requests where id = $1", [TAG_REQUEST]);
    await db.query("delete from public.assets where id = any($1)", [[...Object.values(M), C_CLEAN, TEMP_MACHINE]]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
});

describe("deleting a machine (0046)", () => {
  it("staff cannot delete a machine, even one with no history", async () => {
    for (const id of [M.clean, M.none]) {
      expect(await deleteAsset(clients.staff_a, id), `staff_a ${id}`).toEqual({ error: null, count: 0 });
      expect(await exists("assets", id)).toBe(true);
    }
  });

  it("another organization, a suspended one, a disabled member and anonymous callers delete nothing", async () => {
    const attempts: [ActorKey, string][] = [
      ["admin_b", M.clean],
      ["staff_b", M.clean],
      ["admin_c", C_CLEAN],
      ["disabled_a", M.clean],
    ];
    for (const [who, id] of attempts) {
      expect(await deleteAsset(clients[who], id), `${who} ${id}`).toEqual({ error: null, count: 0 });
    }
    await anonClient().from("assets").delete().eq("id", M.clean);
    expect(await exists("assets", M.clean)).toBe(true);
    expect(await exists("assets", C_CLEAN)).toBe(true);
  });

  it("an Administrator deletes a machine with no history; its page and document go with it", async () => {
    expect(await deleteAsset(clients.admin_a, M.none)).toEqual({ error: null, count: 1 });
    expect(await exists("assets", M.none)).toBe(false);
    expect((await db.query("select 1 from public.equipment_pages where asset_id = $1", [M.none])).rows).toEqual([]);
    expect(await exists("documents", DOCUMENT_OF_NONE)).toBe(false);
  });

  it.each([
    ["a disabled QR row", M.qr],
    ["a scan made through another machine's QR row", M.scan],
    ["a submission", M.submission],
    ["a renter acknowledgement", M.acknowledgement],
    ["a returned rental session", M.rental],
    ["a tag-request line", M.tagRequest],
  ])("an Administrator removes nothing from a machine with %s, and its history stays", async (_label, id) => {
    const before = await historyCount(id);
    expect(before).toBeGreaterThan(0);
    expect(await deleteAsset(clients.admin_a, id)).toEqual({ error: null, count: 0 });
    expect(await exists("assets", id)).toBe(true);
    expect(await historyCount(id)).toBe(before);
  });

  it("the platform owner still deletes a machine with a code and scans; they go with it", async () => {
    expect(await historyCount(M.owner)).toBe(3);
    expect(await deleteAsset(clients.owner, M.owner)).toEqual({ error: null, count: 1 });
    expect(await exists("assets", M.owner)).toBe(false);
    expect(await historyCount(M.owner)).toBe(0);
  });

  it("the service role (operator tools, the onboarding rollback) still deletes a machine with history", async () => {
    expect(await deleteAsset(service, M.service)).toEqual({ error: null, count: 1 });
    expect(await historyCount(M.service)).toBe(0);
  });

  it("deleting a whole organization still removes its machines and their history", async () => {
    expect(await historyCount(TEMP_MACHINE)).toBe(3);
    const { error, count } = await clients.owner.from("organizations").delete({ count: "exact" }).eq("id", TEMP_ORG);
    expect(error?.message ?? null).toBeNull();
    expect(count).toBe(1);
    expect(await exists("assets", TEMP_MACHINE)).toBe(false);
    expect(await historyCount(TEMP_MACHINE)).toBe(0);
  });

  it("staff and Administrators still archive and restore a machine with history", async () => {
    for (const who of ["staff_a", "admin_a"] as const) {
      const archived = await clients[who]
        .from("assets")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", M.qr)
        .select("id");
      expect(archived.error?.message ?? null, `${who} archive`).toBeNull();
      expect(archived.data, `${who} archive`).toHaveLength(1);
      const restored = await clients[who].from("assets").update({ archived_at: null }).eq("id", M.qr).select("id");
      expect(restored.error?.message ?? null, `${who} restore`).toBeNull();
      expect(restored.data, `${who} restore`).toHaveLength(1);
    }
  });
});

describe("a machine's history rows (0046)", () => {
  it.each([
    ["scan_events", ROW.scan],
    ["form_submissions", ROW.submission],
    ["asset_acknowledgements", ROW.acknowledgement],
    ["asset_rental_sessions", ROW.rental],
  ])("only the platform owner deletes a row of %s directly", async (table, id) => {
    for (const who of ["staff_a", "admin_a"] as const) {
      const { error, count } = await clients[who].from(table).delete({ count: "exact" }).eq("id", id);
      expect(error?.message ?? null, `${who} ${table}`).toBeNull();
      expect(count, `${who} ${table}`).toBe(0);
    }
    expect(await exists(table, id)).toBe(true);
    const { error, count } = await clients.owner.from(table).delete({ count: "exact" }).eq("id", id);
    expect(error?.message ?? null).toBeNull();
    expect(count).toBe(1);
    expect(await exists(table, id)).toBe(false);
  });
});

describe("asset_has_history (0046)", () => {
  async function ask(who: ActorKey, assetId: string, organizationId: string): Promise<unknown> {
    const { data, error } = await clients[who].rpc("asset_has_history", {
      p_asset_id: assetId,
      p_organization_id: organizationId,
    });
    expect(error?.message ?? null, `${who} asset_has_history`).toBeNull();
    return data;
  }

  it("is not for anonymous callers", async () => {
    const { error } = await anonClient().rpc("asset_has_history", { p_asset_id: M.clean, p_organization_id: ORG_A });
    expect(error?.code).toBe("42501");
  });

  it("answers the organization's members and the owner", async () => {
    expect(await ask("admin_a", M.clean, ORG_A)).toBe(false);
    expect(await ask("admin_a", M.qr, ORG_A)).toBe(true);
    expect(await ask("admin_a", M.scan, ORG_A)).toBe(true);
    expect(await ask("staff_a", M.clean, ORG_A)).toBe(false);
    expect(await ask("staff_a", M.tagRequest, ORG_A)).toBe(true);
    expect(await ask("owner", M.clean, ORG_A)).toBe(false);
    expect(await ask("owner", M.rental, ORG_A)).toBe(true);
  });

  it("fails closed for everyone else, so it says nothing about another organization's machines", async () => {
    expect(await ask("admin_b", M.clean, ORG_A)).toBe(true);
    expect(await ask("admin_a", M.clean, ORG_B)).toBe(true);
    expect(await ask("admin_c", C_CLEAN, ORG_C_SUSPENDED)).toBe(true);
    expect(await ask("disabled_a", M.clean, ORG_A)).toBe(true);
  });

  it("the catalog has the six restrictive delete rules, the scan index and a locked-down helper", async () => {
    const { rows } = await db.query(
      `select tablename, policyname, permissive, cmd, roles::text[] as roles
         from pg_policies
        where schemaname = 'public' and policyname = any($1)
        order by policyname`,
      [
        [
          "assets_delete_admin_only",
          "assets_delete_without_history",
          "scan_events_delete_owner_only",
          "form_submissions_delete_owner_only",
          "asset_acknowledgements_delete_owner_only",
          "asset_rental_sessions_delete_owner_only",
        ],
      ]
    );
    const rule = (tablename: string, policyname: string) => ({
      tablename,
      policyname,
      permissive: "RESTRICTIVE",
      cmd: "DELETE",
      roles: ["authenticated"],
    });
    expect(rows).toEqual([
      rule("asset_acknowledgements", "asset_acknowledgements_delete_owner_only"),
      rule("asset_rental_sessions", "asset_rental_sessions_delete_owner_only"),
      rule("assets", "assets_delete_admin_only"),
      rule("assets", "assets_delete_without_history"),
      rule("form_submissions", "form_submissions_delete_owner_only"),
      rule("scan_events", "scan_events_delete_owner_only"),
    ]);
    const index = await db.query("select indexdef from pg_indexes where schemaname = 'public' and indexname = $1", [
      "scan_events_asset_id_idx",
    ]);
    expect(index.rows).toHaveLength(1);
    const fn = await db.query<{ definer: boolean; config: string[]; anon: boolean; auth: boolean }>(
      `select p.prosecdef as definer, p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as auth
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'asset_has_history'`
    );
    expect(fn.rows).toEqual([{ definer: true, config: ["search_path=public"], anon: false, auth: true }]);
  });
});
