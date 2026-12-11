import "server-only";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { LazyClient } from "@/lib/assets/cover-core";
import { validateDocumentForm } from "@/lib/documents/validate";
import {
  DOCUMENTS_BUCKET,
  STORAGE_CLAIM_FIELD,
  documentObjectName,
  documentPathPrefix,
  parseDocumentClaim,
  validateDocumentFile,
} from "@/lib/documents/upload";
import { DOCUMENT_OBJECT_RULES, documentStorage } from "@/lib/documents/storage";
import { verifyClaimedObject } from "@/lib/storage/verify-object";
import { sniffDocumentType, sniffedTypeMatchesMime } from "@/lib/media/sniff";
import {
  FILE_CHECK_FAILED_MESSAGE,
  FILE_VERIFY_FAILED_MESSAGE,
  isUuid,
  readDeclaredUpload,
  type DeclaredUpload,
  type PreparedSingleUpload,
} from "@/lib/storage/direct-upload";

/**
 * A machine's documents for one organization: the shared core of the customer's document actions
 * (lib/documents/actions.ts, their own organization) and the platform owner's page editor
 * (lib/owner/page-edit-actions.ts, the organization in the URL). Every read and write is filtered by that
 * organization and runs on the caller's own client, so RLS (`documents_rw`) and the storage policies (0005) decide too.
 * Never a server action: the organization comes from the caller's door, never from a request.
 */

type UploadedFile = { type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> };

/** What a document says, as the forms edit it. */
export type DocumentFields = {
  title: string;
  document_type: string;
  visibility: string;
  url: string | null;
  link_status: string;
};

