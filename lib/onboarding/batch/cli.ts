/**
 * Engineering Phase E4B: the onboarding batch commands (loaded by scripts/onboarding/batch.mjs AFTER its target guard).
 *
 *   preflight  freeze the package, run every check, write the reports              (reads only)
 *   enrich     suggest manuals for models without one; --accept / --reject             (local files only)
 *   plan       the plan for approval: check\plan-v<k>.json                              (reads only)
 *   apply      create the drafts from an approved plan, in chunks; run again to resume
 *   review     a model group's checklist; --approve records the human review
 *   report     the batch QA report with machine checks
 *   time       log hands-on minutes per activity (check\time-log.jsonl)
 *   status     where the batch stands: one of 12 stages, who owns the next step, the draft to send (reads only)
 *   abort      stop a running apply at its next chunk
 *   rollback   remove this batch's untouched drafts (dry run first; --apply with an approved rollback plan)
 *
 * The launch (E5A, docs/phase-e/LAUNCH_APPROVAL.md; lib/onboarding/batch/launch.ts):
 *   launch     prepare the next launch version for the customer's review: check\launch-v<k>.html, check\email-03-v<k>.txt
 *   release    release the approved version (pages go live; one code per machine that wants a tag); run again to resume.
 *              When it finishes: check\email-04-v<k>.txt (go-live, from what was released) and the two go-live sheets
 *              in to-send\
 *   tags       the tag manifest and artwork (SVG + PNG, each decoded to the exact URL); creates nothing in the database.
 *              Once the artwork is ready: the tag order (tags\<version>\tag-order-<version>.xlsx) and the pilot
 *              verification sheet (check\pilot-verification.xlsx), each written once and then left to people
 *
 * Only `release` publishes or creates tag codes, and only for the version the customer approved in the app. Nothing
 * here invites anyone or sends email. Every command adds a line to check\run-log.jsonl (scripts/onboarding/batch.mjs).
 * See docs/ONBOARDING_OPERATIONS_RUNBOOK.md and docs/phase-e/ONBOARDING_BATCH.md.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { inspectContent } from "@/scripts/lib/content-inspect.mjs";
import { guardedFetch } from "@/scripts/lib/content-fetch.mjs";
import { planHash, samePlan } from "@/scripts/lib/content-library.mjs";
import { readRuns, runTotals } from "@/scripts/lib/run-log.mjs";
import { sha256 } from "@/scripts/lib/showcase-archive.mjs";
import { diffVersions, type DiffItem } from "@/lib/launch/diff";
import { warningText } from "@/lib/launch/snapshot";
import { checkBatch } from "@/scripts/phase-e/intake/onboard.mjs";
import { targetDate, zonedDate } from "@/scripts/phase-e/intake/outputs.mjs";
import { freezePackage, readPackage } from "@/scripts/phase-e/intake/package.mjs";
import { readWorkbook } from "@/scripts/phase-e/intake/read.mjs";
import { scopeOf } from "@/scripts/phase-e/intake/readiness.mjs";
import { tagOrderXlsx, verificationXlsx } from "@/scripts/phase-e/intake/trackers.mjs";

import { abortBatch, applyPlan, batchForPlan, BatchRefusal, reviewModel, rollbackBatch, type LedgerSummary } from "./apply";
import { changesNote, contactFirstName, known, launchEmail, liveCodes, liveEmail, type NotificationSettings } from "./emails";
import { findManuals, type SourceMap } from "./enrich";
import {
  buildLaunchVersion,
  followsRelease,
  launchReportHtml,
  preparePayload,
  prepareVersion,
  releaseLaunch,
  tagFiles,
  versionChanges,
  type TagOrder,
} from "./launch";
import { convertCoverPhoto } from "./photos";
import { buildPlan, UPDATABLE_FIELDS, updateProblems, type ContractManifest, type PackageFile, type Person } from "./plan";
import { carrySummary, changesPhrase, reviewedIn, type GroupReview } from "./carry";
import { machineChecks, pacificDay, reportHtml, type LedgerItem, type ReportInput } from "./report";
import { loadOrgSnapshot } from "./snapshot";
import { deriveStage, loadStageEvidence, statusLines, tagInstaller } from "./status";
import type { BatchPlan } from "./types";

export type CliContext = {
  repoRoot: string;
  target: BatchPlan["target"];
  command: string;
  company: string;
  batchDir: string;
  organizationId: string;
  supabase: SupabaseClient;
  git: { commit: string | null; clean: boolean };
  flags: Record<string, string | boolean>;
  reviewBaseUrl: string | null;
  /** E5A: the site URL printed on tags (Production: NEXT_PUBLIC_SITE_URL only), and the Supabase API origin. */
  tagBaseUrl: string | null;
  storageOrigin: string;
  log: (line: string) => void;
  /** E5B: what this command did, for its line in check\run-log.jsonl (counts, labels; never personal data). */
  facts?: Record<string, unknown>;
};

/** `status` and `time` run before an organization is recorded (stages 1–4 need none); every other command needs one. */
export type StatusContext = Omit<CliContext, "organizationId" | "supabase"> & { organizationId: string | null; supabase: SupabaseClient | null };

/** Hands-on activities `time` logs, in the order of the work (docs/ONBOARDING_OPERATIONS_RUNBOOK.md §3). */
export const ACTIVITIES = ["intake", "call", "correspondence", "preflight", "mapping", "research", "authoring", "review", "qa", "launch", "release", "tags", "install"];

function flag(ctx: CliContext, name: string): string | null {
  const v = ctx.flags[name];
  return typeof v === "string" ? v : null;
}

