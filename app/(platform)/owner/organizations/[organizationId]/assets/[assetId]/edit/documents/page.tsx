import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { loadOwnerMachine } from "@/lib/owner/machine";
import { ownerAddDocument, ownerPrepareDocumentUpload } from "@/lib/owner/page-edit-actions";
import { afterSaveNotice } from "@/lib/owner/page-edit";
import { DOCUMENT_TYPE_LABELS, type DocumentType } from "@/lib/documents/validate";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Badge } from "@/components/ui/badge";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { DocumentForm } from "@/components/document-form";
import { InstructionFields } from "@/components/launch/instruction-fields";

// Mulemark changes a machine's documents on the customer's instruction: the list (each one opens its own page to change
// or remove it) and the customer's add form with the instruction fields. lib/owner/page-edit-actions.ts saves.
export const dynamic = "force-dynamic";

type DocumentRow = {
  id: string;
  title: string;
  document_type: string;
  visibility: string;
  url: string | null;
  storage_path: string | null;
  content_revision_id: string | null;
};

const kindWord = (d: DocumentRow) => (d.content_revision_id ? "From the content library" : d.storage_path ? "A file" : "A link");

export default async function OwnerDocumentsPage({ params }: { params: Promise<{ organizationId: string; assetId: string }> }) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId, assetId } = await params;
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine || machine.showcase) notFound();
  const { org, asset } = machine;

  const { data } = await supabase
    .from("documents")
    .select("id, title, document_type, visibility, url, storage_path, content_revision_id")
    .eq("asset_id", assetId)
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  const documents = (data ?? []) as DocumentRow[];
  const back = `/owner/organizations/${organizationId}/assets/${assetId}/edit`;

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="machines" />
      <PageHeader
        title="Documents"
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

      <SectionCard title="On this machine" description="Public documents show on the renter's page; staff-only ones don't.">
        {documents.length ? (
          <ul className="flex flex-col divide-y text-sm">
            {documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <span className="flex flex-col">
                  <span className="font-medium">{d.title}</span>
                  <span className="text-muted-foreground">
                    {DOCUMENT_TYPE_LABELS[d.document_type as DocumentType] ?? d.document_type} · {kindWord(d)}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <Badge tone={d.visibility === "public" ? "success" : "neutral"}>
                    {d.visibility === "public" ? "Public" : "Staff only"}
                  </Badge>
                  <Link className="underline-offset-4 hover:underline" href={`${back}/documents/${d.id}`}>
                    Change or remove<span className="sr-only"> {d.title}</span>
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No documents yet.</p>
        )}
      </SectionCard>

      <SectionCard title="Add a document" description="A file (PDF, image or video, 50 MB at most) or a link, as the customer gave it.">
        <DocumentForm
          action={ownerAddDocument.bind(null, organizationId, assetId)}
          prepareUpload={ownerPrepareDocumentUpload.bind(null, organizationId, assetId)}
          submitLabel="Add document"
          showUrl
          showFile
          showLinkStatus={false}
          cancelHref={back}
        >
          <InstructionFields withPerson />
        </DocumentForm>
      </SectionCard>
    </div>
  );
}
