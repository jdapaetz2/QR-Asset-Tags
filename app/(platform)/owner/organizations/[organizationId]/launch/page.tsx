import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { isUuid } from "@/lib/storage/direct-upload";
import {
  launchApprovals,
  launchDiff,
  launchEvents,
  launchItems,
  launchStatus,
  listLaunchReviews,
  renderLaunchAck,
} from "@/lib/launch/queries";
import { ownerApproveLaunch, ownerRequestLaunchChanges, ownerWithdrawLaunchApproval } from "@/lib/launch/actions";
import { approvalLine, reviewNextStep, reviewStatusLabel, reviewStatusTone } from "@/lib/launch/view";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { RelativeTime } from "@/components/relative-time";
import { DiffList, LaunchHistory, MachineList, VersionSummary } from "@/components/launch/launch-parts";
import { ApprovalForm, ChangesForm, WithdrawForm } from "@/components/launch/launch-forms";

// Engineering Phase E5A: the owner's launch console for one organization. Versions, machines and stale flags,
// changes asked for, approvals (the customer's own and Mulemark's records on the customer's instruction, never alike),
// release progress, and after release the drift between live content and what was approved. The owner may record
// changes, an approval or a withdrawal on the customer's instruction; preparing and releasing stay with the CLI.
export const dynamic = "force-dynamic";

const DONE: Record<string, string> = {
  approved: "The approval is recorded on the customer's instruction.",
  changes: "The changes the customer asked for are recorded.",
  withdrawn: "The withdrawal is recorded on the customer's instruction.",
};

