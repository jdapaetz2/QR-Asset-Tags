/**
 * Engineering Phase E4B: the onboarding batch commands (loaded by scripts/onboarding/batch.mjs AFTER its target guard).
 *
 *   preflight  freeze the package, run every check, write the reports              (reads only)
 *   enrich     suggest manuals for models without one; --accept / --reject             (local files only)
 *   plan       the plan for approval: check\plan-v<k>.json                              (reads only)
 *   apply      create the drafts from an approved plan, in chunks; run again to resume
 *   review     a model group's checklist; --approve records the human review
 *   report     the batch QA report with machine checks
 *   time       log hands-on minutes per activity
 *   abort      stop a running apply at its next chunk
 *   rollback   remove this batch's untouched drafts (dry run first; --apply with an approved rollback plan)
 *
 * The launch (E5A, docs/phase-e/LAUNCH_APPROVAL.md; lib/onboarding/batch/launch.ts):
 *   launch     prepare the next launch version for the customer's review: check\launch-v<k>.html, check\email-03-v<k>.txt
 *   release    release the approved version (pages go live; one code per machine that wants a tag); run again to resume
 *   tags       the tag manifest and artwork (SVG + PNG, each decoded to the exact URL); creates nothing in the database
 *
 * Only `release` publishes or creates tag codes, and only for the version the customer approved in the app. Nothing
 * here invites anyone or sends email. See docs/phase-e/ONBOARDING_BATCH.md.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { inspectContent } from "@/scripts/lib/content-inspect.mjs";
import { guardedFetch } from "@/scripts/lib/content-fetch.mjs";
import { planHash, samePlan } from "@/scripts/lib/content-library.mjs";
import { sha256 } from "@/scripts/lib/showcase-archive.mjs";
import { diffVersions, type DiffItem } from "@/lib/launch/diff";
import { EMAILS } from "@/scripts/phase-e/intake/documents.mjs";
import { checkBatch } from "@/scripts/phase-e/intake/onboard.mjs";
import { fillTemplate } from "@/scripts/phase-e/intake/outputs.mjs";
import { freezePackage, readPackage } from "@/scripts/phase-e/intake/package.mjs";
import { isUnknown, readWorkbook } from "@/scripts/phase-e/intake/read.mjs";
import { emailDraftText, plainText } from "@/scripts/phase-e/intake/render-docx.mjs";

import { abortBatch, applyPlan, batchForPlan, BatchRefusal, reviewModel, rollbackBatch, type LedgerSummary } from "./apply";
import { findManuals, type SourceMap } from "./enrich";
import {
  buildLaunchVersion,
  launchReportHtml,
  preparePayload,
  prepareVersion,
  releaseLaunch,
  tagFiles,
  type LaunchVersionDraft,
  type TagOrder,
} from "./launch";
import { convertCoverPhoto } from "./photos";
import { buildPlan, type ContractManifest, type PackageFile, type Person } from "./plan";
import { machineChecks, reportHtml, type LedgerItem } from "./report";
import { loadOrgSnapshot } from "./snapshot";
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
};

const ACTIVITIES = ["preflight", "mapping", "research", "authoring", "review", "qa"];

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

type Prepared = { plan: BatchPlan; planSha: string; packageVersion: number; packageDir: string; people: Person[] };

/** Freeze the package, read the kit's outputs, snapshot the organization, and build the plan. Reads only. */
async function prepare(ctx: CliContext, { runKitCheck }: { runKitCheck: boolean }): Promise<Prepared> {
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
  });
  return { plan, planSha: planHash(plan), packageVersion: pkg.version, packageDir: pkg.dir, people };
}

