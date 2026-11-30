import { libraryDisplay } from "@/lib/public/library-meta";
import type { PreviewLibraryEntry, PublicDocument } from "@/lib/public/documents";

/**
 * Engineering Phase E4A: the dashboard's view of documents pinned to a content-library revision. The rows come from
 * `org_document_content(asset)` (migration 0042), which returns only the caller's own organization's documents.
 * Members never read the library tables themselves, and never change which revision a document uses: that is done
 * by the operator tools (docs/phase-e/CONTENT_LIBRARY.md).
 */

/** The private bucket of the content library. */
export const LIBRARY_BUCKET = "content-library";

export type OrgDocumentContentRow = {
  document_id: string;
  revision_id: string;
  scope: "library" | "tenant";
  review_status: "draft" | "review_required" | "approved" | "withdrawn";
  delivery: "hosted" | "link";
  url: string | null;
  source_object_path: string | null;
  presentation_object_path: string | null;
  byte_size: number | null;
  content_type: string | null;
  manufacturer: string;
  model: string | null;
  edition: string | null;
  language: string;
  version_label: string | null;
  attribution: string | null;
  rights_status: string;
  redistribution: string;
  license_url: string | null;
};

/** The one stored object a hosted library document serves: its presentation copy if it has one, else its source. */
export function servedObjectPath(row: OrgDocumentContentRow): string | null {
  if (row.delivery !== "hosted") return null;
  return row.presentation_object_path ?? row.source_object_path;
}

/** Would the public page show this document if it is public? The same test as `public_asset_content`. */
export function isPubliclyServable(row: OrgDocumentContentRow): boolean {
  if (row.review_status !== "approved") return false;
  if (row.delivery === "hosted") return row.redistribution === "public-host";
  return row.redistribution === "link-only" || row.redistribution === "public-host";
}

/** The detail lines a hosted library document shows (format, size, edition; credit), or none for a link. */
export function libraryMeta(row: OrgDocumentContentRow): PublicDocument["meta"] {
  if (row.delivery !== "hosted") return undefined;
  return libraryDisplay({
    byte_size: row.byte_size,
    content_type: row.content_type,
    edition: row.edition,
    attribution: row.attribution,
    rights_status: row.rights_status,
    license_url: row.license_url,
    derived: row.presentation_object_path !== null,
  });
}

/** For the equipment-page editor's inert preview (lib/public/documents.ts `toPreviewDocuments`). */
export function previewLibraryEntries(rows: OrgDocumentContentRow[]): Map<string, PreviewLibraryEntry> {
  return new Map(
    rows.map((row) => [
      row.document_id,
      { external: row.delivery === "link", servable: isPubliclyServable(row), meta: libraryMeta(row) },
    ])
  );
}

/** The dashboard's one-line origin label for a library-linked document. */
export function libraryOriginLabel(row: OrgDocumentContentRow): string {
  if (row.review_status === "withdrawn") return "Withdrawn from the library";
  if (row.review_status !== "approved") return "Waiting for library review";
  return row.scope === "tenant" ? "From your company's files" : "From the library";
}
