import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";

import { REPO, count, db, runToolAsync, serviceClient, tempRoot } from "./support";
// The synthetic package generator (fictional data only).
import { generateBatch } from "../../scripts/onboarding/synthetic.mjs";

// Engineering Phase E4B — the onboarding batch, end to end on the LOCAL stack with SYNTHETIC packages, through the
// real CLI (`node scripts/onboarding/batch.mjs --target=local …`): preflight, plan, an interrupted apply and its
// resume, review, report, a retry that creates nothing, a changed list with an approved update and a customer edit,
// two applies at once, the wrong organization, a plan shortfall, rollback, two tenants, and timed runs at 25, 100 and
// 250 machines. Measurements go to qa-artifacts/onboarding/measurements.json (not committed).

type Run = { status: number | null; out: string; ms: number };

/** The real CLI as its own process (secrets stripped from its environment), timed. */
async function onboard(args: string[]): Promise<Run> {
  const started = Date.now();
  const { status, out } = await runToolAsync("scripts/onboarding/batch.mjs", ["--target=local", ...args]);
  return { status, out, ms: Date.now() - started };
}

const ROOT = tempRoot("onboarding");
const measurements: Record<string, unknown>[] = [];
let client: pg.Client;

type Org = { id: string; company: string };

/** This run's organizations: new ids and slugs every run, so a re-run never meets the last one's rows. */
const RUN = randomUUID().slice(0, 6);
const created: string[] = [];

async function createOrg(company: string, assetLimit: number | null): Promise<Org> {
  const id = randomUUID();
  const slug = `${company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${RUN}`;
  const { error } = await serviceClient().from("organizations").insert({
    id,
    name: company,
    slug,
    status: "active",
    plan_key: assetLimit === null ? "custom" : "standard",
    asset_limit: assetLimit,
    support_phone: "604-555-0100",
    support_email: "rentals@example.com",
  });
  if (error) throw new Error(`creating ${company} failed: ${error.message}`);
  created.push(id);
  return { id, company };
}

function planFile(batchDir: string): string {
  const dir = path.join(batchDir, "check");
  const plans = readdirSync(dir).filter((f) => /^plan-v\d+\.json$/.test(f)).sort((a, b) => Number(a.slice(6, -5)) - Number(b.slice(6, -5)));
  return path.join(dir, plans.at(-1)!);
}

type PlanForCounts = { assets: { reasons: { code: string }[] }[]; organization_reasons: unknown[] };
/**
 * Machines with something for a person to settle, beyond the page review every templated page gets by design
 * ("page-seeded": the text is a category template, draft only), which is counted on its own.
 */
const exceptionsOf = (plan: PlanForCounts) => ({
  machines: plan.assets.filter((a) => a.reasons.some((r) => r.code !== "page-seeded")).length,
  organization: plan.organization_reasons.length,
  pagesToPrepare: plan.assets.filter((a) => a.reasons.some((r) => r.code === "page-seeded")).length,
});

const orgCounts = async (orgId: string) => ({
  assets: await count(client, "select count(*)::int as n from public.assets where organization_id = $1", [orgId]),
  publicAssets: await count(client, "select count(*)::int as n from public.assets where organization_id = $1 and public_status <> 'private'", [orgId]),
  pages: await count(client, "select count(*)::int as n from public.equipment_pages where organization_id = $1", [orgId]),
  publishedPages: await count(client, "select count(*)::int as n from public.equipment_pages where organization_id = $1 and is_published", [orgId]),
  qr: await count(client, "select count(*)::int as n from public.qr_links where organization_id = $1", [orgId]),
  documents: await count(client, "select count(*)::int as n from public.documents where organization_id = $1", [orgId]),
  covers: await count(client, "select count(*)::int as n from public.assets where organization_id = $1 and cover_image_url is not null", [orgId]),
  tenantFiles: await count(client, "select count(*)::int as n from public.content_files where organization_id = $1", [orgId]),
});

beforeAll(async () => {
  client = await db();
});

afterAll(async () => {
  mkdirSync(path.join(REPO, "qa-artifacts/onboarding"), { recursive: true });
  writeFileSync(path.join(REPO, "qa-artifacts/onboarding/measurements.json"), `${JSON.stringify({ at: new Date().toISOString(), measurements }, null, 2)}\n`);
  // This run's synthetic organizations go (their rows cascade); tenant files stay until the next local reset.
  try {
    await client.query("delete from public.organizations where id = any($1::uuid[])", [created]);
  } catch (error) {
    console.warn(`the synthetic organizations were left in the local database: ${(error as Error).message}`);
  }
  await client.end();
});

