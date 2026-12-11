/**
 * Engineering Phase E5B: where a batch stands, as one of twelve implementation stages (docs/ONBOARDING_OPERATIONS_RUNBOOK.md
 * §2), who owns the next step, and which draft to send. `status` reads only records that already exist:
 *
 *   the batch folder   email-1-welcome.txt, inbox\, check\run.json (onboard:check), check\preflight.json, the plans,
 *                      the email drafts, tags\<version>\ (the tag manifest and the tag order with its typed dates) and
 *                      check\pilot-verification.xlsx (filled by people; a SIMULATED sheet never counts)
 *   the database       the onboarding batch for the newest plan, its model-group reviews, and this batch's launch
 *                      versions (found by the intake reference they store), read-only
 *
 * Never the rental state, and it writes nothing. Stages 1–4 need no database, so they work before an organization is
 * recorded. loadStageEvidence() gathers; deriveStage() decides (pure, tested in status.test.ts).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";

import { planHash } from "@/scripts/lib/content-library.mjs";
import { codeSummary } from "@/scripts/phase-e/intake/codes.mjs";
import { zonedDate } from "@/scripts/phase-e/intake/outputs.mjs";
import { readTagOrder, readVerification } from "@/scripts/phase-e/intake/trackers.mjs";

import type { BatchPlan } from "./types";

/**
 * Who puts the tags on (D5, decided 2026-12-11): the customer, unless their agreement says Mulemark does. The workbook's
 * tags.installer is Customer or Mulemark; a blank, and an older workbook's "Not decided", read as Customer.
 */
export function tagInstaller(value: unknown): "Customer" | "Mulemark" {
  return typeof value === "string" && /mulemark/i.test(value) ? "Mulemark" : "Customer";
}

export type Owner = "customer" | "mulemark" | "installer";

export const STAGES = [
  { n: 1, key: "intake_requested", title: "Intake requested" },
  { n: 2, key: "received", title: "Received" },
  { n: 3, key: "preflight_incomplete", title: "Preflight incomplete" },
  { n: 4, key: "customer_correction", title: "Customer correction" },
  { n: 5, key: "preparing_drafts", title: "Preparing drafts" },
  { n: 6, key: "internal_qa", title: "Internal QA" },
  { n: 7, key: "customer_review", title: "Customer review" },
  { n: 8, key: "approved", title: "Approved" },
  { n: 9, key: "software_published", title: "Software published" },
  { n: 10, key: "tags_in_production", title: "Tags in production" },
  { n: 11, key: "installed_verified", title: "Installed and verified" },
  { n: 12, key: "pilot_active", title: "Pilot active" },
] as const;

export type VersionEvidence = {
  version: number;
  label: string;
  status: string;
  included_count: number;
  created_at: string;
  status_changed_at: string;
  release_finished_at: string | null;
  /** Machines of the version left out when it was prepared ({ code, reason }). */
  excluded: { code: string; reason: string }[];
  /** After a release: machines changed since approval (still held) and stopped ones. */
  skipped_changed: number;
  stopped: number;
  new_tags: number;
  /** The customer's words, when they asked for changes. */
  change_request: string | null;
};

export type VerificationLine = { n: number; physical: boolean; result: string | null; evidence: string | null; by: string | null; on: string | null };

export type StageEvidence = {
  welcome: { file: string; at: string } | null;
  /** The customer's list at the top of inbox\, and how many files the inbox holds. */
  inbox: { list: string | null; list_at: string | null; files: number };
  check: {
    checked_at: string;
    machines: number;
    customer_items: number;
    mulemark_items: number;
    questions_email_version: number | null;
    received_email: boolean;
    target_date: string | null;
    first_subset: { fits: boolean; subset_machines: number; total_machines: number } | null;
    /** Machines the customer chose to leave out for now (ASSETS › This batch): not drafted in this batch. */
    left_out: string[];
  } | null;
  preflight: { at: string; blockers: string[] } | null;
  plan: { version: number; sha256: string; at: string; machines: number; models: number } | null;
  batch: { version: number; status: string; open_items: number; documents_waiting: number; updated_at: string } | null;
  /** The newest plan's model groups: how many have a review, and how many of those were carried from an earlier plan. */
  groups: { total: number; reviewed: number; carried?: number } | null;
  versions: VersionEvidence[];
  /** The newest tag files (tags\<label>\), with the tag order's typed dates. */
  tags: { label: string; dir: string; rows: number; ready: number; test: boolean; at: string } | null;
  tagOrder: { proof: string | null; proof_scan: string | null; ordered: string | null; shipped: string | null; delivered: string | null; installer: string | null } | null;
  verification: { file: string; mode: string | null; lines: VerificationLine[] } | null;
  drafts: string[];
  database: boolean;
};

