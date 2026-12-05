import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireCustomerAdminOrgId } from "@/lib/auth/session";
import { isUuid } from "@/lib/storage/direct-upload";
import { getLaunchReview, launchItemWithSnapshot, launchStatus } from "@/lib/launch/queries";
import { reviewStatusLabel, reviewStatusTone } from "@/lib/launch/view";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Badge } from "@/components/ui/badge";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { itemNotes, SnapshotPreview } from "@/components/launch/launch-parts";

// Engineering Phase E5A: one machine of a launch version, as renters will see it, from the stored snapshot.
// Admin-only; a version or machine of another organization is simply not found.
export const dynamic = "force-dynamic";

export default async function LaunchMachinePage({
  params,
}: {
  params: Promise<{ reviewId: string; assetId: string }>;
}) {
  const orgId = await requireCustomerAdminOrgId();
  const { reviewId, assetId } = await params;
  if (!isUuid(reviewId) || !isUuid(assetId)) notFound();

  const supabase = await createClient();
  const review = await getLaunchReview(supabase, orgId, reviewId);
  if (!review) notFound();
  const item = await launchItemWithSnapshot(supabase, reviewId, assetId);
  if (!item) notFound();
  const status = review.status === "open" ? await launchStatus(supabase, reviewId) : null;
  const changed = Boolean(status?.changed.includes(assetId));

  const titles = new Map(item.snapshot.documents.map((d) => [d.id, d.title]));
  const notes = itemNotes(item, titles);
  const group = review.groups.find((g) => g.key === item.group_key);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/dashboard/launch" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← Launch review
        </Link>
        <div className="mt-2">
          <PageHeader
            title={item.asset_name}
            description={
              <span className="flex flex-wrap items-center gap-2">
                <AssetCodeChip code={item.asset_code} />
                {group ? <span>{group.label}</span> : null}
                <span>
                  Version {review.version} <span className="font-mono text-xs">{review.label}</span>
                </span>
              </span>
            }
            actions={<Badge tone={reviewStatusTone(review.status)}>{reviewStatusLabel(review.status)}</Badge>}
          />
        </div>
      </div>

      {changed ? (
        <p role="status" className="rounded-md border border-amber-500/40 bg-amber-chip-bg px-3 py-2 text-sm text-amber-chip-text">
          This machine changed after the version was prepared. Mulemark will prepare a new version.
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <SnapshotPreview org={review.org_snapshot} snapshot={item.snapshot} />
        <SectionCard title="About this page">
          <p className="text-sm">{item.tag_kind === "new" ? "Gets a new tag when it goes live." : "No tag for now. One can be added later."}</p>
          {notes.length ? (
            <ul className="list-disc pl-5 text-sm text-muted-foreground">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing on this page needs a second look.</p>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