function writeReport(ctx: CliContext, p: Prepared, extra: Partial<Parameters<typeof reportHtml>[0]> = {}): string {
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
      ...extra,
    })
  );
  return file;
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
function readPlanFile(ctx: CliContext): BatchPlan {
  const explicit = flag(ctx, "plan");
  let file = explicit ? path.resolve(explicit) : null;
  if (!file) {
    const dir = path.join(ctx.batchDir, "check");
    const plans = existsSync(dir) ? readdirSync(dir).filter((f) => /^plan-v\d+\.json$/.test(f)).sort((a, b) => Number(a.slice(6, -5)) - Number(b.slice(6, -5))) : [];
    if (!plans.length) throw new BatchRefusal("no plan yet: run `plan` first");
    file = path.join(dir, plans.at(-1)!);
  }
  return JSON.parse(readFileSync(file, "utf8")) as BatchPlan;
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

/** The CALL SHEET values of the frozen package's setup workbook (the tag order and the approver come from it). */
async function packageCompanyValues(ctx: CliContext, plan: BatchPlan): Promise<Record<string, unknown>> {
  const dir = packageDirFor(ctx, plan);
  const doc = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { files: PackageFile[] };
  const workbook = doc.files.find((f) => f.role === "workbook");
  if (!workbook) return {};
  const bytes = readFileSync(path.join(dir, workbook.path));
  if (sha256(bytes) !== workbook.sha256) throw new BatchRefusal(`${workbook.path} changed since the package was frozen`);
  const intake = (await readWorkbook(bytes, { file: "setup-workbook.xlsx" })) as { company?: { values?: Record<string, unknown> } };
  return intake.company?.values ?? {};
}

const known = (v: unknown) => (typeof v === "string" && v.trim() && !isUnknown(v.trim()) ? v.trim() : null);

function tagOrderFrom(cv: Record<string, unknown>): TagOrder {
  return { size: known(cv["tags.size"]), material: known(cv["tags.material"]), mounting: known(cv["tags.mounting"]), ship_to: known(cv["tags.ship_to"]), contact: known(cv["tags.contact"]) };
}

/** Email 03 for this version (the kit's template, filled). Nothing is sent: the operator sends it. */
function launchEmail(input: { cv: Record<string, unknown>; company: string; label: string; draft: LaunchVersionDraft; reviewUrl: string | null; sender: string }): string {
  const email = EMAILS.find((e: { file: string }) => e.file === "03-preview-ready");
  if (!email) throw new Error("the kit has no email 03");
  const first = (name: unknown) => known(name)?.split(/\s+/)[0] ?? null;
  return plainText(
    fillTemplate(emailDraftText(email), {
      company_name: input.company,
      approver_first_name: first(input.cv["approver.name"]),
      approver_title: known(input.cv["approver.title"]),
      content_version: input.label,
      asset_count: input.draft.items.length,
      included_codes_summary: input.draft.included_codes_summary,
      excluded_note: input.draft.excluded_note,
      preview_link: input.reviewUrl,
      sender_name: input.sender,
    })
  );
}

async function versionItems(ctx: CliContext, reviewId: string): Promise<DiffItem[]> {
  const { data, error } = await ctx.supabase
    .from("launch_review_items")
    .select("asset_id, asset_code, snapshot, snapshot_sha256")
    .eq("review_id", reviewId)
    .eq("organization_id", ctx.organizationId)
    .order("ordinal");
  if (error) throw new Error(`reading the version's machines failed (${error.message})`);
  return (data ?? []) as DiffItem[];
}

export async function runCommand(ctx: CliContext): Promise<number> {
  const hosted = ctx.target !== "local";
  switch (ctx.command) {
    case "preflight": {
      const p = await prepare(ctx, { runKitCheck: true });
      summarize(ctx, p);
      writeFileSync(path.join(checkDir(ctx), "preflight.json"), `${JSON.stringify({ plan_sha256: p.planSha, package_version: p.packageVersion, counts: p.plan.counts, review_state: p.plan.review_state, tags: p.plan.tags, organization_reasons: p.plan.organization_reasons }, null, 2)}\n`);
      ctx.log(`Open ${writeReport(ctx, p)} · the customer's one email: ${path.join(ctx.batchDir, "check", "questions-email.txt")}`);
      return 0;
    }
    case "plan": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("a hosted plan needs a clean git tree (the plan records the exact commit)");
      const p = await prepare(ctx, { runKitCheck: true });
      summarize(ctx, p);
      const file = path.join(checkDir(ctx), `plan-v${p.packageVersion}.json`);
      writeFileSync(file, `${JSON.stringify(p.plan, null, 2)}\n`);
      writeReport(ctx, p);
      ctx.log(`plan sha256 ${p.planSha}`);
      ctx.log(`written to ${file}. Apply it with: apply --approved-plan="${file}"`);
      return 0;
    }
    case "apply": {
      if (hosted && !ctx.git.clean) throw new BatchRefusal("a hosted apply needs a clean git tree");
      const p = await prepare(ctx, { runKitCheck: false });
      const approvedFile = flag(ctx, "approved-plan");
      if (hosted || approvedFile) {
        if (!approvedFile) throw new BatchRefusal(`${ctx.target} applies only an approved plan: --approved-plan=<file>`);
        const approved = JSON.parse(readFileSync(path.resolve(approvedFile), "utf8"));
        if (!samePlan(approved, p.plan)) throw new BatchRefusal("the approved plan differs from the plan computed now; nothing was written (run plan again)");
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
      const { items } = await ledger(ctx, p.planSha);
      const after = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
      const checks = machineChecks(p.plan, after, items);
      ctx.log(`machine checks: ${checks.filter((c) => c.ok).length} pass, ${checks.filter((c) => !c.ok).length} fail · ${writeReport(ctx, p, { items, checks })}`);
      return result.status === "applied" ? 0 : 3;
    }
    case "review": {
      const plan = readPlanFile(ctx);
      const sha = planHash(plan);
      const modelKey = flag(ctx, "model");
      if (!modelKey) {
        for (const m of plan.models) ctx.log(`${m.model_key}: ${m.asset_codes.length} machines · manual ${m.manual.kind} · ${m.review_state}`);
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
      const out = await reviewModel(plan, sha, modelKey, reviewer, flag(ctx, "note"), { supabase: ctx.supabase });
      if (out.revisionId) ctx.log(`${modelKey}: reviewed; manual ${out.state} (revision ${out.revisionId}). Run apply again to link its manual to the machines.`);
      else ctx.log(`${modelKey}: reviewed (no manual).`);
      return 0;
    }
    case "report": {
      const plan = readPlanFile(ctx);
      const sha = planHash(plan);
      const { summary, items } = await ledger(ctx, sha);
      const after = await loadOrgSnapshot(ctx.supabase, ctx.organizationId);
      const checks = machineChecks(plan, after, items);
      const p: Prepared = { plan, planSha: sha, packageVersion: 0, packageDir: "", people: [] };
      const file = writeReport(ctx, p, { items, checks });
      ctx.log(`batch ${summary ? `v${summary.version} ${summary.status}` : "not applied yet"}`);
      ctx.log(`machine checks: ${checks.filter((c) => c.ok).length} pass, ${checks.filter((c) => !c.ok).length} fail · ${file}`);
      return checks.every((c) => c.ok) ? 0 : 1;
    }
    case "time": {
      const activity = flag(ctx, "activity");
      const minutes = Number(flag(ctx, "minutes"));
      if (!activity || !ACTIVITIES.includes(activity)) throw new BatchRefusal(`--activity must be one of ${ACTIVITIES.join(", ")}`);
      if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600) throw new BatchRefusal("--minutes must be 1 to 600");
      appendFileSync(path.join(checkDir(ctx), "time-log.jsonl"), `${JSON.stringify({ activity, minutes, at: new Date().toISOString(), note: flag(ctx, "note") })}\n`);
      ctx.log(`logged ${minutes} min of ${activity}`);
      return 0;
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
      const cv = await packageCompanyValues(ctx, plan);
      const draft = buildLaunchVersion({
        plan,
        ledger: items,
        checks,
        held: new Set(after.heldAssetIds),
        existing: new Set(after.assets.map((a) => a.id)),
        exclude: list(ctx, "exclude"),
        tagOrder: tagOrderFrom(cv),
        names: new Map(after.assets.map((a) => [a.id, a.asset_name])),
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
      const diff = prepared.previous_review_id ? diffVersions(await versionItems(ctx, prepared.previous_review_id), await versionItems(ctx, prepared.review_id)) : [];
      const reviewUrl = ctx.reviewBaseUrl ? `${ctx.reviewBaseUrl.replace(/\/+$/, "")}/dashboard/launch` : null;
      const consoleUrl = ctx.reviewBaseUrl ? `${ctx.reviewBaseUrl.replace(/\/+$/, "")}/owner/organizations/${ctx.organizationId}/launch` : null;
      const company = plan.organization.name;
      const report = path.join(checkDir(ctx), `launch-v${prepared.version}.html`);
      writeFileSync(
        report,
        launchReportHtml({ company, target: ctx.target, label: prepared.label, previousLabel, draft, diff, generatedAt: new Date().toISOString(), reviewUrl, consoleUrl })
      );
      const emailFile = path.join(checkDir(ctx), `email-03-v${prepared.version}.txt`);
      writeFileSync(emailFile, launchEmail({ cv, company, label: prepared.label, draft, reviewUrl, sender: operator }));
      ctx.log(`${prepared.label}: ${draft.items.length} machines for review · ${draft.excluded.length} left out · ${draft.tag_order.new_tags} new tags${previousLabel ? ` · replaces ${previousLabel} (${prepared.previous_status?.replace("_", " ")}) · ${diff.length} machines changed` : ""}`);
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
      if (result.orgChanged) ctx.log("the company's own details changed after this version was prepared (name, logo, colour, support contacts): check the live pages.");
      if (result.status === "releasing") {
        ctx.log("not finished: run release again to resume (released machines are skipped; no second code is made).");
        return 3;
      }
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
      return ready === rows.length ? 0 : 1;
    }
    default:
      throw new BatchRefusal("commands: preflight · enrich · plan · apply · review · report · time · abort · rollback · launch · release · tags");
  }
}
