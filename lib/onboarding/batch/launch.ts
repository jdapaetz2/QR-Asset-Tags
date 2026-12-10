/**
 * Engineering Phase E5A: the launch commands of the onboarding batch (docs/phase-e/LAUNCH_APPROVAL.md).
 *
 *   launch   prepare the next launch version from the applied batch: which held drafts are included (their blockers
 *            cleared and their model group's human review recorded), which are left out and why, the warnings and
 *            the tag order. The database stores the version and its snapshots (launch_prepare, migration 0044).
 *   release  release the approved version: one database transaction per machine (launch_release_asset) publishes the
 *            page and, when the machine wants a tag, creates exactly one code through the normal QR rules. Resumable;
 *            a machine changed since approval is skipped and stays held.
 *   tags     the tag manifest and artwork for the released machines: an SVG and a PNG per machine, each decoded back
 *            (the SVG from its vectors, the PNG from its pixels) to the exact URL. Writes no database row.
 *
 * The customer's review and approval happen in the app (/dashboard/launch); nothing here approves anything.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";

import type { MachineDiff } from "@/lib/launch/diff";
import { tagChoice, tagOrderComplete, type LaunchExclusion, type LaunchGroup, type TagOrder } from "@/lib/launch/view";
import type { LaunchSnapshot } from "@/lib/launch/snapshot";
import { QUIET_ZONE } from "@/lib/qr/constants";
import { productionBaseUrlIssue } from "@/lib/qr/production";
import { SHORT_CODE_LENGTH, shortCodeFromBytes } from "@/lib/qr/short-code";
import { buildQrSvg, normalizeErrorCorrection, sanitizeSvgFilename } from "@/lib/qr/svg";
import { buildPublicQrUrl } from "@/lib/qr/url";
import { decodeSvg } from "@/scripts/lib/qr-decode.mjs";
import { decodeRaster } from "@/scripts/lib/qr-raster-decode.mjs";
import { codeSummary } from "@/scripts/phase-e/intake/codes.mjs";

import { BatchRefusal } from "./apply";
import { pacificDay, type LedgerItem, type MachineCheck } from "./report";
import type { BatchPlan, PlannedModel, Reason } from "./types";

// ---------------------------------------------------------------------------------------------------------------------
// The version (pure)
// ---------------------------------------------------------------------------------------------------------------------

// The stored shapes and the tag-choice words live in lib/launch/view.ts, shared with the app's launch pages.
export { tagChoice, tagOrderComplete };
export type { LaunchExclusion, LaunchGroup, TagOrder };

export type LaunchItem = {
  asset_id: string;
  code: string;
  name: string;
  group_key: string;
  state: "READY" | "READY_WITH_WARNINGS";
  warnings: string[];
  tag: "new" | "none";
};

export type LaunchVersionDraft = {
  items: LaunchItem[];
  excluded: LaunchExclusion[];
  groups: LaunchGroup[];
  warnings: string[];
  included_codes_summary: string;
  excluded_note: string;
  tag_order: TagOrder & { new_tags: number };
  /** Machines the batch adopted: already the customer's own, not part of a launch. */
  adopted: string[];
  /** Machines this batch created that are no longer held (an earlier version released them). */
  already_live: string[];
};

const REASON_WORDS: Record<LaunchExclusion["reason"], (n: number) => string> = {
  waiting: () => "waiting on your answers",
  finishing: (n) => `we're still finishing ${n === 1 ? "it" : "them"}`,
  requested: () => "left out at your request",
};

/** The sentence the approval wording carries after the included list (the kit's own form: " Not included yet: …."). */
export function excludedNote(excluded: LaunchExclusion[]): string {
  const parts: string[] = [];
  for (const reason of ["waiting", "finishing", "requested"] as const) {
    const codes = excluded.filter((e) => e.reason === reason).map((e) => e.code);
    if (codes.length) parts.push(`${codeSummary(codes)} (${REASON_WORDS[reason](codes.length)})`);
  }
  return parts.length ? ` Not included yet: ${parts.join("; ")}.` : "";
}

/**
 * Decide the launch version from the applied batch. A drafted machine is included only when it is still held, it has
 * no customer blocker, its model group's human review is recorded (`review --approve`), it has no row blocker left and
 * its machine checks pass; `exclude` leaves more out at the customer's request. Each machine is named as it is now
 * (`names`, from the organization snapshot), which is the name the version stores and the customer sees: a draft
 * corrected after apply shows its new name; the plan's name is only the fallback. `leftOut` names the machines the
 * customer chose to leave out for now (ASSETS › This batch): never drafted, so not in the plan, but the version lists
 * them as left out at their request, so the asset set they approve says so.
 */