function list(ctx: CliContext, name: string): string[] {
  const v = flag(ctx, name);
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

function intakeRef(ctx: CliContext): string {
  return `${path.basename(path.dirname(ctx.batchDir))}/${path.basename(ctx.batchDir)}`;
}

function checkDir(ctx: CliContext): string {
  const dir = path.join(ctx.batchDir, "check");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function peopleFrom(intake: { people?: { values?: Record<string, { text?: string | null } | string | null> }[] }): Person[] {
  const text = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" && "text" in v ? ((v as { text?: string | null }).text ?? null) : null);
  return (intake.people ?? [])
    .map((p) => ({ name: text(p.values?.["people.name"]), email: text(p.values?.["people.email"]), role: text(p.values?.["people.role"]) }))
    .filter((p) => p.name || p.email);
}

/** Accepted manual suggestions (enrich --accept) become link manuals for models that have none. */
function withAcceptedSources(manifest: ContractManifest, batchDir: string): ContractManifest {
  const file = path.join(batchDir, "accepted-sources.json");
  if (!existsSync(file)) return manifest;
  const accepted = JSON.parse(readFileSync(file, "utf8")) as { model_key: string; url: string; title: string; accepted_by: string; accepted_at: string }[];
  const sources = [...(manifest.sources ?? [])];
  const models = (manifest.models ?? []).map((m) => {
    if (m.manual?.source_id) return m;
    const hit = accepted.find((a) => a.model_key === m.model_key);
    if (!hit) return m;
    const source_id = `src-accepted-${sha256(`${m.model_key}|${hit.url}`).slice(0, 10)}`;
    sources.push({ source_id, kind: "oem-manual", title: hit.title, url: hit.url, rights: { status: "unknown", redistribution: "link-only" } });
    return { ...m, manual: { source_id, delivery: "link" } };
  });
  return { ...manifest, sources, models };
}

type Prepared = { plan: BatchPlan; planSha: string; packageVersion: number | null; packageDir: string; people: Person[]; liveSincePlan?: number };

/** Freeze the package, read the kit's outputs, snapshot the organization, and build the plan. Reads only. */
async function prepare(ctx: CliContext, { runKitCheck, asOfPlan }: { runKitCheck: boolean; asOfPlan?: string }): Promise<Prepared> {
  const badUpdates = updateProblems(list(ctx, "update"));
  if (badUpdates.length) {
    throw new BatchRefusal(
      `--update=${badUpdates.join(",")}: a batch updates only ${[...UPDATABLE_FIELDS].join(", ")}, as --update=<code>.<field>. Page text, photos and documents are changed in the app by the customer's Administrator, or by Mulemark in the owner console on their instruction (docs/ONBOARDING_OPERATIONS_RUNBOOK.md §5).`
    );
  }
  if (runKitCheck) {
    await checkBatch(ctx.company, { batch: Number(path.basename(ctx.batchDir).slice(6)), root: path.dirname(path.dirname(ctx.batchDir)) } as never);
  }
  let pkg: Awaited<ReturnType<typeof freezePackage>>;
  try {
    pkg = await freezePackage(ctx.batchDir, { listPath: flag(ctx, "list") ?? undefined });
  } catch (error) {
    // The freeze's own refusals ("package-…": a refused inbox name, two lists, a file open in Excel) are the operator's
    // to fix, so they are refusals (exit 1) with the kit's message, not errors.
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("package-")) throw new BatchRefusal((error as Error).message);
    throw error;
  }
  const verified = await readPackage(pkg.dir);
  if (!verified.ok) {
    const problems = (verified.problems as { path: string; problem: string }[]).map((x) => `${x.path}: ${x.problem}`);
    throw new BatchRefusal(`the frozen package does not verify: ${problems.join("; ")}`);
  }
  const check = path.join(ctx.batchDir, "check");
  const manifestFile = path.join(check, "manifest.json");
  const csvFile = path.join(check, "current-import.csv");
  if (!existsSync(manifestFile) || !existsSync(csvFile)) throw new BatchRefusal("check\\manifest.json or check\\current-import.csv is missing: run onboard:check first");
  const manifest = withAcceptedSources(JSON.parse(readFileSync(manifestFile, "utf8")) as ContractManifest, ctx.batchDir);
  const workbook = pkg.files.find((f: PackageFile) => f.role === "workbook");
  const intake = workbook ? await readWorkbook(readFileSync(path.join(pkg.dir, workbook.path)), { file: "setup-workbook.xlsx" }) : { people: [] };
  const people = peopleFrom(intake as never);
  const snapshot = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
  const plan = buildPlan({
    target: ctx.target,
    organizationId: ctx.organizationId,
    intakeRef: intakeRef(ctx),
    packageSha256: pkg.package_sha256,
    packageFiles: pkg.files,
    manifest,
    importCsv: readFileSync(csvFile, "utf8"),
    snapshot,
    commit: ctx.git.commit,
    people,
    adopt: list(ctx, "adopt"),
    distinct: list(ctx, "distinct"),
    updates: list(ctx, "update"),
    chunkSize: Number(flag(ctx, "chunk") ?? 25),
    retrievedAt: (verified.created_at as string | undefined) ?? new Date(0).toISOString(),
    ...(asOfPlan ? { asOfPlan } : {}),
  });
  const liveSincePlan = asOfPlan ? Object.values(snapshot.releasedBy ?? {}).filter((sha) => sha === asOfPlan).length : 0;
  return { plan, planSha: planHash(plan), packageVersion: pkg.version, packageDir: pkg.dir, people, liveSincePlan };
}

async function writeReport(ctx: CliContext, p: Prepared, extra: Partial<ReportInput> = {}): Promise<string> {
  const file = path.join(checkDir(ctx), "report.html");
  const existingEmails = new Set<string>();
  writeFileSync(
    file,
    reportHtml({
      plan: p.plan,
      planSha: p.planSha,
      company: ctx.company,
      packageVersion: p.packageVersion,
      generatedAt: new Date().toISOString(),
      reviewBaseUrl: ctx.reviewBaseUrl,
      people: p.people.map((x) => ({ ...x, exists: x.email ? existingEmails.has(x.email.toLowerCase()) : false })),
      minutes: timeTotals(ctx),
      research: researchTotals(ctx),
      timeline: await timeline(ctx, p.plan),
      ...extra,
    })
  );
  return file;
}

/** The manual finder's work per model (check\enrichment.json), whenever enrich has run. */
function researchTotals(ctx: CliContext): ReportInput["research"] {
  const file = path.join(ctx.batchDir, "check", "enrichment.json");
  if (!existsSync(file)) return [];
  const result = JSON.parse(readFileSync(file, "utf8")) as { models?: { model_key: string; outcome: string; requests: number; seconds: number }[] };
  return (result.models ?? []).map((m) => ({ model_key: m.model_key, outcome: m.outcome, requests: m.requests, seconds: m.seconds }));
}

/** Monday-to-Friday days after `from` up to and including `to` (YYYY-MM-DD; public holidays are not known here). */
export function workingDaysBetween(from: string, to: string): number {
  let n = 0;
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d < end) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n++;
  }
  return n;
}

/**
 * The batch's dates as the records hold them (Day 0 from the CALL SHEET, the versions and approvals from the app; all
 * in Pacific Time), and the machine time per command from check\run-log.jsonl. Observed only: nothing is estimated.
 */
