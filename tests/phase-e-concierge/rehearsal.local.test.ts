import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { warningText } from "@/lib/launch/snapshot";
import { resolvePublicEquipment } from "@/lib/public/resolve";
import { recordScan } from "@/lib/scan/record";

import { decodeSvg } from "../../scripts/lib/qr-decode.mjs";
import { decodeRaster } from "../../scripts/lib/qr-raster-decode.mjs";
import { readRuns } from "../../scripts/lib/run-log.mjs";
import { generateBatch } from "../../scripts/onboarding/synthetic.mjs";
import { ASSET_COLUMNS, LAYOUT, MODEL_COLUMNS, TABS } from "../../scripts/phase-e/intake/field-mapping.mjs";
import { readWorkbook } from "../../scripts/phase-e/intake/read.mjs";
import { editWorkbook } from "../../scripts/phase-e/intake/test-helpers.mjs";
import { readVerification, verificationXlsx } from "../../scripts/phase-e/intake/trackers.mjs";
import { REPO, anonClient, count, db, runToolAsync, serviceClient, signIn, tempRoot } from "../phase-e-local/support";

// Engineering Phase E5B — the three-day concierge service, rehearsed end to end on the LOCAL stack with SYNTHETIC
// packages, through the real commands (onboard:check and the batch CLI, each as its own process; no SQL shortcut for
// any batch step):
//  - the messy batch (25 machines, --concierge): two customer correction rounds through the workbook (the plain package
//    with the same seed is the customer's answer key), one machine left out for now (ASSETS › This batch), Mulemark's
//    own Day 1 items, the wrong manual and the dead link caught at the group review and corrected as package v2, a
//    missing photo accepted as a warning, one correction after approval (v1 partly released, v2 for that machine), one
//    proof scan, and a SIMULATED pilot verification sheet (the stage stays at 10: only a REAL sheet counts);
//  - the matrix: 25, 100 and 250 machines, each with high model reuse and with high variety: check → preflight → plan →
//    apply stopped on purpose and resumed → every model group reviewed → report → launch → a fictional local
//    Administrator approves through the app's own function → release stopped on purpose and resumed → tag files made
//    twice (identical). A batch whose model groups don't fit the build days launches its proposed first subset first,
//    then the rest as a second version, so the versions record the included and excluded machines.
// `status` is checked after each step. Each run ends with: one code per released machine that wants a tag and none for
// a held one, no duplicate code, the anonymous lookup, and the SVG and PNG files decoded to their exact URLs (all of
// them at 25 machines, a sample at 100 and 250). Observed measurements only go to
// qa-artifacts/onboarding/concierge/rehearsal.json (not committed); docs/phase-e/E5B_REHEARSAL.md writes them up.

type Run = { status: number | null; out: string; ms: number };
type Workbook = import("exceljs").Workbook;
type Cell = import("exceljs").Cell;

const ROOT = tempRoot("concierge");
const RUN = randomUUID().slice(0, 6);
const PASSWORD = `${randomUUID()}Aa1!`;
const OPERATOR = "Synthetic Operator";
const REVIEWER = "Synthetic Reviewer";
const OUT = path.join(REPO, "qa-artifacts", "onboarding", "concierge");
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

let client: pg.Client;
let service: SupabaseClient;
const createdOrgs: string[] = [];
const createdUsers: string[] = [];

// ------------------------------------------------------------------------------------------------ the real commands

async function tool(script: string, args: string[]): Promise<Run> {
  const started = Date.now();
  const { status, out } = await runToolAsync(script, args);
  return { status, out, ms: Date.now() - started };
}
const batchCli = (args: string[]): Promise<Run> => tool("scripts/onboarding/batch.mjs", ["--target=local", ...args]);
const kitCli = (args: string[]): Promise<Run> => tool("scripts/phase-e/intake/onboard.mjs", args);

// ------------------------------------------------------------------------------------------------ measurements

type Step = { step: string; ms: number; exit: number | null };
type StageSeen = { after: string; stage: number; owner: string; message: string | null };
type Measured = { name: string; machines: number; shape: string; seed: number; steps: Step[]; stages: StageSeen[]; [key: string]: unknown };
const scenarios: Measured[] = [];

function measured(name: string, machines: number, shape: string, seed: number): Measured {
  const m: Measured = { name, machines, shape, seed, steps: [], stages: [] };
  scenarios.push(m);
  return m;
}

/** Run one command, record its wall time and exit code, and require one of the expected exit codes. */
async function step(m: Measured, name: string, run: Promise<Run>, expected: (number | null)[] = [0]): Promise<Run> {
  const r = await run;
  m.steps.push({ step: name, ms: r.ms, exit: r.status });
  expect(expected, `${m.name} · ${name} exited ${r.status}\n${r.out.slice(-4000)}`).toContain(r.status);
  return r;
}

type StageJson = { stage: number; key: string; owner: string; next: string; message: string | null; notes: string[] };

/** `status --json` for the batch, recorded after a step. */
async function stageAfter(m: Measured, company: string, after: string): Promise<StageJson> {
  const r = await batchCli(["status", company, `--root=${ROOT}`, "--json"]);
  expect(r.status, r.out).toBe(0);
  const line = r.out.split(/\r?\n/).find((l) => l.trim().startsWith("{"));
  expect(line, r.out).toBeTruthy();
  const s = JSON.parse(line!) as StageJson;
  m.stages.push({ after, stage: s.stage, owner: s.owner, message: s.message });
  return s;
}

/** The batch's own run log, by command: runs, total and longest machine time (as each command measured itself). */
function runLogSummary(batchDir: string): Record<string, { runs: number; ms: number; max_ms: number }> {
  const out: Record<string, { runs: number; ms: number; max_ms: number }> = {};
  for (const r of readRuns(batchDir) as { tool: string; command: string; ms: number }[]) {
    if (r.command === "status") continue;
    const key = `${r.tool}:${r.command}`;
    const s = (out[key] ??= { runs: 0, ms: 0, max_ms: 0 });
    s.runs++;
    s.ms += r.ms;
    s.max_ms = Math.max(s.max_ms, r.ms);
  }
  return out;
}

