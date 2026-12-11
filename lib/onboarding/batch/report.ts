/**
 * Engineering Phase E4B: the onboarding batch's operator report (check\report.html) and its machine checks.
 *
 * One page per batch: the batch's state as counts (never a percentage), organization blockers first, then one section
 * per model group (collapsed: "12 machines, 00101–00112") with its human review checklist and a preview link for the
 * group and for every machine. Machine checks (database matches the plan) are listed separately from the human review,
 * and the page says plainly that automation cannot certify operating safety.
 */
import { codeSummary } from "@/scripts/phase-e/intake/codes.mjs";
import { zonedDate } from "@/scripts/phase-e/intake/outputs.mjs";

import { changesPhrase, reviewedIn } from "./carry";
import type { OrgSnapshot } from "./snapshot";
import { STATE_ORDER, type BatchPlan, type PlannedAsset, type PlannedModel, type Reason, type ReviewState } from "./types";

export type LedgerItem = { item_key: string; kind: string; status: string; last_error: string | null; result: Record<string, unknown> };

export type MachineCheck = { code: string; check: string; ok: boolean; detail?: string };

const esc = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const STATE_LABEL: Record<ReviewState, string> = {
  READY: "Ready",
  READY_WITH_WARNINGS: "Ready with warnings",
  CUSTOMER_INPUT_REQUIRED: "Customer input required",
  MULEMARK_REVIEW: "Mulemark review",
};

const WHO_LABEL: Record<string, string> = { customer: "Customer", mulemark: "Mulemark", operator: "Josh" };

/** Counts per state, blockers first; never a percentage. */
export function stateCounts(states: ReviewState[]): [ReviewState, number][] {
  return [...STATE_ORDER].reverse().map((s) => [s, states.filter((x) => x === s).length] as [ReviewState, number]);
}

export function previewUrl(baseUrl: string | null, organizationId: string, assetId: string): string | null {
  if (!baseUrl) return null;
  return `${baseUrl.replace(/\/+$/, "")}/owner/organizations/${organizationId}/assets/${assetId}/preview`;
}

/** Database matches the plan, row by row (after apply). */
export function machineChecks(plan: BatchPlan, after: OrgSnapshot, items: Map<string, LedgerItem>): MachineCheck[] {
  const checks: MachineCheck[] = [];
  const byId = new Map(after.assets.map((a) => [a.id, a]));
  const pages = new Map(after.pages.map((p) => [p.asset_id, p]));
  const docs = new Map(after.documents.map((d) => [d.id, d]));
  const tagged = new Set(after.qrAssetIds);
  // E5B: a machine a launch released is live by design (public, with its code), not a draft that went wrong.
  const released = new Set(Object.keys(after.releasedBy ?? {}));
  const org = plan.organization.id;
  const orgSupport = Boolean(after.organization.support_phone || after.organization.support_email);
  for (const a of plan.assets) {
    if (!["create", "adopt"].includes(a.action)) continue;
    const item = items.get(a.item_key);
    const row = byId.get(a.target_id);
    const push = (check: string, ok: boolean, detail?: string) => checks.push({ code: a.code, check, ok, ...(detail ? { detail } : {}) });
    if (item?.result?.rolled_back) {
      push("removed by the rollback, page included", !row && !pages.has(a.target_id));
      continue;
    }
    push("machine exists in this organization", Boolean(row));
    if (!row) continue;
    const live = a.action === "create" && released.has(a.target_id);
    if (live) push("released by a launch version (live)", row.archived_at === null);
    else if (a.action === "create") push("machine is a private draft", row.public_status === "private" && row.archived_at === null, row.public_status);
    if (!live) push("no tag code created (released in E5A)", !tagged.has(a.target_id) || a.action === "adopt");
    if (a.page) {
      const p = pages.get(a.target_id);
      push("page exists and is unpublished", Boolean(p), p ? undefined : "missing");
    }
    const cover = items.get(`cover:${a.code_key}`);
    if (cover?.status === "done" && cover.result?.object_path) {
      push("photo stored in this organization's folder", String(row.cover_image_url ?? "").includes(`/org/${org}/asset/${a.target_id}/cover/`));
    }
    const hasOwnSupport = Boolean(a.values.support_phone_override || a.values.support_email_override);
    push("renters reach a support contact (own or the company's)", hasOwnSupport || orgSupport);
  }
  const rolledBack = new Set(plan.assets.filter((a) => items.get(a.item_key)?.result?.rolled_back).map((a) => a.target_id));
  for (const d of plan.documents) {
    const item = items.get(d.item_key);
    if (item?.status !== "done" || item.result?.rolled_back || rolledBack.has(d.asset_id)) continue;
    const doc = docs.get(d.target_id);
    checks.push({ code: d.asset_id.slice(0, 8), check: `manual linked (${d.model_key})`, ok: Boolean(doc?.content_revision_id) });
  }
  return checks;
}