export default async function OwnerLaunchPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId } = await params;
  if (!isUuid(organizationId)) notFound();
  const sp = await searchParams;
  const done = typeof sp.done === "string" ? DONE[sp.done] : undefined;

  const supabase = await createClient();
  const { data: org } = await supabase.from("organizations").select("name, status").eq("id", organizationId).maybeSingle();
  if (!org) notFound();

  const [reviews, { count: heldCount }] = await Promise.all([
    listLaunchReviews(supabase, organizationId),
    supabase
      .from("launch_holds")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .is("released_at", null),
  ]);
  const held = heldCount ?? 0;
  const current = reviews[0];

  if (!current) {
    return (
      <div className="flex flex-col gap-6">
        <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="launch" />
        <PageHeader title="Launch" />
        <EmptyState
          title="No launch versions yet."
          description={`${held} ${held === 1 ? "machine is" : "machines are"} held. Prepare a version with the batch's launch command.`}
        />
      </div>
    );
  }

  const isOpen = current.status === "open";
  const afterRelease = ["releasing", "released", "partly_released"].includes(current.status);
  const previous = current.previous_review_id ? reviews.find((r) => r.id === current.previous_review_id) : undefined;
  const ids = reviews.map((r) => r.id);
  const checksLive = isOpen || current.status === "approved" || afterRelease;
  const [items, status, ack, events, approvals, diff] = await Promise.all([
    launchItems(supabase, current.id),
    checksLive ? launchStatus(supabase, current.id) : Promise.resolve(null),
    isOpen ? renderLaunchAck(supabase, current.id) : Promise.resolve(null),
    launchEvents(supabase, ids),
    launchApprovals(supabase, ids),
    previous ? launchDiff(supabase, previous.id, current.id) : Promise.resolve(null),
  ]);

  const changed = new Set(status?.changed ?? []);
  const codeOf = new Map(items.map((i) => [i.asset_id, i.asset_code]));
  const approvable = isOpen && status !== null && status.latest && status.intact && changed.size === 0 && ack !== null;
  const approval = approvals.get(current.id);
  const groupLabels = new Map(reviews.flatMap((r) => r.groups.map((g) => [g.key, g.label] as const)));
  const progress = {
    released: items.filter((i) => i.release_status === "released").length,
    skipped: items.filter((i) => i.release_status === "skipped_changed").length,
    stopped: items.filter((i) => i.release_status === "stopped").length,
    waiting: items.filter((i) => i.release_status === null).length,
  };

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="launch" />
      <PageHeader
        title="Launch"
        description={
          <>
            Version {current.version} <span className="font-mono text-xs">{current.label}</span> · prepared by {current.prepared_by}{" "}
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

      <p className="max-w-prose text-sm">{reviewNextStep(current.status, "owner")}</p>

      <SectionCard title="Checks">
        <ul className="flex flex-col gap-2 text-sm">
          <li>
            {held} {held === 1 ? "machine is" : "machines are"} held in this organization.
          </li>
          {afterRelease ? (
            <li>
              Release: {progress.released} live, {progress.skipped} held back (changed after approval), {progress.stopped} stopped,{" "}
              {progress.waiting} waiting.
            </li>
          ) : null}
          {status ? (
            <>
              <li className="flex flex-wrap items-center gap-2">
                <span>{afterRelease ? "Live content that differs from the approved version:" : "Changed since this version was prepared:"}</span>
                {changed.size ? (
                  [...changed].map((id) => <AssetCodeChip key={id} code={codeOf.get(id) ?? "?"} />)
                ) : (
                  <span className="text-muted-foreground">none</span>
                )}
              </li>
              <li>{status.intact ? "The version's record matches its hash." : "The version's record does not match its hash. Prepare a new version."}</li>
              {status.org_changed ? (
                <li>The company details (name, logo, colour or support contact) changed since this version was prepared. That doesn&apos;t block it.</li>
              ) : null}
              {!status.latest ? <li>A newer version exists.</li> : null}
            </>
          ) : null}
          <li className="break-all text-xs text-muted-foreground">
            Content hash <span className="font-mono">{current.content_sha256}</span>
          </li>
        </ul>
      </SectionCard>

      <SectionCard title="What's in this version">
        <VersionSummary review={current} audience="owner" />
        {current.groups.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {current.groups.map((g) => (
              <li key={g.key}>
                <span className="font-medium">{g.label}</span>: {g.count} {g.count === 1 ? "machine" : "machines"} ({g.codes_summary}), manual{" "}
                {g.manual}, reviewed by {g.reviewed_by ?? "nobody yet"}
                {g.reviewed_carried_from ? ` (carried from ${g.reviewed_carried_from})` : ""}
              </li>
            ))}
          </ul>
        ) : null}
      </SectionCard>

      <SectionCard title="Machines" description="Preview opens the live draft. The customer's page shows the stored version.">
        <MachineList
          items={items}
          changed={changed}
          afterRelease={afterRelease}
          showShortCode
          hrefFor={(assetId) => `/owner/organizations/${organizationId}/assets/${assetId}/preview`}
        />
      </SectionCard>

      {previous && diff ? (
        <SectionCard title={`What changed since version ${previous.version}`}>
          <DiffList diff={diff} previousVersion={previous.version} />
        </SectionCard>
      ) : null}

      {approval ? (
        <SectionCard title="Approval">
          <p className="text-sm">{approvalLine(approval)}</p>
          <p className="break-all text-xs text-muted-foreground">
            Wording <span className="font-mono">{approval.ack_version}</span> · text hash <span className="font-mono">{approval.ack_sha256}</span>
          </p>
          {current.status === "approved" && !current.release_started_at ? (
            <div className="flex flex-col gap-2 border-t border-iron-200 pt-3">
              <p className="text-sm font-medium">Record a withdrawal on the customer&apos;s instruction</p>
              <WithdrawForm action={ownerWithdrawLaunchApproval.bind(null, organizationId, current.id)} onInstruction />
            </div>
          ) : null}
        </SectionCard>
      ) : null}

      {isOpen && approvable && ack ? (
        <SectionCard
          title="Record an approval on the customer's instruction"
          description="Use this when the customer approved by email, phone or in person. It is recorded as Mulemark acting on their instruction, never as the customer's own approval."
        >
          <ApprovalForm
            action={ownerApproveLaunch.bind(null, organizationId, current.id, current.content_sha256)}
            ackText={ack.ack_text}
            ackVersion={ack.ack_version}
            label={current.label}
            onInstruction
          />
        </SectionCard>
      ) : isOpen ? (
        <p className="text-sm text-muted-foreground">
          An approval can&apos;t be recorded for this version: it changed after it was prepared, or it isn&apos;t the latest. Prepare a new version.
        </p>
      ) : null}

      {isOpen ? (
        <SectionCard title="Record changes the customer asked for">
          <ChangesForm
            action={ownerRequestLaunchChanges.bind(null, organizationId, current.id)}
            groups={current.groups.map((g) => ({ key: g.key, label: g.label }))}
            onInstruction
          />
        </SectionCard>
      ) : null}

      <SectionCard title="History">
        <LaunchHistory reviews={reviews} events={events} approvals={approvals} groupLabels={groupLabels} />
      </SectionCard>
    </div>
  );
}
