import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireOrgId } from "@/lib/auth/session";
import { createDocument, deleteDocument, prepareDocumentUpload } from "@/lib/documents/actions";
import { DOCUMENT_TYPE_LABELS, type DocumentType } from "@/lib/documents/validate";
import { DocumentForm } from "@/components/document-form";
import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { documentLinkTone } from "@/lib/ui/status";
import { sanitizeReturnTo, withReturnTo } from "@/lib/nav/return-to";
import { AssetSubnav } from "@/components/assets/asset-subnav";
import { signPaths } from "@/lib/storage/signed-urls";
import { documentFileFormat, documentOpensInBrowser, formatFileSize } from "@/lib/documents/upload";
import {
  LIBRARY_BUCKET,
  libraryMeta,
  libraryOriginLabel,
  servedObjectPath,
  type OrgDocumentContentRow,
} from "@/lib/documents/library";
import type { SupabaseClient } from "@supabase/supabase-js";

const DOCUMENTS_BUCKET = "documents";

/**
 * Stored sizes of hosted files, for the "HEIC image · 3.2 MB" label. One small listing per file with the caller's RLS
 * client (a handful per asset); a file whose size cannot be read simply shows its format alone.
 */
async function hostedFileSizes(supabase: SupabaseClient, paths: string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  await Promise.all(
    paths.map(async (path) => {
      const slash = path.lastIndexOf("/");
      const name = path.slice(slash + 1);
      try {
        const { data } = await supabase.storage
          .from(DOCUMENTS_BUCKET)
          .list(path.slice(0, slash), { search: name, limit: 10 });
        const entry = data?.find((item) => item.name === name);
        const size = (entry?.metadata as { size?: unknown } | null | undefined)?.size;
        if (typeof size === "number") sizes.set(path, size);
      } catch {
        // Label without a size.
      }
    })
  );
  return sizes;
}

type DocumentRow = {
  id: string;
  title: string;
  document_type: string;
  visibility: string;
  link_status: string;
  url: string | null;
  storage_path: string | null;
  content_revision_id: string | null;
  created_at: string;
  last_checked_at: string | null;
};

type DocumentLink = { id: string; href: string | null; label: string; notes: string[]; linked: boolean };

function formatDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toISOString().slice(0, 10);
}

function typeLabel(type: string): string {
  return DOCUMENT_TYPE_LABELS[type as DocumentType] ?? type;
}