/** A group's review as report.html reads it (carry.ts has the full shape). */
type GroupReview = { reviewer?: string; at?: string; carried?: unknown; plan_version?: number | null; batch_version?: number };

/** A date as the operator's calendar has it (Pacific Time, the kit's time zone). A value that isn't a date keeps its first 10 characters. */
export function pacificDay(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return zonedDate(iso) as string;
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * The reasons as a list. Once the model group's review is recorded, the template-text item (`page-seeded`) shows as
 * accepted there: the review is where a person checks that text against the manual, and `launch` counts it.
 */
function reasonList(reasons: Reason[], review?: GroupReview): string {
  if (!reasons.length) return "";
  return `<ul class="reasons">${reasons
    .map((r) =>
      review && r.code === "page-seeded"
        ? `<li class="done"><b>Accepted at the group review</b>${review.reviewer ? ` (${esc(review.reviewer)})` : ""}: ${esc(r.message)}</li>`
        : `<li class="${r.severity}"><b>${esc(r.severity === "blocker" ? "Blocker" : "Warning")}</b>${r.who ? ` · ${esc(WHO_LABEL[r.who] ?? r.who)}` : ""}: ${esc(r.message)}${r.action ? ` <span class="action">→ ${esc(r.action)}</span>` : ""}${
            r.ref ? ` <span class="ref">${esc([r.ref.sheet, r.ref.row ? `row ${r.ref.row}` : null, r.ref.field, r.ref.file].filter(Boolean).join(", "))}</span>` : ""
          }</li>`
    )
    .join("")}</ul>`;
}

const CHECKLIST = [
  "The photo shows this model (not a look-alike).",
  "The manual matches the make, model and configuration.",
  "The page text matches the manual and the customer's own rules (template text is draft only).",
  "The return checklist fits this machine.",
  "The support contact renters see is right.",
];

export type ReportInput = {
  plan: BatchPlan;
  planSha: string;
  company: string;
  packageVersion: number | null;
  generatedAt: string;
  reviewBaseUrl: string | null;
  items?: Map<string, LedgerItem>;
  checks?: MachineCheck[];
  people?: { name: string | null; email: string | null; role: string | null; exists: boolean }[];
  research?: { model_key: string; outcome: string; requests: number; seconds: number }[];
  minutes?: { activity: string; minutes: number }[];
  enrichmentNote?: string | null;
  /** E5B: the batch's dates as the records hold them, and the machine time per command (check\run-log.jsonl). */
  timeline?: { dates: { label: string; at: string | null; source: string }[]; runs: { command: string; runs: number; ms: number }[]; wait_hours?: number | null };
};

const seconds = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60_000).toFixed(1)} min`);

export function reportHtml(input: ReportInput): string {
  const { plan } = input;
  const org = plan.organization;
  const assetStates = plan.assets.map((a) => a.review_state);
  const blockers = plan.organization_reasons.filter((r) => r.severity === "blocker");
  const link = (assetId: string, label: string) => {
    const url = previewUrl(input.reviewBaseUrl, org.id, assetId);
    return url ? `<a href="${esc(url)}">${esc(label)}</a>` : esc(label);
  };
  const reviewOf = new Map(plan.models.map((m) => [m.model_key, input.items?.get(m.item_key)?.result?.review as GroupReview | undefined]));
  const modelSection = (m: PlannedModel) => {
    const machines = plan.assets.filter((a) => a.model_key === m.model_key);
    const first = machines.find((a) => ["create", "adopt"].includes(a.action));
    const review = reviewOf.get(m.model_key);
    const changed = input.items?.get(m.item_key)?.result?.changed_since as { since: string; changes: string[] } | undefined;
    const reviewNote = review
      ? ` · Reviewed by ${esc(review.reviewer)} on ${esc(pacificDay(review.at))}${review.carried ? ` (carried from ${esc(reviewedIn(review))})` : ""}`
      : changed
        ? ` · <b>Not reviewed yet</b>: ${esc(changesPhrase(changed.changes))} since ${esc(changed.since)} (run review)`
        : m.manual.kind !== "none"
          ? " · <b>Not reviewed yet</b> (run review)"
          : "";
    return `<section class="model">