/** The newest frozen package: files, total bytes, unique bytes (by SHA-256), photos and documents. */
function packageMeasure(batchDir: string) {
  const root = path.join(batchDir, "package");
  const versions = readdirSync(root).filter((d) => /^v\d+$/.test(d)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const doc = JSON.parse(readFileSync(path.join(root, versions.at(-1)!, "package.json"), "utf8")) as { files: { path: string; role: string; bytes: number; sha256: string }[] };
  const unique = new Map(doc.files.map((f) => [f.sha256, f.bytes]));
  return {
    versions: versions.length,
    files: doc.files.length,
    bytes: doc.files.reduce((n, f) => n + f.bytes, 0),
    unique_bytes: [...unique.values()].reduce((n, b) => n + b, 0),
    photos: doc.files.filter((f) => /\.(jpe?g|png|heic|webp)$/i.test(f.path) && /photos\//i.test(f.path)).length,
    documents: doc.files.filter((f) => /\.pdf$/i.test(f.path)).length,
  };
}

// ------------------------------------------------------------------------------------------------ the local stack

type Person = { client: SupabaseClient; profileId: string; email: string };

async function person(orgId: string, name: string): Promise<Person> {
  const email = `customer-admin-${RUN}-${randomUUID().slice(0, 4)}@concierge.synthetic.test`;
  const { data, error } = await service.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !data.user) throw new Error(`creating a synthetic user failed: ${error?.message}`);
  createdUsers.push(data.user.id);
  const profileId = randomUUID();
  await client.query("insert into public.profiles (id, auth_user_id, organization_id, name, email, role, status) values ($1, $2, $3, $4, $5, 'customer_admin', 'active')", [
    profileId,
    data.user.id,
    orgId,
    name,
    email,
  ]);
  return { client: await signIn(email, PASSWORD), profileId, email };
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

type Plan = {
  counts: Record<string, number>;
  tags: { requested: number };
  assets: { code: string; action: string; target_id: string; model_key: string | null; tag: { kind: string } }[];
  models: { item_key: string; model_key: string; asset_codes: string[]; manual: { kind: string; url?: string; package_path?: string; sha256?: string } }[];
};

function planFile(batchDir: string): string {
  const dir = path.join(batchDir, "check");
  const plans = readdirSync(dir)
    .filter((f) => /^plan-v\d+\.json$/.test(f))
    .sort((a, b) => Number(a.slice(6, -5)) - Number(b.slice(6, -5)));
  return path.join(dir, plans.at(-1)!);
}
const readPlan = (batchDir: string): Plan => JSON.parse(readFileSync(planFile(batchDir), "utf8")) as Plan;

type Review = { id: string; version: number; label: string; status: string; content_sha256: string; included_count: number; excluded: { code: string; reason: string; why: string }[] };
async function latest(org: string): Promise<Review> {
  const { rows } = await client.query<Review>(
    "select id, version, label, status, content_sha256, included_count, excluded from public.launch_reviews where organization_id = $1 order by version desc limit 1",
    [org]
  );
  return rows[0];
}

type Item = {
  asset_id: string;
  asset_code: string;
  tag_kind: string;
  state: string;
  warnings: string[];
  snapshot_warnings: string[] | null;
  release_status: string | null;
  short_code: string | null;
};
async function items(reviewId: string): Promise<Item[]> {
  const { rows } = await client.query<Item>(
    "select asset_id, asset_code, tag_kind, state, warnings, snapshot->'warnings' as snapshot_warnings, release_status, short_code from public.launch_review_items where review_id = $1 order by ordinal",
    [reviewId]
  );
  return rows;
}

async function approve(admin: Person, review: Review): Promise<void> {
  const r = await admin.client.rpc("launch_approve", {
    p_review_id: review.id,
    p_content_sha256: review.content_sha256,
    p_typed_name: "Synthetic Approver",
    p_typed_title: "Operations Manager",
    p_checked: true,
  });
  expect(r.error, JSON.stringify(r.error)).toBeNull();
}

const held = (assetId: string) => count(client, "select count(*)::int as n from public.launch_holds where asset_id = $1 and released_at is null", [assetId]);

/** Stored bytes for the organization: covers (and any not attached: leftovers of retries), its own content files, documents. */
async function storageMeasure(org: string) {
  const one = async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows[0] as Record<string, string | number>;
  const coverLike = `org/${org}/asset/%`;
  const covers = await one(
    "select count(*)::int as n, coalesce(sum((metadata->>'size')::bigint), 0)::bigint as bytes from storage.objects where bucket_id = 'public-assets' and name like $1",
    [coverLike]
  );
  const unattached = await one(
    `select count(*)::int as n from storage.objects o
      where o.bucket_id = 'public-assets' and o.name like $1
        and not exists (select 1 from public.assets a where a.organization_id = $2 and position(o.name in coalesce(a.cover_image_url, '')) > 0)`,
    [coverLike, org]
  );
  const own = await one("select count(*)::int as n, coalesce(sum(byte_size), 0)::bigint as bytes from public.content_files where organization_id = $1", [org]);
  const docs = await one(
    `select count(*)::int as n, count(distinct d.content_revision_id)::int as revisions,
            count(*) filter (where r.delivery = 'link')::int as linked, count(*) filter (where r.delivery = 'hosted')::int as hosted
       from public.documents d left join public.content_revisions r on r.id = d.content_revision_id
      where d.organization_id = $1`,
    [org]
  );
  const revisions = await one(
    `select count(*)::int as n, count(*) filter (where not exists (select 1 from public.documents d where d.content_revision_id = r.id))::int as unlinked
       from public.content_revisions r where r.organization_id = $1`,
    [org]
  );
  const library = await one(
    `select count(distinct r.source_file_id)::int as n from public.documents d join public.content_revisions r on r.id = d.content_revision_id
      where d.organization_id = $1 and r.scope = 'library' and r.source_file_id is not null`,
    [org]
  );
  return {
    cover_objects: Number(covers.n),
    cover_bytes: Number(covers.bytes),
    cover_objects_unattached: Number(unattached.n),
    tenant_content_files: Number(own.n),
    tenant_content_bytes: Number(own.bytes),
    documents: Number(docs.n),
    documents_hosted: Number(docs.hosted),
    documents_linked: Number(docs.linked),
    distinct_revisions: Number(docs.revisions),
    tenant_revisions: Number(revisions.n),
    tenant_revisions_unlinked: Number(revisions.unlinked),
    library_files_used: Number(library.n),
    machines: await count(client, "select count(*)::int as n from public.assets where organization_id = $1", [org]),
  };
}

/**
 * The publication checks: one code per released machine that wants a tag and none otherwise, nothing held has a code,
 * no duplicate code, the anonymous lookup for a sample, and each tag file decoded (SVG and PNG) to its exact URL.
 */
async function publicationCheck(m: Measured, org: string, batchDir: string, all: boolean) {
  expect((await client.query("select short_code from public.qr_links where organization_id = $1 group by short_code having count(*) > 1", [org])).rows).toEqual([]);
  expect((await client.query("select asset_id from public.qr_links where organization_id = $1 group by asset_id having count(*) > 1", [org])).rows).toEqual([]);
  const versions = (await client.query<{ id: string; label: string }>("select id, label from public.launch_reviews where organization_id = $1 order by version", [org])).rows;
  const released: Item[] = [];
  for (const v of versions) {
    for (const i of await items(v.id)) {
      if (i.release_status !== "released") continue;
      released.push(i);
      const codes = (await client.query<{ short_code: string }>("select short_code from public.qr_links where asset_id = $1", [i.asset_id])).rows.map((r) => r.short_code);
      if (i.tag_kind === "new") expect(codes, i.asset_code).toEqual([i.short_code]);
      else expect(codes, i.asset_code).toEqual([]);
      expect(await held(i.asset_id), i.asset_code).toBe(0);
    }
  }
  const stillHeld = (await client.query<{ asset_id: string }>("select asset_id from public.launch_holds where organization_id = $1 and released_at is null", [org])).rows;
  for (const h of stillHeld) {
    expect(await count(client, "select count(*)::int as n from public.qr_links where asset_id = $1", [h.asset_id])).toBe(0);
    expect(await count(client, "select count(*)::int as n from public.assets where id = $1 and public_status = 'private'", [h.asset_id])).toBe(1);
  }

  // The tag files of each released version.
  const tagged = released.filter((i) => i.tag_kind === "new");
  const byCode = new Map(tagged.map((i) => [i.short_code, i]));
  let decodedSvg = 0;
  let decodedPng = 0;
  let resolved = 0;
  const tagDirs: { label: string; rows: number; files: number; bytes: number }[] = [];
  const tagsRoot = path.join(batchDir, "tags");
  for (const dirName of existsSync(tagsRoot) ? readdirSync(tagsRoot).filter((d) => d.startsWith("TEST-")) : []) {
    const dir = path.join(tagsRoot, dirName);
    const manifest = JSON.parse(readFileSync(path.join(dir, "TEST-manifest.json"), "utf8")) as { rows: { short_code: string; url: string; svg_file: string; png_file: string; matrix_sha256: string }[] };
    const files = readdirSync(dir);
    tagDirs.push({ label: dirName, rows: manifest.rows.length, files: files.length, bytes: files.reduce((n, f) => n + statSync(path.join(dir, f)).size, 0) });
    const sample = all ? manifest.rows : manifest.rows.filter((_, i) => i % Math.max(1, Math.floor(manifest.rows.length / 10)) === 0).slice(0, 10);
    for (const row of sample) {
      expect(row.url.endsWith(`/t/${row.short_code}`), row.url).toBe(true);
      expect(byCode.has(row.short_code), row.short_code).toBe(true);
      const grids = decodeSvg(readFileSync(path.join(dir, row.svg_file), "utf8")) as { result: { ok: boolean; text?: string } }[];
      expect(grids.some((g) => g.result.ok && g.result.text === row.url), row.svg_file).toBe(true);
      decodedSvg++;
      const raw = await sharp(readFileSync(path.join(dir, row.png_file))).raw().toBuffer({ resolveWithObject: true });
      const png = decodeRaster({ width: raw.info.width, height: raw.info.height, channels: raw.info.channels, data: raw.data }) as { result: { ok: boolean; text?: string }; matrixSha256: string };
      expect(png.result, row.png_file).toMatchObject({ ok: true, text: row.url });
      expect(png.matrixSha256).toBe(row.matrix_sha256);
      decodedPng++;
      const found = await resolvePublicEquipment(anonClient(), row.short_code);
      expect(found?.assetId, row.short_code).toBe(byCode.get(row.short_code)!.asset_id);
      resolved++;
    }
  }
  expect(tagDirs.reduce((n, t) => n + t.rows, 0)).toBe(tagged.length);
  m.publication = { versions: versions.length, released: released.length, tagged: tagged.length, held: stillHeld.length, decoded_svg: decodedSvg, decoded_png: decodedPng, resolved, duplicates: 0 };
  m.tag_files = tagDirs;
}

/** Run `tags` twice: the same files, byte for byte. */
async function tagsTwice(m: Measured, company: string, batchDir: string, label: string): Promise<void> {
  await step(m, `tags ${label}`, batchCli(["tags", company, `--root=${ROOT}`]));
  const dir = path.join(batchDir, "tags", `TEST-${label}`);
  const hashes = () => Object.fromEntries(readdirSync(dir).map((f) => [f, sha256(readFileSync(path.join(dir, f)))]));
  const before = hashes();
  await step(m, `tags ${label} again`, batchCli(["tags", company, `--root=${ROOT}`]));
  expect(hashes()).toEqual(before);
}

// ------------------------------------------------------------------------------------------------ the workbook

const assetCol = (key: string) => ASSET_COLUMNS.findIndex((f: { key: string }) => f.key === key) + 1;
const modelCol = (key: string) => MODEL_COLUMNS.findIndex((f: { key: string }) => f.key === key) + 1;
const text = (cell: Cell) => String(cell.value ?? "").trim();

type Answer =
  | { tab: "CALL SHEET"; from: string; to: string | null }
  | { tab: "ASSETS"; code: string; nth?: number; key: string; to: string | null }
  | { tab: "MODELS"; model: string; key: string; to: string | null };

/** Type answers into the setup workbook, as the operator does from the customer's reply. */
async function answer(batchDir: string, answers: Answer[]): Promise<void> {
  const file = path.join(batchDir, "setup-workbook.xlsx");
  const next = await editWorkbook(readFileSync(file), (wb: Workbook) => {
    for (const a of answers) {
      if (a.tab === "CALL SHEET") {
        const ws = wb.getWorksheet(TABS.company)!;
        const hits: Cell[] = [];
        ws.eachRow((row) => row.eachCell((cell) => void (text(cell) === a.from && hits.push(cell))));
        expect(hits.length, `CALL SHEET "${a.from}"`).toBe(1);
        hits[0].value = a.to;
      } else if (a.tab === "ASSETS") {
        const ws = wb.getWorksheet(TABS.assets)!;
        const rows: number[] = [];
        for (let r = LAYOUT.firstDataRow; r <= ws.rowCount; r++) if (text(ws.getCell(r, assetCol("asset.code"))) === a.code) rows.push(r);
        const r = rows[a.nth ?? 0];
        expect(r, `ASSETS ${a.code}`).toBeTruthy();
        ws.getCell(r, assetCol(a.key)).value = a.to;
      } else {
        const ws = wb.getWorksheet(TABS.models)!;
        let row = 0;
        for (let r = LAYOUT.firstDataRow; r <= ws.rowCount; r++) if (text(ws.getCell(r, modelCol("model.name"))) === a.model) row = r;
        expect(row, `MODELS ${a.model}`).toBeGreaterThan(0);
        ws.getCell(row, modelCol(a.key)).value = a.to;
      }
    }
  });
  writeFileSync(file, next);
}

type Intake = {
  company: { values: Record<string, string | null> };
  people: { row: number; values: Record<string, string | null> }[];
  assets: { row: number; values: Record<string, string | null> }[];
  models: { row: number; values: Record<string, string | null> }[];
};
const intakeOf = async (batchDir: string): Promise<Intake> => (await readWorkbook(readFileSync(path.join(batchDir, "setup-workbook.xlsx")), { file: "setup-workbook.xlsx" })) as Intake;

type CheckRun = {
  items: { customer: number; mulemark: number; warnings: number };
  summary: { total: number; leftOut: number; inBatch: number; draftImportable: number };
  questions_email_version: number | null;
  received_email: string | null;
  target_date: string | null;
  first_subset: { fits: boolean; subset: { model: string; machines: number }[]; subset_machines: number; total_machines: number; estimate_minutes: number; capacity_minutes: number } | null;
  left_out: string[];
};
const checkRun = (batchDir: string): CheckRun => JSON.parse(readFileSync(path.join(batchDir, "check", "run.json"), "utf8")) as CheckRun;
const checkFile = (batchDir: string, name: string) => readFileSync(path.join(batchDir, "check", name), "utf8");
const questionCount = (email: string) => (email.match(/^\d+\. /gm) ?? []).length;

// ------------------------------------------------------------------------------------------------ setup

beforeAll(async () => {
  client = await db();
  service = serviceClient();
});

afterAll(async () => {
  mkdirSync(OUT, { recursive: true });
  const git = (args: string[]) => spawnSync("git", args, { cwd: REPO, encoding: "utf8" }).stdout?.trim() ?? "";
  const ran = scenarios.filter((s) => s.steps.length);
  const result = { at: new Date().toISOString(), commit: git(["rev-parse", "HEAD"]), clean: git(["status", "--porcelain"]) === "", node: process.version, platform: process.platform, scenarios: ran };
  writeFileSync(path.join(OUT, "rehearsal.json"), `${JSON.stringify(result, null, 2)}\n`);
  try {
    await client.query("delete from public.profiles where auth_user_id = any($1::uuid[])", [createdUsers]);
    for (const id of createdUsers) await service.auth.admin.deleteUser(id);
    await client.query("delete from public.organizations where id = any($1::uuid[])", [createdOrgs]);
  } catch (error) {
    console.warn(`synthetic rehearsal rows were left in the local database: ${(error as Error).message}`);
  }
  await client.end();
});

// ------------------------------------------------------------------------------------------------ the messy batch

describe("the messy concierge batch: 25 machines, every correction rehearsed", () => {
  const company = "Synthetic Concierge Rentals";
  const SEED = 7;
  const m = measured("25 messy (concierge)", 25, "many", SEED);
  let org: string;
  let batchDir: string;
  let twinDir: string;
  let admin: Person;
  let injected: Record<string, unknown>[];
  const inj = (kind: string) => injected.find((x) => x.kind === kind) as Record<string, string>;

  beforeAll(async () => {
    org = await createOrg(company, 40);
    ({ batchDir } = await generateBatch({ out: ROOT, company, assets: 25, shape: "many", seed: SEED, list: "csv", concierge: true }));
    // The customer's answer key: the same package without the injected problems.
    ({ batchDir: twinDir } = await generateBatch({ out: path.join(ROOT, "twin"), company, assets: 25, shape: "many", seed: SEED, list: "csv" }));
    injected = JSON.parse(readFileSync(path.join(batchDir, "synthetic-summary.json"), "utf8")).injected;
    expect(injected.map((x) => x.kind)).toEqual([
      "wrong-manual",
      "unavailable-link",
      "applicability-unsure",
      "serial-needed",
      "missing-photo",
      "ambiguous-model",
      "duplicate-code",
      "invalid-person-email",
      "invalid-approver-email",
      "invalid-unit-support",
    ]);
    admin = await person(org, "Synthetic Approver");
  });

  it("before Day 0: two correction rounds through the workbook, one machine left out for now, then the received email", async () => {
    expect((await stageAfter(m, company, "list in inbox")).stage).toBe(2);

    // The first check: six questions, in the one consolidated email.
    await step(m, "check 1", kitCli(["check", company, `--root=${ROOT}`]));
    const first = checkRun(batchDir);
    expect(first.items.customer).toBe(6);
    expect(first.questions_email_version).toBe(1);
    expect(first.received_email).toBeNull();
    const email1 = checkFile(batchDir, "questions-email.txt");
    expect(questionCount(email1)).toBe(6);
    for (const kind of ["invalid-person-email", "invalid-approver-email"]) expect(email1).toContain(inj(kind).value);
    for (const kind of ["serial-needed", "ambiguous-model", "duplicate-code", "invalid-unit-support"]) expect(email1).toContain(inj(kind).code);
    expect(email1).toContain("Or: leave it out for now.");
    const s1 = await stageAfter(m, company, "check 1");
    expect(s1).toMatchObject({ stage: 4, owner: "customer", message: "check\\questions-email.txt" });

    // The customer's first reply answers four: the two emails, the unit contact (go live without it), the duplicate.
    const twin = await intakeOf(twinDir);
    const mine = await intakeOf(batchDir);
    const dupRows = mine.assets.filter((a) => a.values["asset.code"] === inj("duplicate-code").code).map((a) => a.row);
    expect(dupRows).toHaveLength(2);
    const twinAt = (row: number) => twin.assets.find((a) => a.row === row)!.values;
    const personRow = mine.people.find((p) => p.values["people.email"] === inj("invalid-person-email").value)!.row;
    await answer(batchDir, [
      { tab: "CALL SHEET", from: inj("invalid-approver-email").value, to: twin.company.values["approver.email"] },
      { tab: "CALL SHEET", from: inj("invalid-person-email").value, to: twin.people.find((p) => p.row === personRow)!.values["people.email"] },
      { tab: "ASSETS", code: inj("invalid-unit-support").code, key: "asset.unit_support", to: twinAt(mine.assets.find((a) => a.values["asset.code"] === inj("invalid-unit-support").code)!.row)["asset.unit_support"] },
      { tab: "ASSETS", code: inj("duplicate-code").code, nth: 1, key: "asset.code", to: twinAt(dupRows[1])["asset.code"] },
    ]);
    await step(m, "check 2", kitCli(["check", company, `--root=${ROOT}`]));
    const second = checkRun(batchDir);
    expect(second.items.customer).toBe(2);
    expect(second.questions_email_version).toBe(2);
    const email2 = checkFile(batchDir, "questions-email.txt");
    expect(questionCount(email2)).toBe(2);
    expect(email2).toContain(inj("serial-needed").code);
    expect(email2).toContain(inj("ambiguous-model").code);
    expect((await stageAfter(m, company, "check 2")).stage).toBe(4);

    // The second reply: they don't know that machine's serial yet, so leave it out for now; and the model of the other.
    const unknownRow = mine.assets.find((a) => a.values["asset.code"] === inj("ambiguous-model").code)!.row;
    await answer(batchDir, [
      { tab: "ASSETS", code: inj("serial-needed").code, key: "asset.scope", to: "Leave out for now" },
      { tab: "ASSETS", code: inj("ambiguous-model").code, key: "asset.model", to: twinAt(unknownRow)["asset.model"] },
    ]);
    await step(m, "check 3 (Day 0)", kitCli(["check", company, `--root=${ROOT}`]));
    const third = checkRun(batchDir);
    expect(third.items.customer).toBe(0);
    expect(third.left_out).toEqual([inj("serial-needed").code]);
    expect(third.summary).toMatchObject({ total: 25, leftOut: 1, inBatch: 24 });
    expect(third.target_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const received = checkFile(batchDir, "received-email.txt");
    expect(received).toContain(`As you asked, ${inj("serial-needed").code} is left out for now. Tell us when you'd like it added.`);
    expect(received).toContain("24 machines");
    expect(existsSync(path.join(batchDir, "check", "questions-email.txt"))).toBe(false);
    const s3 = await stageAfter(m, company, "check 3 (Day 0)");
    expect(s3).toMatchObject({ stage: 5, owner: "mulemark", message: "check\\received-email.txt" });
    m.check = {
      rounds: 3,
      questions: [first.items.customer, second.items.customer, third.items.customer],
      questions_email_versions: second.questions_email_version,
      mulemark_items: third.items.mulemark,
      warnings: third.items.warnings,
      left_out: third.left_out,
      target_date: third.target_date,
    };
  });

  it("Day 1: Mulemark's own items, then preflight, plan and an apply stopped on purpose and resumed", async () => {
    const twin = await intakeOf(twinDir);
    const unsure = inj("applicability-unsure").model;
    await answer(batchDir, [
      // Mulemark checks the manual: whether it changes by year or serial (never guessed; the answer key stands in).
      { tab: "MODELS", model: unsure, key: "model.manual_depends", to: twin.models.find((x) => x.values["model.name"] === unsure)!.values["model.manual_depends"] },
      // The photos never came: go live without one for now (a warning the customer approves with the version).
      { tab: "ASSETS", code: inj("missing-photo").code, key: "asset.photo", to: "No photo yet" },
    ]);
    await step(m, "check 4", kitCli(["check", company, `--root=${ROOT}`]));
    const todo = checkFile(batchDir, "to-do.md");
    expect(todo).not.toContain(`${inj("missing-photo").code}: no photos in inbox`);
    expect(todo).not.toContain(`${unsure}: check whether the manual changes by year or serial`);
    expect(todo).toContain("## Left out for now (1)");

    await step(m, "preflight", batchCli(["preflight", company, `--root=${ROOT}`, `--org=${org}`]));
    await step(m, "plan v1", batchCli(["plan", company, `--root=${ROOT}`]));
    const plan = readPlan(batchDir);
    expect(plan.assets.map((a) => a.code)).not.toContain(inj("serial-needed").code);
    expect(plan.assets.filter((a) => a.action === "create")).toHaveLength(24);
    expect((await stageAfter(m, company, "plan v1")).stage).toBe(5);

    const stopped = await step(m, "apply v1 (stopped)", batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`, "--fail-after=8"]), [2]);
    expect(stopped.out).toMatch(/stopping on purpose/);
    expect((await stageAfter(m, company, "apply stopped")).stage).toBe(5);
    await step(m, "apply v1 (resumed)", batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]), [0, 3]);
    expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1", [org])).toBe(24);
    expect(await count(client, "select count(*)::int as n from public.launch_holds where organization_id = $1 and released_at is null", [org])).toBe(24);
    expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1 and asset_code = $2", [org, inj("serial-needed").code])).toBe(0);
    expect((await stageAfter(m, company, "apply resumed")).stage).toBe(6);
  });

  it("Day 2: the group review catches the wrong manual and the dead link; plan v2 keeps the 8 unchanged groups' reviews", async () => {
    const plan = readPlan(batchDir);
    // A person opens each group's manual. Stand-ins for what they see: a file that differs from the right model's (the
    // answer key's), and a link that can't open (.invalid never resolves). No tool compares or fetches these.
    const caught: { model_key: string; why: string }[] = [];
    for (const g of plan.models) {
      if (g.manual.kind === "hosted") {
        const right = path.join(twinDir, ...g.manual.package_path!.split("/"));
        if (existsSync(right) && sha256(readFileSync(right)) !== g.manual.sha256) caught.push({ model_key: g.model_key, why: "wrong manual" });
      } else if (g.manual.kind === "link" && new URL(g.manual.url!).hostname.endsWith(".invalid")) caught.push({ model_key: g.model_key, why: "link can't open" });
    }
    expect(caught.map((c) => c.why).sort()).toEqual(["link can't open", "wrong manual"]);
    const started = Date.now();
    for (const g of plan.models.filter((x) => !caught.some((c) => c.model_key === x.model_key))) {
      await step(m, `review v1 ${g.model_key}`, batchCli(["review", company, `--root=${ROOT}`, `--model=${g.model_key}`, "--approve", `--reviewer=${REVIEWER}`]));
    }
    m.review_v1 = { groups: plan.models.length, reviewed: plan.models.length - caught.length, caught, ms: Date.now() - started };
    const s = await stageAfter(m, company, "review v1 (two groups held)");
    expect(s.stage).toBe(6);
    expect(s.next).toContain(`${plan.models.length - 2} of ${plan.models.length} done`);

    // The corrections: the customer re-sends the right manual file; the maker's working link replaces the dead one.
    const wrong = plan.models.find((g) => g.model_key === caught.find((c) => c.why === "wrong manual")!.model_key)!;
    copyFileSync(path.join(twinDir, ...wrong.manual.package_path!.split("/")), path.join(batchDir, ...wrong.manual.package_path!.split("/")));
    const deadModel = inj("unavailable-link").model;
    const twin = (await intakeOf(twinDir)).models.find((x) => x.values["model.name"] === deadModel)!.values;
    await answer(batchDir, [
      { tab: "MODELS", model: deadModel, key: "model.manual", to: twin["model.manual"] },
      { tab: "MODELS", model: deadModel, key: "model.manual_share", to: twin["model.manual_share"] },
    ]);
    await step(m, "plan v2", batchCli(["plan", company, `--root=${ROOT}`]));
    expect(path.basename(planFile(batchDir))).toBe("plan-v2.json");
    const plan2 = readPlan(batchDir);
    const fixed = plan2.models.find((g) => g.model_key === wrong.model_key)!;
    expect(fixed.manual.sha256).toBe(sha256(readFileSync(path.join(twinDir, ...wrong.manual.package_path!.split("/")))));
    expect(plan2.models.some((g) => g.manual.kind === "link" && new URL(g.manual.url!).hostname.endsWith(".invalid"))).toBe(false);
    expect((await stageAfter(m, company, "plan v2")).stage).toBe(5);

    const applied2 = await step(m, "apply v2", batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]), [0, 3]);
    expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1", [org])).toBe(24);
    // A group's review carries forward when nothing in it changed (E5B finding 4, built after E5B; E5B reviewed all 10
    // again): the 8 untouched groups keep plan v1's review, and only the 2 corrected groups are reviewed again.
    const corrected = caught.map((c) => c.model_key);
    const kept = plan2.models.length - corrected.length;
    expect(applied2.out).toContain(`Carried ${kept} group reviews from plan v1 (nothing in those groups changed).`);
    // The two corrected groups were never reviewed on plan v1 (their review caught the problem), so there is no review
    // to carry: they are simply not reviewed yet. (A reviewed group that changed is "review again": carry.test.ts.)
    const notYet = /Not reviewed yet: (.*)\./.exec(applied2.out)?.[1] ?? "";
    expect(notYet.split(", ").sort()).toEqual([...corrected].sort());
    expect(applied2.out).not.toContain("Review again:");
    const listing = await step(m, "review v2 (list)", batchCli(["review", company, `--root=${ROOT}`]));
    expect(listing.out).toContain(`${kept} of ${plan2.models.length} groups reviewed for this plan (${kept} carried from an earlier plan).`);
    for (const key of corrected) expect(listing.out).toMatch(new RegExp(`^\\[onboard\\] ${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: .* · not reviewed yet\\r?$`, "m"));
    expect((listing.out.match(/\(carried from plan v1\)/g) ?? []).length).toBe(kept);
    const carriedStage = await stageAfter(m, company, "apply v2 (8 reviews carried)");
    expect(carriedStage.stage).toBe(6);
    expect(carriedStage.next).toContain(`${kept} of ${plan2.models.length} done, ${kept} carried from an earlier plan`);
    // The carried groups' manuals are the same files in a new package: approved in the original reviewer's name, and
    // linked on this same apply. Only the two corrected groups' manuals wait for their review.
    expect(await count(client, "select count(*)::int as n from public.content_revisions where organization_id = $1 and review_status = 'approved' and review_note like 'Carried from plan v1%'", [org])).toBeGreaterThan(0);
    const again = Date.now();
    for (const key of corrected) await step(m, `review v2 ${key}`, batchCli(["review", company, `--root=${ROOT}`, `--model=${key}`, "--approve", `--reviewer=${REVIEWER}`]));
    m.review_v2 = { groups: plan2.models.length, carried: kept, reviewed_again: corrected.length, ms: Date.now() - again };
    await step(m, "apply v2 (manuals linked)", batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]));
    await step(m, "report", batchCli(["report", company, `--root=${ROOT}`]));
    const s2 = await stageAfter(m, company, "report");
    expect(s2.stage).toBe(6);
    expect(s2.next).toContain("launch");
  });

  it("Day 3: launch v1 names the machine left out; the Administrator approves; a correction after approval holds one back", async () => {
    await step(m, "launch v1", batchCli(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]));
    const v1 = await latest(org);
    expect(v1).toMatchObject({ version: 1, status: "open", included_count: 24 });
    expect(v1.excluded).toEqual([{ code: inj("serial-needed").code, reason: "requested", why: "left out for now at the customer's request (not drafted)" }]);
    const email3 = checkFile(batchDir, "email-03-v1.txt");
    expect(email3).toContain(v1.label);
    expect(email3).toContain(`${inj("serial-needed").code} (left out at your request)`);
    expect(await stageAfter(m, company, "launch v1")).toMatchObject({ stage: 7, owner: "customer", message: "check\\email-03-v1.txt" });
    const list = await items(v1.id);
    // The missing photo, accepted for now: the stored snapshot carries it, and the approver sees "No photo yet." beside
    // that machine on the launch page (the app's own wording).
    const noPhoto = list.find((i) => i.asset_code === inj("missing-photo").code)!;
    expect(noPhoto.snapshot_warnings).toContain("no_photo");
    expect(warningText("no_photo")).toBe("No photo yet.");
    m.version_warnings = {
      machines_with_notes: list.filter((i) => i.warnings.length || i.snapshot_warnings?.length).length,
      no_photo: list.filter((i) => i.snapshot_warnings?.includes("no_photo")).map((i) => i.asset_code),
    };

    await approve(admin, v1);
    expect((await stageAfter(m, company, "approved v1")).stage).toBe(8);

    // After the approval, the customer asks for one more fix on a machine's page; the operator makes it in the app.
    const corrected = list.filter((i) => i.tag_kind === "new").at(-1)!;
    await client.query("update public.equipment_pages set quick_start_text = coalesce(quick_start_text, '') || ' Check the hitch pin before towing.' where asset_id = $1", [corrected.asset_id]);
    m.corrected_after_approval = corrected.asset_code;

    await step(m, "release v1 (stopped)", batchCli(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, "--fail-after=5"]), [3]);
    expect((await stageAfter(m, company, "release v1 stopped")).stage).toBe(8);
    const resumed = await step(m, "release v1 (resumed)", batchCli(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]), [1]);
    expect(resumed.out).toMatch(/partly released/);
    expect(resumed.out).toContain(`changed since approval, still held: ${corrected.asset_code}`);
    expect(await held(corrected.asset_id)).toBe(1);
    const s9 = await stageAfter(m, company, "release v1 (partly)");
    expect(s9).toMatchObject({ stage: 9, message: "check\\email-04-v1.txt" });
    expect(s9.notes.join(" ")).toContain("changed after approval");
    expect(checkFile(batchDir, "email-04-v1.txt")).toContain(corrected.asset_code);
    await tagsTwice(m, company, batchDir, v1.label);
    expect((await stageAfter(m, company, "tags v1")).stage).toBe(10);
  });

  it("v2 releases the corrected machine; one proof scan; a SIMULATED verification sheet never closes the pilot", async () => {
    await step(m, "launch v2", batchCli(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]));
    const v2 = await latest(org);
    expect(v2).toMatchObject({ version: 2, status: "open", included_count: 1 });
    expect((await items(v2.id)).map((i) => i.asset_code)).toEqual([m.corrected_after_approval]);
    // Email 03 for v2 follows v1: the 23 machines v1 put live stay live, and only the corrected machine changed.
    const email3v2 = checkFile(batchDir, "email-03-v2.txt");
    // The review page and the email agree: the machines v1 put live stay live (E5B finding 9, fixed after E5B).
    expect(email3v2).toMatch(/This version follows v1-[0-9a-f]{8}\. The 23 machines it put live stay live\. What's different:/);
    expect(email3v2).not.toContain("removed");
    expect(email3v2).toContain(`What's different: changed: ${String(m.corrected_after_approval)}.`);
    expect(email3v2).not.toContain("no longer in it");
    const s = await stageAfter(m, company, "launch v2");
    expect(s.stage).toBe(10);
    expect(s.notes.join(" ")).toContain(v2.label);
    await approve(admin, v2);
    await step(m, "release v2", batchCli(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]));
    expect((await stageAfter(m, company, "release v2")).stage).toBe(9);
    await tagsTwice(m, company, batchDir, v2.label);
    expect((await stageAfter(m, company, "tags v2")).stage).toBe(10);

    // One proof scan of a released code: the same anonymous lookup and scan record a phone's scan makes.
    const v1 = (await client.query<{ id: string }>("select id from public.launch_reviews where organization_id = $1 and version = 1", [org])).rows[0];
    const live = (await items(v1.id)).find((i) => i.release_status === "released" && i.short_code)!;
    const found = await resolvePublicEquipment(anonClient(), live.short_code!);
    expect(found?.assetId).toBe(live.asset_id);
    await recordScan(anonClient(), { qrLinkId: found!.qrLinkId, assetId: found!.assetId, organizationId: found!.organizationId }, { userAgent: "Synthetic proof scan", referrer: null, ipHash: null, deviceType: "mobile" });
    expect(await count(client, "select count(*)::int as n from public.scan_events where organization_id = $1", [org])).toBe(1);

    // The pilot verification sheet: SIMULATED (a local batch). Even with every line marked Pass, the stage stays at 10.
    const sheetFile = path.join(batchDir, "check", "pilot-verification.xlsx");
    const sheet = (await readVerification(readFileSync(sheetFile))) as { mode: string; lines: { n: number; result: string | null; by: string | null }[] };
    expect(sheet.mode).toBe("SIMULATED");
    expect(sheet.lines.find((l) => l.n === 8)).toMatchObject({ result: "Pass" });
    const today = new Date().toISOString().slice(0, 10);
    const pass = (evidence: string) => ({ result: "Pass", evidence, by: `${OPERATOR} (simulated)`, on: today });
    const prefill: Record<number, { result: string; evidence: string; by: string | null; on: string | null }> = {
      1: pass("Synthetic Approver active (local)"),
      2: pass("Roles as on the CALL SHEET (local)"),
      3: pass("Support contact as agreed (local)"),
      4: { result: "Not yet", evidence: "No mailbox in a local rehearsal", by: null, on: null },
      5: { result: "Not yet", evidence: "No test report in a local rehearsal", by: null, on: null },
      6: { result: "Not applicable", evidence: "No staging run", by: OPERATOR, on: today },
      7: pass("Versions released as approved (local)"),
      8: pass("Every SVG and PNG decoded (tags command)"),
      9: { result: "Not yet", evidence: "Needs a named person at the customer", by: null, on: null },
      10: { result: "Not yet", evidence: "Needs a person at the machine", by: null, on: null },
      11: pass("email-04-v1 names the machine held back"),
    };
    writeFileSync(sheetFile, await verificationXlsx({ company, version: v2.label, mode: "SIMULATED", prefill }));
    const s10 = await stageAfter(m, company, "verification (SIMULATED)");
    expect(s10.stage).toBe(10);
    expect(s10.notes.join(" ")).toContain("SIMULATED");
    // Lines 9 and 10 typed as passed are still not a REAL sheet: a simulation never closes a physical gate.
    writeFileSync(sheetFile, await verificationXlsx({ company, version: v2.label, mode: "SIMULATED", prefill: { ...prefill, 9: pass("simulated"), 10: pass("simulated") } }));
    expect((await stageAfter(m, company, "verification (SIMULATED, all typed)")).stage).toBe(10);

    await publicationCheck(m, org, batchDir, true);
    m.storage = await storageMeasure(org);
    m.package = packageMeasure(batchDir);
    m.loops = {
      questions_email_versions: (m.check as { questions_email_versions: number }).questions_email_versions,
      check_runs: m.steps.filter((x) => x.step.startsWith("check")).length,
      package_versions: (m.package as { versions: number }).versions,
      plan_versions: readdirSync(path.join(batchDir, "check")).filter((f) => /^plan-v\d+\.json$/.test(f)).length,
      launch_versions: 2,
    };
    m.run_log = runLogSummary(batchDir);
  });
});

// ------------------------------------------------------------------------------------------------ the matrix

const MATRIX = [
  { machines: 25, shape: "reuse", seed: 2501 },
  { machines: 25, shape: "many", seed: 2502 },
  { machines: 100, shape: "reuse", seed: 10001 },
  { machines: 100, shape: "many", seed: 10002 },
  { machines: 250, shape: "reuse", seed: 25001 },
  { machines: 250, shape: "many", seed: 25002 },
] as const;

for (const spec of MATRIX) {
  const variety = spec.shape === "many";
  describe(`${spec.machines} machines, ${variety ? "high variety" : "high model reuse"}`, () => {
    const company = `Synthetic ${spec.machines} ${variety ? "Variety" : "Reuse"} Rentals`;
    const m = measured(`${spec.machines} ${spec.shape}`, spec.machines, spec.shape, spec.seed);
    let org: string;
    let batchDir: string;
    let admin: Person;
    let plan: Plan;
    let run: CheckRun;

    beforeAll(async () => {
      org = await createOrg(company, spec.machines + 20);
      ({ batchDir } = await generateBatch({ out: ROOT, company, assets: spec.machines, shape: spec.shape, seed: spec.seed, list: "csv" }));
      admin = await person(org, "Synthetic Approver");
    });

    it("check, preflight and plan", async () => {
      expect((await stageAfter(m, company, "list in inbox")).stage).toBe(2);
      await step(m, "check", kitCli(["check", company, `--root=${ROOT}`]));
      run = checkRun(batchDir);
      const s = await stageAfter(m, company, "check");
      expect(s.stage).toBe(run.items.customer > 0 ? 4 : 5);
      await step(m, "preflight", batchCli(["preflight", company, `--root=${ROOT}`, `--org=${org}`]));
      await step(m, "plan", batchCli(["plan", company, `--root=${ROOT}`]));
      plan = readPlan(batchDir);
      expect((await stageAfter(m, company, "plan")).stage).toBe(5);
      m.check = { customer_items: run.items.customer, mulemark_items: run.items.mulemark, warnings: run.items.warnings, received_email: Boolean(run.received_email), first_subset: run.first_subset };
      m.plan = { counts: plan.counts, models: plan.models.length, tags: plan.tags.requested, manuals: Object.fromEntries(["hosted", "link", "none"].map((k) => [k, plan.models.filter((g) => g.manual.kind === k).length])) };
      m.package = packageMeasure(batchDir);
    });

    it("apply, stopped on purpose and resumed: nothing is made twice", async () => {
      const creates = plan.assets.filter((a) => a.action === "create").length;
      const failAfter = Math.max(5, Math.floor(spec.machines / 2));
      const stopped = await step(m, "apply (stopped)", batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`, `--fail-after=${failAfter}`]), [2]);
      expect(stopped.out).toMatch(/stopping on purpose/);
      expect((await stageAfter(m, company, "apply stopped")).stage).toBe(5);
      const resumed = await step(m, "apply (resumed)", batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]), [0, 3]);
      expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1", [org])).toBe(creates);
      expect(await count(client, "select count(*)::int as n from public.launch_holds where organization_id = $1 and released_at is null", [org])).toBe(creates);
      expect((await stageAfter(m, company, "apply resumed")).stage).toBe(resumed.status === 0 ? 6 : 6);
      m.apply = { fail_after: failAfter, creates };
    });

    it("every model group reviewed, launched (first subset first when the groups don't fit), approved, released and tagged", async () => {
      // The groups in launch order: a proposed first subset first (the groups with the most machines), then the rest.
      const subset = run.first_subset && !run.first_subset.fits ? new Set(run.first_subset.subset.map((g) => g.model)) : null;
      const modelOf = new Map((await intakeOf(batchDir)).assets.map((a) => [a.values["asset.code"], a.values["asset.model"]]));
      const phases = subset
        ? [plan.models.filter((g) => subset.has(modelOf.get(g.asset_codes[0]) ?? "")), plan.models.filter((g) => !subset.has(modelOf.get(g.asset_codes[0]) ?? ""))]
        : [plan.models];
      expect(phases.flat()).toHaveLength(plan.models.length);
      const reviewMs: number[] = [];
      const versions: Record<string, unknown>[] = [];
      for (const [p, groups] of phases.entries()) {
        for (const g of groups) {
          const r = await step(m, `review ${g.model_key}`, batchCli(["review", company, `--root=${ROOT}`, `--model=${g.model_key}`, "--approve", `--reviewer=${REVIEWER}`]));
          reviewMs.push(r.ms);
        }
        const last = p === phases.length - 1;
        await step(m, `apply (manuals linked, phase ${p + 1})`, batchCli(["apply", company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]), last ? [0] : [0, 3]);
        await step(m, `report (phase ${p + 1})`, batchCli(["report", company, `--root=${ROOT}`]), last ? [0] : [0, 1]);
        if (last && p === 0) {
          const s = await stageAfter(m, company, "reviewed");
          expect(s.stage).toBe(6);
          expect(s.next).toContain("launch");
        }

        await step(m, `launch (phase ${p + 1})`, batchCli(["launch", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]));
        const v = await latest(org);
        expect(v.status).toBe("open");
        const included = (await items(v.id)).map((i) => i.asset_code).sort();
        const expected = groups.flatMap((g) => g.asset_codes).filter((c) => plan.assets.some((a) => a.code === c && a.action === "create")).sort();
        expect(included).toEqual(expected);
        if (phases.length > 1 && p === 0) {
          // The first subset's version records the rest as not included yet (their groups aren't reviewed).
          expect(v.excluded.map((e) => e.code).sort()).toEqual(phases[1].flatMap((g) => g.asset_codes).filter((c) => plan.assets.some((a) => a.code === c && a.action === "create")).sort());
          expect(new Set(v.excluded.map((e) => e.reason))).toEqual(new Set(["finishing"]));
        }
        if (p === 0) expect(await stageAfter(m, company, "launch")).toMatchObject({ stage: 7, message: `check\\email-03-v${v.version}.txt` });
        await approve(admin, v);
        if (p === 0) expect((await stageAfter(m, company, "approved")).stage).toBe(8);

        const failAfter = Math.max(1, Math.floor(included.length / 2));
        await step(m, `release ${v.label} (stopped)`, batchCli(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`, `--fail-after=${failAfter}`]), [3]);
        if (p === 0) expect((await stageAfter(m, company, "release stopped")).stage).toBe(8);
        const released = await step(m, `release ${v.label} (resumed)`, batchCli(["release", company, `--root=${ROOT}`, `--operator=${OPERATOR}`]));
        expect(released.out).toMatch(/released ·|: released/);
        const after = await items(v.id);
        expect(after.every((i) => i.release_status === "released"), after.filter((i) => i.release_status !== "released").map((i) => i.asset_code).join(", ")).toBe(true);
        expect(existsSync(path.join(batchDir, "check", `email-04-v${v.version}.txt`))).toBe(true);
        await tagsTwice(m, company, batchDir, v.label);
        expect((await stageAfter(m, company, `tags ${v.label}`)).stage).toBe(10);
        versions.push({ label: v.label, included: included.length, excluded: v.excluded.length, new_tags: after.filter((i) => i.tag_kind === "new").length, release_fail_after: failAfter });
      }
      const sorted = [...reviewMs].sort((a, b) => a - b);
      m.review = { groups: plan.models.length, ms: reviewMs.reduce((n, x) => n + x, 0), median_ms: sorted[Math.floor(sorted.length / 2)], max_ms: sorted.at(-1) };
      m.versions = versions;
    });

    it("publication: one code per tagged machine, none for a held one, every decoded file and lookup exact", async () => {
      await publicationCheck(m, org, batchDir, spec.machines <= 25);
      m.storage = await storageMeasure(org);
      m.run_log = runLogSummary(batchDir);
    });
  });
}
