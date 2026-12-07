import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getStackConfig } from "../setup/stack";
import { ACTORS, ASSET, ORG_A, QR, anonClient, serviceClient, signInAs, type ActorKey } from "../setup/fixtures";

// Executed — migration 0047 (a machine's history stays as written) against the real local database:
//   - scans and renter acknowledgements: only the platform owner edits or adds one as a signed-in user; the public pages
//     (anon) still add them;
//   - submissions: signed-in users change only the status, the owner included; a member adds only staff submissions,
//     which the insert trigger attributes to them;
//   - rentals: signed-in users set only the return fields, the renter label and the reference; a member starts only an
//     active rental in their own name, at the database's time; a returned rental is closed to members; a return names
//     whoever closed it;
//   - the app's own writes and the SECURITY INVOKER flows (outbound, staff return, mark returned and resolve) still work,
//     and the service role still edits anything.
// Every row this file changes is its own (inserted as postgres, removed in afterAll). The rows anon adds on the shared
// public fixture machine are removed by id.

const RUN = randomUUID().slice(0, 8);

// Machines of ORG_A (private), each for one part of the story.
const H = {
  main: randomUUID(), // a QR row, a scan, an acknowledgement, a public submission and a returned rental
  activeEdit: randomUUID(), // an active rental: refused edits
  activeClose: randomUUID(), // an active rental: staff close it as the app does
  start: randomUUID(), // no rental: a member starts one
  owner: randomUUID(), // no rental: the owner starts one naming someone else
  outbound: randomUUID(), // start_outbound_rental, then complete_staff_return
  resolve: randomUUID(), // an active rental and a renter's return: mark_return_and_resolve
} as const;

const QR_MAIN = randomUUID();
const ROW = {
  scan: randomUUID(),
  ack: randomUUID(),
  sub: randomUUID(),
  returned: randomUUID(),
  activeEdit: randomUUID(),
  activeClose: randomUUID(),
  resolveSession: randomUUID(),
  renterReturn: randomUUID(),
} as const;
// Added by anon on the shared public machine; removed by id.
const ON_PUBLIC = { scan: randomUUID(), ack: randomUUID(), sub: randomUUID() } as const;

const TEMPLATE = { p_template_key: "mini_excavator_skid_steer", p_template_version: "2026-07-2" } as const;

const clients = {} as Record<ActorKey, SupabaseClient>;
const profile = {} as Record<"owner" | "admin_a" | "staff_a", string>;
let db: Client;
let service: SupabaseClient;

async function row(table: string, id: string): Promise<Record<string, unknown> | undefined> {
  return (await db.query(`select * from public.${table} where id = $1`, [id])).rows[0];
}

type Outcome = { code: string | null; message: string | null; count: number | null };

async function update(client: SupabaseClient, table: string, id: string, values: Record<string, unknown>): Promise<Outcome> {
  const { error, count } = await client.from(table).update(values, { count: "exact" }).eq("id", id);
  return { code: error?.code ?? null, message: error?.message ?? null, count };
}

async function insert(client: SupabaseClient, table: string, values: Record<string, unknown>): Promise<Outcome> {
  const { error } = await client.from(table).insert(values);
  return { code: error?.code ?? null, message: error?.message ?? null, count: null };
}

/** A column the caller may not set: the privilege check refuses the whole statement. */
function deniedColumn(outcome: Outcome, label: string) {
  expect(outcome.code, label).toBe("42501");
  expect(outcome.message, label).toMatch(/permission denied/);
}

/** A row the rules refuse to write. */
function deniedRow(outcome: Outcome, label: string) {
  expect(outcome.code, label).toBe("42501");
  expect(outcome.message, label).toMatch(/row-level security/);
}

const nowIso = () => new Date().toISOString();

