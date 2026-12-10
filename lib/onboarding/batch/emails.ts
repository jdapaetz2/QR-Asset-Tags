/**
 * Engineering Phase E5B: the email drafts the batch tool writes (kit 2.1; docs/ONBOARDING_OPERATIONS_RUNBOOK.md).
 *
 *   email 03 (launch)   the preview: the version, its machines and where to review them
 *   email 04 (release)  go-live: what the release actually published, what it didn't and why, and where renter reports
 *                       are emailed as the app has it stored (never what we hoped the customer set)
 *
 * Both fill the kit's own templates (scripts/phase-e/intake/documents.mjs). Nothing here sends anything: the operator
 * reads and sends each draft. A value the tools can't know (the tag status) stays as its {{placeholder}}.
 */
import { codeSummary } from "@/scripts/phase-e/intake/codes.mjs";
import { EMAILS } from "@/scripts/phase-e/intake/documents.mjs";
import { fillTemplate } from "@/scripts/phase-e/intake/outputs.mjs";
import { isUnknown } from "@/scripts/phase-e/intake/read.mjs";
import { emailDraftText, plainText } from "@/scripts/phase-e/intake/render-docx.mjs";

import type { MachineDiff } from "@/lib/launch/diff";

import type { LaunchVersionDraft, ReleaseOutcome } from "./launch";
import type { Person } from "./plan";

/** A CALL SHEET answer that is really an answer (not blank, not "Not sure" and the like). */
export const known = (v: unknown): string | null => (typeof v === "string" && v.trim() && !isUnknown(v.trim()) ? v.trim() : null);
const first = (name: unknown) => known(name)?.split(/\s+/)[0] ?? null;

function template(file: string): string {
  const email = EMAILS.find((e: { file: string }) => e.file === file);
  if (!email) throw new Error(`the kit has no email ${file}`);
  return emailDraftText(email);
}

/** Who an email greets: the CALL SHEET's first Administrator, else the approver (the kit's own rule, outputs.mjs). */
export function contactFirstName(cv: Record<string, unknown>, people: Person[]): string | null {
  const admin = people.find((p) => p.role === "Administrator" && known(p.name));
  return first(admin?.name) ?? first(cv["approver.name"]);
}

/**
 * E5B cold read: what a version changes since the one before it, in the customer's words (empty for the first version).
 * The app's review page shows each change in full. After a released version (`follows`), the new one adds to what is
 * live: `diff` leaves out the machines that version put live (`keptLive`, launch.ts versionChanges), which stay live
 * even though the review page lists them as removed from this version.
 */
export function changesNote(previousLabel: string | null, diff: readonly MachineDiff[], after: { follows?: boolean; keptLive?: number } = {}): string {
  if (!previousLabel) return "";
  const codes = (change: MachineDiff["change"]) => diff.filter((d) => d.change === change).map((d) => d.asset_code);
  const parts = [
    codes("changed").length ? `changed: ${codeSummary(codes("changed"))}` : null,
    codes("added").length ? `new: ${codeSummary(codes("added"))}` : null,
    codes("removed").length ? `no longer in it: ${codeSummary(codes("removed"))}` : null,
  ].filter((p): p is string => Boolean(p));
  const different = parts.length ? ` What's different: ${parts.join("; ")}.` : "";
  if (after.follows) {
    const n = after.keptLive ?? 0;
    const live = n
      ? ` The ${n === 1 ? "machine" : `${n} machines`} it put live ${n === 1 ? "stays" : "stay"} live, though the review page lists ${n === 1 ? "it" : "them"} as removed from this version.`
      : "";
    return `This version follows ${previousLabel}.${live}${different}`;
  }
  return parts.length
    ? `This version replaces ${previousLabel}.${different} The review page shows each change.`
    : `This version replaces ${previousLabel}. Its machines and pages are the same as before.`;
}