describe("a 25-machine messy batch: preflight, plan, interrupted apply, resume, review, report", () => {
  let org: Org;
  let batchDir: string;
  let injected: { kind: string; path?: string; created?: boolean | null }[];
  // Machine time per step, and the operator's decisions (counted), for docs/phase-e/E4B_REHEARSAL.md.
  const messy: Record<string, unknown> = { scenario: "25 messy (reuse)" };

  beforeAll(async () => {
    org = await createOrg("Synthetic Rentals 25", 100);
    let summary: { injected: typeof injected };
    ({ batchDir, summary } = await generateBatch({ out: ROOT, company: org.company, assets: 25, shape: "reuse", dirty: true, seed: 25, list: "csv" }));
    injected = summary.injected;
  });

  it("refuses to freeze a photo whose name hides its extension, until the operator removes it", async () => {
    const hostile = injected.find((x) => x.kind === "bidi-file-name" && x.created === true);
    if (!hostile?.path) return; // this file system refused the name when the package was generated
    const refused = await onboard(["preflight", org.company, `--root=${ROOT}`, `--org=${org.id}`]);
    expect(refused.status, refused.out).toBe(1);
    expect(refused.out).toMatch(/REFUSED: inbox\\ holds an entry the check refuses/);
    expect(existsSync(path.join(batchDir, "package"))).toBe(false);
    rmSync(path.join(batchDir, ...hostile.path.split("/")));
  });

  it("preflight writes the report and the one customer email, and writes nothing to the database", async () => {
    const before = await orgCounts(org.id);
    const run = await onboard(["preflight", org.company, `--root=${ROOT}`, `--org=${org.id}`]);
    expect(run.status, run.out).toBe(0);
    messy.preflightMs = run.ms;
    expect(existsSync(path.join(batchDir, "check", "report.html"))).toBe(true);
    expect(existsSync(path.join(batchDir, "package", "v1", "package.json"))).toBe(true);
    expect(await orgCounts(org.id)).toEqual(before);
    const html = readFileSync(path.join(batchDir, "check", "report.html"), "utf8");
    // Counts, never a percentage, in what a person reads (not the stylesheet's widths or a URL's %20).
    const visible = html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
    expect(visible).not.toMatch(/\d+\s?%(?![0-9A-Fa-f]{2})/);
    expect(html).toMatch(/Automation cannot certify/);
  });

  it("plan is reproducible, and an apply stopped partway resumes without duplicates", async () => {
    const first = await onboard(["plan", org.company, `--root=${ROOT}`]);
    expect(first.status, first.out).toBe(0);
    const file = planFile(batchDir);
    const hash = /plan sha256 ([0-9a-f]{64})/.exec(first.out)?.[1];
    const again = await onboard(["plan", org.company, `--root=${ROOT}`]);
    expect(/plan sha256 ([0-9a-f]{64})/.exec(again.out)?.[1]).toBe(hash);

    const stopped = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`, "--fail-after=8"]);
    expect(stopped.status, stopped.out).toBe(2);
    const mid = await orgCounts(org.id);
    expect(mid.assets).toBeGreaterThan(0);

    const resumed = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`]);
    expect([0, 3], resumed.out).toContain(resumed.status);
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const after = await orgCounts(org.id);
    expect(after.assets).toBe(plan.counts.create);
    expect(after.publicAssets).toBe(0);
    expect(after.publishedPages).toBe(0);
    expect(after.qr).toBe(0);
    Object.assign(messy, {
      injectedProblems: injected.length,
      plan: plan.counts,
      states: plan.review_state,
      exceptions: exceptionsOf(plan),
      planMs: first.ms,
      applyMs: stopped.ms + resumed.ms,
      covers: after.covers,
    });
  });

  it("review approves a model group's manual; apply then links it to every machine of the group", async () => {
    const plan = JSON.parse(readFileSync(planFile(batchDir), "utf8"));
    const withManual = plan.models.filter((m: { manual: { kind: string } }) => m.manual.kind !== "none");
    let reviewMs = 0;
    for (const m of withManual) {
      const r = await onboard(["review", org.company, `--root=${ROOT}`, `--model=${m.model_key}`, "--approve", "--reviewer=Synthetic Reviewer"]);
      expect(r.status, r.out).toBe(0);
      reviewMs += r.ms;
    }
    const linked = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]);
    expect(linked.status, linked.out).toBe(0);
    expect((await orgCounts(org.id)).documents).toBe(plan.documents.length);
    const report = await onboard(["report", org.company, `--root=${ROOT}`]);
    expect(report.status, report.out).toBe(0);
    expect(report.out).toMatch(/machine checks: \d+ pass, 0 fail/);
    Object.assign(messy, {
      groupsReviewed: withManual.length,
      reviewMs,
      linkMs: linked.ms,
      documentsLinked: plan.documents.length,
      reportMs: report.ms,
      machineChecks: /machine checks: (\d+) pass/.exec(report.out)?.[1] ?? null,
    });
  });

  it("a retry creates nothing twice", async () => {
    const before = await orgCounts(org.id);
    const files = await count(client, "select count(*)::int as n from public.content_files");
    const again = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]);
    expect(again.status, again.out).toBe(0);
    expect(await orgCounts(org.id)).toEqual(before);
    expect(await count(client, "select count(*)::int as n from public.content_files")).toBe(files);
  });

  it("refuses another organization for this batch folder", async () => {
    const other = await createOrg("Synthetic Other", 100);
    const run = await onboard(["plan", org.company, `--root=${ROOT}`, `--org=${other.id}`]);
    expect(run.status).toBe(2);
    expect(run.out).toMatch(/is for organization/);
  });

  it("an approved plan for one organization never applies to another", async () => {
    const plan = JSON.parse(readFileSync(planFile(batchDir), "utf8"));
    const forged = path.join(batchDir, "check", "forged-plan.json");
    writeFileSync(forged, JSON.stringify({ ...plan, organization: { ...plan.organization, id: "00000000-0000-4000-8000-000000000000" } }));
    const run = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${forged}`]);
    expect(run.status).toBe(1);
    expect(run.out).toMatch(/differs from the plan computed now/);
  });

  it("rollback lists what it would remove and keeps anything a person changed", async () => {
    const someone = await client.query<{ id: string; asset_code: string }>(
      "select id, asset_code from public.assets where organization_id = $1 order by asset_code limit 1",
      [org.id]
    );
    await client.query("update public.assets set asset_name = asset_name || ' (edited)' where id = $1", [someone.rows[0].id]);
    const dry = await onboard(["rollback", org.company, `--root=${ROOT}`]);
    expect(dry.status, dry.out).toBe(0);
    expect(dry.out).toMatch(/keeps 1 \(.*edited after the batch/);
    const file = path.join(batchDir, "check", "rollback-plan.json");
    const done = await onboard(["rollback", org.company, `--root=${ROOT}`, "--apply", `--approved-plan=${file}`]);
    expect(done.status, done.out).toBe(0);
    const left = await orgCounts(org.id);
    expect(left.assets).toBe(1);
    expect(left.documents).toBeLessThanOrEqual(1);
  });

  afterAll(() => {
    measurements.push(messy);
  });

  it("a rollback made by mistake is undone by applying the same plan again, as a new version", async () => {
    const file = planFile(batchDir);
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const again = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`]);
    expect(again.status, again.out).toBe(0);
    expect(again.out).toMatch(/batch v2: applied/);
    const after = await orgCounts(org.id);
    expect(after.assets).toBe(plan.counts.create);
    expect(after.documents).toBe(plan.documents.length);
    expect(after.publicAssets).toBe(0);
    expect(after.qr).toBe(0);
    // The machine the rollback kept still has the person's edit; the closed version stays as history.
    expect(await count(client, "select count(*)::int as n from public.assets where organization_id = $1 and asset_name like '% (edited)'", [org.id])).toBe(1);
    const versions = await client.query("select version, status from public.onboarding_batches where organization_id = $1 order by version", [org.id]);
    expect(versions.rows).toEqual([
      { version: 1, status: "rolled_back" },
      { version: 2, status: "applied" },
    ]);
    const report = await onboard(["report", org.company, `--root=${ROOT}`]);
    expect(report.status, report.out).toBe(0);
    expect(report.out).toMatch(/batch v2 applied/);
    expect(report.out).toMatch(/machine checks: \d+ pass, 0 fail/);
  });
});

