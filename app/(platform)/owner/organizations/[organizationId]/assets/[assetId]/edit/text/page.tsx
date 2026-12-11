import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { loadOwnerMachine } from "@/lib/owner/machine";
import { ownerSavePageText } from "@/lib/owner/page-edit-actions";
import { afterSaveNotice } from "@/lib/owner/page-edit";
import { toPreviewDocuments, type DocRow } from "@/lib/public/documents";
import { previewLibraryEntries, type OrgDocumentContentRow } from "@/lib/documents/library";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { EquipmentPageForm } from "@/components/equipment-page-form";
import { InstructionFields } from "@/components/launch/instruction-fields";

// Mulemark changes a machine's page text on the customer's instruction: the customer's own editor in owner mode (no
// publish switch, no link to the public page), with the instruction fields. lib/owner/page-edit-actions.ts saves it.
export const dynamic = "force-dynamic";

export default async function OwnerPageTextPage({ params }: { params: Promise<{ organizationId: string; assetId: string }> }) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId, assetId } = await params;
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine || machine.showcase) notFound();
  const { org, asset } = machine;

  const [{ data: page }, { data: docRows }, { data: libraryRows }, { data: qr }] = await Promise.all([
    supabase
      .from("equipment_pages")
      .select(
        "headline, quick_start_text, safety_notes, fuel_power_notes, return_notes, troubleshooting_notes, emergency_notes, is_published"
      )
      .eq("asset_id", assetId)
      .eq("organization_id", organizationId)
      .maybeSingle(),
    // Public documents only, as renters see them (staff-only documents never appear in the preview).
    supabase
      .from("documents")
      .select("id, title, document_type, url, storage_path, link_status, content_revision_id")
      .eq("asset_id", assetId)
      .eq("organization_id", organizationId)
      .eq("visibility", "public")
      .order("document_type", { ascending: true }),
    supabase.rpc("org_document_content", { p_asset_id: assetId }),
    supabase
      .from("qr_links")
      .select("short_code, status")
      .eq("asset_id", assetId)
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  const documents = toPreviewDocuments(
    (docRows ?? []) as DocRow[],
    previewLibraryEntries(((libraryRows ?? []) as OrgDocumentContentRow[]).filter((r) => r.review_status === "approved"))
  );
  const back = `/owner/organizations/${organizationId}/assets/${assetId}/edit`;

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="machines" />
      <PageHeader
        title="Page text"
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
      <EquipmentPageForm
        mode="owner"
        action={ownerSavePageText.bind(null, organizationId, assetId)}
        page={page ?? undefined}
        cancelHref={back}
        org={{
          name: org.name,
          logo_url: org.logo_url,
          primary_color: org.primary_color,
          support_phone: org.support_phone,
          support_email: org.support_email,
          powered_by_label: org.powered_by_label,
        }}
        asset={{
          asset_code: asset.asset_code,
          asset_name: asset.asset_name,
          category: asset.category,
          make: asset.make,
          model: asset.model,
          cover_image_url: asset.cover_image_url,
          public_status: asset.public_status,
          support_phone_override: asset.support_phone_override,
          support_email_override: asset.support_email_override,
        }}
        documents={documents}
        shortCode={qr?.short_code ?? null}
        hasActiveQr={qr?.status === "active"}
        held={machine.held}
      >
        <InstructionFields withPerson />
      </EquipmentPageForm>
    </div>
  );
}