beforeAll(async () => {
  service = serviceClient();
  db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();

  for (const actor of ["owner", "admin_a", "staff_a"] as const) {
    const { rows } = await db.query<{ id: string }>(
      `select p.id from public.profiles p join auth.users u on u.id = p.auth_user_id where u.email = $1`,
      [ACTORS[actor].email]
    );
    if (rows.length !== 1) throw new Error(`no profile for ${actor}`);
    profile[actor] = rows[0].id;
  }

  await db.query("begin");
  try {
    for (const [i, id] of Object.values(H).entries()) {
      await db.query(
        `insert into public.assets (id, organization_id, asset_code, asset_name, category, public_status)
         values ($1, $2, $3, $4, 'Trailer', 'private')`,
        [id, ORG_A, `HR-${RUN}-${i}`, `History guard ${i}`]
      );
    }
    await db.query(
      `insert into public.qr_links (id, organization_id, asset_id, short_code, public_url, status)
       values ($1, $2, $3, $4, $5, 'disabled')`,
      [QR_MAIN, ORG_A, H.main, `hr-${RUN}`, `http://localhost:3000/t/hr-${RUN}`]
    );
    await db.query(`insert into public.scan_events (id, organization_id, asset_id, qr_link_id) values ($1, $2, $3, $4)`, [
      ROW.scan,
      ORG_A,
      H.main,
      QR_MAIN,
    ]);
    await db.query(
      `insert into public.asset_acknowledgements (id, organization_id, asset_id, name, statement)
       values ($1, $2, $3, 'Renter', 'I read the safety notes.')`,
      [ROW.ack, ORG_A, H.main]
    );
    await db.query(
      `insert into public.form_submissions (id, organization_id, asset_id, form_type, submitted_by_name, submission_data_json)
       values ($1, $2, $3, 'damage_report', 'Renter', '{"what": "A dent on the left fender"}')`,
      [ROW.sub, ORG_A, H.main]
    );
    await db.query(
      `insert into public.asset_rental_sessions (id, organization_id, asset_id, status, returned_at, returned_by_profile_id)
       values ($1, $2, $3, 'returned', now(), $4)`,
      [ROW.returned, ORG_A, H.main, profile.staff_a]
    );
    for (const [session, asset] of [
      [ROW.activeEdit, H.activeEdit],
      [ROW.activeClose, H.activeClose],
      [ROW.resolveSession, H.resolve],
    ]) {
      await db.query(
        `insert into public.asset_rental_sessions (id, organization_id, asset_id, status, created_by_profile_id)
         values ($1, $2, $3, 'active', $4)`,
        [session, ORG_A, asset, profile.admin_a]
      );
      await db.query(`update public.assets set active_rental_session_id = $1 where id = $2`, [session, asset]);
    }
    // A renter's return on the active rental (as the public form adds it; the trigger binds it to the rental).
    await db.query(
      `insert into public.form_submissions (id, organization_id, asset_id, form_type, submitted_by_name, submission_data_json)
       values ($1, $2, $3, 'return_checklist', 'Renter', '{"damage_observed": "no", "accessories_returned": "yes"}')`,
      [ROW.renterReturn, ORG_A, H.resolve]
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  for (const actor of ["owner", "admin_a", "staff_a"] as const) {
    clients[actor] = await signInAs(actor);
  }
});

afterAll(async () => {
  await db.query("begin");
  try {
    await db.query("delete from public.assets where id = any($1)", [Object.values(H)]);
    await db.query("delete from public.scan_events where id = $1", [ON_PUBLIC.scan]);
    await db.query("delete from public.asset_acknowledgements where id = $1", [ON_PUBLIC.ack]);
    await db.query("delete from public.form_submissions where id = $1", [ON_PUBLIC.sub]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
});

describe("editing history (0047)", () => {
  it("members can't edit a scan or a renter acknowledgement; the owner still can", async () => {
    const scan = await row("scan_events", ROW.scan);
    const ack = await row("asset_acknowledgements", ROW.ack);
    for (const actor of ["admin_a", "staff_a"] as const) {
      expect(await update(clients[actor], "scan_events", ROW.scan, { device_type: "edited" }), actor).toMatchObject({
        code: null,
        count: 0,
      });
      expect(
        await update(clients[actor], "asset_acknowledgements", ROW.ack, { statement: "I never read anything." }),
        actor
      ).toMatchObject({ code: null, count: 0 });
    }
    expect(await row("scan_events", ROW.scan)).toEqual(scan);
    expect(await row("asset_acknowledgements", ROW.ack)).toEqual(ack);

    expect(await update(clients.owner, "scan_events", ROW.scan, { device_type: "owner fix" })).toMatchObject({ count: 1 });
    expect(await update(clients.owner, "asset_acknowledgements", ROW.ack, { name: "Owner fix" })).toMatchObject({
      count: 1,
    });
    await db.query("update public.scan_events set device_type = null where id = $1", [ROW.scan]);
    await db.query("update public.asset_acknowledgements set name = 'Renter' where id = $1", [ROW.ack]);
  });

  it("members and the owner change a submission's status, and nothing else", async () => {
    const before = await row("form_submissions", ROW.sub);
    const contentEdits: [string, unknown][] = [
      ["submission_data_json", { what: "Nothing happened" }],
      ["submitted_by_name", "Someone else"],
      ["submitted_by_email", "someone@example.com"],
      ["submitted_by_phone", "555-0100"],
      ["media_urls", ["org/elsewhere.png"]],
      ["form_type", "support_request"],
      ["submission_origin", "staff"],
      ["submitted_by_profile_id", profile.staff_a],
      ["rental_session_id", ROW.returned],
      ["created_at", "2020-01-01T00:00:00Z"],
      ["asset_id", H.start],
      ["inspection_template_key", "made_up"],
    ];
    for (const actor of ["admin_a", "staff_a", "owner"] as const) {
      expect(await update(clients[actor], "form_submissions", ROW.sub, { status: "reviewed" }), actor).toMatchObject({
        code: null,
        count: 1,
      });
      for (const [column, value] of contentEdits) {
        deniedColumn(await update(clients[actor], "form_submissions", ROW.sub, { [column]: value }), `${actor} ${column}`);
      }
    }
    await db.query("update public.form_submissions set status = 'new' where id = $1", [ROW.sub]);
    expect(await row("form_submissions", ROW.sub)).toEqual(before);
  });

  it("a member closes an active rental as the app does, in their own name", async () => {
    const { data, error } = await clients.staff_a
      .from("asset_rental_sessions")
      .update({ status: "returned", returned_at: nowIso(), returned_by_profile_id: profile.staff_a })
      .eq("id", ROW.activeClose)
      .eq("status", "active")
      .select("id")
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toEqual({ id: ROW.activeClose });
    expect(await row("asset_rental_sessions", ROW.activeClose)).toMatchObject({
      status: "returned",
      returned_by_profile_id: profile.staff_a,
    });
  });

  it("nobody rewrites an active rental's start, machine or creator, and a return can't name someone else", async () => {
    const before = await row("asset_rental_sessions", ROW.activeEdit);
    const fixed: [string, unknown][] = [
      ["started_at", "2020-01-01T00:00:00Z"],
      ["asset_id", H.start],
      ["created_by_profile_id", profile.staff_a],
      ["organization_id", ORG_A],
      ["created_at", "2020-01-01T00:00:00Z"],
    ];
    for (const actor of ["admin_a", "staff_a", "owner"] as const) {
      for (const [column, value] of fixed) {
        deniedColumn(await update(clients[actor], "asset_rental_sessions", ROW.activeEdit, { [column]: value }), `${actor} ${column}`);
      }
    }
    deniedRow(
      await update(clients.staff_a, "asset_rental_sessions", ROW.activeEdit, {
        status: "returned",
        returned_at: nowIso(),
        returned_by_profile_id: profile.admin_a,
      }),
      "staff_a names admin_a as returner"
    );
    expect(await row("asset_rental_sessions", ROW.activeEdit)).toEqual(before);

    // Still allowed on an active rental: the renter label and the reference (start_outbound_rental fills them).
    expect(
      await update(clients.staff_a, "asset_rental_sessions", ROW.activeEdit, { renter_label: "Corrected label" })
    ).toMatchObject({ code: null, count: 1 });
  });

  it("a returned rental is closed to members; the owner can still correct it", async () => {
    const before = await row("asset_rental_sessions", ROW.returned);
    for (const actor of ["admin_a", "staff_a"] as const) {
      expect(await update(clients[actor], "asset_rental_sessions", ROW.returned, { status: "active" }), actor).toMatchObject({
        code: null,
        count: 0,
      });
      expect(
        await update(clients[actor], "asset_rental_sessions", ROW.returned, { renter_label: "Rewritten" }),
        actor
      ).toMatchObject({ code: null, count: 0 });
    }
    expect(await row("asset_rental_sessions", ROW.returned)).toEqual(before);

    expect(await update(clients.owner, "asset_rental_sessions", ROW.returned, { renter_label: "Owner fix" })).toMatchObject({
      code: null,
      count: 1,
    });
  });
});

describe("adding history (0047)", () => {
  it("members can't add a scan or an acknowledgement; the public pages and the owner still can", async () => {
    for (const actor of ["admin_a", "staff_a"] as const) {
      deniedRow(
        await insert(clients[actor], "scan_events", { organization_id: ORG_A, asset_id: H.main, qr_link_id: QR_MAIN }),
        `${actor} scan`
      );
      deniedRow(
        await insert(clients[actor], "asset_acknowledgements", {
          organization_id: ORG_A,
          asset_id: H.main,
          name: "Made up",
          statement: "I read the safety notes.",
        }),
        `${actor} acknowledgement`
      );
    }

    const anon = anonClient();
    expect(
      await insert(anon, "scan_events", { id: ON_PUBLIC.scan, organization_id: ORG_A, asset_id: ASSET.A_PUBLIC, qr_link_id: QR.A })
    ).toMatchObject({ code: null });
    expect(
      await insert(anon, "asset_acknowledgements", {
        id: ON_PUBLIC.ack,
        organization_id: ORG_A,
        asset_id: ASSET.A_PUBLIC,
        name: "Renter",
        statement: "I read the safety notes.",
      })
    ).toMatchObject({ code: null });
    expect(await row("scan_events", ON_PUBLIC.scan)).toBeDefined();
    expect(await row("asset_acknowledgements", ON_PUBLIC.ack)).toBeDefined();

    expect(
      await insert(clients.owner, "scan_events", { organization_id: ORG_A, asset_id: H.main, qr_link_id: QR_MAIN })
    ).toMatchObject({ code: null });
    expect(
      await insert(clients.owner, "asset_acknowledgements", {
        organization_id: ORG_A,
        asset_id: H.main,
        name: "Owner entry",
        statement: "I read the safety notes.",
      })
    ).toMatchObject({ code: null });
    const counts = await db.query<{ scans: string; acks: string }>(
      `select (select count(*) from public.scan_events where asset_id = $1) as scans,
              (select count(*) from public.asset_acknowledgements where asset_id = $1) as acks`,
      [H.main]
    );
    expect(counts.rows[0]).toEqual({ scans: "2", acks: "2" });
  });

  it("a member adds only a staff submission, which names them; the public form and the owner still add a renter's", async () => {
    for (const actor of ["admin_a", "staff_a"] as const) {
      deniedRow(
        await insert(clients[actor], "form_submissions", {
          organization_id: ORG_A,
          asset_id: H.main,
          form_type: "damage_report",
          submitted_by_name: "Made-up renter",
          submission_data_json: { what: "A scratch that never happened" },
        }),
        `${actor} renter report`
      );
    }

    const staffNote = randomUUID();
    expect(
      await insert(clients.staff_a, "form_submissions", {
        id: staffNote,
        organization_id: ORG_A,
        asset_id: H.main,
        form_type: "support_request",
        submission_origin: "staff",
        submitted_by_profile_id: profile.admin_a,
        submitted_by_name: "Staff note",
      })
    ).toMatchObject({ code: null });
    expect(await row("form_submissions", staffNote)).toMatchObject({
      submission_origin: "staff",
      submitted_by_profile_id: profile.staff_a,
    });

    expect(
      await insert(anonClient(), "form_submissions", {
        id: ON_PUBLIC.sub,
        organization_id: ORG_A,
        asset_id: ASSET.A_PUBLIC,
        form_type: "support_request",
        submitted_by_name: "Renter",
      })
    ).toMatchObject({ code: null });
    expect(await row("form_submissions", ON_PUBLIC.sub)).toMatchObject({ submission_origin: "public" });

    const ownerEntry = randomUUID();
    expect(
      await insert(clients.owner, "form_submissions", {
        id: ownerEntry,
        organization_id: ORG_A,
        asset_id: H.main,
        form_type: "support_request",
        submitted_by_name: "Entered by Mulemark",
      })
    ).toMatchObject({ code: null });
    expect(await row("form_submissions", ownerEntry)).toMatchObject({ submission_origin: "public" });
  });

  it("a member starts only an active rental in their own name, at the database's time", async () => {
    const base = { organization_id: ORG_A, asset_id: H.start, rental_reference: `R-${RUN}`, renter_label: "Renter" };
    deniedRow(
      await insert(clients.staff_a, "asset_rental_sessions", { ...base, status: "active", created_by_profile_id: profile.admin_a }),
      "names someone else"
    );
    deniedRow(
      await insert(clients.staff_a, "asset_rental_sessions", { ...base, status: "returned", created_by_profile_id: profile.staff_a }),
      "already returned"
    );
    deniedColumn(
      await insert(clients.staff_a, "asset_rental_sessions", {
        ...base,
        status: "active",
        created_by_profile_id: profile.staff_a,
        started_at: "2020-01-01T00:00:00Z",
      }),
      "backdated"
    );
    deniedColumn(
      await insert(clients.staff_a, "asset_rental_sessions", {
        ...base,
        status: "active",
        created_by_profile_id: profile.staff_a,
        returned_at: nowIso(),
      }),
      "with a return time"
    );

    // The app's own insert (lib/rentals/actions.ts startRentalSession).
    const { data, error } = await clients.staff_a
      .from("asset_rental_sessions")
      .insert({ ...base, status: "active", created_by_profile_id: profile.staff_a })
      .select("id")
      .single();
    expect(error).toBeNull();
    const started = await db.query<{ fresh: boolean }>(
      `select abs(extract(epoch from (now() - started_at))) < 60 as fresh from public.asset_rental_sessions where id = $1`,
      [(data as { id: string }).id]
    );
    expect(started.rows[0].fresh).toBe(true);

    // The owner keeps the power to record a rental for someone else.
    expect(
      await insert(clients.owner, "asset_rental_sessions", {
        organization_id: ORG_A,
        asset_id: H.owner,
        status: "active",
        created_by_profile_id: profile.admin_a,
      })
    ).toMatchObject({ code: null });
  });
});

describe("the app's flows still work (0047)", () => {
  it("staff start a rental with an outbound inspection, then complete its return", async () => {
    const baseline = randomUUID();
    const outbound = await clients.staff_a.rpc("start_outbound_rental", {
      p_asset_id: H.outbound,
      p_submission_id: baseline,
      p_created_at: nowIso(),
      p_reference: `OUT-${RUN}`,
      p_renter_label: "Renter",
      p_submitted_by: "Staff A",
      p_data: { schema_version: 2 },
      p_media: [],
      ...TEMPLATE,
    });
    expect(outbound.error).toBeNull();
    expect(outbound.data).toBe("session_created");
    const session = (
      await db.query<{ id: string; status: string; created_by_profile_id: string }>(
        `select id, status, created_by_profile_id from public.asset_rental_sessions where asset_id = $1`,
        [H.outbound]
      )
    ).rows;
    expect(session).toHaveLength(1);
    expect(session[0]).toMatchObject({ status: "active", created_by_profile_id: profile.staff_a });
    expect(await row("form_submissions", baseline)).toMatchObject({
      submission_origin: "staff",
      submitted_by_profile_id: profile.staff_a,
      rental_session_id: session[0].id,
    });

    const staffReturn = randomUUID();
    const done = await clients.staff_a.rpc("complete_staff_return", {
      p_asset_id: H.outbound,
      p_expected_session_id: session[0].id,
      p_submission_id: staffReturn,
      p_created_at: nowIso(),
      p_status: "resolved",
      p_submitted_by_name: "Staff A",
      p_submitted_by_email: ACTORS.staff_a.email,
      p_data: { schema_version: 2, flags: { damage_observed: "no", accessories_missing: false } },
      p_media: [],
      ...TEMPLATE,
    });
    expect(done.error).toBeNull();
    expect((done.data as { result: string }).result).toBe("completed");
    expect(await row("asset_rental_sessions", session[0].id)).toMatchObject({
      status: "returned",
      returned_by_profile_id: profile.staff_a,
    });
    expect(await row("form_submissions", staffReturn)).toMatchObject({
      submission_origin: "staff",
      submitted_by_profile_id: profile.staff_a,
    });
  });

  it("staff mark a renter's return returned and resolved", async () => {
    const { data, error } = await clients.staff_a.rpc("mark_return_and_resolve", { p_submission_id: ROW.renterReturn });
    expect(error).toBeNull();
    expect(data).toBe("returned");
    expect(await row("asset_rental_sessions", ROW.resolveSession)).toMatchObject({
      status: "returned",
      returned_by_profile_id: profile.staff_a,
    });
    expect(await row("form_submissions", ROW.renterReturn)).toMatchObject({ status: "resolved" });
  });

  it("the service role still edits anything", async () => {
    const edits: [string, string, Record<string, unknown>][] = [
      ["form_submissions", ROW.sub, { submitted_by_name: "Operator fix" }],
      ["scan_events", ROW.scan, { device_type: "operator fix" }],
      ["asset_acknowledgements", ROW.ack, { statement: "Operator fix." }],
      ["asset_rental_sessions", ROW.returned, { started_at: "2026-01-01T00:00:00Z" }],
    ];
    for (const [table, id, values] of edits) {
      expect(await update(service, table, id, values), table).toMatchObject({ code: null, count: 1 });
    }
  });
});

describe("catalog (0047)", () => {
  const POLICIES: Record<string, string> = {
    scan_events_update_owner_only: "UPDATE",
    scan_events_insert_owner_only: "INSERT",
    asset_acknowledgements_update_owner_only: "UPDATE",
    asset_acknowledgements_insert_owner_only: "INSERT",
    form_submissions_insert_staff_only: "INSERT",
    asset_rental_sessions_insert_own: "INSERT",
    asset_rental_sessions_update_open: "UPDATE",
  };

  it("has the seven restrictive rules, for signed-in users only", async () => {
    const { rows } = await db.query<{ policyname: string; permissive: string; cmd: string; roles: string }>(
      `select policyname, permissive, cmd, array_to_string(roles, ',') as roles
         from pg_policies where schemaname = 'public' and policyname = any($1)`,
      [Object.keys(POLICIES)]
    );
    expect(rows).toHaveLength(7);
    for (const r of rows) {
      expect(r, r.policyname).toMatchObject({ permissive: "RESTRICTIVE", cmd: POLICIES[r.policyname], roles: "authenticated" });
    }
  });

  it("lets signed-in users set only the allowed columns; anon and the service role keep theirs", async () => {
    const can = async (role: string, table: string, column: string, privilege: string): Promise<boolean> =>
      (
        await db.query<{ ok: boolean }>("select has_column_privilege($1, $2, $3, $4) as ok", [
          role,
          `public.${table}`,
          column,
          privilege,
        ])
      ).rows[0].ok;
    const columns = async (table: string): Promise<string[]> =>
      (
        await db.query<{ column_name: string }>(
          "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1",
          [table]
        )
      ).rows.map((r) => r.column_name);

    for (const column of await columns("form_submissions")) {
      expect(await can("authenticated", "form_submissions", column, "UPDATE"), `submission ${column}`).toBe(column === "status");
      expect(await can("authenticated", "form_submissions", column, "INSERT"), `submission insert ${column}`).toBe(true);
    }
    const rentalUpdate = ["status", "returned_at", "returned_by_profile_id", "renter_label", "rental_reference"];
    const rentalInsert = ["organization_id", "asset_id", "status", "rental_reference", "renter_label", "created_by_profile_id"];
    for (const column of await columns("asset_rental_sessions")) {
      expect(await can("authenticated", "asset_rental_sessions", column, "UPDATE"), `rental ${column}`).toBe(
        rentalUpdate.includes(column)
      );
      expect(await can("authenticated", "asset_rental_sessions", column, "INSERT"), `rental insert ${column}`).toBe(
        rentalInsert.includes(column)
      );
      expect(await can("anon", "asset_rental_sessions", column, "INSERT"), `anon rental ${column}`).toBe(false);
    }

    const table = async (role: string, name: string, privilege: string): Promise<boolean> =>
      (await db.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) as ok", [role, `public.${name}`, privilege]))
        .rows[0].ok;
    for (const name of ["form_submissions", "asset_rental_sessions", "scan_events", "asset_acknowledgements"]) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        expect(await table("service_role", name, privilege), `service_role ${privilege} ${name}`).toBe(true);
      }
    }
    for (const name of ["form_submissions", "scan_events", "asset_acknowledgements"]) {
      expect(await table("anon", name, "INSERT"), `anon INSERT ${name}`).toBe(true);
      expect(await table("authenticated", name, "INSERT"), `authenticated INSERT ${name}`).toBe(true);
    }
    expect(await table("authenticated", "scan_events", "UPDATE")).toBe(true); // the owner's; the rules keep members out
    expect(await table("authenticated", "asset_acknowledgements", "UPDATE")).toBe(true);
  });
});