async function timeline(ctx: CliContext, plan: BatchPlan): Promise<ReportInput["timeline"]> {
  const dates: NonNullable<ReportInput["timeline"]>["dates"] = [];
  let day0: string | null = null;
  let waitHours: number | null = null;
  try {
    const { cv } = await packageIntake(ctx, plan);
    day0 = known(cv["batch.complete_on"]);
    const raw = cv["batch.customer_wait_hours"];
    const wait = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : Number.NaN;
    waitHours = Number.isFinite(wait) && wait >= 0 ? wait : null;
  } catch {
    day0 = null;
  }
  dates.push({ label: "Day 0 (everything in)", at: day0, source: day0 ? "CALL SHEET: Everything in" : "not recorded: type it on the CALL SHEET" });
  if (day0 && /^\d{4}-\d{2}-\d{2}$/.test(day0)) dates.push({ label: "Preview target (3 working days)", at: (targetDate(day0) as { iso: string }).iso, source: "Day 0 + 3 working days" });
  const { data: reviews } = await ctx.supabase
    .from("launch_reviews")
    .select("id, label, status, created_at, release_finished_at")
    .eq("organization_id", ctx.organizationId)
    .eq("batch_ref->>intake", plan.intake_ref)
    .order("version");
  for (const r of (reviews ?? []) as { id: string; label: string; status: string; created_at: string; release_finished_at: string | null }[]) {
    const prepared = zonedDate(r.created_at) as string;
    dates.push({ label: `${r.label} prepared`, at: prepared, source: `launch version${day0 ? ` · ${workingDaysBetween(day0, prepared)} working days after Day 0` : ""}` });
    const { data: approval } = await ctx.supabase.from("launch_approvals").select("approver_kind, created_at").eq("review_id", r.id).eq("organization_id", ctx.organizationId).maybeSingle();
    if (approval) dates.push({ label: `${r.label} approved`, at: zonedDate((approval as { created_at: string }).created_at) as string, source: (approval as { approver_kind: string }).approver_kind === "customer" ? "in the app, by the customer" : "recorded on the customer's instruction" });
    if (r.release_finished_at) dates.push({ label: `${r.label} live (${r.status.replace("_", " ")})`, at: zonedDate(r.release_finished_at) as string, source: "release finished" });
  }
  return { dates, runs: runTotals(readRuns(ctx.batchDir)) as { command: string; runs: number; ms: number }[], wait_hours: waitHours };
}

function timeTotals(ctx: CliContext): { activity: string; minutes: number }[] {
  const file = path.join(ctx.batchDir, "check", "time-log.jsonl");
  if (!existsSync(file)) return [];
  const totals = new Map<string, number>();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)) {
    const e = JSON.parse(line) as { activity: string; minutes: number };
    totals.set(e.activity, (totals.get(e.activity) ?? 0) + e.minutes);
  }
  return [...totals].map(([activity, minutes]) => ({ activity, minutes }));
}

function summarize(ctx: CliContext, p: Prepared) {
  const { plan } = p;
  const c = plan.counts;
  ctx.log(`${ctx.company}: ${c.machines} machines in ${c.models} model groups · to draft ${c.create} · adopt ${c.adopt} · conflicts ${c.conflict} · not drafted ${c.skip}`);
  ctx.log(`photos ${c.covers} · pages ${c.pages} · manuals: ${c.manuals_hosted} files, ${c.manuals_linked} links → ${c.documents} document links after review`);
  ctx.log(`tags needed ${plan.tags.requested}${plan.tags.limit === null ? "" : ` (plan has ${plan.tags.remaining} left${plan.tags.shortfall ? `, ${plan.tags.shortfall} SHORT` : ""})`} · batch state ${plan.review_state}`);
  for (const r of plan.organization_reasons.filter((x) => x.severity === "blocker")) ctx.log(`STOPS THE BATCH: ${r.message}${r.action ? ` → ${r.action}` : ""}`);
}

/**
 * The batch plan that review, report, abort, rollback and enrich work on: --plan=<file>, or the newest plan-v<k>.json.
 * Never --approved-plan, which for rollback names the rollback plan.
 */
/** The plan file a command reads: --plan=<file>, else the newest check\plan-v<k>.json. */
function planFilePath(ctx: CliContext): string {
  const explicit = flag(ctx, "plan");
  if (explicit) return path.resolve(explicit);
  const dir = path.join(ctx.batchDir, "check");
  const plans = existsSync(dir) ? readdirSync(dir).filter((f) => /^plan-v\d+\.json$/.test(f)).sort((a, b) => Number(a.slice(6, -5)) - Number(b.slice(6, -5))) : [];
  if (!plans.length) throw new BatchRefusal("no plan yet: run `plan` first");
  return path.join(dir, plans.at(-1)!);
}

function readPlanFile(ctx: CliContext): BatchPlan {
  return JSON.parse(readFileSync(planFilePath(ctx), "utf8")) as BatchPlan;
}

/** The package version a plan file was written from (`plan` names it plan-v<k>.json), or null for another name. */
export function planFileVersion(file: string): number | null {
  const m = /^plan-v(\d+)\.json$/.exec(path.basename(file));
  return m ? Number(m[1]) : null;
}

