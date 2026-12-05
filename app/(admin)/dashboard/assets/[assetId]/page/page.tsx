import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireOrgId } from "@/lib/auth/session";
import { saveEquipmentPage } from "@/lib/assets/equipment-actions";
import { launchHeld } from "@/lib/launch/queries";
import { toPreviewDocuments, type DocRow } from "@/lib/public/documents";
import { previewLibraryEntries, type OrgDocumentContentRow } from "@/lib/documents/library";
import {
  resolveReturnTemplateKey,
  returnTemplateName,
} from "@/lib/inspections/resolve";
import { sanitizeReturnTo, withReturnTo } from "@/lib/nav/return-to";
import { AssetSubnav } from "@/components/assets/asset-subnav";
import { EquipmentPageForm } from "@/components/equipment-page-form";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";

export default async function EquipmentPageEditor({
  params,
  searchParams,
}: {
  params: Promise<{ assetId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireOrgId();
  const { assetId } = await params;
  const sp = await searchParams;
  const returnToRaw = Array.isArray(sp.returnTo) ? sp.returnTo[0] : sp.returnTo;
  const returnTo = sanitizeReturnTo(returnToRaw) ?? undefined;

  const supabase = await createClient();

  // RLS-scoped: another org's asset isn't returned → 404. Public-safe columns only
  // (the preview never shows internal_notes).
  const { data: asset } = await supabase
    .from("assets")
    .select(
      "id, asset_code, asset_name, category, cover_image_url, public_status, support_phone_override, support_email_override, return_inspection_template_key"
    )
    .eq("id", assetId)
    .maybeSingle();
  if (!asset) notFound();

  // Read-only display of the resolved return-inspection template (managed on asset details).
  const returnTemplateLabel = returnTemplateName(
    resolveReturnTemplateKey({
      assignmentKey: asset.return_inspection_template_key as string | null,
      category: asset.category as string | null,
    }).key
  );

  // Org branding/support for the preview (own org via RLS).
  const { data: org } = await supabase
    .from("organizations")
    .select(
      "name, logo_url, primary_color, support_phone, support_email, powered_by_label"
    )
    .maybeSingle();

  // Public documents only (visibility='public') → inert preview docs. Private docs and
  // storage paths never reach the client; preview links don't navigate.
  const [{ data: docRows }, { data: libraryRows }] = await Promise.all([
    supabase
      .from("documents")
      .select("id, title, document_type, url, storage_path, link_status, content_revision_id")
      .eq("asset_id", assetId)
      .eq("visibility", "public")
      .order("document_type", { ascending: true }),
    // E4A: library-linked documents of this asset (own organization only), for the same detail the public page shows.
    supabase.rpc("org_document_content", { p_asset_id: assetId }),
  ]);
  const previewDocuments = toPreviewDocuments(
    (docRows ?? []) as DocRow[],
    previewLibraryEntries((libraryRows ?? []) as OrgDocumentContentRow[])
  );

  // First QR link for this asset → drives the "Open public page" link + readiness.
  const { data: qr } = await supabase
    .from("qr_links")
    .select("short_code, status")
    .eq("asset_id", assetId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  // E5A: a machine waiting for its launch approval can't be published from here.
  const held = await launchHeld(supabase, assetId);

  const { data: page } = await supabase
    .from("equipment_pages")
    .select(
      "headline, quick_start_text, safety_notes, fuel_power_notes, return_notes, troubleshooting_notes, emergency_notes, is_published"
    )
    .eq("asset_id", assetId)
    .maybeSingle();

  return (
    <div className="flex flex-col gap-6">
      <section>
        <Link
          href={withReturnTo(`/dashboard/assets/${assetId}`, returnTo)}
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          ← {asset.asset_name}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">
          Equipment page
        </h1>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <AssetCodeChip code={asset.asset_code} />
          <span>{page ? (page.is_published ? "Published" : "Draft") : "Not created yet"}</span>
        </div>
      </section>

      <AssetSubnav assetId={assetId} current="page" returnTo={returnTo} />

      <EquipmentPageForm
        action={saveEquipmentPage.bind(null, assetId)}
        page={page ?? undefined}
        cancelHref={withReturnTo(`/dashboard/assets/${assetId}`, returnTo)}
        assetId={assetId}
        returnTemplateName={returnTemplateLabel}
        org={{
          name: org?.name ?? null,
          logo_url: org?.logo_url ?? null,
          primary_color: org?.primary_color ?? null,
          support_phone: org?.support_phone ?? null,
          support_email: org?.support_email ?? null,
          powered_by_label: org?.powered_by_label ?? null,
        }}
        asset={{
          asset_code: asset.asset_code,
          asset_name: asset.asset_name,
          category: asset.category,
          make: null,
          model: null,
          cover_image_url: asset.cover_image_url,
          public_status: asset.public_status,
          support_phone_override: asset.support_phone_override,
          support_email_override: asset.support_email_override,
        }}
        documents={previewDocuments}
        shortCode={qr?.short_code ?? null}
        held={held}
        hasActiveQr={qr?.status === "active"}
      />
    </div>
  );
}
