/**
 * Carried group reviews (decided 2026-12-11, E5B finding 4). A model group's review records what a person checked as
 * a fingerprint of the plan's content for that group. When a new plan of the same intake batch is applied, a group
 * whose content is the same as at its last review keeps that review (carried, with the original reviewer and date);
 * a group that changed starts unreviewed, as before.
 *
 * In the fingerprint: the group's model (make, model, configuration); its manual (the file's hash or the link, title,
 * who sees it, its rights basis); and for each machine the fields renters see (LAUNCH_MACHINE_FIELDS), its page
 * template and text, and its photo's hash. Not in it: serial number, year, tag choice and notes, which renters never
 * see, and package paths and dates, so a new package version alone changes nothing. A machine that went live since
 * counts as unchanged: a batch adds nothing renters see to it.
 *
 * A review covers the plan's content. A change made in the app afterwards (by the customer, or by Mulemark on their
 * instruction) is not part of it; the customer sees and approves those in the launch version.
 *
 * Pure: no I/O. apply.ts records and carries reviews; carry.test.ts covers the rules.
 */
import { LAUNCH_MACHINE_FIELDS, LAUNCH_PAGE_FIELDS } from "@/lib/launch/snapshot";
import { canonicalJson, sha256 } from "@/scripts/lib/showcase-archive.mjs";

import type { BatchPlan, PlannedAsset, PlannedModel } from "./types";

export const FINGERPRINT_VERSION = 1;

/** A machine a launch released: a batch writes nothing renters see to it, so it never stops a carry. */
export const LIVE_MACHINE = "live";

export type MachinePrint = { details: string; page: string; photo: string } | typeof LIVE_MACHINE;

export type GroupFingerprint = {
  v: typeof FINGERPRINT_VERSION;
  /** The model: its key, make, model and configuration. */
  model: string;
  /** The manual: the file's hash or the link, title, who sees it, its rights basis. */
  manual: string;
  /** Each machine of the group, by its ledger item key. */
  machines: Record<string, MachinePrint>;
};

/** A group's review as the ledger stores it (onboarding_batch_items.result.review). */
export type GroupReview = {
  reviewer: string;
  note: string | null;
  at: string;
  /** Missing on reviews recorded before reviews carried forward: those are never carried. */
  fingerprint?: GroupFingerprint;
  /** The plan file (plan-v<k>.json) the person reviewed, and its batch version. */
  plan_version?: number | null;
  batch_version?: number;
  /** Set when the review came from an earlier version: when, and from which batch version. */
  carried?: { at: string; from_batch_version: number };
};

/** One earlier version's review of the same group. */
export type EarlierReview = { batch_version: number; batch_status: string; review: unknown };

export type CarryDecision =
  | { kind: "carry"; review: GroupReview; from: string }
  | { kind: "changed"; since: string; changes: string[] }
  | { kind: "none" };

/** What apply did with the reviews (cli.ts prints it). */
export type CarryOutcome = {
  carried: { model_key: string; from: string }[];
  changed: { model_key: string; since: string; changes: string[] }[];
  /** Groups with no earlier review to carry (never reviewed, or reviewed before reviews carried forward). */
  unreviewed: string[];
};

const digest = (value: unknown) => sha256(canonicalJson(value)).slice(0, 32);

function pick(values: Record<string, unknown> | null | undefined, fields: readonly string[]) {
  return Object.fromEntries(fields.map((f) => [f, values?.[f] ?? null]));
}

function machinePrint(a: PlannedAsset): MachinePrint {
  if (a.reasons.some((r) => r.code === "machine-live")) return LIVE_MACHINE;
  return {
    details: digest({ action: a.action, machine: pick(a.values, LAUNCH_MACHINE_FIELDS) }),
    page: digest(a.page ? { template: a.page.template_key, text: pick(a.page.values, LAUNCH_PAGE_FIELDS) } : null),
    photo: digest(a.cover ? a.cover.sha256 : null),
  };
}

function manualPrint(m: PlannedModel): string {
  const manual = m.manual;
  if (manual.kind === "none") return digest({ kind: "none" });
  // The package's date (retrieved_at) is left out: the same file in a new package is the same manual.
  const revision = { ...((manual.entry.revision ?? {}) as Record<string, unknown>) };
  delete revision.retrieved_at;
  return digest({
    kind: manual.kind,
    visibility: manual.visibility,
    file: manual.kind === "hosted" ? { sha256: manual.sha256, bytes: manual.bytes, content_type: manual.content_type } : null,
    url: manual.kind === "link" ? manual.url : null,
    revision,
  });
}

