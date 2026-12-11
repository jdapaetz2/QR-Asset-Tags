import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { RelativeTime } from "@/components/relative-time";
import { EquipmentPagePreview } from "@/components/public/equipment-page-preview";
import { splitLive, type MachineDiff } from "@/lib/launch/diff";
import type { LaunchItem, LaunchReview } from "@/lib/launch/queries";
import {
  snapshotPreviewDocuments,
  snapshotPreviewFields,
  warningText,
  type LaunchOrgSnapshot,
  type LaunchSnapshot,
} from "@/lib/launch/snapshot";
import {
  approvalLine,
  eventLine,
  exclusionReason,
  reviewStatusLabel,
  reviewStatusTone,
  stayLiveLine,
  tagChoice,
  type LaunchApproval,
  type LaunchEvent,
} from "@/lib/launch/view";
import type { BadgeTone } from "@/lib/ui/status";

// Engineering Phase E5A: the launch review's building blocks, shared by the customer's page (/dashboard/launch) and
// the owner's console (/owner/organizations/[id]/launch). Server components; previews render from stored snapshots.

/** Sits on every launch preview: the page is not public yet. */
export function DraftBanner() {
  return (
    <p className="rounded-md bg-amber-chip-bg px-3 py-2 text-center text-xs font-medium text-amber-chip-text">
      Draft: not public yet
    </p>
  );
}

/** One machine's page as renters will see it, from the version's stored snapshot (no live read, nothing signed). */
export function SnapshotPreview({ org, snapshot }: { org: LaunchOrgSnapshot; snapshot: LaunchSnapshot }) {
  const m = snapshot.machine;
  return (
    <div className="flex flex-col gap-2">
      <DraftBanner />
      <EquipmentPagePreview
        org={{
          name: org.name ?? null,
          logo_url: org.logo_url ?? null,
          primary_color: org.primary_color ?? null,
          support_phone: org.support_phone ?? null,
          support_email: org.support_email ?? null,
          powered_by_label: org.powered_by_label ?? null,
        }}
        asset={{
          asset_code: m.asset_code ?? "",
          asset_name: m.asset_name ?? "",
          category: m.category,
          make: m.make,
          model: m.model,
          cover_image_url: m.cover_image_url,
          support_phone_override: m.support_phone_override,
          support_email_override: m.support_email_override,
        }}
        fields={snapshotPreviewFields(snapshot)}
        documents={snapshotPreviewDocuments(snapshot)}
        shortCode={null}
      />
    </div>
  );
}

/** A machine's notes in plain words: the batch's own, then the snapshot's (photo, documents, checklist). */
export function itemNotes(item: Pick<LaunchItem, "warnings" | "snapshot_warnings">, titles?: ReadonlyMap<string, string>): string[] {
  const notes = [...(item.warnings ?? []), ...(item.snapshot_warnings ?? []).map((w) => warningText(w, titles))];
  return [...new Set(notes)];
}

/** One status per machine row (never stacked): changed before approval, or its release outcome after. */
function rowStatus(item: LaunchItem, changed: boolean, afterRelease: boolean): { label: string; tone: BadgeTone } | null {
  if (!afterRelease) return changed ? { label: "Changed since this version was prepared", tone: "warning" } : null;
  switch (item.release_status) {
    case "released":
      return changed ? { label: "Live, changed since approval", tone: "warning" } : { label: "Live", tone: "success" };
    case "skipped_changed":
      return { label: "Held back: changed after approval", tone: "warning" };
    case "stopped":
      return { label: "Stopped", tone: "danger" };
    default:
      return { label: "Waiting", tone: "neutral" };
  }
}

