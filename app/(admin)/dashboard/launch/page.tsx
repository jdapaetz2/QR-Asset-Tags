import Link from "next/link";

import { createClient } from "@/lib/supabase/server";
import { getProfile, requireCustomerAdminOrgId } from "@/lib/auth/session";
import {
  launchApprovals,
  launchDiff,
  launchEvents,
  launchItems,
  launchSnapshots,
  launchStatus,
  listLaunchReviews,
  renderLaunchAck,
} from "@/lib/launch/queries";
import { approveLaunch, requestLaunchChanges, withdrawLaunchApproval } from "@/lib/launch/actions";
import { approvalLine, reviewNextStep, reviewStatusLabel, reviewStatusTone } from "@/lib/launch/view";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { RelativeTime } from "@/components/relative-time";
import { DiffList, LaunchHistory, MachineList, SnapshotPreview, VersionSummary } from "@/components/launch/launch-parts";
import { ApprovalForm, ChangesForm, WithdrawForm } from "@/components/launch/launch-forms";

// Engineering Phase E5A: the customer's launch review. An active Administrator checks one page per model (rendered
// from the version's stored snapshot, never the live rows) and the list of machines, then approves exactly that
// version or asks for changes. Admin-only (staff are sent to the dashboard); the database refuses everyone else too.
export const dynamic = "force-dynamic";

const DONE: Record<string, string> = {
  approved: "Thank you. Your approval is recorded. Mulemark will publish the pages and make the tags.",
  changes: "Your changes are sent. Mulemark will prepare a new version for you to check.",
  withdrawn: "The approval is withdrawn. Nothing goes live until you approve a new version.",
};

export default async function LaunchReviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const orgId = await requireCustomerAdminOrgId();
  const sp = await searchParams;
  const done = typeof sp.done === "string" ? DONE[sp.done] : undefined;

  // An invited Administrator who has not set a password yet is not active: the review stays closed to them.
  const profile = await getProfile();
  if (profile?.status !== "active") {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Launch review" />
        <EmptyState
          title="Finish setting up your account first."
          description="Set your password, then come back here to check your equipment pages."
          action={
            <Link className="text-sm underline underline-offset-4" href="/auth/set-password">
              Set your password
            </Link>
          }
        />
      </div>
    );
  }

  const supabase = await createClient();
  const reviews = await listLaunchReviews(supabase, orgId);
  const current = reviews[0];
  if (!current) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Launch review" />
        <EmptyState
          title="Nothing to check yet."
          description="When Mulemark has your equipment pages ready, they appear here for you to check and approve."
        />
      </div>
    );
  }

  const isOpen = current.status === "open";
  const previous = current.previous_review_id ? reviews.find((r) => r.id === current.previous_review_id) : undefined;
  const ids = reviews.map((r) => r.id);
  const [items, status, ack, events, approvals, diff, snapshots] = await Promise.all([
    launchItems(supabase, current.id),
    isOpen ? launchStatus(supabase, current.id) : Promise.resolve(null),
    isOpen ? renderLaunchAck(supabase, current.id) : Promise.resolve(null),
    launchEvents(supabase, ids),
    launchApprovals(supabase, ids),
    previous ? launchDiff(supabase, previous.id, current.id) : Promise.resolve(null),
    launchSnapshots(supabase, current.id, current.groups.map((g) => g.preview_asset_id)),
  ]);

  const changed = new Set(status?.changed ?? []);
  const codeOf = new Map(items.map((i) => [i.asset_id, i.asset_code]));
  // Approve only what is on screen: the latest version, its record intact, and no machine changed since it was prepared.
  const approvable = isOpen && status !== null && status.latest && status.intact && changed.size === 0 && ack !== null;
  const afterRelease = ["releasing", "released", "partly_released"].includes(current.status);
  const approval = approvals.get(current.id);
  const groupLabels = new Map(reviews.flatMap((r) => r.groups.map((g) => [g.key, g.label] as const)));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Launch review"
        description={
          <>
            Version {current.version} <span className="font-mono text-xs">{current.label}</span> · prepared{" "}
            <RelativeTime value={current.created_at} />
          </>
        }
        actions={<Badge tone={reviewStatusTone(current.status)}>{reviewStatusLabel(current.status)}</Badge>}
      />

      {done ? (
        <p role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-sm">
          {done}
        </p>
      ) : null}

      <p className="max-w-prose text-sm">{reviewNextStep(current.status, "customer")}</p>

      {isOpen && !approvable ? (
        <div role="status" className="rounded-md border border-amber-500/40 bg-amber-chip-bg px-3 py-2 text-sm text-amber-chip-text">
          {changed.size > 0 ? (
            <>
              Something changed after this version was prepared ({[...changed].map((id) => codeOf.get(id) ?? "a machine").join(", ")}). Mulemark
              will prepare a new version for you to check. You can still ask for changes.
            </>
          ) : (
            <>This version can&apos;t be approved right now. Reload the page. If it stays like this, Mulemark will prepare a new version.</>
          )}
        </div>
      ) : null}

      <SectionCard title="What's in this version">
        <VersionSummary review={current} audience="customer" />
      </SectionCard>

      {previous && diff ? (
        <SectionCard title={`What changed since version ${previous.version}`}>
          <DiffList diff={diff} previousVersion={previous.version} />
        </SectionCard>
      ) : null}

      {current.groups.map((g) => {
        const snapshot = snapshots.get(g.preview_asset_id);
        const mine = items.filter((i) => i.group_key === g.key);
        return (
          <SectionCard
            key={g.key}
            title={g.label}
            description={`${g.count} ${g.count === 1 ? "machine" : "machines"}. Check this page, then the list.`}
          >
            <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
              {snapshot ? (
                <SnapshotPreview org={current.org_snapshot} snapshot={snapshot} />
              ) : (
                <p className="text-sm text-muted-foreground">This page&apos;s preview is not available.</p>
              )}
              <MachineList
                items={mine}
                changed={changed}
                afterRelease={afterRelease}
                hrefFor={(assetId) => `/dashboard/launch/${current.id}/${assetId}`}
              />
            </div>
          </SectionCard>
        );
      })}

      {approvable && ack ? (
        <SectionCard
          id="approve"
          title="Approve this version"
          description="This records your approval of the content. It is not an electronic signature."
        >
          <ApprovalForm
            action={approveLaunch.bind(null, current.id, current.content_sha256)}
            ackText={ack.ack_text}
            ackVersion={ack.ack_version}
            label={current.label}
          />
        </SectionCard>
      ) : null}

      {isOpen ? (
        <SectionCard id="changes" title="Ask for changes" description="Say what should change. Mulemark makes the changes and sends you a new version.">
          <ChangesForm
            action={requestLaunchChanges.bind(null, current.id)}
            groups={current.groups.map((g) => ({ key: g.key, label: g.label }))}
          />
        </SectionCard>
      ) : null}

      {approval ? (
        <SectionCard title="Approval">
          <p className="text-sm">{approvalLine(approval)}</p>
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">The wording that was approved</summary>
            <div className="mt-2 flex flex-col gap-2 rounded-md border border-iron-200 bg-bone-50 p-3">
              {approval.ack_text.split("\n\n").map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          </details>
          {current.status === "approved" && !current.release_started_at ? (
            <WithdrawForm action={withdrawLaunchApproval.bind(null, current.id)} />
          ) : null}
        </SectionCard>
      ) : null}

      <SectionCard title="History">
        <LaunchHistory reviews={reviews} events={events} approvals={approvals} groupLabels={groupLabels} />
      </SectionCard>
    </div>
  );
}