function readString(formData: FormData, key: string): string | null {
  const value = formData.get(key);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function readFile(formData: FormData): UploadedFile | null {
  const entry = formData.get("file");
  if (typeof entry === "string" || !entry || entry.size === 0) return null;
  return entry;
}

/** A machine of this organization, visible to the caller. */
async function machineOf(supabase: SupabaseClient, organizationId: string, assetId: string): Promise<boolean> {
  const { data } = await supabase
    .from("assets")
    .select("id")
    .eq("id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  return Boolean(data);
}

/**
 * Step 1 of a hosted-file upload (lib/storage/direct-upload.ts): validates the DECLARED file for a machine of this
 * organization and returns one signed upload URL for a server-built path, named after a new document.
 */
export async function signDocumentUpload(
  client: LazyClient,
  organizationId: string,
  assetId: string,
  declared: DeclaredUpload
): Promise<PreparedSingleUpload> {
  const file = readDeclaredUpload(declared);
  if (!file) return { ok: false, error: "Choose a file to upload." };
  const fileError = validateDocumentFile(file);
  if (fileError) return { ok: false, error: fileError };
  if (!isUuid(assetId)) return { ok: false, error: "Asset not found." };

  const supabase = await client();
  // Another organization's machine isn't returned → no URL for a path outside this one.
  if (!(await machineOf(supabase, organizationId, assetId))) return { ok: false, error: "Asset not found." };

  const documentId = randomUUID();
  const prefix = documentPathPrefix(organizationId, assetId, documentId);
  const path = `${prefix}/${documentObjectName(documentId, file.type)}`;
  const signedUrl = await documentStorage(supabase.storage.from(DOCUMENTS_BUCKET), prefix).signUpload(path);
  if (!signedUrl) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path, signedUrl };
}

/**
 * Add a document — an external link OR one hosted file — to a machine of this organization. `repeated`: the same
 * upload saved twice; the document already exists and references the file.
 */
export async function insertDocument(
  client: LazyClient,
  organizationId: string,
  assetId: string,
  formData: FormData
): Promise<{ error: string } | { added: DocumentFields & { kind: "file" | "link" }; repeated: boolean }> {
  const title = readString(formData, "title");
  const documentType = readString(formData, "document_type");
  const visibility = readString(formData, "visibility");
  const url = readString(formData, "url");

  const fieldError = validateDocumentForm({ title, document_type: documentType, visibility, url });
  if (fieldError) return { error: fieldError };

  // A hosted file arrives either as an already-uploaded object (JavaScript, `storage_claim`) or, without JavaScript,
  // inside this request (subject to the platform's request-body limit).
  const file = readFile(formData);
  const claim = readString(formData, STORAGE_CLAIM_FIELD);
  const hosted = Boolean(file || claim);
  if ((file && claim) || (url && hosted)) return { error: "Provide either a link or a file, not both." };
  if (!url && !hosted) return { error: "Provide a link or upload a file." };

  const supabase = await client();
  if (!(await machineOf(supabase, organizationId, assetId))) return { error: "Asset not found." };

  let documentId: string | null = null;
  let storagePath: string | null = null;
  if (claim) {
    // Verify the stored object — this organization, this machine, one object named after its document, PDF/image/video
    // by stored type, extension and leading bytes, ≤ 50 MB — before any row references it.
    const parsed = parseDocumentClaim(claim, organizationId, assetId);
    if (!parsed) return { error: FILE_VERIFY_FAILED_MESSAGE };
    const bucket = documentStorage(
      supabase.storage.from(DOCUMENTS_BUCKET),
      documentPathPrefix(organizationId, assetId, parsed.documentId)
    );
    const verified = await verifyClaimedObject(bucket, parsed.path, DOCUMENT_OBJECT_RULES);
    if (!verified.ok) {
      return { error: verified.reason === "storage" ? FILE_CHECK_FAILED_MESSAGE : FILE_VERIFY_FAILED_MESSAGE };
    }
    documentId = parsed.documentId;
    storagePath = parsed.path;
  } else if (file) {
    const fileError = validateDocumentFile({ type: file.type, size: file.size });
    if (fileError) return { error: fileError };

    const newId = randomUUID();
    storagePath = `${documentPathPrefix(organizationId, assetId, newId)}/${documentObjectName(newId, file.type)}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The file travels in this request: its bytes must be the declared type, as a direct upload's are.
    if (!sniffedTypeMatchesMime(sniffDocumentType(bytes), file.type)) {
      return { error: "The file's contents don't match its type. Choose the file again." };
    }
    const { error: uploadError } = await supabase.storage
      .from(DOCUMENTS_BUCKET)
      .upload(storagePath, bytes, { contentType: file.type, upsert: false });
    if (uploadError) return { error: "Could not upload the file. Please try again." };
  }

  const added = {
    title: title as string,
    document_type: documentType as string,
    visibility: visibility as string,
    url: storagePath ? null : url,
    link_status: "unknown",
    kind: storagePath ? ("file" as const) : ("link" as const),
  };
  const { error: insertError } = await supabase.from("documents").insert({
    // An uploaded object is named after its document, so the row takes that id.
    ...(documentId ? { id: documentId } : {}),
    organization_id: organizationId,
    asset_id: assetId,
    title: added.title,
    document_type: added.document_type,
    url: added.url,
    storage_path: storagePath,
    visibility: added.visibility,
    link_status: added.link_status,
  });

  if (insertError) {
    // A repeated save of the same upload: the document already exists and references this object — keep both.
    if (documentId && insertError.code === "23505") return { added, repeated: true };
    // Nothing references the stored object, so remove it rather than orphan it (best effort).
    if (storagePath) await supabase.storage.from(DOCUMENTS_BUCKET).remove([storagePath]);
    return { error: "Could not add the document. Please try again." };
  }
  return { added, repeated: false };
}

/**
 * Edit a document's title, type, visibility, link status and (for an external link only) URL, within this machine of
 * this organization. A hosted file or a library document keeps its file (E4A; the database enforces one target too).
 */
export async function updateDocumentRow(
  client: LazyClient,
  organizationId: string,
  assetId: string,
  documentId: string,
  formData: FormData,
  opts: { linkStatus: boolean }
): Promise<{ error: string } | { before: DocumentFields; after: DocumentFields }> {
  if (!isUuid(assetId) || !isUuid(documentId)) return { error: "Document not found." };

  const title = readString(formData, "title");
  const documentType = readString(formData, "document_type");
  const visibility = readString(formData, "visibility");
  const url = readString(formData, "url");
  const linkStatus = opts.linkStatus ? readString(formData, "link_status") : null;

  const fieldError = validateDocumentForm({
    title,
    document_type: documentType,
    visibility,
    url,
    ...(opts.linkStatus ? { link_status: linkStatus } : {}),
  });
  if (fieldError) return { error: fieldError };

  const supabase = await client();
  // Within this machine of this organization: what kind of document is it, and what does it say now?
  const { data: existing, error: loadError } = await supabase
    .from("documents")
    .select("id, title, document_type, visibility, link_status, url, storage_path, content_revision_id")
    .eq("id", documentId)
    .eq("asset_id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (loadError) return { error: "Could not save the document." };
  if (!existing) return { error: "Document not found." };
  const isExternalLink = Boolean(existing.url) && !existing.storage_path && !existing.content_revision_id;
  if (url && !isExternalLink) {
    return { error: "Only an external link has a URL. A hosted or library document keeps its file." };
  }

  const update: Record<string, unknown> = { title, document_type: documentType, visibility };
  if (opts.linkStatus) {
    update.link_status = linkStatus ?? "unknown";
    // Marking status counts as a manual check.
    update.last_checked_at = new Date().toISOString();
  }
  // Only touch the URL when one is provided, for an external link.
  if (url) update.url = url;

  const { data, error } = await supabase
    .from("documents")
    .update(update)
    .eq("id", documentId)
    .eq("asset_id", assetId)
    .eq("organization_id", organizationId)
    .select("asset_id")
    .maybeSingle();
  if (error) {
    // The library link guard (0042) refuses a public document whose revision's rights don't allow it.
    if (error.code === "23514" && existing.content_revision_id) {
      return { error: "This library document can't be public: its rights allow private use only." };
    }
    return { error: "Could not save the document." };
  }
  if (!data) return { error: "Document not found." };

  const before: DocumentFields = {
    title: existing.title as string,
    document_type: existing.document_type as string,
    visibility: existing.visibility as string,
    url: (existing.url as string | null) ?? null,
    link_status: existing.link_status as string,
  };
  return {
    before,
    after: {
      title: title as string,
      document_type: documentType as string,
      visibility: visibility as string,
      url: url ?? before.url,
      link_status: opts.linkStatus ? (linkStatus ?? "unknown") : before.link_status,
    },
  };
}

/** Delete a document of this machine of this organization, then its hosted file (best effort). */
export async function deleteDocumentRow(
  client: LazyClient,
  organizationId: string,
  assetId: string,
  documentId: string
): Promise<{ error: string } | { title: string; library: boolean }> {
  if (!isUuid(documentId)) return { error: "Document not found." };

  const supabase = await client();

  // Another organization's document reads as not found.
  const { data: doc, error: loadError } = await supabase
    .from("documents")
    .select("id, title, storage_path, content_revision_id")
    .eq("id", documentId)
    .eq("asset_id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (loadError) return { error: "Could not delete the document." };
  if (!doc) return { error: "Document not found." };

  // The row goes first and must actually go: RLS turns a refused delete into zero rows, not an error. If it fails the
  // stored file is left untouched, so the document still opens.
  const { data: deleted, error } = await supabase.from("documents").delete().eq("id", documentId).select("id");
  if (error || deleted?.length !== 1) return { error: "Could not delete the document." };

  if (doc.storage_path) {
    // Best-effort once nothing references the file. A leftover object is found by the abandoned-upload report
    // (docs/ORPHAN_MEDIA_CLEANUP.md); the log never carries the path.
    const { data: removed, error: removeError } = await supabase.storage.from(DOCUMENTS_BUCKET).remove([doc.storage_path]);
    if (removeError || !removed?.length) {
      console.warn("[storage]", JSON.stringify({ event: "document_object_orphaned", documentId }));
    }
  }
  return { title: (doc.title as string | undefined) ?? "", library: Boolean(doc.content_revision_id) };
}
