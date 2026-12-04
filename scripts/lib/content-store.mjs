/**
 * Engineering Phase E4B — the one way bytes and catalog rows enter the content library, shared by the content tool's
 * `ingest` (scripts/content/content-library.mjs, E4A) and the onboarding batch (lib/onboarding/batch, E4B).
 *
 * claim the one file row for these bytes in their class → upload without overwrite → read back and re-hash → mark the
 * file active → insert the revision as `review_required`. Run twice, or twice at once, it ends with the same rows: an
 * existing revision with the same ingest key is returned as it is. Approval and linking are separate, later steps.
 *
 * I/O through an injected service-role Supabase client; refusals are `ContentStoreError`s.
 */
import { LIBRARY_BUCKET, revisionRow } from "./content-library.mjs";
import { sha256 } from "./showcase-archive.mjs";

export class ContentStoreError extends Error {}

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new ContentStoreError(`${what} failed (${error.code ?? "error"}: ${error.message})`);
  return data;
}

/** The revision with this ingest key, or null. */
export async function findRevision(supabase, key) {
  return must(
    supabase.from("content_revisions").select("id, review_status, source_file_id").eq("ingest_key", key).maybeSingle(),
    "looking up the ingest key"
  );
}

/**
 * Store one entry (already checked with `entryProblems`). `bytes` must be the exact bytes of `entry.file` for a hosted
 * entry, and null for a link entry. Returns `{ revisionId, fileId, objectPath, state: "existing" | "new" | "raced" }`.
 * @param {any} supabase
 * @param {{ entry: any, organizationId?: string | null, bytes?: Buffer | Uint8Array | null, key: string, log?: (line: string) => void }} options
 * @returns {Promise<{ revisionId: string, fileId: string | null, objectPath: string | null, state: "existing" | "new" | "raced" }>}
 */
export async function storeRevision(supabase, { entry, organizationId = null, bytes = null, key, log = () => {} }) {
  const existing = await findRevision(supabase, key);
  if (existing) return { revisionId: existing.id, fileId: existing.source_file_id ?? null, objectPath: null, state: "existing" };

  let fileId = null;
  let objectPath = null;
  if (entry.delivery === "hosted") {
    if (!bytes || bytes.length !== entry.file.bytes || sha256(bytes) !== entry.file.sha256) {
      throw new ContentStoreError("the bytes do not match the entry's size and SHA-256; nothing was written");
    }
    const claims = await must(
      supabase.rpc("content_claim_file", {
        p_scope: entry.scope,
        p_organization_id: organizationId,
        p_sha256: entry.file.sha256,
        p_byte_size: entry.file.bytes,
        p_content_type: entry.file.content_type,
      }),
      "claiming the file row"
    );
    const claim = claims[0];
    fileId = claim.file_id;
    objectPath = claim.object_path;
    log(claim.claimed ? "file row claimed" : `file row already recorded (${claim.status}); reusing it`);
    if (claim.status !== "active") {
      const upload = await supabase.storage
        .from(LIBRARY_BUCKET)
        .upload(claim.object_path, bytes, { contentType: entry.file.content_type, upsert: false, cacheControl: "31536000" });
      if (upload.error && !/exist/i.test(upload.error.message ?? "")) {
        throw new ContentStoreError(`upload failed (${upload.error.message})`);
      }
      // Read back and re-hash: this also proves an object left by an earlier interrupted run.
      const back = await supabase.storage.from(LIBRARY_BUCKET).download(claim.object_path);
      if (back.error) throw new ContentStoreError(`reading the stored object back failed (${back.error.message})`);
      const stored = Buffer.from(await back.data.arrayBuffer());
      if (sha256(stored) !== entry.file.sha256) {
        throw new ContentStoreError("the stored object does not match the entry; the file stays pending");
      }
      await must(
        supabase.from("content_files").update({ status: "active" }).eq("id", fileId).eq("status", "pending").select("id"),
        "activating the file"
      );
      const now = await must(supabase.from("content_files").select("status").eq("id", fileId).single(), "re-reading the file");
      if (now.status !== "active") throw new ContentStoreError("the file did not become active");
    }
  }

  const row = revisionRow(entry, { organizationId, sourceFileId: fileId, key });
  const inserted = await supabase.from("content_revisions").insert(row).select("id").single();
  if (inserted.error) {
    if (inserted.error.code !== "23505") throw new ContentStoreError(`inserting the revision failed (${inserted.error.message})`);
    const again = await must(supabase.from("content_revisions").select("id").eq("ingest_key", key).single(), "re-reading the revision");
    return { revisionId: again.id, fileId, objectPath, state: "raced" };
  }
  return { revisionId: inserted.data.id, fileId, objectPath, state: "new" };
}

/**
 * Approve a revision under review (records who and when). Refuses anything not under review.
 * @param {any} supabase
 * @param {{ revisionId: string, reviewer: string, note?: string | null, now?: () => Date }} options
 * @returns {Promise<{ revisionId: string, state: "already-approved" | "approved" }>}
 */
export async function approveRevision(supabase, { revisionId, reviewer, note = null, now = () => new Date() }) {
  const rev = await must(
    supabase.from("content_revisions").select("id, review_status").eq("id", revisionId).maybeSingle(),
    "reading the revision"
  );
  if (!rev) throw new ContentStoreError("no such revision");
  if (rev.review_status === "approved") return { revisionId, state: "already-approved" };
  if (!["draft", "review_required"].includes(rev.review_status)) {
    throw new ContentStoreError(`the revision is ${rev.review_status}, not under review`);
  }
  if (!String(reviewer ?? "").trim()) throw new ContentStoreError("a reviewer name is required");
  const updated = await must(
    supabase
      .from("content_revisions")
      .update({ review_status: "approved", reviewed_by: String(reviewer).trim(), reviewed_at: now().toISOString(), review_note: note })
      .eq("id", revisionId)
      .eq("review_status", rev.review_status)
      .select("id"),
    "approving"
  );
  if (updated.length !== 1) throw new ContentStoreError("the revision changed meanwhile; nothing was approved");
  return { revisionId, state: "approved" };
}