async function ledger(ctx: CliContext, planSha: string): Promise<{ summary: LedgerSummary | null; items: Map<string, LedgerItem> }> {
  const batch = await batchForPlan<LedgerSummary & { id: string }>(ctx.supabase, ctx.organizationId, planSha, "id, version, status, counts");
  const items = new Map<string, LedgerItem>();
  if (!batch) return { summary: null, items };
  for (let from = 0; ; from += 1000) {
    const page = await ctx.supabase
      .from("onboarding_batch_items")
      .select("item_key, kind, status, last_error, result")
      .eq("batch_id", batch.id)
      .eq("organization_id", ctx.organizationId)
      .order("item_key")
      .range(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    for (const row of (page.data ?? []) as LedgerItem[]) items.set(row.item_key, row);
    if (!page.data || page.data.length < 1000) break;
  }
  return { summary: batch, items };
}

/** The frozen package version the plan was built from. */
function packageDirFor(ctx: CliContext, plan: BatchPlan): string {
  const root = path.join(ctx.batchDir, "package");
  const versions = existsSync(root) ? readdirSync(root).filter((d) => /^v\d+$/.test(d)) : [];
  const dir = versions
    .map((v) => path.join(root, v))
    .find((d) => existsSync(path.join(d, "package.json")) && JSON.parse(readFileSync(path.join(d, "package.json"), "utf8")).package_sha256 === plan.package_sha256);
  if (!dir) throw new BatchRefusal("the plan's package version is not in package\\ any more");
  return dir;
}

function packageReader(ctx: CliContext, plan: BatchPlan) {
  const dir = packageDirFor(ctx, plan);
  return async (packagePath: string, sha: string) => {
    const file = path.resolve(dir, packagePath);
    const rel = path.relative(dir, file);
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw new BatchRefusal("a package path leaves the package");
    const bytes = readFileSync(file);
    if (sha256(bytes) !== sha) throw new BatchRefusal(`${packagePath} changed since the package was frozen`);
    return new Uint8Array(bytes);
  };
}

/** The CALL SHEET values and people of the frozen package's setup workbook (tag order, approver, contact, Day 0). */
/**
 * The frozen package's setup workbook: the CALL SHEET answers, the people, and the machines the customer chose to leave
 * out for now (ASSETS › This batch), as they were when the plan was made.
 */
async function packageIntake(ctx: CliContext, plan: BatchPlan): Promise<{ cv: Record<string, unknown>; people: Person[]; leftOut: string[] }> {
  const dir = packageDirFor(ctx, plan);
  const doc = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { files: PackageFile[] };
  const workbook = doc.files.find((f) => f.role === "workbook");
  if (!workbook) return { cv: {}, people: [], leftOut: [] };
  const bytes = readFileSync(path.join(dir, workbook.path));
  if (sha256(bytes) !== workbook.sha256) throw new BatchRefusal(`${workbook.path} changed since the package was frozen`);
  const intake = (await readWorkbook(bytes, { file: "setup-workbook.xlsx" })) as { company?: { values?: Record<string, unknown> }; assets?: { values: Record<string, unknown> }[] };
  const leftOut = (intake.assets ?? [])
    .filter((a) => scopeOf(a.values["asset.scope"]) === "left-out")
    .map((a) => String(a.values["asset.code"] ?? "").trim())
    .filter(Boolean);
  return { cv: intake.company?.values ?? {}, people: peopleFrom(intake as never), leftOut };
}

/** The newest plan's CALL SHEET, or null (the drafts then leave the contact's name for the operator). */
async function planIntake(ctx: CliContext): Promise<{ cv: Record<string, unknown>; people: Person[] } | null> {
  try {
    return await packageIntake(ctx, readPlanFile(ctx));
  } catch (error) {
    ctx.log(`(couldn't read the setup workbook: ${(error as Error).message}; fill in the contact's name yourself)`);
    return null;
  }
}

type VersionRow = { id: string; version: number; label: string; status: string; company_name: string; excluded: { code: string; reason: string }[]; release_finished_at: string | null };

async function versionByLabel(ctx: CliContext, label: string): Promise<VersionRow> {
  const { data, error } = await ctx.supabase
    .from("launch_reviews")
    .select("id, version, label, status, company_name, excluded, release_finished_at")
    .eq("organization_id", ctx.organizationId)
    .eq("label", label)
    .maybeSingle();
  if (error || !data) throw new Error(`reading ${label} failed (${error?.message ?? "not found"})`);
  return data as VersionRow;
}

/** The customer's sheets that go out with the go-live email (kit 2.1); release copies them into to-send\. */
export const GO_LIVE_SHEETS = ["mulemark-staff-scan.pdf", "mulemark-tag-install.pdf"];

function copyGoLiveSheets(ctx: CliContext): string[] {
  const kit = path.join(ctx.repoRoot, "docs", "phase-e", "intake", "customer");
  const dir = path.join(ctx.batchDir, "to-send");
  const copied: string[] = [];
  for (const f of GO_LIVE_SHEETS) {
    if (!existsSync(path.join(kit, f))) continue;
    mkdirSync(dir, { recursive: true });
    copyFileSync(path.join(kit, f), path.join(dir, f));
    copied.push(`to-send\\${f}`);
  }
  return copied;
}

type ApprovalRow = { id: string; approver_kind: string; typed_name: string; typed_title: string; recorded_by_name: string | null; instructed_channel: string | null; created_at: string };

/** The approval record, in words for the tag order. */
function approvalWords(a: ApprovalRow): string {
  return a.approver_kind === "customer"
    ? `Approved in the app by ${a.typed_name} (${a.typed_title}) · record ${a.id.slice(0, 8)}`
    : `Recorded by ${a.recorded_by_name ?? "Mulemark"} on the instruction of ${a.typed_name} (${a.typed_title})${a.instructed_channel ? `, by ${a.instructed_channel.replace("_", " ")}` : ""} · record ${a.id.slice(0, 8)}`;
}

function tagOrderFrom(cv: Record<string, unknown>): TagOrder {
  return { size: known(cv["tags.size"]), material: known(cv["tags.material"]), mounting: known(cv["tags.mounting"]), ship_to: known(cv["tags.ship_to"]), contact: known(cv["tags.contact"]) };
}

/** A version's machines, with each one's release outcome (null until its release). */
async function versionItems(ctx: CliContext, reviewId: string): Promise<(DiffItem & { release_status: string | null })[]> {
  const { data, error } = await ctx.supabase
    .from("launch_review_items")
    .select("asset_id, asset_code, snapshot, snapshot_sha256, release_status")
    .eq("review_id", reviewId)
    .eq("organization_id", ctx.organizationId)
    .order("ordinal");
  if (error) throw new Error(`reading the version's machines failed (${error.message})`);
  return (data ?? []) as (DiffItem & { release_status: string | null })[];
}

/** `status`: the stage, who owns the next step and the draft to send. Reads only; works before an organization is known. */
async function statusCommand(ctx: StatusContext): Promise<number> {
  const evidence = await loadStageEvidence({ batchDir: ctx.batchDir, supabase: ctx.supabase, organizationId: ctx.organizationId });
  const s = deriveStage(evidence);
  Object.assign(ctx.facts ?? {}, { stage: s.stage, stage_key: s.key, owner: s.owner });
  if (ctx.flags.json === true) console.log(JSON.stringify({ ...s, database: evidence.database }));
  else for (const line of statusLines(ctx.company, ctx.batchDir, s)) ctx.log(line);
  if (!evidence.database && s.stage >= 5) ctx.log("(No organization recorded for this batch on this target yet: the stages after drafting need --org.)");
  return 0;
}

/**
 * `time`: hands-on minutes, one line in check\time-log.jsonl. It needs only the batch folder, so the intake, the call and
 * the correspondence can be logged before an organization is recorded.
 */
function timeCommand(ctx: StatusContext): number {
  const text = (name: string) => (typeof ctx.flags[name] === "string" ? (ctx.flags[name] as string) : null);
  const activity = text("activity");
  const minutes = Number(text("minutes"));
  if (!activity || !ACTIVITIES.includes(activity)) throw new BatchRefusal(`--activity must be one of ${ACTIVITIES.join(", ")}`);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600) throw new BatchRefusal("--minutes must be 1 to 600");
  const dir = path.join(ctx.batchDir, "check");
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, "time-log.jsonl"), `${JSON.stringify({ activity, minutes, at: new Date().toISOString(), note: text("note") })}\n`);
  Object.assign(ctx.facts ?? {}, { activity, minutes });
  ctx.log(`logged ${minutes} min of ${activity}`);
  return 0;
}

