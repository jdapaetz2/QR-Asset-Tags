"use server";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth/session";
import { deleteDocumentRow, insertDocument, signDocumentUpload, updateDocumentRow } from "@/lib/documents/core";
import type { DeclaredUpload, PreparedSingleUpload } from "@/lib/storage/direct-upload";

export type DocumentFormState = { error?: string };

const NO_ORG = "Your account is not attached to an organization.";

/**
 * Step 1 of a hosted-file upload (lib/storage/direct-upload.ts). Vercel refuses request bodies over 4.5 MB and hosted
 * files may be 50 MB, so the file never passes through here: this validates the DECLARED file for an asset the caller
 * can see and returns one signed upload URL for a server-built path. It is signed with the caller's own RLS client,
 * so the `documents org write` storage policy (0005) must also allow the path. `createDocument` verifies the stored
 * object before any row references it. The shared core is lib/documents/core.ts, for the caller's own organization.
 */
export async function prepareDocumentUpload(
  assetId: string,
  declared: DeclaredUpload
): Promise<PreparedSingleUpload> {
  const profile = await requireProfile();
  if (!profile.organization_id) return { ok: false, error: NO_ORG };
  return signDocumentUpload(createClient, profile.organization_id, assetId, declared);
}

/** Add a document (external link OR one hosted file) to an asset the caller owns. */
export async function createDocument(
  assetId: string,
  _prev: DocumentFormState,
  formData: FormData
): Promise<DocumentFormState> {
  const profile = await requireProfile();
  if (!profile.organization_id) return { error: NO_ORG };
  const result = await insertDocument(createClient, profile.organization_id, assetId, formData);
  if ("error" in result) return { error: result.error };
  redirect(`/dashboard/assets/${assetId}/documents`);
}

/**
 * Edit a document's metadata, link status, and (for external docs only) URL. Scoped to the asset in the route. A hosted
 * file or a library document keeps its file: a URL is refused for them (E4A; the database enforces one target too).
 */
export async function updateDocument(
  assetId: string,
  documentId: string,
  _prev: DocumentFormState,
  formData: FormData
): Promise<DocumentFormState> {
  const profile = await requireProfile();
  if (!profile.organization_id) return { error: "Document not found." };
  const result = await updateDocumentRow(createClient, profile.organization_id, assetId, documentId, formData, {
    linkStatus: true,
  });
  if ("error" in result) return { error: result.error };
  redirect(`/dashboard/assets/${assetId}/documents`);
}

/** Delete a document (and its hosted file, best-effort). RLS-scoped to own org. */
export async function deleteDocument(
  assetId: string,
  documentId: string,
  _prev: DocumentFormState,
  _formData: FormData
): Promise<DocumentFormState> {
  const profile = await requireProfile();
  if (!profile.organization_id) return { error: "Document not found." };
  const result = await deleteDocumentRow(createClient, profile.organization_id, assetId, documentId);
  if ("error" in result) return { error: result.error };
  redirect(`/dashboard/assets/${assetId}/documents`);
}