<h3>${esc([m.make, m.model, m.configuration].filter(Boolean).join(" ") || m.model_key)} <span class="state ${m.review_state}">${esc(STATE_LABEL[m.review_state])}</span></h3>
<p>${machines.length} machine${machines.length === 1 ? "" : "s"}: ${esc(codeSummary(machines.map((a) => a.code)))}${first ? ` · Preview: ${link(first.target_id, first.code)}` : ""}</p>
<p>Manual: ${
      m.manual.kind === "none"
        ? "none (no manual button)"
        : m.manual.kind === "link"
          ? `link to the maker's copy (<a href="${esc(m.manual.url)}">${esc(m.manual.url)}</a>)`
          : `the customer's file, ${m.manual.visibility === "public" ? "shown to renters" : "staff only"}`
    }${reviewNote}</p>
${reasonList(m.reasons, review)}
<details><summary>Human review for this group</summary><ol>${CHECKLIST.map((c) => `<li>${esc(c)}</li>`).join("")}</ol></details>
</section>`;
  };
  const machineRow = (a: PlannedAsset) => {
    const item = input.items?.get(a.item_key);
    return `<tr><td>${["create", "adopt"].includes(a.action) ? link(a.target_id, a.code) : esc(a.code)}</td><td>${esc(a.values.asset_name ?? "")}</td><td>${esc(a.model_key ?? "—")}</td><td>${esc(a.action)}${item ? ` / ${esc(item.status)}` : ""}</td><td><span class="state ${a.review_state}">${esc(STATE_LABEL[a.review_state])}</span></td><td>${a.cover ? "photo" : "no photo"}${a.page ? " · page" : ""}${a.tag.kind === "new" ? " · tag at release" : ""}</td><td>${reasonList(a.reasons, a.model_key ? reviewOf.get(a.model_key) : undefined)}${item?.last_error ? `<p class="error">${esc(item.last_error)}</p>` : ""}</td></tr>`;
  };
  const failed = (input.checks ?? []).filter((c) => !c.ok);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Onboarding batch · ${esc(input.company)}</title>
<style>
:root{--ink:#1c1b19;--muted:#57534b;--line:#e4e1db;--warn:#b07b10;--bad:#b3261e;--ok:#3d7a44;--bg:#faf8f4}
body{font:15px/1.5 system-ui,sans-serif;color:var(--ink);background:var(--bg);margin:0;padding:16px;max-width:1100px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px;border-bottom:1px solid var(--line)}h3{font-size:16px;margin:16px 0 4px}
.meta,.ref{color:var(--muted);font-size:13px}.state{font-size:12px;padding:1px 6px;border-radius:6px;border:1px solid var(--line);white-space:nowrap}
.state.CUSTOMER_INPUT_REQUIRED,.state.MULEMARK_REVIEW{border-color:var(--warn);color:var(--warn)}.state.READY{color:var(--ok)}
.reasons{margin:4px 0 8px 18px;padding:0}.reasons .blocker b{color:var(--bad)}.reasons .warning b{color:var(--warn)}.reasons .done b{color:var(--ok)}.action{color:var(--muted)}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:6px;text-align:left;vertical-align:top}
.error{color:var(--bad)}.note{background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 12px}
</style></head><body>
<h1>Onboarding batch · ${esc(input.company)}</h1>
<p class="meta">Organization ${esc(org.name)} (${esc(org.slug)}) · ${esc(plan.target)} · package v${esc(input.packageVersion ?? "?")} ${esc(plan.package_sha256.slice(0, 12))}… · plan ${esc(input.planSha.slice(0, 12))}… · ${esc(input.generatedAt)}</p>
<p class="note">Everything here is a <b>draft</b>: machines private, pages unpublished, no tag codes yet, nothing sent to anyone. Machine checks below compare the database with the plan; they do not judge content. <b>Automation cannot certify that operating or safety information is correct</b>: that is the human review per model group.</p>
<h2>State</h2>
<p>Batch: <span class="state ${plan.review_state}">${esc(STATE_LABEL[plan.review_state])}</span> · Machines: ${stateCounts(assetStates)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${esc(STATE_LABEL[s].toLowerCase())}`)
    .join(" · ")} · Models: ${plan.models.length}</p>
