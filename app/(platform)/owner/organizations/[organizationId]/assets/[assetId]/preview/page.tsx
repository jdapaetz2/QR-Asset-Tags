import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { isUuid } from "@/lib/storage/direct-upload";
import { toPreviewDocuments, type DocRow } from "@/lib/public/documents";
import { previewLibraryEntries, type OrgDocumentContentRow } from "@/lib/documents/library";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { EquipmentPagePreview } from "@/components/public/equipment-page-preview";

// Owner-only review of a customer's DRAFT page (Engineering Phase E4B): the same scanner view as /t/, inert, before
// anything is published. Read through the owner's own row-level access, always filtered by the organization in the
// URL. Nothing here writes, logs a scan, or shows private documents or internal notes.
export const dynamic = "force-dynamic";

export default async function OwnerAssetPreviewPage({
  params,
}: {
  params: Promise<{ organizationId: string; assetId: string }>;
}) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId, assetId } = await params;
  if (!isUuid(organizationId) || !isUuid(assetId)) notFound();

  const supabase = await createClient();

  const { data: org } = await supabase
    .from("organizations")
    .select("name, plan_key, logo_url, primary_color, support_phone, support_email, powered_by_label")
    .eq("id", organizationId)
    .maybeSingle();
  if (!org) notFound();

  const { data: asset } = await supabase
    .from("assets")
    .select(
      "id, asset_code, asset_name, category, make, model, cover_image_url, public_status, support_phone_override, support_email_override"
    )
    .eq("id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!asset) notFound();

  const [{ data: page }, { data: docRows }, { data: libraryRows }, { data: qr }] = await Promise.all([
    supabase
      .from("equipment_pages")
      .select(
        "headline, quick_start_text, safety_notes, fuel_power_notes, return_notes, troubleshooting_notes, emergency_notes, is_published"
      )
      .eq("asset_id", assetId)
      .eq("organization_id", organizationId)
      .maybeSingle(),
    // Public documents only, as visitors would see them once released (staff-only documents never appear here).
    supabase
      .from("documents")
      .select("id, title, document_type, url, storage_path, link_status, content_revision_id")
      .eq("asset_id", assetId)
      .eq("organization_id", organizationId)
      .eq("visibility", "public")
      .order("document_type", { ascending: true }),
    // Library-linked documents: org_document_content() answers the platform owner since migration 0043.
    supabase.rpc("org_document_content", { p_asset_id: assetId }),
    supabase
      .from("qr_links")
      .select("short_code")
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
  const published = asset.public_status === "public" && page?.is_published === true;

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="machines" />
      <PageHeader
        title="Draft page preview"
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AssetCodeChip code={asset.asset_code} />
            <span>{asset.asset_name}</span>
            <span className="text-muted-foreground">
              {published ? "Published" : page ? "Draft: not visible to visitors" : "No page yet: not visible to visitors"}
            </span>
          </span>
        }
      />
      <p className="max-w-prose text-sm text-muted-foreground">
        What renters will see on a phone once this machine is released. Check the photo, the manual, the page text and
        the support contact against the review checklist in the batch report. Automation cannot certify operating or
        safety information.{" "}
        {org.plan_key === "demo" ? null : (
          <>
            <Link
              className="underline underline-offset-4"
              href={`/owner/organizations/${organizationId}/assets/${assetId}/edit`}
            >
              Change this page
            </Link>{" "}
            (on the customer&apos;s instruction).{" "}
          </>
        )}
        <Link className="underline underline-offset-4" href={`/owner/organizations/${organizationId}/machines`}>
          Back to the machines
        </Link>
      </p>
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
          asset_code: asset.asset_code,
          asset_name: asset.asset_name,
          category: asset.category,
          make: asset.make,
          model: asset.model,
          cover_image_url: asset.cover_image_url,
          support_phone_override: asset.support_phone_override,
          support_email_override: asset.support_email_override,
        }}
        fields={{
          headline: page?.headline ?? "",
          quick_start_text: page?.quick_start_text ?? "",
          safety_notes: page?.safety_notes ?? "",
          fuel_power_notes: page?.fuel_power_notes ?? "",
          return_notes: page?.return_notes ?? "",
          troubleshooting_notes: page?.troubleshooting_notes ?? "",
          emergency_notes: page?.emergency_notes ?? "",
        }}
        documents={documents}
        shortCode={qr?.short_code ?? null}
      />
    </div>
  );
}
