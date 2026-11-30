import { isHttpUrl, type LinkStatus } from "@/lib/documents/validate";

/**
 * Shapes and pure helpers for public documents on the /t/[shortCode] page.
 *
 * CLIENT-SAFE ON PURPOSE. `public-scanner-view.tsx` imports `findDocumentHref` and
 * `isDocumentOpenable` as runtime values, so this module is part of the scan page's client bundle
 * and must not reach any server-only code. The Supabase read and the Storage signing live in
 * `./documents-server`.
 */

export type PublicDocument = {
  id: string;
  title: string;
  document_type: string;
  /** A ready-to-open URL (external link or a short-lived signed URL). */
  href: string;
  external: boolean;
  link_status: LinkStatus;
  /** A hosted HEIC/HEIF original, which most browsers cannot show: offered as a download, never as "Open". */
  downloadOnly?: true;
  /**
   * E4A: a hosted content-library document's detail lines (format, size, edition; credit) and its licence link, built
   * on the server (lib/public/library-meta.ts). Absent for everything else.
   */
  meta?: { lines: string[]; licence?: { label: string; href: string } };
};

/** Hosted HEIC/HEIF originals display only in Safari (D4.1). Kept inline so the scan page's client bundle stays small. */
export function isDownloadOnlyPath(storagePath: string): boolean {
  return /\.(heic|heif)$/i.test(storagePath);
}

export type DocRow = {
  id: string;
  title: string;
  document_type: string;
  url: string | null;
  storage_path: string | null;
  link_status: string | null;
  /** E4A: set when the document is pinned to a content-library revision (then `url` and `storage_path` are null). */
  content_revision_id?: string | null;
};

/**
 * E4A: what the editor preview knows about a library-linked document, from `org_document_content`. `meta` is the
 * same server-built detail a visitor sees; `servable` is false for a withdrawn revision, which the public page leaves
 * out. Only public documents are passed to the preview.
 */
export type PreviewLibraryEntry = {
  external: boolean;
  servable: boolean;
  meta?: PublicDocument["meta"];
};

export function normalizeLinkStatus(value: string | null): LinkStatus {
  return value === "ok" || value === "broken" || value === "needs_review"
    ? value
    : "unknown";
}

/** A document is openable unless it has been flagged broken. */
export function isDocumentOpenable(doc: PublicDocument): boolean {
  return doc.link_status !== "broken";
}

/**
 * Map document rows to PublicDocument[] for the editor's INERT preview: same
 * "qualifies" rule as getPublicDocuments (external http(s) link, or a hosted object),
 * but with no signing — `href` is a placeholder "#" because preview actions never
 * navigate. The caller must pass only `visibility='public'` rows; storage paths are
 * never carried into the returned shape. Pure (no I/O), so it's unit-tested.
 */
export function toPreviewDocuments(
  rows: DocRow[],
  library: ReadonlyMap<string, PreviewLibraryEntry> = new Map()
): PublicDocument[] {
  const docs: PublicDocument[] = [];
  for (const row of rows) {
    const link_status = normalizeLinkStatus(row.link_status);
    if (row.content_revision_id) {
      // A library document appears exactly when the public page would show it (an approved revision).
      const entry = library.get(row.id);
      if (entry?.servable) {
        docs.push({
          id: row.id,
          title: row.title,
          document_type: row.document_type,
          href: "#",
          external: entry.external,
          link_status,
          ...(entry.meta ? { meta: entry.meta } : {}),
        });
      }
      continue;
    }
    if (row.url) {
      if (isHttpUrl(row.url)) {
        docs.push({
          id: row.id,
          title: row.title,
          document_type: row.document_type,
          href: "#",
          external: true,
          link_status,
        });
      }
      continue;
    }
    if (row.storage_path) {
      docs.push({
        id: row.id,
        title: row.title,
        document_type: row.document_type,
        href: "#",
        external: false,
        link_status,
        ...(isDownloadOnlyPath(row.storage_path) ? { downloadOnly: true as const } : {}),
      });
    }
  }
  return docs;
}

/**
 * First openable public document href of a given type, or null. Known-broken
 * documents are skipped so primary action buttons never point at a dead link.
 */
export function findDocumentHref(
  docs: PublicDocument[],
  documentType: string
): string | null {
  return (
    docs.find((d) => d.document_type === documentType && isDocumentOpenable(d))
      ?.href ?? null
  );
}