export function buildLaunchVersion(input: {
  plan: BatchPlan;
  ledger: Map<string, LedgerItem>;
  checks: MachineCheck[];
  held: ReadonlySet<string>;
  existing: ReadonlySet<string>;
  exclude: string[];
  tagOrder: TagOrder;
  names?: ReadonlyMap<string, string>;
  leftOut?: string[];
}): LaunchVersionDraft {
  const { plan, ledger, checks, held, existing, tagOrder } = input;
  const exclude = new Set(input.exclude.map((c) => c.trim()).filter(Boolean));
  const unknown = [...exclude].filter((c) => !plan.assets.some((a) => a.code === c));
  if (unknown.length) throw new BatchRefusal(`--exclude names codes that are not in this batch: ${unknown.join(", ")}`);
  const models = new Map(plan.models.map((m) => [m.model_key, m]));
  const items: LaunchItem[] = [];
  const excluded: LaunchExclusion[] = [];
  const adopted: string[] = [];
  const alreadyLive: string[] = [];
  const firstBlocker = (reasons: Reason[], pick: (r: Reason) => boolean) => reasons.find((r) => r.severity === "blocker" && pick(r))?.message;

  for (const a of plan.assets) {
    if (a.action === "adopt") {
      adopted.push(a.code);
      continue;
    }
    if (a.action !== "create") {
      const why = firstBlocker(a.reasons, () => true) ?? "not drafted";
      excluded.push({ code: a.code, reason: a.review_state === "CUSTOMER_INPUT_REQUIRED" ? "waiting" : "finishing", why });
      continue;
    }
    if (exclude.has(a.code)) {
      excluded.push({ code: a.code, reason: "requested", why: "left out at the customer's request" });
      continue;
    }
    const item = ledger.get(a.item_key);
    if (!item || item.status !== "done" || item.result?.rolled_back || !existing.has(a.target_id)) {
      excluded.push({ code: a.code, reason: "finishing", why: "not drafted yet (run apply)" });
      continue;
    }
    if (!held.has(a.target_id)) {
      alreadyLive.push(a.code);
      continue;
    }
    const model: PlannedModel | undefined = a.model_key ? models.get(a.model_key) : undefined;
    const reasons = [...a.reasons, ...(model?.reasons ?? [])];
    const customer = firstBlocker(reasons, (r) => r.who === "customer");
    if (customer) {
      excluded.push({ code: a.code, reason: "waiting", why: customer });
      continue;
    }
    const review = model ? (ledger.get(model.item_key)?.result?.review as { reviewer?: string; at?: string } | undefined) : undefined;
    if (!model || !review?.reviewer) {
      excluded.push({ code: a.code, reason: "finishing", why: model ? `model group ${model.model_key} is not reviewed yet (review --approve)` : "no model group" });
      continue;
    }
    const row = firstBlocker(a.reasons, (r) => r.level === "row");
    if (row) {
      excluded.push({ code: a.code, reason: "finishing", why: row });
      continue;
    }
    const failing = checks.filter((c) => c.code === a.code && !c.ok);
    if (failing.length) {
      excluded.push({ code: a.code, reason: "finishing", why: `machine checks: ${failing.map((c) => c.check).join("; ")}` });
      continue;
    }
    const warnings = [...new Set(reasons.filter((r) => r.severity === "warning").map((r) => r.message))];
    items.push({
      asset_id: a.target_id,
      code: a.code,
      name: input.names?.get(a.target_id) ?? String(a.values.asset_name ?? a.code),
      group_key: model.model_key,
      state: warnings.length ? "READY_WITH_WARNINGS" : "READY",
      warnings,
      tag: a.tag.kind === "new" ? "new" : "none",
    });
  }

  const planned = new Set(plan.assets.map((a) => a.code));
  for (const code of new Set(input.leftOut ?? [])) {
    if (!planned.has(code)) excluded.push({ code, reason: "requested", why: "left out for now at the customer's request (not drafted)" });
  }

  const groups: LaunchGroup[] = [];
  for (const m of plan.models) {
    const mine = items.filter((i) => i.group_key === m.model_key);
    if (!mine.length) continue;
    const review = ledger.get(m.item_key)?.result?.review as { reviewer?: string; at?: string } | undefined;
    groups.push({
      key: m.model_key,
      label: [m.make, m.model].filter(Boolean).join(" ") || m.model_key,
      make: m.make,
      model: m.model,
      count: mine.length,
      codes_summary: codeSummary(mine.map((i) => i.code)),
      preview_asset_id: mine[0].asset_id,
      manual: m.manual.kind,
      reviewed_by: review?.reviewer ?? null,
      reviewed_at: review?.at ?? null,
    });
  }

  const newTags = items.filter((i) => i.tag === "new").length;
  const warnings = plan.organization_reasons.filter((r) => r.severity === "warning").map((r) => r.message);
  if (newTags > 0 && !tagOrderComplete(tagOrder)) warnings.push("The tag order has no ship-to address yet: tags can't be made until we have it.");

  return {
    items,
    excluded,
    groups,
    warnings,
    included_codes_summary: items.length ? codeSummary(items.map((i) => i.code)) : "",
    excluded_note: excludedNote(excluded),
    tag_order: { ...tagOrder, new_tags: newTags },
    adopted,
    already_live: alreadyLive,
  };
}

