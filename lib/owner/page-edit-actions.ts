"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/server";
import { requireRole, type Profile } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { launchErrorMessage } from "@/lib/launch/errors";
import { readInstruction, type InstructionValue } from "@/lib/launch/instruction";
import { EQUIPMENT_TEXT_FIELDS, normalizeEquipmentPageForm, readEquipmentForm } from "@/lib/assets/equipment";
import { writeEquipmentPage } from "@/lib/assets/page-core";
import { COVER_CLAIM_FIELD, coverUrlForSave } from "@/lib/assets/cover";
import { discardStoredCover, removeReplacedCover, signCoverUpload, storeCover } from "@/lib/assets/cover-core";
import { isValidCoverImage } from "@/lib/assets/validate";
import { deleteDocumentRow, insertDocument, signDocumentUpload, updateDocumentRow } from "@/lib/documents/core";
import { isReturnTemplateKey } from "@/lib/inspections/templates";
import { returnTemplateName } from "@/lib/inspections/resolve";
import { isUuid, type DeclaredUpload, type PreparedSingleUpload } from "@/lib/storage/direct-upload";

import { loadOwnerMachine, type OwnerMachine } from "./machine";
import {
  documentAddedSummary,
  documentChanges,
  MACHINE_NOT_FOUND,
  NOTHING_CHANGED,
  OWNER_PAGE_EDIT_ACTION,
  pageTextChanges,
  photoChange,
  SHOWCASE_REFUSAL,
  type PageEditChange,
} from "./page-edit";

/**
 * The platform owner edits one machine's page on the customer's instruction (after E5B, 2026-12-11). Each action:
 *   1. requireRole(PLATFORM_OWNER): anyone else is sent to their own landing;
 *   2. checks the ids, and reads the customer's instruction (who, their title, how, when; lib/launch/instruction.ts);
 *   3. reads the machine through the owner's own client, filtered by the organization in the URL: another
 *      organization's machine is not found, and the showcase organization (plan "demo") is refused;
 *   4. does the work through the same core as the customer's own edit (lib/assets/page-core.ts, cover-core.ts,
 *      lib/documents/core.ts), for that organization: RLS, the storage policies and the launch gate (0044) still apply;
 *   5. writes one activity_log line (OWNER_PAGE_EDIT_ACTION): the owner as actor (0045 requires the caller), what
 *      changed and the instruction.
 * Nothing here publishes or unpublishes: page text keeps its published flag, and only the release publishes a held
 * machine.
 */

export type OwnerEditState = { error?: string };

const editPath = (organizationId: string, assetId: string) => `/owner/organizations/${organizationId}/assets/${assetId}/edit`;

type Machine = { profile: Profile; supabase: SupabaseClient; machine: OwnerMachine; instruction: InstructionValue };

/** Steps 1–3 for a save: the owner, the ids, the instruction, and this organization's machine (not the showcase). */
async function begin(organizationId: string, assetId: string, fd: FormData): Promise<Machine | { error: string }> {
  const profile = await requireRole(ROLES.PLATFORM_OWNER);
  if (!isUuid(organizationId) || !isUuid(assetId)) return { error: MACHINE_NOT_FOUND };
  const how = readInstruction(fd, true);
  if ("error" in how) return how;
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine) return { error: MACHINE_NOT_FOUND };
  if (machine.showcase) return { error: SHOWCASE_REFUSAL };
  return { profile, supabase, machine, instruction: how.value };
}

/** Steps 1 and 3 for an upload's signed URL (the save that follows carries the instruction). */
async function beginUpload(organizationId: string, assetId: string): Promise<{ supabase: SupabaseClient } | { error: string }> {
  await requireRole(ROLES.PLATFORM_OWNER);
  if (!isUuid(organizationId) || !isUuid(assetId)) return { error: MACHINE_NOT_FOUND };
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine) return { error: MACHINE_NOT_FOUND };
  if (machine.showcase) return { error: SHOWCASE_REFUSAL };
  return { supabase };
}

