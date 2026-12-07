import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getStackConfig } from "../setup/stack";
import { ACTORS, ORG_A, ORG_B, anonClient, serviceClient, signInAs } from "../setup/fixtures";

// Executed — migration 0045 against the real local database: activity_log is append-only for organization members
// (docs/SECURITY_MODEL.md, "Activity log (migration 0045)"):
//   - members (Administrators and staff) read their organization's lines and add lines that name themselves, with the
//     id and the time set by the database; they can't edit or delete any line, their own included;
//   - the platform owner reads every organization's lines and keeps edit and delete (the operator's decision);
//   - anon has no privilege at all;
//   - the service role (the onboarding batch's run lines, the Phase E tools) is unchanged.

const RUN = randomUUID().slice(0, 8);
const STAMP = "2026-12-01T12:00:00Z";
const CONTENT_COLUMNS = ["organization_id", "actor_user_id", "action", "entity_type", "entity_id", "metadata_json"];

type Member = "admin_a" | "staff_a" | "admin_b";
type Who = Member | "owner";
const MEMBERS: Member[] = ["admin_a", "staff_a", "admin_b"];
const ORG_OF: Record<Member, string> = { admin_a: ORG_A, staff_a: ORG_A, admin_b: ORG_B };

const clients = {} as Record<Who, SupabaseClient>;
const profile = {} as Record<Who, string>;
// Seeded through the suite's postgres connection, as the operator tools write lines: one per organization, and one
// naming each member (their "own" line).
const LINE_A = randomUUID();
const LINE_B = randomUUID();
const OWN = { admin_a: randomUUID(), staff_a: randomUUID(), admin_b: randomUUID() } as Record<Member, string>;
let db: Client;
let service: SupabaseClient;

type Line = { organization_id: string; actor_user_id: string | null; action: string; metadata_json: unknown; created_at: Date };

async function seedLine(id: string, org: string, actor: string | null, label: string): Promise<void> {
  await db.query(
    `insert into public.activity_log (id, organization_id, actor_user_id, action, entity_type, metadata_json, created_at)
     values ($1, $2, $3, 'test.seeded', 'test', $4::jsonb, $5)`,
    [id, org, actor, JSON.stringify({ run: RUN, label }), STAMP]
  );
}

async function lineRow(id: string): Promise<Line | undefined> {
  const { rows } = await db.query<Line>(
    "select organization_id, actor_user_id, action, metadata_json, created_at from public.activity_log where id = $1",
    [id]
  );
  return rows[0];
}

/** A line as a signed-in client would send it; `extra` adds columns the database must refuse. */
function line(org: string, actor: string | null, label: string, extra: Record<string, unknown> = {}) {
  return { organization_id: org, actor_user_id: actor, action: "test.added", entity_type: "test", metadata_json: { run: RUN, label }, ...extra };
}

beforeAll(async () => {
  service = serviceClient();
  db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();
  for (const who of ["admin_a", "staff_a", "admin_b", "owner"] as Who[]) {
    clients[who] = await signInAs(who);
    const { rows } = await db.query<{ id: string }>("select id from public.profiles where email = $1", [ACTORS[who].email]);
    if (rows.length !== 1) throw new Error(`profile lookup failed for ${who}`);
    profile[who] = rows[0].id;
  }
  await seedLine(LINE_A, ORG_A, profile.admin_a, "line-a");
  await seedLine(LINE_B, ORG_B, profile.admin_b, "line-b");
  for (const who of MEMBERS) await seedLine(OWN[who], ORG_OF[who], profile[who], `own-${who}`);
});

afterAll(async () => {
  // Members can't delete lines, so the suite's postgres connection removes what it made.
  await db.query("delete from public.activity_log where metadata_json->>'run' = $1 or id = any($2)", [RUN, [LINE_A, LINE_B, ...Object.values(OWN)]]);
  await db.end();
});