/** Email 03 for a launch version (the kit's template, filled). */
export function launchEmail(input: { cv: Record<string, unknown>; company: string; label: string; draft: LaunchVersionDraft; reviewUrl: string | null; sender: string; changesNote?: string }): string {
  return plainText(
    fillTemplate(template("03-preview-ready"), {
      company_name: input.company,
      approver_first_name: first(input.cv["approver.name"]),
      approver_title: known(input.cv["approver.title"]),
      content_version: input.label,
      asset_count: input.draft.items.length,
      included_codes_summary: input.draft.included_codes_summary,
      excluded_note: input.draft.excluded_note,
      changes_note: input.changesNote ?? "",
      preview_link: input.reviewUrl,
      sender_name: input.sender,
    })
  );
}

/** The organization's notification settings, as stored (organizations, migrations 0012 and 0034). */
export type NotificationSettings = {
  notification_email: string | null;
  notify_damage_reports: boolean;
  notify_support_requests: boolean;
};

/** "Renter reports: …" in email 04, from what the app has stored. */
export function notificationLine(s: NotificationSettings | null): string {
  const email = s?.notification_email?.trim() || null;
  if (!s || !email) return "not emailed yet: no address is set. An Administrator can set one in Settings › Notifications.";
  const on = [s.notify_damage_reports ? "damage reports" : null, s.notify_support_requests ? "support requests" : null].filter((x): x is string => Boolean(x));
  const off = [s.notify_damage_reports ? null : "damage reports", s.notify_support_requests ? null : "support requests"].filter((x): x is string => Boolean(x));
  if (!on.length) return `not emailed: both switches are off in Settings › Notifications (the address there is ${email}).`;
  return `${on.join(" and ")} ${on.length === 1 ? "is" : "are"} emailed to ${email}${off.length ? `; ${off.join(" and ")} ${off.length === 1 ? "isn't" : "aren't"}` : ""} (Settings › Notifications).`;
}

export type VersionExclusion = { code: string; reason: string };

const NOT_LIVE: Record<string, (n: number) => string> = {
  skipped_changed: (n) => `changed after you approved, so ${n === 1 ? "it stays" : "they stay"} off until you approve a new version`,
  stopped: (n) => `held while we check ${n === 1 ? "it" : "them"}`,
  waiting: () => "waiting on your answers",
  finishing: (n) => `we're still finishing ${n === 1 ? "it" : "them"}`,
  requested: () => "left out at your request",
};

/** The machines of a version that are not live, and why (empty when every machine went live). Starts with a space. */
export function notLiveNote(outcomes: ReleaseOutcome[], excluded: VersionExclusion[]): string {
  const parts: string[] = [];
  for (const status of ["skipped_changed", "stopped"]) {
    const codes = outcomes.filter((o) => o.status === status).map((o) => o.code);
    if (codes.length) parts.push(`${codeSummary(codes)} (${NOT_LIVE[status](codes.length)})`);
  }
  for (const reason of ["waiting", "finishing", "requested"]) {
    const codes = excluded.filter((e) => e.reason === reason).map((e) => e.code);
    if (codes.length) parts.push(`${codeSummary(codes)} (${NOT_LIVE[reason](codes.length)})`);
  }
  return parts.length ? ` Not live yet: ${parts.join("; ")}.` : "";
}

/** Machines a release made live (this run or an earlier, resumed one). */
export const liveCodes = (outcomes: ReleaseOutcome[]) => outcomes.filter((o) => o.status === "released" || o.status === "already_released").map((o) => o.code);

/** Email 04 for a released version. {{tag_status}} is the operator's to fill (from the tag order's dates). */
export function liveEmail(input: {
  company: string;
  contactFirstName: string | null;
  label: string;
  outcomes: ReleaseOutcome[];
  excluded: VersionExclusion[];
  notifications: NotificationSettings | null;
  sender: string;
}): string {
  const live = liveCodes(input.outcomes);
  return plainText(
    fillTemplate(template("04-live"), {
      company_name: input.company,
      contact_first_name: input.contactFirstName,
      live_count: live.length,
      live_codes_summary: live.length ? codeSummary(live) : null,
      content_version: input.label,
      not_live_note: notLiveNote(input.outcomes, input.excluded),
      notification_line: notificationLine(input.notifications),
      sender_name: input.sender,
    })
  );
}