export type StageStatus = {
  stage: number;
  key: (typeof STAGES)[number]["key"];
  title: string;
  since: string | null;
  owner: Owner;
  /** Who, in words (the installer is the customer, unless the agreement says Mulemark, or a name typed on the tag order). */
  owner_words: string;
  next: string;
  /** The draft to send now (relative to the batch folder), if any. */
  message: string | null;
  notes: string[];
};

const STAGE = (n: number) => STAGES[n - 1];
/** The calendar date in Pacific Time, the kit's time zone: Day 0 and the target count from it (a date-only value stays). */
const day = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  try {
    return zonedDate(iso) as string;
  } catch {
    return iso.slice(0, 10);
  }
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Whether instant a is after instant b (ISO strings in any offset; false when either is missing). */
const later = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && Date.parse(a) > Date.parse(b));
const RELEASED = ["released", "partly_released"];
const IN_PLAY = ["open", "changes_requested", "approved", "releasing"];

function versionWords(v: VersionEvidence): string {
  switch (v.status) {
    case "open":
      return `waiting for the customer's review (send check\\email-03-v${v.version}.txt if you haven't)`;
    case "changes_requested":
      return `the customer asked for changes${v.change_request ? `: "${v.change_request}"` : ""}`;
    case "approved":
      return "approved: run release";
    case "releasing":
      return "release not finished: run release again";
    default:
      return v.status.replace("_", " ");
  }
}