describe("activity_log — catalog", () => {
  it("RLS is on, with one policy per command for signed-in users", async () => {
    const { rows } = await db.query<{ rls: boolean; policies: string }>(
      `select c.relrowsecurity as rls,
              (select string_agg(p.policyname || ':' || p.cmd || ':' || array_to_string(p.roles, ','), ' ' order by p.policyname)
                 from pg_policies p where p.schemaname = 'public' and p.tablename = 'activity_log') as policies
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'activity_log'`
    );
    expect(rows[0]).toEqual({
      rls: true,
      policies:
        "activity_log_delete:DELETE:authenticated activity_log_insert:INSERT:authenticated " +
        "activity_log_select:SELECT:authenticated activity_log_update:UPDATE:authenticated",
    });
  });

  it("privileges: nothing for anon; signed-in users insert the content columns only; the service role everything", async () => {
    const onTable = async (role: string, privilege: string) =>
      (await db.query<{ ok: boolean }>("select has_table_privilege($1, 'public.activity_log', $2) as ok", [role, privilege])).rows[0].ok;
    const onColumn = async (role: string, column: string, privilege: string) =>
      (await db.query<{ ok: boolean }>("select has_column_privilege($1, 'public.activity_log', $2, $3) as ok", [role, column, privilege])).rows[0].ok;

    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
      expect(await onTable("anon", privilege), `anon ${privilege}`).toBe(false);
    }
    for (const column of [...CONTENT_COLUMNS, "id", "created_at"]) {
      expect(await onColumn("anon", column, "SELECT"), `anon select ${column}`).toBe(false);
      expect(await onColumn("anon", column, "INSERT"), `anon insert ${column}`).toBe(false);
    }
    // UPDATE and DELETE stay granted for the owner; the policies leave members out.
    const authenticated: [string, boolean][] = [
      ["SELECT", true],
      ["INSERT", false],
      ["UPDATE", true],
      ["DELETE", true],
      ["TRUNCATE", false],
      ["REFERENCES", false],
      ["TRIGGER", false],
    ];
    for (const [privilege, granted] of authenticated) {
      expect(await onTable("authenticated", privilege), `authenticated ${privilege}`).toBe(granted);
    }
    for (const column of CONTENT_COLUMNS) expect(await onColumn("authenticated", column, "INSERT"), `insert ${column}`).toBe(true);
    for (const column of ["id", "created_at"]) expect(await onColumn("authenticated", column, "INSERT"), `insert ${column}`).toBe(false);
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      expect(await onTable("service_role", privilege), `service_role ${privilege}`).toBe(true);
    }
  });
});

describe("activity_log — reads", () => {
  it("members see their organization's lines only, the owner both, and anon is refused", async () => {
    const ids = [LINE_A, LINE_B];
    const visible = async (who: Who) => {
      const { data, error } = await clients[who].from("activity_log").select("id").in("id", ids);
      expect(error?.message ?? null, who).toBeNull();
      return (data ?? []).map((row: { id: string }) => row.id).sort();
    };
    expect(await visible("admin_a")).toEqual([LINE_A]);
    expect(await visible("staff_a")).toEqual([LINE_A]);
    expect(await visible("admin_b")).toEqual([LINE_B]);
    expect(await visible("owner")).toEqual([...ids].sort());

    const anon = await anonClient().from("activity_log").select("id").in("id", ids);
    expect(anon.error?.code, "anon select").toBe("42501");
    expect(anon.data ?? []).toEqual([]);
  });
});

describe("activity_log — inserts", () => {
  it("a member or the owner adds a line naming themselves; the database sets the id and the time", async () => {
    const cases: [Who, string][] = [
      ["admin_a", ORG_A],
      ["staff_a", ORG_A],
      ["admin_b", ORG_B],
      ["owner", ORG_B],
    ];
    for (const [who, org] of cases) {
      const { data, error } = await clients[who].from("activity_log").insert(line(org, profile[who], `added-${who}`)).select("id").single();
      expect(error?.message ?? null, `${who} insert`).toBeNull();
      const { rows } = await db.query<{ organization_id: string; actor_user_id: string; age: number }>(
        `select organization_id, actor_user_id, extract(epoch from (now() - created_at))::float8 as age
           from public.activity_log where id = $1`,
        [data?.id]
      );
      expect(rows[0], `${who} line`).toMatchObject({ organization_id: org, actor_user_id: profile[who] });
      expect(rows[0].age, `${who} created_at is the database's time`).toBeGreaterThanOrEqual(0);
      expect(rows[0].age, `${who} created_at is the database's time`).toBeLessThan(60);
    }
  });

  it("refused: another organization, someone else or nobody as the actor, a chosen time or id, an upsert, anon", async () => {
    const refusals: [string, () => PromiseLike<{ error: { code: string } | null }>][] = [
      ["admin_b into org A", () => clients.admin_b.from("activity_log").insert(line(ORG_A, profile.admin_b, "x-org"))],
      ["staff_a naming admin_a", () => clients.staff_a.from("activity_log").insert(line(ORG_A, profile.admin_a, "x-actor"))],
      ["admin_a naming nobody", () => clients.admin_a.from("activity_log").insert(line(ORG_A, null, "x-nobody"))],
      ["owner naming admin_a", () => clients.owner.from("activity_log").insert(line(ORG_A, profile.admin_a, "x-owner-actor"))],
      [
        "admin_a backdating a line",
        () => clients.admin_a.from("activity_log").insert(line(ORG_A, profile.admin_a, "x-time", { created_at: "2020-01-01T00:00:00Z" })),
      ],
      ["admin_a choosing an id", () => clients.admin_a.from("activity_log").insert(line(ORG_A, profile.admin_a, "x-id", { id: randomUUID() }))],
      ["admin_a upserting onto line A", () => clients.admin_a.from("activity_log").upsert(line(ORG_A, profile.admin_a, "x-upsert", { id: LINE_A }))],
      ["anon", () => anonClient().from("activity_log").insert(line(ORG_A, null, "x-anon"))],
    ];
    for (const [label, attempt] of refusals) {
      const { error } = await attempt();
      expect(error?.code, label).toBe("42501");
    }
    const { rows } = await db.query(
      "select metadata_json->>'label' as label from public.activity_log where metadata_json->>'run' = $1 and metadata_json->>'label' like 'x-%'",
      [RUN]
    );
    expect(rows, "a refused line was written").toEqual([]);
    expect((await lineRow(LINE_A))?.action).toBe("test.seeded");
  });
});

