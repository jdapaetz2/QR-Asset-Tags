import "server-only";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  COVER_BUCKET,
  coverObjectName,
  coverPathPrefix,
  isCoverClaim,
  managedCoverObjectPath,
  validateCoverFile,
} from "@/lib/assets/cover";
import { COVER_OBJECT_RULES, coverStorage } from "@/lib/assets/cover-storage";
import { verifyClaimedObject } from "@/lib/storage/verify-object";
import { isStoredImage } from "@/lib/media/classify";
import {
  FILE_CHECK_FAILED_MESSAGE,
  FILE_VERIFY_FAILED_MESSAGE,
  isUuid,
  readDeclaredUpload,
  type DeclaredUpload,
  type PreparedSingleUpload,
} from "@/lib/storage/direct-upload";

/**
 * A machine's cover image for one organization: the shared core of the customer's asset form (lib/assets/actions.ts,
 * their own organization) and the platform owner's page editor (lib/owner/page-edit-actions.ts, the organization in
 * the URL). The caller's own client signs and writes, so the storage policies (0002) decide too. Never a server action:
 * the organization comes from the caller's door, never from a request.
 */

export type CoverFile = { type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> };

/** The caller's own client, opened only once the request has passed the checks that need no lookup. */
export type LazyClient = () => Promise<SupabaseClient>;

/**
 * Step 1 of an upload (lib/storage/direct-upload.ts): validates the DECLARED image for a machine of this organization
 * and returns one signed upload URL for a server-built path in its cover folder.
 */
export async function signCoverUpload(
  client: LazyClient,
  organizationId: string,
  assetId: string,
  declared: DeclaredUpload
): Promise<PreparedSingleUpload> {
  const file = readDeclaredUpload(declared);
  if (!file) return { ok: false, error: "Choose an image to upload." };
  const fileError = validateCoverFile(file);
  if (fileError) return { ok: false, error: fileError };
  if (!isUuid(assetId)) return { ok: false, error: "Asset not found." };

  const supabase = await client();

  // Another organization's machine isn't returned → no URL for a path outside this one.
  const { data: asset } = await supabase
    .from("assets")
    .select("id")
    .eq("id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!asset) return { ok: false, error: "Asset not found." };

  const prefix = coverPathPrefix(organizationId, assetId);
  const path = `${prefix}/${coverObjectName(randomUUID(), file.type)}`;
  const signedUrl = await coverStorage(supabase.storage.from(COVER_BUCKET), prefix).signUpload(path);
  if (!signedUrl) return { ok: false, error: "Could not start the upload. Please try again." };
  return { ok: true, path, signedUrl };
}

/**
 * Step 2: the image a save brings. An already-uploaded object (`claim`, with JavaScript) is verified — this
 * organization and machine's cover folder, JPEG/PNG/WebP by stored type, extension and leading bytes, ≤ 5 MB — and a
 * file inside the request (without JavaScript) is stored. Returns its stable public URL (never a signed one) and its
 * path, or `stored: null` when the save brought no image.
 */
export async function storeCover(
  supabase: SupabaseClient,
  organizationId: string,
  assetId: string,
  input: { file: CoverFile | null; claim: string | null }
): Promise<{ error: string } | { stored: { url: string; path: string } | null }> {
  const bucketApi = () => supabase.storage.from(COVER_BUCKET);
  if (input.claim) {
    if (!isCoverClaim(input.claim, organizationId, assetId)) return { error: FILE_VERIFY_FAILED_MESSAGE };
    const verified = await verifyClaimedObject(
      coverStorage(bucketApi(), coverPathPrefix(organizationId, assetId)),
      input.claim,
      COVER_OBJECT_RULES
    );
    if (!verified.ok) {
      return { error: verified.reason === "storage" ? FILE_CHECK_FAILED_MESSAGE : FILE_VERIFY_FAILED_MESSAGE };
    }
    return { stored: { url: bucketApi().getPublicUrl(input.claim).data.publicUrl, path: input.claim } };
  }
  if (input.file) {
    const fileError = validateCoverFile({ type: input.file.type, size: input.file.size });
    if (fileError) return { error: fileError };
    const path = `${coverPathPrefix(organizationId, assetId)}/${coverObjectName(randomUUID(), input.file.type)}`;
    const bytes = new Uint8Array(await input.file.arrayBuffer());
    // Without JavaScript nothing converts the image first: store only a web-safe image of the declared type.
    if (!isStoredImage(bytes, input.file.type)) {
      return { error: "The image must be a JPG, PNG or WebP up to 40 megapixels." };
    }
    const { error } = await bucketApi().upload(path, bytes, { contentType: input.file.type, upsert: false });
    if (error) return { error: "Could not upload the image. Please try again." };
    return { stored: { url: bucketApi().getPublicUrl(path).data.publicUrl, path } };
  }
  return { stored: null };
}

/** A save that stored an image and then failed: remove the image so nothing is orphaned (best effort). */
export async function discardStoredCover(supabase: SupabaseClient, path: string | null): Promise<void> {
  if (path) await supabase.storage.from(COVER_BUCKET).remove([path]);
}

/** After a save: remove the previous app-stored cover (never an external URL) unless it is the one just saved. */
export async function removeReplacedCover(
  supabase: SupabaseClient,
  organizationId: string,
  assetId: string,
  previousUrl: string | null,
  keepPath: string | null
): Promise<void> {
  const oldPath = managedCoverObjectPath(previousUrl, organizationId, assetId);
  if (oldPath && oldPath !== keepPath) await supabase.storage.from(COVER_BUCKET).remove([oldPath]);
}
