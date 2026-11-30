import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { isHttpUrl } from "@/lib/documents/validate";
import { signPaths } from "@/lib/storage/signed-urls";
import { isDownloadOnlyPath, normalizeLinkStatus, type DocRow, type PublicDocument } from "./documents";
import { libraryDisplay } from "./library-meta";

/**
 * The server half of public-document loading, split out in Phase C4.
 *
 * WHY IT IS A SEPARATE MODULE. `lib/public/documents.ts` is imported by client components
 * (`public-scanner-view.tsx` pulls in `findDocumentHref` and `isDocumentOpenable` as real runtime
 * values, not just types), so that module is part of the scan page's CLIENT bundle. The signing
 * helper is `server-only`, and importing it there would drag a server-only module into a Client
 * Component graph — Turbopack fails the build for exactly that reason, correctly.
 *
 * Keeping the query here means the client-safe module stays client-safe, and the scan route no
 * longer ships this function's code to the browser at all — which matters on `/t/`, where the
 * standing rule is no new client JS.
 */

const DOCUMENTS_BUCKET = "documents";
/** E4A: the private bucket of the content library (migration 0042). */
const LIBRARY_BUCKET = "content-library";
/** Unchanged from the per-path signing this replaced. */
const SIGNED_URL_TTL_SECONDS = 3600;

/** One row of `public_asset_content(asset)` (migration 0042): an eligible public library document of the asset. */
type LibraryContentRow = {
  document_id: string;
  title: string;
  document_type: string;
  delivery: "hosted" | "link";
  url: string | null;
  object_path: string | null;
  byte_size: number | null;
  content_type: string | null;
  edition: string | null;
  language: string | null;
  version_label: string | null;
  attribution: string | null;
  rights_status: string | null;
  license_url: string | null;
  derived: boolean | null;
  link_status: string | null;
  created_at: string;
};

type Entry = { doc: PublicDocument; createdAt: string };

/** Type first (the order the page always used), then oldest first, then id: the Manual button never flips. */
function compareEntries(a: Entry, b: Entry): number {
  if (a.doc.document_type !== b.doc.document_type) return a.doc.document_type < b.doc.document_type ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0;
}

/**
 * Public documents for the /t/[shortCode] page. Visibility is enforced in the database:
 * - the anon `documents_public_select` policy returns only public documents of an eligible asset (public, not
 *   archived, page published, organization active, an active tag; migration 0042), never library-linked rows;
 * - `public_asset_content(asset)` returns the eligible public library documents (approved revisions whose rights
 *   allow it), with the one object to sign;
 * - the anon storage policies permit signing only those objects. Private documents are never read or signed.
 *
 * Signed URLs are made per render (1 hour) and never stored. Nothing loads a file until a visitor taps it.
 * `link_status` is carried through so the page can suppress known-broken links and soften ones flagged for review.
 */
export async function getPublicDocuments(
  supabase: SupabaseClient,
  assetId: string
): Promise<PublicDocument[]> {
  const [documentsResult, libraryResult] = await Promise.all([
    supabase
      .from("documents")
      .select("id, title, document_type, url, storage_path, link_status, created_at")
      .eq("asset_id", assetId),
    supabase.rpc("public_asset_content", { p_asset_id: assetId }),
  ]);
  if (libraryResult.error) {
    // The page still shows the asset's own documents; the log never carries ids or paths.
    console.warn("[public-documents]", JSON.stringify({ event: "library_lookup_failed", code: libraryResult.error.code }));
  }

  const rows = (documentsResult.data ?? []) as (DocRow & { created_at: string })[];
  const libraryRows = (libraryResult.data ?? []) as LibraryContentRow[];
  const entries: Entry[] = [];

  /**
   * Phase C4. This loop used to `await createSignedUrl` once per hosted document, SEQUENTIALLY — the
   * only serial N+1 in the signing inventory, and it sat on the public scan page, the route a renter
   * reaches from a physical tag and the most latency-sensitive surface in the product. Signing now
   * happens once for all hosted paths before the loop; the loop keeps its external-vs-hosted
   * branching and its ordering exactly as they were.
   */
  const hostedPaths = rows
    .filter((r) => !r.url && r.storage_path)
    .map((r) => r.storage_path as string);
  const libraryPaths = libraryRows
    .filter((r) => r.delivery === "hosted" && r.object_path)
    .map((r) => r.object_path as string);
  const [signedByPath, signedLibrary] = await Promise.all([
    signPaths(supabase, DOCUMENTS_BUCKET, hostedPaths, SIGNED_URL_TTL_SECONDS, "public-documents"),
    signPaths(supabase, LIBRARY_BUCKET, libraryPaths, SIGNED_URL_TTL_SECONDS, "public-library"),
  ]);

  for (const row of rows) {
    const link_status = normalizeLinkStatus(row.link_status);
    if (row.url) {
      // Only render valid http(s) links.
      if (isHttpUrl(row.url)) {
        entries.push({
          doc: {
            id: row.id,
            title: row.title,
            document_type: row.document_type,
            href: row.url,
            external: true,
            link_status,
          },
          createdAt: row.created_at,
        });
      }
      continue;
    }
    if (row.storage_path) {
      const signedUrl = signedByPath.get(row.storage_path);
      // Unchanged behaviour: a document that could not be signed is omitted rather than rendered
      // with a raw storage path.
      if (signedUrl) {
        entries.push({
          doc: {
            id: row.id,
            title: row.title,
            document_type: row.document_type,
            href: signedUrl,
            external: false,
            link_status,
            ...(isDownloadOnlyPath(row.storage_path) ? { downloadOnly: true as const } : {}),
          },
          createdAt: row.created_at,
        });
      }
      // If signing fails (e.g. policy not yet applied), skip silently.
    }
  }

  for (const row of libraryRows) {
    const link_status = normalizeLinkStatus(row.link_status);
    if (row.delivery === "link") {
      // A link-only library document looks exactly like any other external link.
      if (row.url && isHttpUrl(row.url)) {
        entries.push({
          doc: {
            id: row.document_id,
            title: row.title,
            document_type: row.document_type,
            href: row.url,
            external: true,
            link_status,
          },
          createdAt: row.created_at,
        });
      }
      continue;
    }
    const signedUrl = row.object_path ? signedLibrary.get(row.object_path) : null;
    // As for the asset's own files: a library document that could not be signed is left out.
    if (signedUrl) {
      entries.push({
        doc: {
          id: row.document_id,
          title: row.title,
          document_type: row.document_type,
          href: signedUrl,
          external: false,
          link_status,
          meta: libraryDisplay(row),
        },
        createdAt: row.created_at,
      });
    }
  }

  return entries.sort(compareEntries).map((entry) => entry.doc);
}