export default async function DocumentsPage({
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

  // RLS-scoped: another org's asset isn't returned → 404.
  const { data: asset } = await supabase
    .from("assets")
    .select("asset_code, asset_name")
    .eq("id", assetId)
    .maybeSingle();
  if (!asset) notFound();

  const [{ data }, { data: libraryData }] = await Promise.all([
    supabase
      .from("documents")
      .select(
        "id, title, document_type, visibility, link_status, url, storage_path, content_revision_id, created_at, last_checked_at"
      )
      .eq("asset_id", assetId)
      .order("created_at", { ascending: false }),
    // E4A: library-linked documents of this asset (own organization only; migration 0042).
    supabase.rpc("org_document_content", { p_asset_id: assetId }),
  ]);
  const documents = (data ?? []) as DocumentRow[];
  const libraryById = new Map(
    ((libraryData ?? []) as OrgDocumentContentRow[]).map((row) => [row.document_id, row])
  );

  // Short-lived signed URLs for hosted files (private buckets). External docs use url.
  // C4: one batch request per bucket instead of one per document.
  const hostedPaths = documents.filter((d) => d.storage_path).map((d) => d.storage_path as string);
  const libraryPaths = Array.from(libraryById.values())
    .filter((row) => row.review_status === "approved")
    .map(servedObjectPath)
    .filter((path): path is string => Boolean(path));
  const [signedByPath, sizeByPath, signedLibrary] = await Promise.all([
    signPaths(supabase, DOCUMENTS_BUCKET, hostedPaths, 3600, "asset-documents"),
    hostedFileSizes(supabase, hostedPaths),
    signPaths(supabase, LIBRARY_BUCKET, libraryPaths, 3600, "asset-library-documents"),
  ]);
  const links: DocumentLink[] = documents.map((doc) => {
    if (doc.content_revision_id) {
      // A library document: the operator chose the revision; members can retitle, hide or remove it here.
      const row = libraryById.get(doc.id);
      if (!row) return { id: doc.id, href: null, label: "Open", notes: ["From the library"], linked: true };
      const path = servedObjectPath(row);
      const href =
        row.review_status !== "approved" ? null : row.delivery === "link" ? row.url : path ? signedLibrary.get(path) ?? null : null;
      return {
        id: doc.id,
        href,
        label: "Open",
        notes: [libraryOriginLabel(row), ...(libraryMeta(row)?.lines ?? [])],
        linked: true,
      };
    }
    if (!doc.storage_path) return { id: doc.id, href: doc.url, label: "Open", notes: [], linked: false };
    const size = sizeByPath.get(doc.storage_path);
    const fileLabel = [documentFileFormat(doc.storage_path), size === undefined ? null : formatFileSize(size)]
      .filter(Boolean)
      .join(" · ");
    return {
      id: doc.id,
      // `?? null` keeps the previous contract: a hosted doc that could not be signed has no href, and
      // never falls back to the raw storage path.
      href: signedByPath.get(doc.storage_path) ?? null,
      // HEIC/HEIF originals display only in Safari: say plainly that the link downloads the original.
      label: documentOpensInBrowser(doc.storage_path) ? "Download" : "Download original",
      notes: fileLabel ? [fileLabel] : [],
      linked: false,
    };
  });
  const linkById = new Map(links.map((l) => [l.id, l]));

  return (
    <div className="flex flex-col gap-6">
      <section>
        <Link
          href={withReturnTo(`/dashboard/assets/${assetId}`, returnTo)}
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          ← {asset.asset_name}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Documents</h1>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <AssetCodeChip code={asset.asset_code} />
          <span>
            {documents.length} document{documents.length === 1 ? "" : "s"}
          </span>
        </div>
      </section>

      <AssetSubnav assetId={assetId} current="documents" returnTo={returnTo} />

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/50 text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Title</th>
              <th className="px-4 py-2 font-medium">Type</th>
              <th className="px-4 py-2 font-medium">Visibility</th>
              <th className="px-4 py-2 font-medium">Link status</th>
              <th className="px-4 py-2 font-medium">Source</th>
              <th className="px-4 py-2 font-medium">Created</th>
              <th className="px-4 py-2 font-medium">Checked</th>
              <th className="px-4 py-2 font-medium sr-only">Actions</th>
            </tr>
          </thead>
          <tbody>
            {documents.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-6">
                  <EmptyState
                    title="No documents yet"
                    description="Add manuals, start-up guides, and safety sheets as hosted files or links. Public documents appear on this asset's scan page for renters."
                  />
                </td>
              </tr>
            ) : (
              documents.map((doc) => {
                const link = linkById.get(doc.id);
                return (
                  <tr key={doc.id} className="border-b last:border-0">
                    <td className="px-4 py-2 font-medium">{doc.title}</td>
                    <td className="px-4 py-2">{typeLabel(doc.document_type)}</td>
                    <td className="px-4 py-2">
                      <Badge tone={doc.visibility === "public" ? "success" : "neutral"}>
                        {doc.visibility === "public" ? "Public" : "Private"}
                      </Badge>
                    </td>
                    <td className="px-4 py-2">
                      <Badge tone={documentLinkTone(doc.link_status)}>
                        {doc.link_status.replace(/_/g, " ")}
                      </Badge>
                    </td>
                    <td className="px-4 py-2">
                      {link?.href ? (
                        <a
                          href={link.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline-offset-4 hover:underline"
                        >
                          {link.label}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                      {link?.notes.map((note) => (
                        <span key={note} className="block text-xs text-muted-foreground">
                          {note}
                        </span>
                      ))}
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {formatDate(doc.created_at)}
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {formatDate(doc.last_checked_at)}
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex items-center justify-end gap-3">
                        <Link
                          href={`/dashboard/assets/${assetId}/documents/${doc.id}`}
                          className="text-sm underline-offset-4 hover:underline"
                        >
                          Edit
                        </Link>
                        <ActionButton
                          action={deleteDocument.bind(null, assetId, doc.id)}
                          variant="outline"
                        >
                          {/* Removing a library document deletes only this asset's link; the shared file stays. */}
                          {link?.linked ? "Remove from this asset" : "Delete"}
                        </ActionButton>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <section className="rounded-lg border bg-card p-4">
        <h2 className="mb-3 font-medium">Add a document</h2>
        <DocumentForm
          action={createDocument.bind(null, assetId)}
          prepareUpload={prepareDocumentUpload.bind(null, assetId)}
          submitLabel="Add document"
          showUrl
          showFile
          showLinkStatus={false}
          cancelHref={withReturnTo(`/dashboard/assets/${assetId}`, returnTo)}
        />
      </section>
    </div>
  );
}