describe("activity_log — members can't edit or delete", () => {
  it("their organization's lines, their own lines and a broad filter all stay as they were", async () => {
    const watched = [LINE_A, LINE_B, ...Object.values(OWN)];
    const before = new Map<string, Line | undefined>();
    for (const id of watched) before.set(id, await lineRow(id));

    for (const who of MEMBERS) {
      for (const id of [LINE_A, OWN[who]]) {
        const edit = await clients[who]
          .from("activity_log")
          .update({ action: "tampered", actor_user_id: null, created_at: "2020-01-01T00:00:00Z", metadata_json: { tampered: true } })
          .eq("id", id)
          .select("id");
        expect(edit.error?.message ?? null, `${who} edit ${id}`).toBeNull();
        expect(edit.data ?? [], `${who} edited ${id}`).toEqual([]);
        const remove = await clients[who].from("activity_log").delete().eq("id", id).select("id");
        expect(remove.error?.message ?? null, `${who} delete ${id}`).toBeNull();
        expect(remove.data ?? [], `${who} deleted ${id}`).toEqual([]);
      }
      const broadEdit = await clients[who].from("activity_log").update({ action: "tampered" }).eq("organization_id", ORG_OF[who]).select("id");
      expect(broadEdit.data ?? [], `${who} broad edit`).toEqual([]);
      const broadDelete = await clients[who].from("activity_log").delete().eq("organization_id", ORG_OF[who]).select("id");
      expect(broadDelete.data ?? [], `${who} broad delete`).toEqual([]);
    }

    const anonEdit = await anonClient().from("activity_log").update({ action: "tampered" }).eq("id", LINE_A);
    expect(anonEdit.error?.code, "anon edit").toBe("42501");
    const anonDelete = await anonClient().from("activity_log").delete().eq("id", LINE_A);
    expect(anonDelete.error?.code, "anon delete").toBe("42501");

    for (const id of watched) expect(await lineRow(id), `line ${id}`).toEqual(before.get(id));
    const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.activity_log where action = 'tampered'");
    expect(rows[0].n).toBe(0);
  });
});

describe("activity_log — the platform owner keeps edit and delete", () => {
  it("edits a line, then deletes it", async () => {
    const id = randomUUID();
    await seedLine(id, ORG_A, profile.admin_a, "owner-edit");
    const edit = await clients.owner.from("activity_log").update({ action: "test.corrected" }).eq("id", id).select("id");
    expect(edit.error?.message ?? null).toBeNull();
    expect(edit.data ?? []).toHaveLength(1);
    expect((await lineRow(id))?.action).toBe("test.corrected");
    const remove = await clients.owner.from("activity_log").delete().eq("id", id).select("id");
    expect(remove.error?.message ?? null).toBeNull();
    expect(remove.data ?? []).toHaveLength(1);
    expect(await lineRow(id)).toBeUndefined();
  });
});

describe("activity_log — the service role (operator tools) is unchanged", () => {
  it("adds a line with no actor and its own id and time, as the onboarding batch and the restore do, then edits and deletes it", async () => {
    const id = randomUUID();
    const added = await service.from("activity_log").insert({
      id,
      organization_id: ORG_A,
      actor_user_id: null,
      action: "onboarding.batch_applied",
      entity_type: "onboarding_batch",
      entity_id: randomUUID(),
      metadata_json: { run: RUN, label: "service" },
      created_at: STAMP,
    });
    expect(added.error?.message ?? null).toBeNull();
    expect((await lineRow(id))?.created_at.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect((await service.from("activity_log").update({ action: "onboarding.batch_rolled_back" }).eq("id", id)).error).toBeNull();
    expect((await lineRow(id))?.action).toBe("onboarding.batch_rolled_back");
    expect((await service.from("activity_log").delete().eq("id", id)).error).toBeNull();
    expect(await lineRow(id)).toBeUndefined();
  });
});