/** The stage, owner, next step and draft, from the evidence. Checks from the last stage back; the first match wins. */
export function deriveStage(e: StageEvidence): StageStatus {
  const notes: string[] = [];
  const out = (n: number, since: string | null, owner: Owner, next: string, message: string | null = null, ownerWords?: string): StageStatus => ({
    stage: n,
    key: STAGE(n).key,
    title: STAGE(n).title,
    since: day(since),
    owner,
    owner_words: ownerWords ?? (owner === "mulemark" ? "Mulemark" : "the customer"),
    next,
    message: message && e.drafts.includes(message) ? message : null,
    notes,
  });

  const versions = [...e.versions].sort((a, b) => a.version - b.version);
  const latest = versions.at(-1) ?? null;
  const released = [...versions].reverse().find((v) => RELEASED.includes(v.status)) ?? null;
  const inPlay = versions.find((v) => IN_PLAY.includes(v.status)) ?? null;

  // Side notes that hold at every stage they apply to.
  if (released) {
    if (released.skipped_changed) notes.push(`${plural(released.skipped_changed, "machine")} of ${released.label} changed after approval and stay held: prepare a version for them (launch).`);
    if (released.stopped) notes.push(`${plural(released.stopped, "machine")} of ${released.label} stopped during release: check them in the owner console.`);
    const left = released.excluded.length;
    if (left) notes.push(`${plural(left, "machine")} left out of ${released.label} (waiting on answers, still being finished or at the customer's request).`);
    if (inPlay && inPlay.version > released.version) notes.push(`${inPlay.label} (${plural(inPlay.included_count, "machine")}): ${versionWords(inPlay)}.`);
    const newestReleased = released;
    if (e.tags && e.tags.label !== newestReleased.label && newestReleased.new_tags > 0) notes.push(`${newestReleased.label} has no tag files yet: run tags.`);
  }
  if (e.check && e.check.customer_items > 0 && (e.plan || latest)) notes.push(`${plural(e.check.customer_items, "customer question")} still open (questions email v${e.check.questions_email_version ?? "?"}); those machines wait or are left out.`);
  if (e.check?.left_out.length) notes.push(`Left out for now at the customer's request: ${codeSummary(e.check.left_out)}. Not drafted in this batch until ASSETS › This batch says Include.`);
  if (e.verification && e.verification.mode !== "REAL") notes.push(`The pilot verification sheet is ${e.verification.mode ?? "not marked REAL or SIMULATED"}: only a REAL sheet counts.`);

  // 12 and 11: the pilot verification sheet, REAL only. Lines 9 and 10 need a named person; a screenshot never does it.
  const v = e.verification;
  if (released && v && v.mode === "REAL") {
    const line = (n: number) => v.lines.find((l) => l.n === n);
    const passed = (l: VerificationLine | undefined) => Boolean(l && l.result === "Pass" && l.by);
    const settled = (l: VerificationLine) => passed(l) || l.result === "Not applicable";
    const open = v.lines.filter((l) => !settled(l));
    const lastOn = v.lines.map((l) => l.on).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null;
    if (!open.length) return out(12, lastOn, "mulemark", "Check in at day 7 and day 30 with the observed numbers (email 05, the baseline queries).");
    if (passed(line(9)) && passed(line(10))) return out(11, line(10)?.on ?? null, "mulemark", `Finish the pilot verification sheet: line${open.length === 1 ? "" : "s"} ${open.map((l) => l.n).join(", ")} still open (${v.file}).`);
  }

  // 10: the tag files of the newest released version exist (or it needed no new tags).
  if (released && ((e.tags && e.tags.label === released.label) || released.new_tags === 0)) {
    const t = e.tagOrder;
    // Who puts the tags on, from the tag order's HANDOFF: the customer unless it says Mulemark (a blank and an older
    // "Not decided" mean the customer); a name typed there is shown as typed.
    const typed = t?.installer?.trim() ?? "";
    const installer = !typed || /not decided|customer/i.test(typed) ? "the customer" : /mulemark/i.test(typed) ? "Mulemark" : typed;
    if (released.new_tags === 0) return out(10, released.release_finished_at, "installer", "No new tags in this version. Scan one tagged machine, then a named person fills verification lines 9–10.", null, installer);
    if (t?.delivered) return out(10, t.delivered, "installer", `Delivered ${t.delivered}. Attach the tags (mulemark-tag-install.pdf), scan one, then a named person fills verification lines 9–10.`, null, installer);
    const step = t?.shipped ? `Shipped ${t.shipped}: type the delivered date on the tag order when they arrive.` : t?.ordered ? `Ordered ${t.ordered}: type the shipped date on the tag order.` : t?.proof_scan ? `Printed proof scanned ${t.proof_scan}: order the tags, then type the date.` : t?.proof ? `Proof approved ${t.proof}: scan the printed proof with a phone, then type the date.` : `Artwork ready: send it for a proof, then type each date on the tag order as it happens. Send check\\email-04-v${released.version}.txt if you haven't.`;
    return out(10, t?.shipped ?? t?.ordered ?? t?.proof_scan ?? t?.proof ?? e.tags?.at ?? null, "mulemark", step);
  }

  // 9: released (all, or partly).
  if (released) {
    return out(9, released.release_finished_at, "mulemark", `Run tags. Then fill in the tag status in check\\email-04-v${released.version}.txt, attach the two sheets in to-send\\ and send it.`, `check\\email-04-v${released.version}.txt`);
  }

  // 8 and 7: the version in play.
  if (inPlay?.status === "releasing") return out(8, inPlay.status_changed_at, "mulemark", `Run release again to finish ${inPlay.label}: released machines are skipped and no second code is made.`);
  if (inPlay?.status === "approved") return out(8, inPlay.status_changed_at, "mulemark", `${inPlay.label} is approved: run release --operator="Your Name".`);
  if (inPlay?.status === "open") {
    // E5B cold read: a plan written after this version was prepared may be meant to replace it.
    if (e.plan && later(e.plan.at, inPlay.created_at)) notes.push(`Plan v${e.plan.version} was written after ${inPlay.label} was prepared. If it replaces ${inPlay.label}: apply it, review its groups again, then launch a new version.`);
    return out(7, inPlay.created_at, "customer", `The customer checks one page per model on a phone and approves ${inPlay.label} in the app (${plural(inPlay.included_count, "machine")}).`, `check\\email-03-v${inPlay.version}.txt`);
  }

  // 6 and 5: drafting and internal QA (a change request or a withdrawn version comes back here). Once a new plan is
  // written after the request, the stage follows that work and the request stays as a note.
  if (latest?.status === "changes_requested") {
    const asked = `The customer asked for changes to ${latest.label}${latest.change_request ? `: "${latest.change_request}"` : ""}`;
    if (!(e.plan && later(e.plan.at, latest.status_changed_at))) {
      return out(5, latest.status_changed_at, "mulemark", `${asked}. Make them as the runbook's §5 says (a fact from their list: the workbook, onboard:check, plan and apply, then review the groups that changed; page content: their Administrator in the app, or Mulemark in the owner console on their instruction), then launch a new version.`);
    }
    notes.push(`${asked}. In progress: once the new plan is applied and its groups reviewed, launch a new version.`);
  }
  if (latest?.status === "withdrawn") return out(6, latest.status_changed_at, "mulemark", `${latest.label} was withdrawn: correct what's needed, then launch a new version.`);
  const b = e.batch;
  if (b && b.status !== "rolled_back" && b.status !== "superseded") {
    const onlyManualsWait = b.status === "partial" && b.open_items > 0 && b.open_items === b.documents_waiting;
    if (b.status === "applied" || onlyManualsWait) {
      const g = e.groups;
      const left = g ? g.total - g.reviewed : null;
      const next = left
        ? `Review the model groups (${g!.reviewed} of ${g!.total} done${g!.carried ? `, ${g!.carried} carried from an earlier plan` : ""}): review --model=<key> --approve --reviewer="Your Name", then apply again${onlyManualsWait ? " to link their manuals" : ""}.`
        : onlyManualsWait
          ? "Every group is reviewed: run apply again to link the manuals, then report and launch."
          : 'Run report, check report.html, then launch --operator="Your Name".';
      return out(6, b.updated_at, "mulemark", next);
    }
    if (b.status === "applying") return out(5, b.updated_at, "mulemark", "Apply is running (or stopped mid-way): run apply again with the same approved plan to resume.");
    if (b.status === "partial") return out(5, b.updated_at, "mulemark", `Apply stopped with ${plural(b.open_items, "open item")}: run apply again with the same approved plan to resume.`);
    if (b.status === "aborted") return out(5, b.updated_at, "mulemark", "Apply was aborted: run apply again to resume, or rollback.");
  }
  if (b?.status === "rolled_back") notes.push(`Batch v${b.version} was rolled back.`);
  if (e.plan) return out(5, e.plan.at, "mulemark", `Plan v${e.plan.version} is written (${plural(e.plan.machines, "machine")}, ${plural(e.plan.models, "model group")}): check it, then apply --approved-plan.`);

  // 4, 3 and Day 0: the kit's check, and the batch's preflight. Mulemark's own to-do (manual searches, page checks) is
  // the work of Days 1–2, so it never holds a batch before Day 0; an organization blocker from preflight does.
  const c = e.check;
  if (c && c.machines > 0) {
    const blockers = e.preflight?.blockers ?? [];
    for (const bl of blockers) notes.push(`Stops the batch: ${bl}`);
    if (c.customer_items > 0) {
      if (c.mulemark_items > 0) notes.push(`Mulemark's own to-do meanwhile: ${plural(c.mulemark_items, "item")} (check\\to-do.md).`);
      return out(4, c.checked_at, "customer", `Waiting on ${plural(c.customer_items, "answer")} (questions email v${c.questions_email_version ?? "?"}). Type their answers into the workbook (files they send go in inbox\\'s folders), then run onboard:check again.`, "check\\questions-email.txt");
    }
    if (blockers.length) return out(3, e.preflight?.at ?? c.checked_at, "mulemark", `Preflight found ${plural(blockers.length, "organization blocker")}: fix ${blockers.length === 1 ? "it" : "them"} in the owner console, then run preflight again.`);
    // Day 0: nothing left to ask the customer.
    if (c.target_date) notes.push(`Day 0: ${day(c.checked_at)}. Preview target: ${c.target_date} (a target, not a promise).`);
    if (c.first_subset && !c.first_subset.fits) notes.push(`Proposed first subset: ${c.first_subset.subset_machines} of ${c.first_subset.total_machines} machines (see the received email).`);
    if (c.mulemark_items > 0) notes.push(`Mulemark's own to-do: ${plural(c.mulemark_items, "item")} (check\\to-do.md), the work of Days 1–2.`);
    if (e.preflight) return out(5, e.preflight.at ?? c.checked_at, "mulemark", "Preflight is clear. In the owner console, enter the company contact and invite the people report.html lists; then plan and apply. Send the received email if you haven't.", "check\\received-email.txt");
    return out(5, c.checked_at, "mulemark", "Everything is in (Day 0). Send the received email, then preflight, plan and apply.", "check\\received-email.txt");
  }

  // 2 and 1: the inbox.
  if (e.inbox.list) return out(2, e.inbox.list_at, "mulemark", "Their list is in inbox\\. Fill the setup workbook from the call, then run onboard:check.");
  return out(1, e.welcome?.at ?? null, "customer", "Waiting on the customer's equipment list and the 30-minute call.", "email-1-welcome.txt");
}

