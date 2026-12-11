import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { loadOwnerMachine } from "@/lib/owner/machine";
import { ownerPrepareCoverUpload, ownerSavePhoto } from "@/lib/owner/page-edit-actions";
import { afterSaveNotice } from "@/lib/owner/page-edit";
import { getAssignableOrgTemplates } from "@/lib/inspections/org-templates-data";
import { getOrgCategoryDefaults } from "@/lib/inspections/category-defaults-data";
import { buildCategoryDefaultTargetLookup } from "@/lib/inspections/category-defaults";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { AssetForm } from "@/components/asset-form";
import { InstructionFields } from "@/components/launch/instruction-fields";

// Mulemark changes a machine's cover photo or return checklist on the customer's instruction: the customer's asset form
// in photo mode (nothing else on it), with the instruction fields. lib/owner/page-edit-actions.ts saves it.
export const dynamic = "force-dynamic";

export default async function OwnerPhotoPage({ params }: { params: Promise<{ organizationId: string; assetId: string }> }) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId, assetId } = await params;
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine || machine.showcase) notFound();
  const { org, asset } = machine;

  // This customer's checklists and category defaults only (the owner's own access reads every organization's).
  const [orgTemplates, categoryDefaults] = await Promise.all([
    getAssignableOrgTemplates(supabase, organizationId),
    getOrgCategoryDefaults(supabase, organizationId),
  ]);
  const back = `/owner/organizations/${organizationId}/assets/${assetId}/edit`;

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="machines" />
      <PageHeader
        title="Photo and return checklist"
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AssetCodeChip code={asset.asset_code} />
            <span>{asset.asset_name}</span>
            <Link className="underline-offset-4 hover:underline" href={back}>
              Back to this machine
            </Link>
          </span>
        }
      />
      <p className="max-w-prose text-sm text-muted-foreground">{afterSaveNotice(machine.state)}</p>
      <AssetForm
        mode="photo"
        action={ownerSavePhoto.bind(null, organizationId, assetId)}
        prepareCoverUpload={ownerPrepareCoverUpload.bind(null, organizationId, assetId)}
        assetId={assetId}
        asset={{
          category: asset.category,
          cover_image_url: asset.cover_image_url,
          return_inspection_template_key: asset.return_inspection_template_key,
          return_inspection_template_id: asset.return_inspection_template_id,
        }}
        orgTemplates={orgTemplates}
        orgCategoryTargets={buildCategoryDefaultTargetLookup(categoryDefaults)}
        submitLabel="Save photo and checklist"
        cancelHref={back}
      >
        <InstructionFields withPerson />
      </AssetForm>
    </div>
  );
}
