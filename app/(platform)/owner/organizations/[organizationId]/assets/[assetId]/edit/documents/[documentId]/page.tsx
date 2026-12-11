import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { isUuid } from "@/lib/storage/direct-upload";
import { loadOwnerMachine } from "@/lib/owner/machine";
import { ownerRemoveDocument, ownerSaveDocument } from "@/lib/owner/page-edit-actions";
import { afterSaveNotice } from "@/lib/owner/page-edit";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { DocumentForm } from "@/components/document-form";
import { InstructionFields } from "@/components/launch/instruction-fields";
import { InstructedActionForm } from "@/components/owner/instructed-action-form";

// Mulemark changes or removes one document of a machine on the customer's instruction. A file or a library document
// keeps its file: only an external link has an address to change. lib/owner/page-edit-actions.ts saves.
export const dynamic = "force-dynamic";

type DocumentDetail = {
  title: string;
  document_type: string;
  visibility: string;
  url: string | null;
  storage_path: string | null;
  content_revision_id: string | null;
  link_status: string;
};

export default async function OwnerDocumentPage({
  params,
}: {
  params: Promise<{ organizationId: string; assetId: string; documentId: string }>;
}) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId, assetId, documentId } = await params;
  if (!isUuid(documentId)) notFound();
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine || machine.showcase) notFound();
  const { data } = await supabase
    .from("documents")
    .select("title, document_type, visibility, url, storage_path, content_revision_id, link_status")
    .eq("id", documentId)
    .eq("asset_id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!data) notFound();
  const doc = data as DocumentDetail;
  const library = Boolean(doc.content_revision_id);
  const link = !library && !doc.storage_path;
  const back = `/owner/organizations/${organizationId}/assets/${assetId}/edit`;
  const { org, asset } = machine;

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="machines" />
      <PageHeader
        title={doc.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AssetCodeChip code={asset.asset_code} />
            <span>{asset.asset_name}</span>
            <span className="text-muted-foreground">{library ? "From the content library" : doc.storage_path ? "A file" : "A link"}</span>
            <Link className="underline-offset-4 hover:underline" href={`${back}/documents`}>
              Back to the documents
            </Link>
          </span>
        }
      />
      <p className="max-w-prose text-sm text-muted-foreground">{afterSaveNotice(machine.state)}</p>

      <SectionCard title="Change it">
        <DocumentForm
          action={ownerSaveDocument.bind(null, organizationId, assetId, documentId)}
          submitLabel="Save document"
          defaults={doc}
          showUrl={link}
          showFile={false}
          showLinkStatus={false}
          cancelHref={`${back}/documents`}
        >
          <InstructionFields withPerson />
        </DocumentForm>
      </SectionCard>

      <SectionCard title="Remove it">
        <InstructedActionForm
          action={ownerRemoveDocument.bind(null, organizationId, assetId, documentId)}
          submitLabel="Remove document"
          pendingLabel="Removing…"
          intro={
            library
              ? "Removes it from this machine only: the library file stays."
              : doc.storage_path
                ? "Removes it from this machine and deletes the stored file."
                : "Removes the link from this machine."
          }
        />
      </SectionCard>
    </div>
  );
}