export async function runCommand(input: CliContext | StatusContext): Promise<number> {
  if (input.command === "status") return statusCommand(input);
  if (input.command === "time") return timeCommand(input);
  if (!input.organizationId || !input.supabase) throw new BatchRefusal("--org=<organization uuid> is required the first time (create the organization in the owner console)");
  const ctx = input as CliContext;
  const facts = ctx.facts ?? {};
  const hosted = ctx.target !== "local";
  switch (ctx.command) {
    case "preflight": {
      const p = await prepare(ctx, { runKitCheck: true });
      summarize(ctx, p);
      writeFileSync(path.join(checkDir(ctx), "preflight.json"), `${JSON.stringify({ plan_sha256: p.planSha, package_version: p.packageVersion, counts: p.plan.counts, review_state: p.plan.review_state, tags: p.plan.tags, organization_reasons: p.plan.organization_reasons }, null, 2)}\n`);
      Object.assign(facts, { machines: p.plan.counts.machines, models: p.plan.counts.models, create: p.plan.counts.create, review_state: p.plan.review_state, blockers: p.plan.organization_reasons.filter((r) => r.severity === "blocker").length });
      // The questions email exists only while something is left to ask (onboard:check deletes it at Day 0).
      const questions = path.join(ctx.batchDir, "check", "questions-email.txt");
      ctx.log(`Open ${await writeReport(ctx, p)}${existsSync(questions) ? ` · the customer's one email: ${questions}` : ""}`);
      return 0;
    }
    case "plan": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("a hosted plan needs a clean git tree (the plan records the exact commit)");
      const p = await prepare(ctx, { runKitCheck: true });
      summarize(ctx, p);
      const file = path.join(checkDir(ctx), `plan-v${p.packageVersion}.json`);
      writeFileSync(file, `${JSON.stringify(p.plan, null, 2)}\n`);
      await writeReport(ctx, p);
      Object.assign(facts, { plan_version: p.packageVersion, plan_sha256: p.planSha.slice(0, 12), machines: p.plan.counts.machines, models: p.plan.counts.models, create: p.plan.counts.create, tags: p.plan.tags.requested });
      ctx.log(`plan sha256 ${p.planSha}`);
      ctx.log(`written to ${file}. Apply it with: apply --approved-plan="${file}"`);
      return 0;
    }
    case "apply": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("a hosted apply needs a clean git tree");
      const approvedFile = flag(ctx, "approved-plan");
      if (hosted && !approvedFile) throw new BatchRefusal(`${ctx.target} applies only an approved plan: --approved-plan=<file>`);
      const approved = approvedFile ? JSON.parse(readFileSync(path.resolve(approvedFile), "utf8")) : null;
      // E5B: machines a launch of this same plan released (a first subset) are planned as approved; see asOfPlan.
      const p = await prepare(ctx, { runKitCheck: false, ...(approved ? { asOfPlan: planHash(approved) } : {}) });
      if (approved) {
        if (!samePlan(approved, p.plan)) throw new BatchRefusal("the approved plan differs from the plan computed now; nothing was written (run plan again)");
        if (p.liveSincePlan) ctx.log(`${p.liveSincePlan} machines are live since this plan's launch: they stay as approved, and this apply adds nothing renters see to them`);
      } else if (ctx.flags.apply !== true) {
        throw new BatchRefusal("local apply needs --apply (or --approved-plan=<file>)");
      }
      const result = await applyPlan(p.plan, p.planSha, {
        supabase: ctx.supabase,
        holder: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
        readPackageFile: packageReader(ctx, p.plan),
        convertCover: (bytes, name) => convertCoverPhoto(bytes, { fileName: name }),
        inspect: async (bytes, declaredType) => (await inspectContent(Buffer.from(bytes), { declaredType })).problems,
        log: ctx.log,
        ...(flag(ctx, "fail-after") ? { failAfter: Number(flag(ctx, "fail-after")) } : {}),
      });
      ctx.log(`batch v${result.version}: ${result.status} · ${Object.entries(result.counts).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
      for (const line of carrySummary(result.reviews)) ctx.log(line);
      const { items } = await ledger(ctx, p.planSha);
      const after = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
      const checks = machineChecks(p.plan, after, items);
      Object.assign(facts, { batch_version: result.version, status: result.status, ...result.counts, checks_failed: checks.filter((c) => !c.ok).length });
      ctx.log(`machine checks: ${checks.filter((c) => c.ok).length} pass, ${checks.filter((c) => !c.ok).length} fail · ${await writeReport(ctx, p, { items, checks })}`);
      return result.status === "applied" ? 0 : 3;
    }
    case "review": {
      const planFile = planFilePath(ctx);
      const plan = JSON.parse(readFileSync(planFile, "utf8")) as BatchPlan;
      const sha = planHash(plan);
      const modelKey = flag(ctx, "model");
      if (!modelKey) {
        // Which groups this plan's batch has a review for: recorded on it, or carried from an earlier plan by apply
        // when nothing in the group changed (carry.ts).
        const { items } = await ledger(ctx, sha);
        let done = 0;
        let carried = 0;
        for (const m of plan.models) {
          const result = items.get(m.item_key)?.result;
          const r = result?.review as GroupReview | undefined;
          const changed = result?.changed_since as { since: string; changes: string[] } | undefined;
          if (r) done += 1;
          if (r?.carried) carried += 1;
          const state = r
            ? `reviewed by ${r.reviewer ?? "?"} on ${pacificDay(r.at)}${r.carried ? ` (carried from ${reviewedIn(r)})` : ""}`
            : changed
              ? `not reviewed yet (${changesPhrase(changed.changes)} since ${changed.since})`
              : "not reviewed yet";
          ctx.log(`${m.model_key}: ${m.asset_codes.length} machine${m.asset_codes.length === 1 ? "" : "s"} · manual ${m.manual.kind} · ${state}`);
        }
        ctx.log(
          `${done} of ${plan.models.length} groups reviewed for this plan${carried ? ` (${carried} carried from an earlier plan)` : ""}. A new plan keeps the reviews of groups that didn't change.`
        );
        ctx.log("Review one group with: review --model=<key>; record it with --approve --reviewer=\"Your Name\"");
        return 0;
      }
      const model = plan.models.find((m) => m.model_key === modelKey);
      if (!model) throw new BatchRefusal(`no model group ${modelKey}`);
      if (ctx.flags.approve !== true) {
        ctx.log(`${model.model_key}: ${model.asset_codes.join(", ")}`);
        ctx.log("Check: photo is this model · manual matches model and configuration · page text matches the manual and their rules · return checklist fits · support contact right.");
        ctx.log('Then: review --model=<key> --approve --reviewer="Your Name" [--note="…"]');
        return 0;
      }
      const reviewer = flag(ctx, "reviewer");
      if (!reviewer) throw new BatchRefusal('--reviewer="Your Name" is required');
      const out = await reviewModel(plan, sha, modelKey, reviewer, flag(ctx, "note"), { supabase: ctx.supabase }, { planVersion: planFileVersion(planFile) });
      Object.assign(facts, { model: modelKey, reviewed: true, manual: out.state ?? "none" });
      if (out.revisionId) ctx.log(`${modelKey}: reviewed; manual ${out.state} (revision ${out.revisionId}). Run apply again to link its manual to the machines.`);
      else ctx.log(`${modelKey}: reviewed (no manual).`);
      return 0;
    }
    case "report": {
      const planFile = planFilePath(ctx);
      const plan = JSON.parse(readFileSync(planFile, "utf8")) as BatchPlan;
      const sha = planHash(plan);
      const { summary, items } = await ledger(ctx, sha);
      const after = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
      const checks = machineChecks(plan, after, items);
      const p: Prepared = { plan, planSha: sha, packageVersion: planFileVersion(planFile), packageDir: "", people: [] };
      const file = await writeReport(ctx, p, { items, checks });
      Object.assign(facts, { batch_status: summary?.status ?? null, checks: checks.length, checks_failed: checks.filter((c) => !c.ok).length });
      ctx.log(`batch ${summary ? `v${summary.version} ${summary.status}` : "not applied yet"}`);
      ctx.log(`machine checks: ${checks.filter((c) => c.ok).length} pass, ${checks.filter((c) => !c.ok).length} fail · ${file}`);
      return checks.every((c) => c.ok) ? 0 : 1;
    }
    case "abort": {
      const plan = readPlanFile(ctx);
      ctx.log(`batch: ${await abortBatch(plan, planHash(plan), { supabase: ctx.supabase })}`);
      return 0;
    }
    case "rollback": {
      const plan = readPlanFile(ctx);
      const sha = planHash(plan);
      const preview = await rollbackBatch(plan, sha, { supabase: ctx.supabase, log: ctx.log }, { dryRun: true });
      const rollbackPlan = { schema: "mulemark-onboarding-rollback/1.0", organization: plan.organization, plan_sha256: sha, remove: preview.remove, keep: preview.kept };
      const file = path.join(checkDir(ctx), "rollback-plan.json");
      if (!ctx.flags.apply) {
        writeFileSync(file, `${JSON.stringify(rollbackPlan, null, 2)}\n`);
        ctx.log(`would remove ${preview.remove.length} drafts; keeps ${preview.kept.length} (${preview.kept.map((k) => `${k.code}: ${k.why}`).join("; ") || "none"})`);
        ctx.log(`rollback plan sha256 ${planHash(rollbackPlan)} · written to ${file}. Apply with: rollback --apply --approved-plan="${file}"`);
        return 0;
      }
      const approvedFile = flag(ctx, "approved-plan");
      if (!approvedFile) throw new BatchRefusal("rollback --apply needs --approved-plan=<rollback plan file>");
      if (!samePlan(JSON.parse(readFileSync(path.resolve(approvedFile), "utf8")), rollbackPlan)) throw new BatchRefusal("the approved rollback plan differs from what would be removed now; nothing was removed");
      const done = await rollbackBatch(plan, sha, { supabase: ctx.supabase, log: ctx.log }, { dryRun: false });
      ctx.log(`removed ${done.remove.length} drafts; kept ${done.kept.length}`);
      return 0;
    }
    case "enrich": {
      const plan = readPlanFile(ctx);
      const acceptedFile = path.join(ctx.batchDir, "accepted-sources.json");
      const resultsFile = path.join(checkDir(ctx), "enrichment.json");
      const accept = flag(ctx, "accept");
      const reject = flag(ctx, "reject");
      if (accept || reject) {
        if (!existsSync(resultsFile)) throw new BatchRefusal("run enrich first");
        const results = JSON.parse(readFileSync(resultsFile, "utf8")) as { models: { model_key: string; suggestions: { id: string; url: string; title: string }[] }[] };
        const id = (accept ?? reject)!;
        const hit = results.models.flatMap((m) => m.suggestions.map((s) => ({ ...s, model_key: m.model_key }))).find((s) => s.id === id);
        if (!hit) throw new BatchRefusal(`no suggestion ${id}`);
        const accepted = existsSync(acceptedFile) ? (JSON.parse(readFileSync(acceptedFile, "utf8")) as { model_key: string }[]) : [];
        const next = accepted.filter((a) => a.model_key !== hit.model_key);
        if (accept) next.push({ model_key: hit.model_key, url: hit.url, title: hit.title, accepted_by: flag(ctx, "reviewer") ?? "operator", accepted_at: new Date().toISOString() } as never);
        writeFileSync(acceptedFile, `${JSON.stringify(next, null, 2)}\n`);
        ctx.log(`${accept ? "accepted" : "rejected"} ${id} for ${hit.model_key}. Run plan again: the manual becomes a link for that model group.`);
        return 0;
      }
      const sources = JSON.parse(readFileSync(path.join(ctx.repoRoot, "docs/phase-e/library/oem-sources.json"), "utf8")) as SourceMap;
      const snapshot = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
      const wanted = plan.models.filter((m) => m.manual.kind === "none" && m.make).map((m) => ({ model_key: m.model_key, make: m.make!, model: m.model, configuration: m.configuration }));
      const started = Date.now();
      const result = await findManuals(wanted, snapshot.libraryRevisions as never, sources, {
        fetch: (url: string, o: Record<string, unknown>) => guardedFetch(url, o as never),
        now: () => Date.now(),
        perModel: { requests: Number(flag(ctx, "model-requests") ?? 4), seconds: Number(flag(ctx, "model-seconds") ?? 30) },
        perBatch: { requests: Number(flag(ctx, "batch-requests") ?? 40), seconds: Number(flag(ctx, "batch-seconds") ?? 300) },
        maxCandidates: 3,
      } as never);
      writeFileSync(resultsFile, `${JSON.stringify(result, null, 2)}\n`);
      for (const m of (result as unknown as { models: { model_key: string; outcome: string; suggestions: { id: string; url: string }[]; customer_question?: string }[] }).models) {
        ctx.log(`${m.model_key}: ${m.outcome}${m.suggestions.map((s) => `\n  ${s.id}  ${s.url}`).join("")}${m.customer_question ? `\n  ask: ${m.customer_question}` : ""}`);
      }
      ctx.log(`manual finder: ${Math.round((Date.now() - started) / 1000)} s. Accept with: enrich --accept=<id> --reviewer="Your Name"`);
      return 0;
    }
    case "launch": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("a hosted launch needs a clean git tree");
      const operator = flag(ctx, "operator");
      if (!operator) throw new BatchRefusal('--operator="Your Name" is required (it is recorded as who prepared the version)');
      const plan = readPlanFile(ctx);
      const sha = planHash(plan);
      const { summary, items } = await ledger(ctx, sha);
      if (!summary) throw new BatchRefusal("this plan has not been applied yet: run apply first");
      const after = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
      const checks = machineChecks(plan, after, items);
      const { cv, leftOut } = await packageIntake(ctx, plan);
      const draft = buildLaunchVersion({
        plan,
        ledger: items,
        checks,
        held: new Set(after.heldAssetIds),
        existing: new Set(after.assets.map((a) => a.id)),
        exclude: list(ctx, "exclude"),
        tagOrder: tagOrderFrom(cv),
        names: new Map(after.assets.map((a) => [a.id, a.asset_name])),
        leftOut,
      });
      for (const e of draft.excluded) ctx.log(`left out ${e.code}: ${e.why}`);
      if (!draft.items.length) throw new BatchRefusal("no machine is ready for a launch version yet (see the reasons above)");
      const prepared = await prepareVersion(
        ctx.supabase,
        ctx.organizationId,
        preparePayload(draft, {
          preparedBy: operator,
          storageOrigin: ctx.storageOrigin,
          batchRef: { intake: plan.intake_ref, plan_sha256: sha, batch_version: summary.version, package_sha256: plan.package_sha256, commit: ctx.git.commit },
        })
      );
      const previousLabel = prepared.previous_review_id
        ? (((await ctx.supabase.from("launch_reviews").select("label").eq("id", prepared.previous_review_id).eq("organization_id", ctx.organizationId).maybeSingle()).data?.label as string | undefined) ?? null)
        : null;
      const currentItems = await versionItems(ctx, prepared.review_id);
      const previousItems = prepared.previous_review_id ? await versionItems(ctx, prepared.previous_review_id) : [];
      // After a released version, the machines it put live stay live: they aren't this version's changes (E5B).
      const { changes: diff, keptLive } = versionChanges(prepared.previous_review_id ? diffVersions(previousItems, currentItems) : []);
      const follows = followsRelease(prepared.previous_status);
      // What the customer's review page shows beside each machine, in the app's own words (for example "No photo yet.").
      const appNotes = new Map(
        currentItems.map((i) => [i.asset_code, (i.snapshot?.warnings ?? []).map((w) => warningText(w, new Map((i.snapshot?.documents ?? []).map((d) => [d.id, d.title]))))])
      );
      const reviewUrl = ctx.reviewBaseUrl ? `${ctx.reviewBaseUrl.replace(/\/+$/, "")}/dashboard/launch` : null;
      const consoleUrl = ctx.reviewBaseUrl ? `${ctx.reviewBaseUrl.replace(/\/+$/, "")}/owner/organizations/${ctx.organizationId}/launch` : null;
      const company = plan.organization.name;
      const report = path.join(checkDir(ctx), `launch-v${prepared.version}.html`);
      writeFileSync(
        report,
        launchReportHtml({
          company,
          target: ctx.target,
          label: prepared.label,
          previousLabel,
          previousStatus: prepared.previous_status,
          keptLive,
          draft,
          diff,
          generatedAt: new Date().toISOString(),
          reviewUrl,
          consoleUrl,
          appNotes,
        })
      );
      const emailFile = path.join(checkDir(ctx), `email-03-v${prepared.version}.txt`);
      writeFileSync(emailFile, launchEmail({ cv, company, label: prepared.label, draft, reviewUrl, sender: operator, changesNote: changesNote(previousLabel, diff, { follows, keptLive }) }));
      Object.assign(facts, {
        label: prepared.label,
        included: draft.items.length,
        excluded: draft.excluded.length,
        new_tags: draft.tag_order.new_tags,
        ...(follows ? { follows: previousLabel, kept_live: keptLive } : { replaces: previousLabel }),
      });
      ctx.log(
        `${prepared.label}: ${draft.items.length} machines for review · ${draft.excluded.length} left out · ${draft.tag_order.new_tags} new tags${previousLabel ? ` · ${follows ? "follows" : "replaces"} ${previousLabel} (${prepared.previous_status?.replace("_", " ")}) · ${diff.length} machines changed${keptLive ? ` · ${keptLive} it put live stay live` : ""}` : ""}`
      );
      if (draft.already_live.length) ctx.log(`already live (not in this version): ${draft.already_live.join(", ")}`);
      ctx.log(`report ${report}`);
      ctx.log(`email to send (nothing was sent): ${emailFile}`);
      return 0;
    }
    case "release": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("a hosted release needs a clean git tree");
      const operator = flag(ctx, "operator");
      if (!operator) throw new BatchRefusal('--operator="Your Name" is required');
      const failAfter = flag(ctx, "fail-after");
      const result = await releaseLaunch({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        target: ctx.target,
        tagBaseUrl: ctx.tagBaseUrl,
        operator,
        log: ctx.log,
        ...(failAfter ? { failAfter: Number(failAfter) } : {}),
      });
      const by = (status: string) => result.outcomes.filter((o) => o.status === status);
      const skipped = by("skipped_changed");
      const stopped = by("stopped");
      ctx.log(`${result.label}: ${result.status.replace("_", " ")} · released ${by("released").length + by("already_released").length} · changed since approval ${skipped.length} · stopped ${stopped.length} · still to do ${result.pending}`);
      if (skipped.length) ctx.log(`changed since approval, still held: ${skipped.map((o) => o.code).join(", ")}. Prepare a new version (launch) for them.`);
      if (stopped.length) ctx.log(`stopped (unexpected state; check them in the owner console): ${stopped.map((o) => o.code).join(", ")}`);
      if (result.orgChanged) ctx.log("the company's own details changed after this version was prepared (name, logo, color, support contacts): check the live pages.");
      Object.assign(facts, { label: result.label, status: result.status, released: by("released").length, already_released: by("already_released").length, skipped_changed: skipped.length, stopped: stopped.length, pending: result.pending });
      if (result.status === "releasing") {
        ctx.log("not finished: run release again to resume (released machines are skipped; no second code is made).");
        return 3;
      }
      // Finished (released or partly released): the go-live email from what this version actually published. A release
      // that made nothing live writes no go-live email: there is nothing live to announce.
      if (!liveCodes(result.outcomes).length) {
        ctx.log("nothing went live, so no go-live email was written. Check the machines above, then prepare a new version (launch).");
        return 1;
      }
      const version = await versionByLabel(ctx, result.label);
      const intake = await planIntake(ctx);
      const { data: org, error: orgError } = await ctx.supabase
        .from("organizations")
        .select("notification_email, notify_damage_reports, notify_support_requests")
        .eq("id", ctx.organizationId)
        .maybeSingle();
      if (orgError) throw new Error(`reading the notification settings failed (${orgError.message})`);
      const emailFile = path.join(checkDir(ctx), `email-04-v${version.version}.txt`);
      writeFileSync(
        emailFile,
        liveEmail({
          company: version.company_name,
          contactFirstName: intake ? contactFirstName(intake.cv, intake.people) : null,
          label: result.label,
          outcomes: result.outcomes,
          excluded: Array.isArray(version.excluded) ? version.excluded : [],
          notifications: (org as NotificationSettings | null) ?? null,
          sender: operator,
        })
      );
      const sheets = copyGoLiveSheets(ctx);
      ctx.log(`go-live email to send (nothing was sent): ${emailFile}. Fill in the tag status${sheets.length ? ` and attach ${sheets.join(" and ")}` : ""}.`);
      return result.status === "released" ? 0 : 1;
    }
    case "tags": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("hosted tag files need a clean git tree");
      const { dir, rows } = await tagFiles({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        target: ctx.target,
        tagBaseUrl: ctx.tagBaseUrl,
        batchDir: ctx.batchDir,
        repoRoot: ctx.repoRoot,
        log: ctx.log,
      });
      const ready = rows.filter((r) => r.artwork_ready).length;
      const authorized = rows.filter((r) => r.manufacture_authorized).length;
      ctx.log(`${rows.length} tags · artwork ready ${ready} · authorized for manufacture ${authorized}${ctx.target === "production" ? "" : " (TEST files: never manufactured)"} · ${dir}`);
      Object.assign(facts, { tags: rows.length, ready, authorized });
      if (ready !== rows.length) {
        ctx.log("the tag order and the verification sheet wait until every tag's artwork is ready: fix the problems above and run tags again.");
        return 1;
      }
      await handoffFiles(ctx, dir, rows);
      return 0;
    }
    default:
      throw new BatchRefusal("commands: preflight · enrich · plan · apply · review · report · time · status · abort · rollback · launch · release · tags");
  }
}