/** The database payload for launch_prepare. */
export function preparePayload(draft: LaunchVersionDraft, meta: { preparedBy: string; storageOrigin: string; batchRef: Record<string, unknown> }) {
  return {
    items: draft.items.map((i) => ({ asset_id: i.asset_id, group_key: i.group_key, state: i.state, warnings: i.warnings })),
    excluded: draft.excluded.map((e) => ({ code: e.code, reason: e.reason, why: e.why })),
    warnings: draft.warnings,
    groups: draft.groups,
    tag_order: draft.tag_order,
    included_codes_summary: draft.included_codes_summary,
    excluded_note: draft.excluded_note,
    prepared_by: meta.preparedBy,
    storage_origin: meta.storageOrigin,
    batch_ref: meta.batchRef,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The operator's report of a version (check\launch-v<k>.html)
// ---------------------------------------------------------------------------------------------------------------------

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const REASON_LABEL: Record<LaunchExclusion["reason"], string> = {
  waiting: "Waiting on the customer's answers",
  finishing: "Mulemark is still finishing it",
  requested: "Left out at the customer's request",
};

/** E5B: a version prepared after a released (or partly released) one follows it rather than replacing it. */
export const followsRelease = (previousStatus: string | null | undefined): boolean => previousStatus === "released" || previousStatus === "partly_released";

/**
 * E5B: the changes a new version owns. A machine the previous version put live (its release_status "released") stays
 * live: the next version doesn't remove it, even though the app's review page lists it as removed. Returns the other
 * changes, and how many live machines were set aside.
 */
export function versionChanges(
  diff: readonly MachineDiff[],
  previous: readonly { asset_id: string; release_status?: string | null }[]
): { changes: MachineDiff[]; keptLive: number } {
  const live = new Set(previous.filter((i) => i.release_status === "released").map((i) => i.asset_id));
  const changes = diff.filter((d) => !(d.change === "removed" && live.has(d.asset_id)));
  return { changes, keptLive: diff.length - changes.length };
}

export type LaunchReportInput = {
  company: string;
  target: BatchPlan["target"];
  label: string;
  previousLabel: string | null;
  /** E5B: the previous version's status, and how many machines it put live (they stay live, and aren't in `diff`). */
  previousStatus?: string | null;
  keptLive?: number;
  draft: LaunchVersionDraft;
  diff: MachineDiff[];
  generatedAt: string;
  /** Where the customer reviews it (`<site>/dashboard/launch`), and the owner console's page for the organization. */
  reviewUrl: string | null;
  consoleUrl: string | null;
  /** E5B: what the customer's review page shows beside each machine (its stored snapshot's warnings, in the app's words), by code. */
  appNotes?: ReadonlyMap<string, string[]>;
};

/** A self-contained HTML page: what the version holds, what was left out and why, and what changed since the last. */
export function launchReportHtml(input: LaunchReportInput): string {
  const { draft } = input;
  const row = (cells: unknown[]) => `<tr>${cells.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`;
  const table = (head: string[], rows: string[]) =>
    rows.length ? `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>` : "<p>None.</p>";
  const order = draft.tag_order;
  const sections = [
    `<h1>${esc(input.company)}: launch ${esc(input.label)}${input.target === "production" ? "" : ` <span class="test">${esc(input.target.toUpperCase())}</span>`}</h1>`,
    `<p>${draft.items.length} machines included · ${draft.excluded.length} left out · ${draft.tag_order.new_tags} new tags${input.previousLabel ? ` · ${followsRelease(input.previousStatus) ? "follows" : "replaces"} ${esc(input.previousLabel)}` : ""} · prepared ${esc(input.generatedAt)}</p>`,
    input.reviewUrl ? `<p>The customer reviews it at <code>${esc(input.reviewUrl)}</code>${input.consoleUrl ? `; your console: <code>${esc(input.consoleUrl)}</code>` : ""}.</p>` : "",
    "<h2>Included</h2>",
    table(
      ["Code", "Name", "Model group", "State", "Tag", "Warnings, and the notes the customer sees"],
      draft.items.map((i) =>
        row([i.code, i.name, i.group_key, i.state === "READY" ? "Ready" : "Ready, with warnings", i.tag === "new" ? "New tag" : "No tag for now", [...new Set([...i.warnings, ...(input.appNotes?.get(i.code) ?? [])])].join(" · ")])
      )
    ),
    "<h2>Left out</h2>",
    table(["Code", "Why", "Detail"], draft.excluded.map((e) => row([e.code, REASON_LABEL[e.reason], e.why]))),
    "<h2>Model groups</h2>",
    table(
      ["Group", "Machines", "Codes", "Manual", "Reviewed by"],
      draft.groups.map((g) => row([g.label, g.count, g.codes_summary, g.manual, g.reviewed_by ? `${g.reviewed_by}${g.reviewed_at ? `, ${pacificDay(g.reviewed_at)}` : ""}` : "not reviewed"]))
    ),
    "<h2>Warnings for the whole version</h2>",
    draft.warnings.length ? `<ul>${draft.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>None.</p>",
    "<h2>Tag order</h2>",
    `<p>Size ${esc(tagChoice(order.size))} · material ${esc(tagChoice(order.material))} · mounting ${esc(tagChoice(order.mounting))} · ship to ${esc(order.ship_to ?? "MISSING")}${order.contact ? ` · contact ${esc(order.contact)}` : ""}</p>`,
    `<h2>Changes since ${esc(input.previousLabel ?? "the last version")}</h2>`,
    input.previousLabel
      ? table(
          ["Code", "Change", "Fields"],
          input.diff.map((d) => row([d.asset_code, d.change, d.change === "changed" ? d.fields.join(", ") : ""]))
        ) +
        (input.keptLive
          ? `<p>${input.keptLive === 1 ? "1 machine" : `${input.keptLive} machines`} put live by ${esc(input.previousLabel)} stay live. The customer's review page lists ${input.keptLive === 1 ? "it" : "them"} as removed from this version, and email 03 says ${input.keptLive === 1 ? "it stays" : "they stay"} live.</p>`
          : "")
      : "<p>This is the first version.</p>",
    draft.adopted.length ? `<h2>Adopted (already the customer's; not part of a launch)</h2><p>${esc(codeSummary(draft.adopted))}</p>` : "",
    draft.already_live.length ? `<h2>Already live (released earlier)</h2><p>${esc(codeSummary(draft.already_live))}</p>` : "",
  ];
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(input.company)} launch ${esc(input.label)}</title>`,
    "<style>body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#1c1b19}table{border-collapse:collapse;width:100%;margin:8px 0 16px}th,td{border:1px solid #d8d3c8;padding:4px 8px;text-align:left;vertical-align:top}th{background:#f4f2ee}code{font:12px ui-monospace,monospace}.test{background:#faeeda;color:#854f0b;padding:2px 6px;border-radius:4px;font-size:12px}</style>",
    "</head><body>",
    ...sections.filter(Boolean),
    "</body></html>",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------
// Database calls
// ---------------------------------------------------------------------------------------------------------------------

type Review = { id: string; version: number; label: string; status: string; organization_id: string; tag_order: TagOrder & { new_tags?: number }; company_name: string };

async function rpc<T>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const e = new Error(error.message) as Error & { code?: string };
    e.code = error.code;
    throw e;
  }
  return data as T;
}

/** The organization's active holds (asset ids). */
export async function activeHolds(supabase: SupabaseClient, organizationId: string): Promise<Set<string>> {
  const held = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("launch_holds")
      .select("asset_id")
      .eq("organization_id", organizationId)
      .is("released_at", null)
      .order("asset_id")
      .range(from, from + 999);
    if (error) throw new Error(`reading the holds failed (${error.message})`);
    for (const row of data ?? []) held.add(row.asset_id as string);
    if (!data || data.length < 1000) break;
  }
  return held;
}

export async function latestReview(supabase: SupabaseClient, organizationId: string): Promise<Review | null> {
  const { data, error } = await supabase
    .from("launch_reviews")
    .select("id, version, label, status, organization_id, tag_order, company_name")
    .eq("organization_id", organizationId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`reading the launch versions failed (${error.message})`);
  return (data as Review | null) ?? null;
}

export async function prepareVersion(
  supabase: SupabaseClient,
  organizationId: string,
  payload: ReturnType<typeof preparePayload>
): Promise<{ review_id: string; version: number; label: string; content_sha256: string; previous_review_id: string | null; previous_status: string | null }> {
  try {
    return await rpc(supabase, "launch_prepare", { p_org: organizationId, p_payload: payload });
  } catch (error) {
    const message = (error as Error).message;
    if (/^launch_(invalid|not_open|forbidden)/.test(message)) throw new BatchRefusal(message.replace(/^launch_[a-z_]+:\s*/, ""));
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Release
// ---------------------------------------------------------------------------------------------------------------------

export type ReleaseOutcome = { asset_id: string; code: string; status: string; short_code: string | null };

export type ReleaseDeps = {
  supabase: SupabaseClient;
  organizationId: string;
  target: BatchPlan["target"];
  tagBaseUrl: string | null;
  operator: string;
  log: (line: string) => void;
  /** Tests: stop after this many machines (the lease is given back, the version stays "releasing"). */
  failAfter?: number;
  /** Tests: the code generator (lib/qr/short-code.ts by default). */
  newCode?: () => string;
};

/** Why this base URL can't go on tags for this target, or null. Production has no override. */
export function tagBaseIssue(target: BatchPlan["target"], base: string | null): string | null {
  if (!base) return "no site URL for the tags (NEXT_PUBLIC_SITE_URL)";
  if (target === "production") {
    const issue = productionBaseUrlIssue(base);
    if (issue) return `the site URL ${issue}`;
  }
  return null;
}

export async function releaseLaunch(deps: ReleaseDeps): Promise<{ label: string; status: string; outcomes: ReleaseOutcome[]; pending: number; orgChanged: boolean }> {
  const { supabase, organizationId, log } = deps;
  const issue = tagBaseIssue(deps.target, deps.tagBaseUrl);
  if (issue) throw new BatchRefusal(`release refused: ${issue}`);
  const base = deps.tagBaseUrl!;
  const review = await latestReview(supabase, organizationId);
  if (!review) throw new BatchRefusal("no launch version yet: run launch first");
  if (!["approved", "releasing"].includes(review.status)) throw new BatchRefusal(`nothing to release: the newest version (${review.label}) is ${review.status.replace("_", " ")}`);
  const holder = `${deps.operator} @ ${hostname()}`.slice(0, 120);
  const newCode = deps.newCode ?? (() => shortCodeFromBytes(randomBytes(SHORT_CODE_LENGTH)));

  type Start = { label: string; resume: boolean; org_changed: boolean; items: { asset_id: string; asset_code: string; tag_kind: string; release_status: string | null; short_code: string | null }[] };
  let start: Start;
  try {
    start = await rpc<Start>(supabase, "launch_start_release", { p_review_id: review.id, p_holder: holder, p_seconds: 600 });
  } catch (error) {
    const message = (error as Error).message;
    if (/^launch_/.test(message)) throw new BatchRefusal(message.replace(/^launch_[a-z_]+:\s*/, ""));
    throw error;
  }
  log(`${start.label}: ${start.resume ? "resuming" : "starting"} the release of ${start.items.length} machines${start.org_changed ? " (the company's own details changed since this version was prepared: shown in the report, not blocking)" : ""}`);

  const outcomes: ReleaseOutcome[] = [];
  let processed = 0;
  for (const item of start.items) {
    if (item.release_status) {
      outcomes.push({ asset_id: item.asset_id, code: item.asset_code, status: item.release_status === "released" ? "already_released" : item.release_status, short_code: item.short_code });
      continue;
    }
    if (deps.failAfter !== undefined && processed >= deps.failAfter) break;
    let result: { status: string; short_code?: string | null } | null = null;
    for (let attempt = 0; attempt < 6 && !result; attempt++) {
      const code = item.tag_kind === "new" ? newCode() : null;
      try {
        result = await rpc(supabase, "launch_release_asset", {
          p_review_id: review.id,
          p_asset_id: item.asset_id,
          p_holder: holder,
          p_short_code: code,
          p_public_url: code ? buildPublicQrUrl(base, code) : null,
        });
      } catch (error) {
        if ((error as { code?: string }).code === "23505" && code) continue; // a code collision: try another code
        throw new Error(`${item.asset_code}: ${(error as Error).message}`);
      }
    }
    if (!result) throw new Error(`${item.asset_code}: no unique code after 6 attempts`);
    processed++;
    outcomes.push({ asset_id: item.asset_id, code: item.asset_code, status: result.status, short_code: result.short_code ?? null });
    log(`${item.asset_code}: ${result.status.replace("_", " ")}${result.short_code ? ` · ${result.short_code}` : ""}`);
    if (processed % 25 === 0) await rpc(supabase, "launch_start_release", { p_review_id: review.id, p_holder: holder, p_seconds: 600 });
  }

  const finish = await rpc<{ status: string; released: number; not_released: number; pending: number }>(supabase, "launch_finish_release", {
    p_review_id: review.id,
    p_holder: holder,
  });
  return { label: start.label, status: finish.status, outcomes, pending: finish.pending, orgChanged: start.org_changed };
}

// ---------------------------------------------------------------------------------------------------------------------
// Tag files
// ---------------------------------------------------------------------------------------------------------------------

const PIXELS_PER_MODULE = 20;
const EC_LEVEL = normalizeErrorCorrection(null);

export type ManifestRow = {
  organization_id: string;
  organization: string;
  version: string;
  asset_code: string;
  asset_name: string;
  make: string | null;
  model: string | null;
  short_code: string;
  url: string;
  qr_link_id: string;
  generator: string;
  svg_file: string | null;
  svg_sha256: string | null;
  png_file: string | null;
  png_sha256: string | null;
  matrix_sha256: string | null;
  size: string;
  material: string;
  mounting: string;
  ship_to: string | null;
  quantity: 1;
  replacement: "no";
  artwork_ready: boolean;
  manufacture_authorized: boolean;
  test: boolean;
  problems: string[];
};

const sha256Hex = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** The SVG at an exact whole number of pixels per module, for rasterizing (the delivered SVG is unchanged). */
export function rasterSvg(svg: string): string {
  const m = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  if (!m || m[1] !== m[2]) throw new Error("the QR SVG has no square viewBox");
  const px = Number(m[1]) * PIXELS_PER_MODULE;
  return svg.replace(/<svg\b([^>]*)>/, (_tag, attrs: string) => `<svg${attrs.replace(/\swidth="[^"]*"/, "").replace(/\sheight="[^"]*"/, "")} width="${px}" height="${px}">`);
}

/** What decodeMatrix returns (scripts/lib/qr-decode.mjs), as a discriminated union. */
type Decoded = { ok: true; text: string; warnings: string[] } | { ok: false; reason: string };

/** One tag's artwork: the SVG, its PNG, both decoded back to the exact URL and the same matrix. */
export async function tagArtwork(url: string): Promise<{ svg: string; png: Buffer; matrixSha256: string; problems: string[] }> {
  const problems: string[] = [];
  const svg = await buildQrSvg(url, { ec: EC_LEVEL });
  const grids = decodeSvg(svg);
  const vector = grids.length === 1 ? grids[0] : null;
  const vr = vector ? (vector.result as Decoded) : null;
  if (!vr) problems.push(`the SVG holds ${grids.length} QR grids, not 1`);
  else if (!vr.ok) problems.push(`the SVG does not decode (${vr.reason})`);
  else if (vr.text !== url) problems.push("the SVG decodes to a different URL");
  else if (vr.warnings.length) problems.push(`the SVG decodes with warnings: ${vr.warnings.join("; ")}`);

  const png = await sharp(Buffer.from(rasterSvg(svg))).png({ compressionLevel: 9 }).toBuffer();
  const raw = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let raster: ReturnType<typeof decodeRaster> | null = null;
  try {
    raster = decodeRaster({ width: raw.info.width, height: raw.info.height, channels: raw.info.channels, data: raw.data });
  } catch (error) {
    problems.push(`the PNG has no readable QR grid (${(error as Error).message})`);
  }
  if (raster) {
    const rr = raster.result as Decoded;
    if (!rr.ok) problems.push(`the PNG does not decode (${rr.reason})`);
    else if (rr.text !== url) problems.push("the PNG decodes to a different URL");
    if (vector && raster.matrixSha256 !== vector.matrixSha256) problems.push("the PNG's modules differ from the SVG's");
  }
  return { svg, png, matrixSha256: vector?.matrixSha256 ?? "", problems };
}

function generatorLabel(repoRoot: string): string {
  let version = "unknown";
  try {
    version = JSON.parse(readFileSync(path.join(repoRoot, "node_modules/qrcode/package.json"), "utf8")).version;
  } catch {
    // reported as unknown
  }
  return `qrcode@${version} ec=${EC_LEVEL} quiet=${QUIET_ZONE} png=${PIXELS_PER_MODULE}px/module`;
}

const CSV_COLUMNS: (keyof ManifestRow)[] = [
  "organization", "version", "asset_code", "asset_name", "make", "model", "short_code", "url", "qr_link_id", "svg_file", "svg_sha256",
  "png_file", "png_sha256", "matrix_sha256", "generator", "size", "material", "mounting", "ship_to", "quantity", "replacement",
  "artwork_ready", "manufacture_authorized", "test", "problems",
];

function csvCell(value: unknown): string {
  const text = Array.isArray(value) ? value.join("; ") : value === null || value === undefined ? "" : String(value);
  // A cell that a spreadsheet would run as a formula is written as text.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function manifestCsv(rows: ManifestRow[]): string {
  return `${[CSV_COLUMNS.join(","), ...rows.map((r) => CSV_COLUMNS.map((c) => csvCell(r[c])).join(","))].join("\r\n")}\r\n`;
}

export type TagDeps = {
  supabase: SupabaseClient;
  organizationId: string;
  target: BatchPlan["target"];
  tagBaseUrl: string | null;
  batchDir: string;
  repoRoot: string;
  log: (line: string) => void;
};

/**
 * Write the tag files for the newest released version. Re-checks every row (code, machine, status, organization);
 * creates nothing in the database; re-runs give identical files. Staging and local files are TEST, never authorized.
 */
export async function tagFiles(deps: TagDeps): Promise<{ dir: string; rows: ManifestRow[] }> {
  const { supabase, organizationId, target, log } = deps;
  const issue = tagBaseIssue(target, deps.tagBaseUrl);
  if (issue) throw new BatchRefusal(`tags refused: ${issue}`);
  const base = deps.tagBaseUrl!;
  const { data: reviews, error } = await supabase
    .from("launch_reviews")
    .select("id, version, label, status, organization_id, tag_order, company_name")
    .eq("organization_id", organizationId)
    .in("status", ["releasing", "released", "partly_released"])
    .order("version", { ascending: false })
    .limit(1);
  if (error) throw new Error(`reading the launch versions failed (${error.message})`);
  const review = (reviews?.[0] as Review | undefined) ?? null;
  if (!review) throw new BatchRefusal("no released launch version: release one first");
  const { data: approval } = await supabase.from("launch_approvals").select("id, content_sha256").eq("review_id", review.id).maybeSingle();
  const { data: itemRows, error: itemsError } = await supabase
    .from("launch_review_items")
    .select("asset_id, asset_code, asset_name, snapshot, tag_kind, release_status, short_code, qr_link_id, ordinal")
    .eq("review_id", review.id)
    .eq("organization_id", organizationId)
    .order("ordinal");
  if (itemsError) throw new Error(`reading the version's machines failed (${itemsError.message})`);

  const test = target !== "production";
  const order = review.tag_order ?? ({} as TagOrder);
  const choicesComplete = tagOrderComplete(order);
  const released = ["released", "partly_released"].includes(review.status);
  const dir = path.join(deps.batchDir, "tags", `${test ? "TEST-" : ""}${review.label}`);
  mkdirSync(dir, { recursive: true });
  const generator = generatorLabel(deps.repoRoot);
  const rows: ManifestRow[] = [];

  for (const item of (itemRows ?? []) as { asset_id: string; asset_code: string; asset_name: string; snapshot: LaunchSnapshot; tag_kind: string; release_status: string | null; short_code: string | null; qr_link_id: string | null }[]) {
    if (item.release_status !== "released" || item.tag_kind !== "new" || !item.short_code || !item.qr_link_id) continue;
    const problems: string[] = [];
    const { data: qr } = await supabase.from("qr_links").select("id, organization_id, asset_id, short_code, status").eq("id", item.qr_link_id).maybeSingle();
    const { data: asset } = await supabase.from("assets").select("id, organization_id, public_status, archived_at").eq("id", item.asset_id).maybeSingle();
    if (!qr) problems.push("the QR row is gone");
    else {
      if (qr.short_code !== item.short_code) problems.push("the QR row's code changed");
      if (qr.asset_id !== item.asset_id) problems.push("the QR row points at another machine");
      if (qr.organization_id !== organizationId) problems.push("the QR row belongs to another organization");
      if (qr.status !== "active") problems.push("the QR row is not active");
    }
    if (!asset) problems.push("the machine is gone");
    else {
      if (asset.organization_id !== organizationId) problems.push("the machine belongs to another organization");
      if (asset.public_status !== "public") problems.push("the machine is not public");
      if (asset.archived_at) problems.push("the machine is archived");
    }
    const url = buildPublicQrUrl(base, item.short_code);
    const stem = sanitizeSvgFilename(item.asset_code, item.short_code).replace(/\.svg$/, "");
    let files: Pick<ManifestRow, "svg_file" | "svg_sha256" | "png_file" | "png_sha256" | "matrix_sha256"> = { svg_file: null, svg_sha256: null, png_file: null, png_sha256: null, matrix_sha256: null };
    if (!problems.length) {
      const art = await tagArtwork(url);
      problems.push(...art.problems);
      if (!art.problems.length) {
        const svgName = `${test ? "TEST-" : ""}${stem}.svg`;
        const pngName = `${test ? "TEST-" : ""}${stem}.png`;
        writeFileSync(path.join(dir, svgName), art.svg);
        writeFileSync(path.join(dir, pngName), art.png);
        files = { svg_file: svgName, svg_sha256: sha256Hex(art.svg), png_file: pngName, png_sha256: sha256Hex(art.png), matrix_sha256: art.matrixSha256 };
      }
    }
    const artworkReady = problems.length === 0;
    rows.push({
      organization_id: organizationId,
      organization: review.company_name,
      version: review.label,
      asset_code: item.asset_code,
      asset_name: item.snapshot?.machine?.asset_name ?? item.asset_name,
      make: item.snapshot?.machine?.make ?? null,
      model: item.snapshot?.machine?.model ?? null,
      short_code: item.short_code,
      url,
      qr_link_id: item.qr_link_id,
      generator,
      ...files,
      size: tagChoice(order.size),
      material: tagChoice(order.material),
      mounting: tagChoice(order.mounting),
      ship_to: order.ship_to ?? null,
      quantity: 1,
      replacement: "no",
      artwork_ready: artworkReady,
      manufacture_authorized: !test && artworkReady && released && Boolean(approval) && choicesComplete,
      test,
      problems,
    });
    log(`${item.asset_code} · ${item.short_code}: ${artworkReady ? "artwork ready" : problems.join("; ")}`);
  }

  const prefix = test ? "TEST-" : "";
  writeFileSync(path.join(dir, `${prefix}manifest.json`), `${JSON.stringify({ schema: "mulemark-tag-manifest/1.0", organization_id: organizationId, version: review.label, status: review.status, test, tag_choices_complete: choicesComplete, rows }, null, 2)}\n`);
  writeFileSync(path.join(dir, `${prefix}manifest.csv`), manifestCsv(rows));
  if (!existsSync(path.join(dir, `${prefix}README.txt`))) {
    writeFileSync(
      path.join(dir, `${prefix}README.txt`),
      [
        `Tag files for ${review.company_name}, ${review.label}${test ? " (TEST: not for manufacture)" : ""}.`,
        "",
        "artwork_ready: the SVG and the PNG are made and both decode to the exact URL.",
        "manufacture_authorized: Production, approved and released, and the tag choices are complete.",
        "",
        "Queue: artwork ready > proof > scan the printed proof with a phone (it records one scan) > ordered > shipped > delivered.",
        "",
      ].join("\r\n")
    );
  }
  return { dir, rows };
}

/** The holder name a release uses: the operator on this machine (a resume after a crash keeps the lease). */
export const releaseHolder = (operator: string) => `${operator} @ ${hostname()}`.slice(0, 120);
