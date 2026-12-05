"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireCustomerAdmin, requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { isUuid } from "@/lib/storage/direct-upload";

import { launchErrorMessage } from "./errors";
import { INSTRUCTION_CHANNELS } from "./view";

/**
 * Engineering Phase E5A: the launch review's actions (migration 0044, docs/phase-e/LAUNCH_APPROVAL.md).
 *
 * Customer: an active Administrator asks for changes, approves exactly the version on screen (its content hash is
 * bound to the form), or withdraws the approval before the release starts. Owner: the same three, recorded on the
 * customer's instruction (who, their title, how and when they gave it). The database functions decide who may act
 * and check everything again; these actions only collect the form and word the outcome. Nothing here publishes.
 */

export type LaunchActionState = { error?: string };

const CUSTOMER_PATH = "/dashboard/launch";
const ownerPath = (organizationId: string) => `/owner/organizations/${organizationId}/launch`;

const field = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

/** Chosen model groups (checkboxes named `groups`). */
const chosenGroups = (fd: FormData) =>
  fd
    .getAll("groups")
    .map(String)
    .filter((g) => g.length > 0 && g.length <= 200)
    .slice(0, 500);

const NOT_FOUND = "This version was not found. Reload the page.";
const failed = (error: { code?: string | null; message?: string | null }) =>
  launchErrorMessage(error) ?? "That didn't go through. Reload the page and try again.";

/** How the customer instructed the owner: channel, date and reference, plus who and their title when asked for. */
function instruction(fd: FormData, withPerson: boolean): { value: Record<string, string> } | { error: string } {
  const channel = field(fd, "channel");
  if (!(INSTRUCTION_CHANNELS as readonly string[]).includes(channel)) return { error: "Choose how the customer gave the instruction." };
  const at = field(fd, "at");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) return { error: "Enter the date the customer gave the instruction." };
  const value: Record<string, string> = { channel, at };
  const reference = field(fd, "reference");
  if (reference) value.reference = reference;
  if (withPerson) {
    const person = field(fd, "person");
    const title = field(fd, "person_title");
    if (!person || !title) return { error: "Enter who at the customer gave the instruction, and their title." };
    value.person = person;
    value.title = title;
  }
  return { value };
}

// ---------------------------------------------------------------------------------------------------------------------
// The customer's Administrator
// ---------------------------------------------------------------------------------------------------------------------

export async function requestLaunchChanges(reviewId: string, _state: LaunchActionState, fd: FormData): Promise<LaunchActionState> {
  await requireCustomerAdmin();
  if (!isUuid(reviewId)) return { error: NOT_FOUND };
  const changes = field(fd, "changes");
  if (!changes) return { error: "Say what should change." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_request_changes", { p_review_id: reviewId, p_text: changes, p_groups: chosenGroups(fd) });
  if (error) return { error: failed(error) };
  revalidatePath(CUSTOMER_PATH);
  redirect(`${CUSTOMER_PATH}?done=changes`);
}

export async function approveLaunch(
  reviewId: string,
  contentSha256: string,
  _state: LaunchActionState,
  fd: FormData
): Promise<LaunchActionState> {
  await requireCustomerAdmin();
  if (!isUuid(reviewId)) return { error: NOT_FOUND };
  if (fd.get("checked") !== "on") return { error: "Tick the box to confirm you checked one page for each model and the list of machines." };
  const name = field(fd, "name");
  const title = field(fd, "title");
  if (!name || !title) return { error: "Type your name and your title." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_approve", {
    p_review_id: reviewId,
    p_content_sha256: contentSha256,
    p_typed_name: name,
    p_typed_title: title,
    p_checked: true,
  });
  if (error) return { error: failed(error) };
  revalidatePath(CUSTOMER_PATH);
  redirect(`${CUSTOMER_PATH}?done=approved`);
}

export async function withdrawLaunchApproval(reviewId: string, _state: LaunchActionState, fd: FormData): Promise<LaunchActionState> {
  await requireCustomerAdmin();
  if (!isUuid(reviewId)) return { error: NOT_FOUND };
  const reason = field(fd, "reason");
  if (!reason) return { error: "Say why you're withdrawing the approval." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_withdraw", { p_review_id: reviewId, p_reason: reason });
  if (error) return { error: failed(error) };
  revalidatePath(CUSTOMER_PATH);
  redirect(`${CUSTOMER_PATH}?done=withdrawn`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The platform owner, on the customer's instruction
// ---------------------------------------------------------------------------------------------------------------------

export async function ownerRequestLaunchChanges(
  organizationId: string,
  reviewId: string,
  _state: LaunchActionState,
  fd: FormData
): Promise<LaunchActionState> {
  await requireRole(ROLES.PLATFORM_OWNER);
  if (!isUuid(organizationId) || !isUuid(reviewId)) return { error: NOT_FOUND };
  const changes = field(fd, "changes");
  if (!changes) return { error: "Say what the customer asked to change." };
  const how = instruction(fd, true);
  if ("error" in how) return how;
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_request_changes", {
    p_review_id: reviewId,
    p_text: changes,
    p_groups: chosenGroups(fd),
    p_instructed: how.value,
  });
  if (error) return { error: failed(error) };
  revalidatePath(ownerPath(organizationId));
  redirect(`${ownerPath(organizationId)}?done=changes`);
}

export async function ownerApproveLaunch(
  organizationId: string,
  reviewId: string,
  contentSha256: string,
  _state: LaunchActionState,
  fd: FormData
): Promise<LaunchActionState> {
  await requireRole(ROLES.PLATFORM_OWNER);
  if (!isUuid(organizationId) || !isUuid(reviewId)) return { error: NOT_FOUND };
  if (fd.get("checked") !== "on") return { error: "Tick the box to confirm the customer checked one page for each model and the list of machines." };
  const name = field(fd, "name");
  const title = field(fd, "title");
  if (!name || !title) return { error: "Enter who approved at the customer, and their title." };
  const how = instruction(fd, false);
  if ("error" in how) return how;
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_approve", {
    p_review_id: reviewId,
    p_content_sha256: contentSha256,
    p_typed_name: name,
    p_typed_title: title,
    p_checked: true,
    p_instructed: how.value,
  });
  if (error) return { error: failed(error) };
  revalidatePath(ownerPath(organizationId));
  redirect(`${ownerPath(organizationId)}?done=approved`);
}

export async function ownerWithdrawLaunchApproval(
  organizationId: string,
  reviewId: string,
  _state: LaunchActionState,
  fd: FormData
): Promise<LaunchActionState> {
  await requireRole(ROLES.PLATFORM_OWNER);
  if (!isUuid(organizationId) || !isUuid(reviewId)) return { error: NOT_FOUND };
  const reason = field(fd, "reason");
  if (!reason) return { error: "Say why the approval is withdrawn." };
  const how = instruction(fd, true);
  if ("error" in how) return how;
  const supabase = await createClient();
  const { error } = await supabase.rpc("launch_withdraw", { p_review_id: reviewId, p_reason: reason, p_instructed: how.value });
  if (error) return { error: failed(error) };
  revalidatePath(ownerPath(organizationId));
  redirect(`${ownerPath(organizationId)}?done=withdrawn`);
}