${blockers.length ? `<h2>Stops the whole batch</h2>${reasonList(blockers)}` : ""}
${plan.organization_reasons.filter((r) => r.severity === "warning").length ? `<h2>Organization warnings</h2>${reasonList(plan.organization_reasons.filter((r) => r.severity === "warning"))}` : ""}
<h2>Tags</h2>
<p>${plan.tags.requested} machine${plan.tags.requested === 1 ? "" : "s"} need a new tag. Plan coverage: ${plan.tags.limit === null ? "no limit" : `${plan.tags.covered} of ${plan.tags.limit} used, ${plan.tags.remaining} left`}${plan.tags.shortfall ? ` · <b class="error">${plan.tags.shortfall} short</b>` : ""}. Codes are created at release, never by this batch.</p>
${plan.new_categories.length ? `<h2>Categories new to this organization</h2><p>${plan.new_categories.map(esc).join(", ")}</p>` : ""}
${
  input.people?.length
    ? `<h2>People to invite (owner console → Organizations → ${esc(org.name)} → Users)</h2><table><tr><th>Name</th><th>Email</th><th>Role</th><th></th></tr>${input.people
        .map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${esc(p.role)}</td><td>${p.exists ? "already has an account" : "invite (link, no password)"}</td></tr>`)
        .join("")}</table>`
    : ""
}
<h2>Model groups</h2>
${plan.models.map(modelSection).join("\n")}
<h2>Machines</h2>
<table><tr><th>Code</th><th>Name</th><th>Model</th><th>Plan / ledger</th><th>State</th><th>Prepared</th><th>Issues</th></tr>
${plan.assets.map(machineRow).join("\n")}
</table>
${
  input.checks
    ? `<h2>Machine checks (${input.checks.length - failed.length} pass, ${failed.length} fail)</h2>${
        failed.length ? `<table><tr><th>Machine</th><th>Check</th><th>Detail</th></tr>${failed.map((c) => `<tr><td>${esc(c.code)}</td><td>${esc(c.check)}</td><td>${esc(c.detail ?? "")}</td></tr>`).join("")}</table>` : "<p>All pass.</p>"
      }`
    : ""
}
${
  input.research?.length || input.enrichmentNote
    ? `<h2>Research (manual finder)</h2>${
        input.research?.length
          ? `<p>${input.research.length} model${input.research.length === 1 ? "" : "s"} searched, ${input.research.reduce((n, r) => n + r.requests, 0)} requests, ${Math.round(input.research.reduce((n, r) => n + r.seconds, 0))} s: ${Object.entries(
              input.research.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.outcome]: (acc[r.outcome] ?? 0) + 1 }), {})
            )
              .map(([outcome, n]) => `${esc(outcome)} ${n}`)
              .join(" · ")}.</p>`
          : ""
      }${input.enrichmentNote ? `<p>${esc(input.enrichmentNote)}</p>` : ""}`
    : ""
}
${
  input.timeline || input.minutes?.length
    ? `<h2>Time and dates (observed)</h2>${
        input.timeline?.dates.length
          ? `<table><tr><th>Date</th><th>When (Pacific)</th><th>From</th></tr>${input.timeline.dates.map((d) => `<tr><td>${esc(d.label)}</td><td>${esc(d.at ?? "—")}</td><td>${esc(d.source)}</td></tr>`).join("")}</table>`
          : ""
      }${
        input.timeline
          ? `<p>Hours waiting on the customer (CALL SHEET): ${typeof input.timeline.wait_hours === "number" ? `${input.timeline.wait_hours}, which pause the target` : "none typed"}.</p>`
          : ""
      }<p>Hands-on minutes (the time command): ${
        input.minutes?.length ? `${input.minutes.map((m) => `${esc(m.activity)} ${m.minutes}`).join(" · ")} · total ${input.minutes.reduce((n, m) => n + m.minutes, 0)} min` : "none logged yet"
      }.</p>${
        input.timeline?.runs.length
          ? `<p>Machine time by command (check\\run-log.jsonl): ${input.timeline.runs.map((r) => `${esc(r.command)} ${r.runs}× ${seconds(r.ms)}`).join(" · ")}.</p>`
          : ""
      }`
    : ""
}
</body></html>
`;
}