// ---------------------------------------------------------------------------------------------------------------------
// Gathering the evidence
// ---------------------------------------------------------------------------------------------------------------------

const json = <T>(file: string): T | null => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null);
const mtime = (file: string) => statSync(file).mtime.toISOString();

function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) n += entry.isDirectory() ? countFiles(path.join(dir, entry.name)) : 1;
  return n;
}

/** The newest file of a folder matching a pattern with a number, as [file, number]. */
function newestNumbered(dir: string, pattern: RegExp): [string, number] | null {
  if (!existsSync(dir)) return null;
  const hits = readdirSync(dir)
    .map((f) => [f, pattern.exec(f)] as const)
    .filter((x): x is readonly [string, RegExpExecArray] => Boolean(x[1]))
    .map(([f, m]) => [f, Number(m[1])] as [string, number])
    .sort((a, b) => a[1] - b[1]);
  return hits.at(-1) ?? null;
}

export async function loadStageEvidence(input: { batchDir: string; supabase: SupabaseClient | null; organizationId: string | null }): Promise<StageEvidence> {
  const { batchDir, supabase, organizationId } = input;
  const at = (...parts: string[]) => path.join(batchDir, ...parts);
  const checkDir = at("check");

  const welcomeFile = at("email-1-welcome.txt");
  const inboxDir = at("inbox");
  const lists = existsSync(inboxDir) ? readdirSync(inboxDir, { withFileTypes: true }).filter((d) => d.isFile() && /\.(csv|xlsx)$/i.test(d.name)).map((d) => d.name).sort() : [];
  const list = lists.length === 1 ? lists[0] : null;

  type Run = { checked_at: string; summary?: { total?: number }; items?: { customer?: number; mulemark?: number }; questions_email_version?: number | null; received_email?: string | null; target_date?: string | null; first_subset?: { fits: boolean; subset_machines: number; total_machines: number } | null; left_out?: string[] };
  const run = json<Run>(path.join(checkDir, "run.json"));
  type Preflight = { organization_reasons?: { severity: string; message: string }[] };
  const preflightFile = path.join(checkDir, "preflight.json");
  const preflight = json<Preflight>(preflightFile);

  const planHit = newestNumbered(checkDir, /^plan-v(\d+)\.json$/);
  const plan = planHit ? (JSON.parse(readFileSync(path.join(checkDir, planHit[0]), "utf8")) as BatchPlan) : null;
  const planSha = plan ? (planHash(plan) as string) : null;

  const drafts = [
    ...(existsSync(welcomeFile) ? ["email-1-welcome.txt"] : []),
    ...(existsSync(checkDir) ? readdirSync(checkDir).filter((f) => /^(questions-email|received-email|email-0[34]-v\d+)\.txt$/.test(f)).map((f) => `check\\${f}`) : []),
  ];

  // The newest tag files: tags\<TEST-?><label>\ with a manifest.
  let tags: StageEvidence["tags"] = null;
  let tagOrder: StageEvidence["tagOrder"] = null;
  const tagsRoot = at("tags");
  if (existsSync(tagsRoot)) {
    const dirs = readdirSync(tagsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const test = d.name.startsWith("TEST-");
        const manifest = path.join(tagsRoot, d.name, `${test ? "TEST-" : ""}manifest.json`);
        return existsSync(manifest) ? { dir: path.join(tagsRoot, d.name), test, manifest, label: d.name.replace(/^TEST-/, "") } : null;
      })
      .filter((x): x is { dir: string; test: boolean; manifest: string; label: string } => Boolean(x))
      .sort((a, b) => Number(/^v(\d+)-/.exec(a.label)?.[1] ?? 0) - Number(/^v(\d+)-/.exec(b.label)?.[1] ?? 0));
    const newest = dirs.at(-1);
    if (newest) {
      const m = JSON.parse(readFileSync(newest.manifest, "utf8")) as { rows: { artwork_ready: boolean }[] };
      tags = { label: newest.label, dir: newest.dir, rows: m.rows.length, ready: m.rows.filter((r) => r.artwork_ready).length, test: newest.test, at: mtime(newest.manifest) };
      const orderFile = path.join(newest.dir, `${newest.test ? "TEST-" : ""}tag-order-${newest.label}.xlsx`);
      if (existsSync(orderFile)) {
        const o = await readTagOrder(readFileSync(orderFile));
        tagOrder = { proof: o.proof, proof_scan: o.proof_scan, ordered: o.ordered, shipped: o.shipped, delivered: o.delivered, installer: o.installer };
      }
    }
  }

  const verificationFile = path.join(checkDir, "pilot-verification.xlsx");
  const verification = existsSync(verificationFile) ? { file: "check\\pilot-verification.xlsx", ...((await readVerification(readFileSync(verificationFile))) as { mode: string | null; lines: VerificationLine[] }) } : null;

  const evidence: StageEvidence = {
    welcome: existsSync(welcomeFile) ? { file: "email-1-welcome.txt", at: mtime(welcomeFile) } : null,
    inbox: { list, list_at: list ? mtime(path.join(inboxDir, list)) : null, files: countFiles(inboxDir) },
    check: run
      ? {
          checked_at: run.checked_at,
          machines: run.summary?.total ?? 0,
          customer_items: run.items?.customer ?? 0,
          mulemark_items: run.items?.mulemark ?? 0,
          questions_email_version: run.questions_email_version ?? null,
          received_email: Boolean(run.received_email),
          target_date: run.target_date ?? null,
          first_subset: run.first_subset ?? null,
          left_out: Array.isArray(run.left_out) ? run.left_out.map(String) : [],
        }
      : null,
    preflight: preflight ? { at: mtime(preflightFile), blockers: (preflight.organization_reasons ?? []).filter((r) => r.severity === "blocker").map((r) => r.message) } : null,
    plan: plan && planHit ? { version: planHit[1], sha256: planSha!, at: mtime(path.join(checkDir, planHit[0])), machines: plan.counts?.machines ?? plan.assets.length, models: plan.models.length } : null,
    batch: null,
    groups: null,
    versions: [],
    tags,
    tagOrder,
    verification,
    drafts,
    database: Boolean(supabase && organizationId),
  };
  if (!supabase || !organizationId) return evidence;

  // The onboarding batch for the newest plan, and its model-group reviews.
  if (plan && planSha) {
    const { data: rows, error } = await supabase
      .from("onboarding_batches")
      .select("id, version, status, counts, updated_at")
      .eq("organization_id", organizationId)
      .eq("plan_sha256", planSha)
      .order("version", { ascending: false });
    if (error) throw new Error(`reading the batch failed (${error.message})`);
    const live = ["applying", "partial", "applied", "aborted"];
    const row = ((rows ?? []) as { id: string; version: number; status: string; counts: Record<string, number>; updated_at: string }[]).sort((a, b) => Number(live.includes(b.status)) - Number(live.includes(a.status)))[0];
    if (row) {
      evidence.batch = { version: row.version, status: row.status, open_items: row.counts?.open_items ?? 0, documents_waiting: row.counts?.documents_waiting_for_review ?? 0, updated_at: row.updated_at };
      const keys = plan.models.map((m) => m.item_key);
      const reviewed = new Set<string>();
      const carried = new Set<string>();
      for (let from = 0; from < keys.length; from += 200) {
        const { data, error: e2 } = await supabase.from("onboarding_batch_items").select("item_key, result").eq("batch_id", row.id).eq("organization_id", organizationId).in("item_key", keys.slice(from, from + 200));
        if (e2) throw new Error(`reading the model groups failed (${e2.message})`);
        for (const it of (data ?? []) as { item_key: string; result: { review?: { carried?: unknown } } | null }[]) {
          if (it.result?.review) reviewed.add(it.item_key);
          if (it.result?.review?.carried) carried.add(it.item_key);
        }
      }
      evidence.groups = { total: keys.length, reviewed: reviewed.size, carried: carried.size };
    }
  }

  // This batch's launch versions: the intake reference each version stores (batch_ref.intake).
  const intake = plan?.intake_ref ?? `${path.basename(path.dirname(batchDir))}/${path.basename(batchDir)}`;
  const { data: reviews, error: reviewsError } = await supabase
    .from("launch_reviews")
    .select("id, version, label, status, included_count, created_at, status_changed_at, release_finished_at, excluded")
    .eq("organization_id", organizationId)
    .eq("batch_ref->>intake", intake)
    .order("version");
  if (reviewsError) throw new Error(`reading the launch versions failed (${reviewsError.message})`);
  for (const r of (reviews ?? []) as { id: string; version: number; label: string; status: string; included_count: number; created_at: string; status_changed_at: string; release_finished_at: string | null; excluded: { code: string; reason: string }[] }[]) {
    const { data: items, error: itemsError } = await supabase.from("launch_review_items").select("release_status, tag_kind").eq("review_id", r.id).eq("organization_id", organizationId);
    if (itemsError) throw new Error(`reading a version's machines failed (${itemsError.message})`);
    const list = (items ?? []) as { release_status: string | null; tag_kind: string }[];
    let changeRequest: string | null = null;
    if (r.status === "changes_requested") {
      const { data: ev } = await supabase
        .from("launch_review_events")
        .select("details")
        .eq("review_id", r.id)
        .eq("organization_id", organizationId)
        .eq("kind", "changes_requested")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const text = (ev as { details?: { text?: unknown } } | null)?.details?.text;
      changeRequest = typeof text === "string" ? text.slice(0, 300) : null;
    }
    evidence.versions.push({
      version: r.version,
      label: r.label,
      status: r.status,
      included_count: r.included_count,
      created_at: r.created_at,
      status_changed_at: r.status_changed_at,
      release_finished_at: r.release_finished_at,
      excluded: Array.isArray(r.excluded) ? r.excluded.map((x) => ({ code: String(x.code), reason: String(x.reason) })) : [],
      skipped_changed: list.filter((i) => i.release_status === "skipped_changed").length,
      stopped: list.filter((i) => i.release_status === "stopped").length,
      new_tags: list.filter((i) => i.tag_kind === "new").length,
      change_request: changeRequest,
    });
  }
  return evidence;
}

/** The plain-text lines `status` prints. */
export function statusLines(company: string, batchDir: string, s: StageStatus): string[] {
  const lines = [
    `${company} · ${path.basename(batchDir)}`,
    `Stage ${s.stage} of 12: ${s.title}${s.since ? ` (since ${s.since})` : ""}`,
    `Next, for ${s.owner_words}: ${s.next}`,
  ];
  if (s.message) lines.push(`Draft to send (nothing is sent for you): ${s.message}`);
  for (const n of s.notes) lines.push(`· ${n}`);
  return lines;
}