/**
 * After `tags`: the tag order for this version (its approval, dates and tag choices filled in; people type only the queue
 * dates) and the batch's pilot verification sheet. Each is written once, then left alone: they hold what people typed.
 */
async function handoffFiles(ctx: CliContext, dir: string, rows: Awaited<ReturnType<typeof tagFiles>>["rows"]): Promise<void> {
  const test = ctx.target !== "production";
  const prefix = test ? "TEST-" : "";
  const label = rows[0]?.version ?? path.basename(dir).replace(/^TEST-/, "");
  const version = await versionByLabel(ctx, label);
  const today = zonedDate(new Date()) as string;
  if (rows.length) {
    const orderFile = path.join(dir, `${prefix}tag-order-${label}.xlsx`);
    if (existsSync(orderFile)) ctx.log(`kept ${orderFile}: it holds the dates you typed`);
    else {
      const { data: approval } = await ctx.supabase
        .from("launch_approvals")
        .select("id, approver_kind, typed_name, typed_title, recorded_by_name, instructed_channel, created_at")
        .eq("review_id", version.id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();
      const intake = await planIntake(ctx);
      const a = approval as ApprovalRow | null;
      writeFileSync(
        orderFile,
        await tagOrderXlsx(
          {
            company: version.company_name,
            batch: intakeRef(ctx),
            version: label,
            approval: a ? approvalWords(a) : null,
            approvedOn: a ? zonedDate(a.created_at) : null,
            releasedOn: version.release_finished_at ? zonedDate(version.release_finished_at) : null,
            test: test ? "Yes: TEST files, never manufactured" : "No",
            installer: tagInstaller(intake?.cv["tags.installer"]),
            shipTo: rows[0].ship_to,
            contact: known(intake?.cv["tags.contact"]),
            size: rows[0].size,
            material: rows[0].material,
            mounting: rows[0].mounting,
            generator: rows[0].generator,
            artworkReadyOn: today,
          },
          rows
        )
      );
      ctx.log(`tag order: ${orderFile}. Type the queue dates on HANDOFF as they happen (status reads them).`);
    }
  }
  const verificationFile = path.join(checkDir(ctx), "pilot-verification.xlsx");
  if (existsSync(verificationFile)) return;
  const line8 = rows.length
    ? { result: "Pass", evidence: `${rows.length} of ${rows.length} SVG and PNG files decode to their exact URL (${path.basename(dir)}\\${prefix}manifest.json)`, by: "tags command", on: today }
    : { result: "Not applicable", evidence: "No new tags in this version", by: "tags command", on: today };
  writeFileSync(
    verificationFile,
    await verificationXlsx({ company: version.company_name, batch: intakeRef(ctx), version: label, mode: test ? "SIMULATED" : "", prefill: { 8: line8 } })
  );
  ctx.log(`pilot verification sheet: ${verificationFile}${test ? " (SIMULATED: a local or staging batch never counts)" : ""}. Lines 9 and 10 need a named person at the machine.`);
}