/** Step 5: the record. Null when written; otherwise the words for the form (the change itself is already saved). */
async function record(m: Machine, change: PageEditChange, summary: string, details: Record<string, unknown>): Promise<string | null> {
  const { error } = await m.supabase.from("activity_log").insert({
    organization_id: m.machine.org.id,
    actor_user_id: m.profile.id,
    action: OWNER_PAGE_EDIT_ACTION,
    entity_type: "asset",
    entity_id: m.machine.asset.id,
    metadata_json: {
      change,
      summary,
      details,
      asset_code: m.machine.asset.asset_code,
      instruction: m.instruction,
      recorded_by: m.profile.name ?? "Mulemark",
    },
  });
  if (!error) return null;
  // No names or text in the log line: the ids and the kind of change are enough to find it.
  console.error(
    "[owner-page-edit]",
    JSON.stringify({ event: "owner_edit_unrecorded", organizationId: m.machine.org.id, assetId: m.machine.asset.id, change })
  );
  return `The change is saved, but its record wasn't written. Note it in the customer's file: ${summary}.`;
}

function finish(m: Machine, change: PageEditChange): never {
  const path = editPath(m.machine.org.id, m.machine.asset.id);
  revalidatePath(path);
  redirect(`${path}?done=${change}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Page text
// ---------------------------------------------------------------------------------------------------------------------

export async function ownerSavePageText(
  organizationId: string,
  assetId: string,
  _state: OwnerEditState,
  fd: FormData
): Promise<OwnerEditState> {
  const m = await begin(organizationId, assetId, fd);
  if ("error" in m) return { error: m.error };
  const { value } = normalizeEquipmentPageForm(readEquipmentForm(fd));
  const { data: before } = await m.supabase
    .from("equipment_pages")
    .select(EQUIPMENT_TEXT_FIELDS.join(", "))
    .eq("asset_id", assetId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  const sections = pageTextChanges(before as Partial<Record<(typeof EQUIPMENT_TEXT_FIELDS)[number], string | null>> | null, value);
  if (!sections.length) return { error: NOTHING_CHANGED };
  // publish: false — the published flag stays as it is.
  const saved = await writeEquipmentPage(m.supabase, organizationId, assetId, value, { publish: false });
  if (saved.error) return { error: saved.error };
  const failed = await record(m, "text", `Page text: ${sections.join(", ")}`, { sections });
  if (failed) return { error: failed };
  finish(m, "text");
}

// ---------------------------------------------------------------------------------------------------------------------
// Photo and return checklist
// ---------------------------------------------------------------------------------------------------------------------

export async function ownerPrepareCoverUpload(organizationId: string, assetId: string, declared: DeclaredUpload): Promise<PreparedSingleUpload> {
  const b = await beginUpload(organizationId, assetId);
  if ("error" in b) return { ok: false, error: b.error };
  return signCoverUpload(async () => b.supabase, organizationId, assetId, declared);
}

type UploadedFile = { type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> };

function readCoverFile(fd: FormData): UploadedFile | null {
  const entry = fd.get("file");
  if (typeof entry === "string" || !entry || entry.size === 0) return null;
  return entry;
}

const text = (fd: FormData, key: string) => {
  const v = fd.get(key);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

export async function ownerSavePhoto(
  organizationId: string,
  assetId: string,
  _state: OwnerEditState,
  fd: FormData
): Promise<OwnerEditState> {
  const m = await begin(organizationId, assetId, fd);
  if ("error" in m) return { error: m.error };
  const asset = m.machine.asset;

  // The return checklist changes only when it was changed on the form (a machine without an explicit one keeps it).
  let template = { key: asset.return_inspection_template_key, id: asset.return_inspection_template_id };
  let checklistWords: string | null = null;
  if (fd.get("checklist_changed") === "1") {
    const id = text(fd, "return_inspection_template_id");
    const key = text(fd, "return_inspection_template_key");
    if (id) {
      // A published custom checklist of this organization (the database checks it too).
      if (!isUuid(id)) return { error: "Choose a valid return checklist." };
      const { data: custom } = await m.supabase
        .from("inspection_templates")
        .select("id, name, version")
        .eq("id", id)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (!custom) return { error: "Choose one of this customer's return checklists." };
      template = { key: null, id };
      checklistWords = `${custom.name as string} · v${custom.version as number}`;
    } else if (key && isReturnTemplateKey(key)) {
      template = { key, id: null };
      checklistWords = returnTemplateName(key);
    } else {
      return { error: "Choose a valid return checklist." };
    }
  }
  const checklistChanged = template.key !== asset.return_inspection_template_key || template.id !== asset.return_inspection_template_id;

  // The photo: an uploaded image wins; otherwise the address on the form; empty removes it.
  const file = readCoverFile(fd);
  const claim = text(fd, COVER_CLAIM_FIELD);
  const typed = coverUrlForSave({ hasFile: Boolean(file || claim), urlValue: text(fd, "cover_image_url") ?? undefined });
  const typedUrl = typeof typed === "string" && typed.trim() ? typed.trim() : null;
  if (typedUrl && !isValidCoverImage(typedUrl)) return { error: "Cover image must be an https image URL or a /demo-assets/… path." };
  const cover = await storeCover(m.supabase, organizationId, assetId, { file, claim });
  if ("error" in cover) return { error: cover.error };
  const newUrl = cover.stored ? cover.stored.url : typedUrl;
  const uploaded = cover.stored?.path ?? null;

  const photo = photoChange(asset.cover_image_url, newUrl);
  if (!photo && !checklistChanged) {
    await discardStoredCover(m.supabase, uploaded);
    return { error: NOTHING_CHANGED };
  }

  const { data, error } = await m.supabase
    .from("assets")
    .update({
      cover_image_url: newUrl,
      return_inspection_template_key: template.key,
      return_inspection_template_id: template.id,
    })
    .eq("id", assetId)
    .eq("organization_id", organizationId)
    .select("id")
    .maybeSingle();
  if (error || !data) {
    await discardStoredCover(m.supabase, uploaded);
    return { error: (error && launchErrorMessage(error)) ?? (error ? "Could not save the photo. Please try again." : MACHINE_NOT_FOUND) };
  }
  await removeReplacedCover(m.supabase, organizationId, assetId, asset.cover_image_url, uploaded);

  const parts = [photo, checklistChanged ? `Return checklist: ${checklistWords ?? "changed"}` : null].filter(Boolean);
  const failed = await record(m, "photo", parts.join("; "), {
    photo: photo ?? "unchanged",
    ...(checklistChanged ? { return_checklist: { key: template.key, id: template.id } } : {}),
  });
  if (failed) return { error: failed };
  finish(m, "photo");
}

// ---------------------------------------------------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------------------------------------------------

export async function ownerPrepareDocumentUpload(
  organizationId: string,
  assetId: string,
  declared: DeclaredUpload
): Promise<PreparedSingleUpload> {
  const b = await beginUpload(organizationId, assetId);
  if ("error" in b) return { ok: false, error: b.error };
  return signDocumentUpload(async () => b.supabase, organizationId, assetId, declared);
}

export async function ownerAddDocument(
  organizationId: string,
  assetId: string,
  _state: OwnerEditState,
  fd: FormData
): Promise<OwnerEditState> {
  const m = await begin(organizationId, assetId, fd);
  if ("error" in m) return { error: m.error };
  const result = await insertDocument(async () => m.supabase, organizationId, assetId, fd);
  if ("error" in result) return { error: result.error };
  // A repeated save of the same upload: the first save added and recorded it.
  if (!result.repeated) {
    const failed = await record(m, "document_added", documentAddedSummary(result.added), { document: result.added });
    if (failed) return { error: failed };
  }
  finish(m, "document_added");
}

export async function ownerSaveDocument(
  organizationId: string,
  assetId: string,
  documentId: string,
  _state: OwnerEditState,
  fd: FormData
): Promise<OwnerEditState> {
  const m = await begin(organizationId, assetId, fd);
  if ("error" in m) return { error: m.error };
  const result = await updateDocumentRow(async () => m.supabase, organizationId, assetId, documentId, fd, { linkStatus: false });
  if ("error" in result) return { error: result.error };
  const changes = documentChanges(result.before, result.after);
  if (!changes.length) return { error: NOTHING_CHANGED };
  const failed = await record(m, "document_edited", `"${result.after.title}": ${changes.join("; ")}`, {
    document_id: documentId,
    before: result.before,
    after: result.after,
  });
  if (failed) return { error: failed };
  finish(m, "document_edited");
}

export async function ownerRemoveDocument(
  organizationId: string,
  assetId: string,
  documentId: string,
  _state: OwnerEditState,
  fd: FormData
): Promise<OwnerEditState> {
  const m = await begin(organizationId, assetId, fd);
  if ("error" in m) return { error: m.error };
  const result = await deleteDocumentRow(async () => m.supabase, organizationId, assetId, documentId);
  if ("error" in result) return { error: result.error };
  const failed = await record(m, "document_removed", `Removed "${result.title}"${result.library ? " (its library file stays)" : ""}`, {
    document_id: documentId,
  });
  if (failed) return { error: failed };
  finish(m, "document_removed");
}
