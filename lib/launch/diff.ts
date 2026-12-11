/**
 * Engineering Phase E5A: what changed between two launch versions, per machine. Pure: compares the stored snapshots
 * (lib/launch/snapshot.ts), so the customer sees exactly which fields moved since the version they asked to change.
 */
import { LAUNCH_MACHINE_FIELDS, LAUNCH_PAGE_FIELDS, type LaunchSnapshot } from "./snapshot";

/**
 * One machine of a version. The snapshot is needed only for machines whose hash moved (the app loads just those).
 * `release_status` matters for the previous version only: "released" means that version put the machine live.
 */
export type DiffItem = {
  asset_id: string;
  asset_code: string;
  snapshot?: LaunchSnapshot;
  snapshot_sha256: string;
  release_status?: string | null;
};

/**
 * `live`: the previous version put the machine live and the new one leaves it out. It stays live: a version after a
 * released (or partly released) one adds to what is live, so the machine is never "removed" (E5B finding 9).
 */
export type MachineDiff =
  | { asset_id: string; asset_code: string; change: "added" }
  | { asset_id: string; asset_code: string; change: "removed" }
  | { asset_id: string; asset_code: string; change: "live" }
  | { asset_id: string; asset_code: string; change: "changed"; fields: string[] };

const FIELD_LABELS: Record<string, string> = {
  asset_code: "Unit number",
  asset_name: "Name",
  category: "Category",
  make: "Make",
  model: "Model",
  cover_image_url: "Photo",
  support_phone_override: "Support phone",
  support_email_override: "Support email",
  return_inspection_template_key: "Return checklist",
  return_inspection_template_id: "Return checklist",
  archived: "Archived",
  headline: "Headline",
  quick_start_text: "Quick start",
  safety_notes: "Safety notes",
  fuel_power_notes: "Fuel and power",
  return_notes: "Return notes",
  troubleshooting_notes: "Troubleshooting",
  emergency_notes: "Emergency",
  page: "Page",
  documents: "Documents and manuals",
  cover: "Photo",
  return_template: "Return checklist",
  tag: "Tag",
};

/** A field name in plain words. */
export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The renter-visible fields that differ between two snapshots of one machine, de-duplicated, in a stable order. */
export function changedFields(before: LaunchSnapshot, after: LaunchSnapshot): string[] {
  const out: string[] = [];
  const add = (f: string) => {
    const label = fieldLabel(f);
    if (!out.includes(label)) out.push(label);
  };
  for (const f of LAUNCH_MACHINE_FIELDS) if (!same(before.machine[f], after.machine[f])) add(f);
  if (!same(before.machine.archived, after.machine.archived)) add("archived");
  if (before.page.exists !== after.page.exists) add("page");
  else if (before.page.exists && after.page.exists) {
    for (const f of LAUNCH_PAGE_FIELDS) if (!same(before.page[f], after.page[f])) add(f);
  }
  if (!same(before.documents, after.documents)) add("documents");
  if (!same(before.cover, after.cover)) add("cover");
  if (!same(before.return_template, after.return_template)) add("return_template");
  if (before.tag !== after.tag) add("tag");
  return out;
}

/**
 * Per machine: added, removed, changed (with the fields), or live (put live by the previous version, which the new one
 * leaves out: it stays live). Unchanged machines are left out.
 */
export function diffVersions(previous: DiffItem[], next: DiffItem[]): MachineDiff[] {
  const before = new Map(previous.map((i) => [i.asset_id, i]));
  const after = new Map(next.map((i) => [i.asset_id, i]));
  const out: MachineDiff[] = [];
  for (const item of next) {
    const old = before.get(item.asset_id);
    if (!old) out.push({ asset_id: item.asset_id, asset_code: item.asset_code, change: "added" });
    else if (old.snapshot_sha256 !== item.snapshot_sha256) {
      const fields = old.snapshot && item.snapshot ? changedFields(old.snapshot, item.snapshot) : [];
      out.push({ asset_id: item.asset_id, asset_code: item.asset_code, change: "changed", fields: fields.length ? fields : ["Stored files"] });
    }
  }
  for (const item of previous) {
    if (after.has(item.asset_id)) continue;
    out.push({ asset_id: item.asset_id, asset_code: item.asset_code, change: item.release_status === "released" ? "live" : "removed" });
  }
  return out;
}

/** The machines that stay live from the previous version, apart from the changes this version owns. */
export function splitLive(diff: readonly MachineDiff[]): { changes: MachineDiff[]; live: MachineDiff[] } {
  return { changes: diff.filter((d) => d.change !== "live"), live: diff.filter((d) => d.change === "live") };
}