describe("limits and concurrency", () => {
  it("a tag shortfall against the plan stops the whole batch, with the numbers", async () => {
    const org = await createOrg("Synthetic Rentals Small Plan", 2);
    const { batchDir } = await generateBatch({ out: ROOT, company: org.company, assets: 25, shape: "reuse", dirty: false, seed: 2, list: "csv" });
    const pre = await onboard(["preflight", org.company, `--root=${ROOT}`, `--org=${org.id}`]);
    expect(pre.status, pre.out).toBe(0);
    expect(pre.out).toMatch(/STOPS THE BATCH: This batch needs \d+ new tags; the plan covers 2 more/);
    const plan = await onboard(["plan", org.company, `--root=${ROOT}`]);
    const apply = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]);
    expect(plan.status).toBe(0);
    expect(apply.status).toBe(1);
    expect(apply.out).toMatch(/organization blockers stop this batch/);
    expect((await orgCounts(org.id)).assets).toBe(0);
  });

  it("two applies at once: one holds the lease, nothing is created twice", async () => {
    const org = await createOrg("Synthetic Rentals Race", 200);
    const { batchDir } = await generateBatch({ out: ROOT, company: org.company, assets: 25, shape: "many", dirty: false, seed: 9, list: "xlsx" });
    expect((await onboard(["plan", org.company, `--root=${ROOT}`, `--org=${org.id}`])).status).toBe(0);
    const file = planFile(batchDir);
    const [a, b] = await Promise.all([
      onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`]),
      onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`]),
    ]);
    const statuses = [a.status, b.status];
    expect(statuses.some((s) => s === 0 || s === 3), `${a.out}\n---\n${b.out}`).toBe(true);
    const plan = JSON.parse(readFileSync(file, "utf8"));
    expect((await orgCounts(org.id)).assets).toBe(plan.counts.create);
    // Whatever the loser hit, a final apply completes the batch.
    const finish = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`]);
    expect([0, 3]).toContain(finish.status);
  });
});

describe("two tenants with the same tool", () => {
  it("keeps each organization's machines and files to itself", async () => {
    const a = await createOrg("Synthetic Tenant A", 100);
    const b = await createOrg("Synthetic Tenant B", 100);
    for (const org of [a, b]) {
      const { batchDir } = await generateBatch({ out: ROOT, company: org.company, assets: 25, shape: "reuse", dirty: false, seed: 42, list: "csv" });
      expect((await onboard(["plan", org.company, `--root=${ROOT}`, `--org=${org.id}`])).status).toBe(0);
      const applied = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${planFile(batchDir)}`]);
      expect([0, 3], applied.out).toContain(applied.status);
    }
    const leaks = await count(
      client,
      `select count(*)::int as n from public.onboarding_batch_items i join public.onboarding_batches b on b.id = i.batch_id
        where i.organization_id <> b.organization_id`
    );
    expect(leaks).toBe(0);
    const crossDocs = await count(
      client,
      `select count(*)::int as n from public.documents d join public.content_revisions r on r.id = d.content_revision_id
        where r.scope = 'tenant' and r.organization_id <> d.organization_id`
    );
    expect(crossDocs).toBe(0);
    // Identical bytes in two tenants are two files, one per organization.
    const ca = await orgCounts(a.id);
    const cb = await orgCounts(b.id);
    expect(ca.assets).toBe(cb.assets);
    expect(ca.tenantFiles).toBe(cb.tenantFiles);
  });
});