/** What a person checks in one model group, from the plan. */
export function groupFingerprint(plan: BatchPlan, model: PlannedModel): GroupFingerprint {
  const machines: Record<string, MachinePrint> = {};
  for (const a of plan.assets) if (a.model_key === model.model_key) machines[a.item_key] = machinePrint(a);
  return {
    v: FINGERPRINT_VERSION,
    model: digest({ key: model.model_key, make: model.make, model: model.model, configuration: model.configuration }),
    manual: manualPrint(model),
    machines,
  };
}

function isFingerprint(value: unknown): value is GroupFingerprint {
  const f = value as GroupFingerprint | null;
  return Boolean(
    f &&
      typeof f === "object" &&
      f.v === FINGERPRINT_VERSION &&
      typeof f.model === "string" &&
      typeof f.manual === "string" &&
      f.machines &&
      typeof f.machines === "object" &&
      !Array.isArray(f.machines)
  );
}

function isReview(value: unknown): value is GroupReview {
  const r = value as GroupReview | null;
  return Boolean(r && typeof r === "object" && typeof r.reviewer === "string" && r.reviewer.trim() && typeof r.at === "string");
}

/** What changed in a group since its review, in plain words; [] when nothing did. */
export function groupChanges(reviewed: GroupFingerprint, now: GroupFingerprint, codeOf: (itemKey: string) => string): string[] {
  const out: string[] = [];
  if (reviewed.model !== now.model) out.push("make, model or configuration");
  if (reviewed.manual !== now.manual) out.push("manual");
  const before = Object.keys(reviewed.machines).sort();
  const after = Object.keys(now.machines).sort();
  if (before.join("\n") !== after.join("\n")) out.push("the machines in it");
  for (const key of after) {
    const was = reviewed.machines[key];
    const is = now.machines[key];
    if (was === undefined || is === LIVE_MACHINE) continue;
    if (was === LIVE_MACHINE) {
      out.push(`${codeOf(key)} no longer live`);
      continue;
    }
    if (was.details !== is.details) out.push(`${codeOf(key)} details`);
    if (was.page !== is.page) out.push(`${codeOf(key)} page text`);
    if (was.photo !== is.photo) out.push(`${codeOf(key)} photo`);
  }
  return out;
}

/** The plan a review was made on, as the operator names it. */
export function reviewedIn(review: Pick<GroupReview, "plan_version" | "batch_version">): string {
  if (typeof review.plan_version === "number") return `plan v${review.plan_version}`;
  if (typeof review.batch_version === "number") return `batch v${review.batch_version}`;
  return "an earlier plan";
}

/**
 * The carry rule. The source is the group's newest earlier review (a rolled-back version is never one). It carries
 * when it has a fingerprint and nothing in the group changed since; otherwise the group is reviewed again.
 */
export function decideCarry(now: GroupFingerprint, earlier: EarlierReview[], codeOf: (itemKey: string) => string, at: string): CarryDecision {
  const last = earlier
    .filter((e) => e.batch_status !== "rolled_back" && isReview(e.review))
    .sort((a, b) => b.batch_version - a.batch_version)[0];
  if (!last) return { kind: "none" };
  const review = last.review as GroupReview;
  if (!isFingerprint(review.fingerprint)) return { kind: "none" };
  const changes = groupChanges(review.fingerprint, now, codeOf);
  const from = reviewedIn(review);
  if (changes.length) return { kind: "changed", since: from, changes };
  return { kind: "carry", from, review: { ...review, fingerprint: now, carried: { at, from_batch_version: last.batch_version } } };
}

const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** One group's changes, short: "manual changed", "TG 5762 photo, TG 5763 photo and 2 more changed". */
export function changesPhrase(changes: string[]): string {
  const shown = changes.slice(0, 3);
  const more = changes.length - shown.length;
  return `${more ? `${shown.join(", ")} and ${more} more` : list(shown)} changed`;
}

/**
 * The operator's lines after apply. Nothing when no earlier review was involved (a first plan, or a resumed apply):
 * `review` and `status` already say which groups wait.
 */
export function carrySummary(outcome: CarryOutcome): string[] {
  const lines: string[] = [];
  if (!outcome.carried.length && !outcome.changed.length) return lines;
  if (outcome.carried.length) {
    const sources = [...new Set(outcome.carried.map((c) => c.from))];
    const n = outcome.carried.length;
    lines.push(`Carried ${n} group review${n === 1 ? "" : "s"} from ${list(sources)} (nothing in ${n === 1 ? "that group" : "those groups"} changed).`);
  }
  if (outcome.changed.length) {
    lines.push(`Review again: ${outcome.changed.map((c) => `${c.model_key} (${changesPhrase(c.changes)} since ${c.since})`).join(", ")}.`);
  }
  if (outcome.unreviewed.length) lines.push(`Not reviewed yet: ${outcome.unreviewed.join(", ")}.`);
  return lines;
}