/** The machines of a version (or of one model group), each with its tag, notes and one status. */
export function MachineList({
  items,
  changed,
  afterRelease = false,
  hrefFor,
  showShortCode = false,
}: {
  items: LaunchItem[];
  changed: ReadonlySet<string>;
  afterRelease?: boolean;
  hrefFor?: (assetId: string) => string;
  showShortCode?: boolean;
}) {
  return (
    <ul className="flex flex-col" data-testid="launch-machine-list">
      {items.map((i) => {
        const status = rowStatus(i, changed.has(i.asset_id), afterRelease);
        const notes = itemNotes(i);
        return (
          <li key={i.asset_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-iron-200 py-2 last:border-0">
            <AssetCodeChip code={i.asset_code} />
            <span className="min-w-0 flex-1 truncate text-sm">{i.asset_name}</span>
            <span className="text-xs text-muted-foreground">
              {i.tag_kind === "new" ? "New tag" : "No tag for now"}
              {showShortCode && i.short_code ? <span className="ml-1 font-mono">{i.short_code}</span> : null}
            </span>
            {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
            {hrefFor ? (
              <Link
                href={hrefFor(i.asset_id)}
                className="inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline"
                aria-label={`Preview ${i.asset_code}`}
              >
                Preview
              </Link>
            ) : null}
            {notes.length ? (
              <ul className="basis-full pl-1 text-xs text-iron-600">
                {notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** What the version includes, leaves out and warns about, and the tag order. */
export function VersionSummary({ review, audience }: { review: LaunchReview; audience: "customer" | "owner" }) {
  const t = review.tag_order ?? {};
  const newTags = t.new_tags ?? 0;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div>
        <p className="font-medium">
          {review.included_count} {review.included_count === 1 ? "machine" : "machines"} included
        </p>
        <p className="text-muted-foreground">{review.included_codes_summary}</p>
      </div>

      <div>
        <p className="font-medium">Tags</p>
        {newTags > 0 ? (
          <p className="text-muted-foreground">
            {newTags} new {newTags === 1 ? "tag" : "tags"}. Size: {tagChoice(t.size)}. Material: {tagChoice(t.material)}. Mounting:{" "}
            {tagChoice(t.mounting)}. Ship to: {t.ship_to?.trim() ? t.ship_to : "not given yet"}.
          </p>
        ) : (
          <p className="text-muted-foreground">No new tags in this version.</p>
        )}
      </div>

      {review.excluded.length ? (
        <div>
          <p className="font-medium">Not included yet</p>
          <ul className="mt-1 flex flex-col gap-1">
            {review.excluded.map((e) => (
              <li key={e.code} className="flex flex-wrap items-center gap-2">
                <AssetCodeChip code={e.code} />
                <span className="text-muted-foreground">
                  {exclusionReason(e.reason)}
                  {(audience === "owner" || e.reason === "waiting") && e.why ? `: ${e.why}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {review.warnings.length ? (
        <div>
          <p className="font-medium">Notes</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">
            {review.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * What changed since the previous version, per machine. The machines that version put live, which this one leaves out,
 * stay live: one line for them, never "Removed" (E5B finding 9).
 */
export function DiffList({ diff, previousVersion }: { diff: MachineDiff[]; previousVersion: number }) {
  const { changes, live } = splitLive(diff);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {live.length ? <p data-testid="diff-stay-live">{stayLiveLine(live.length, previousVersion)}</p> : null}
      {changes.length ? (
        <ul className="flex flex-col gap-1">
          {changes.map((d) => (
            <li key={`${d.change}-${d.asset_id}`} className="flex flex-wrap items-center gap-2">
              <AssetCodeChip code={d.asset_code} />
              <span className="text-muted-foreground">
                {d.change === "changed" ? `Changed: ${d.fields.join(", ")}` : d.change === "added" ? "Added" : "Removed"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">Nothing a renter sees changed.</p>
      )}
    </div>
  );
}

const quoted = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Every version, newest first: its status, its history in plain words, and its approval. */
export function LaunchHistory({
  reviews,
  events,
  approvals,
  groupLabels,
}: {
  reviews: LaunchReview[];
  events: LaunchEvent[];
  approvals: ReadonlyMap<string, LaunchApproval>;
  groupLabels?: ReadonlyMap<string, string>;
}) {
  return (
    <ol className="flex flex-col gap-4" data-testid="launch-history">
      {reviews.map((r) => {
        const approval = approvals.get(r.id);
        const mine = events.filter((e) => e.review_id === r.id);
        return (
          <li key={r.id} className="flex flex-col gap-2 border-b border-iron-200 pb-4 last:border-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">Version {r.version}</span>
              <span className="font-mono text-xs text-iron-600">{r.label}</span>
              <Badge tone={reviewStatusTone(r.status)}>{reviewStatusLabel(r.status)}</Badge>
            </div>
            <ul className="flex flex-col gap-1.5 text-sm">
              {mine.map((e) => {
                const line = eventLine(e);
                if (!line) return null;
                const text = e.kind === "changes_requested" ? quoted(e.details.text) : e.kind === "withdrawn" ? quoted(e.details.reason) : null;
                const groups = e.kind === "changes_requested" && Array.isArray(e.details.groups) ? (e.details.groups as string[]) : [];
                return (
                  <li key={e.id} className="flex flex-col gap-1">
                    <span>
                      {line} <RelativeTime value={e.created_at} className="text-xs text-muted-foreground" />
                    </span>
                    {text ? (
                      <blockquote className="whitespace-pre-line border-l-2 border-iron-200 pl-3 text-muted-foreground">{text}</blockquote>
                    ) : null}
                    {groups.length ? (
                      <span className="text-xs text-muted-foreground">
                        Models: {groups.map((g) => groupLabels?.get(g) ?? g).join(", ")}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {approval ? <p className="text-sm">{approvalLine(approval)}</p> : null}
          </li>
        );
      })}
    </ol>
  );
}