describe("scale (timed; synthetic and clean)", () => {
  for (const [assets, shape, limit] of [
    [100, "reuse", 200],
    [250, "many", null],
  ] as const) {
    it(`${assets} machines, ${shape === "reuse" ? "model-reuse-heavy" : "many models"}`, async () => {
      const org = await createOrg(`Synthetic Rentals ${assets} ${shape}`, limit);
      const generated = await generateBatch({ out: ROOT, company: org.company, assets, shape, dirty: false, seed: assets, list: "csv" });
      const pre = await onboard(["preflight", org.company, `--root=${ROOT}`, `--org=${org.id}`]);
      expect(pre.status, pre.out).toBe(0);
      const plan = await onboard(["plan", org.company, `--root=${ROOT}`]);
      const file = planFile(generated.batchDir);
      const apply = await onboard(["apply", org.company, `--root=${ROOT}`, `--approved-plan=${file}`]);
      expect([0, 3], apply.out).toContain(apply.status);
      const planJson = JSON.parse(readFileSync(file, "utf8"));
      const after = await orgCounts(org.id);
      expect(after.assets).toBe(planJson.counts.create);
      expect(after.qr).toBe(0);
      const uploaded = /uploaded_bytes (\d+)/.exec(apply.out)?.[1];
      measurements.push({
        scenario: `${assets} ${shape}`,
        machines: planJson.counts.machines,
        models: planJson.counts.models,
        exceptions: exceptionsOf(planJson),
        documentsWaitingForReview: Number(/documents_waiting_for_review (\d+)/.exec(apply.out)?.[1] ?? 0),
        preflightMs: pre.ms,
        planMs: plan.ms,
        applyMs: apply.ms,
        uploadedBytes: uploaded ? Number(uploaded) : null,
        packageBytes: generated.summary?.files?.bytes ?? null,
        covers: after.covers,
        tenantFiles: after.tenantFiles,
      });
    }, 900_000);
  }
});
