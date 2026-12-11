/**
 * Engineering Phase E5A: how a launch version reads in the app (migration 0044, docs/phase-e/LAUNCH_APPROVAL.md).
 * Pure: the shapes stored on a version (launch_reviews.groups / excluded / tag_order), and the words for its status,
 * its history and its approval. The operator CLI (lib/onboarding/batch/launch.ts) builds the same shapes from here.
 */
import type { BadgeTone } from "@/lib/ui/status";
import { formatAbsolute } from "@/lib/ui/time";

// ---------------------------------------------------------------------------------------------------------------------
// The stored shapes
// ---------------------------------------------------------------------------------------------------------------------

export type TagOrder = { size: string | null; material: string | null; mounting: string | null; ship_to: string | null; contact: string | null };

export type LaunchExclusion = { code: string; reason: "waiting" | "finishing" | "requested"; why: string };

export type LaunchGroup = {
  key: string;
  label: string;
  make: string | null;
  model: string | null;
  count: number;
  codes_summary: string;
  preview_asset_id: string;
  manual: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  /** Set when the group's review was carried from an earlier plan ("plan v1"); absent on older versions. */
  reviewed_carried_from?: string | null;
};

/**
 * The tag choices are complete when the ship-to address is known. A blank size, material or mounting means the
 * agreement's standard (the setup workbook says so: "Blank or Not sure: as the agreement sets" / "recommend one").
 */
export const tagOrderComplete = (t: Partial<TagOrder> | null | undefined) => Boolean(t?.ship_to && t.ship_to.trim());

/** A tag choice as the tag maker reads it: the customer's choice, or the agreement's standard. */
export const tagChoice = (value: string | null | undefined) => (value && value.trim() ? value.trim() : "agreement standard");

const EXCLUSION_WORDS: Record<LaunchExclusion["reason"], string> = {
  waiting: "Waiting on your answers",
  finishing: "Mulemark is still finishing it",
  requested: "Left out at your request",
};

/** Why a machine is left out of a version, in plain words. */
export const exclusionReason = (reason: string) => EXCLUSION_WORDS[reason as LaunchExclusion["reason"]] ?? "Not included yet";

// ---------------------------------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------------------------------

export const LAUNCH_REVIEW_STATUSES = [
  "open",
  "changes_requested",
  "approved",
  "superseded",
  "withdrawn",
  "releasing",
  "released",
  "partly_released",
] as const;
export type LaunchReviewStatus = (typeof LAUNCH_REVIEW_STATUSES)[number];

const STATUS: Record<LaunchReviewStatus, { label: string; tone: BadgeTone }> = {
  open: { label: "Ready to check", tone: "info" },
  changes_requested: { label: "Changes asked for", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  superseded: { label: "Replaced", tone: "neutral" },
  withdrawn: { label: "Approval withdrawn", tone: "neutral" },
  releasing: { label: "Going live", tone: "info" },
  released: { label: "Live", tone: "success" },
  partly_released: { label: "Partly live", tone: "warning" },
};

export const reviewStatusLabel = (status: string) => STATUS[status as LaunchReviewStatus]?.label ?? status;
export const reviewStatusTone = (status: string): BadgeTone => STATUS[status as LaunchReviewStatus]?.tone ?? "neutral";

/** The review page's line for the machines an earlier version put live, which the new version leaves out (they stay live). */
export function stayLiveLine(count: number, previousVersion: number): string {
  const one = count === 1;
  return `${one ? "1 machine" : `${count} machines`} that version ${previousVersion} put live ${one ? "stays" : "stay"} live. This version doesn't change ${one ? "it" : "them"}.`;
}

/** One sentence for the top of the page: what the version is waiting for. */
export function reviewNextStep(status: string, audience: "customer" | "owner"): string {
  const you = audience === "customer";
  switch (status) {
    case "open":
      return you
        ? "Check one page for each model and the list of machines. Then approve, or ask for changes."
        : "Waiting for the customer's Administrator to approve or ask for changes.";
    case "changes_requested":
      return you
        ? "Mulemark is making your changes. You'll get a new version to check."
        : "Make the changes, then prepare the next version with the launch command.";
    case "approved":
      return you
        ? "Approved. Mulemark will publish the pages and make the tags."
        : "Approved. Run the release command to publish the pages and make the tag codes.";
    case "releasing":
      return you ? "Mulemark is publishing the pages now." : "The release is running or stopped part way. Run it again to resume.";
    case "released":
      return you ? "Live. Renters see these pages when they scan the tags." : "Released. Run the tags command for the tag files.";
    case "partly_released":
      return you
        ? "Some machines are live. Mulemark will include the others in a new version."
        : "Some machines were held back. Prepare a new version for them.";
    case "withdrawn":
      return you ? "You withdrew the approval. Mulemark will prepare a new version." : "The approval was withdrawn. Prepare a new version.";
    default:
      return you ? "A newer version replaced this one." : "A newer version replaced this one.";
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The owner's record of the customer's instruction
// ---------------------------------------------------------------------------------------------------------------------

export const INSTRUCTION_CHANNELS = ["email", "phone", "in_person", "other"] as const;
export type InstructionChannel = (typeof INSTRUCTION_CHANNELS)[number];

const CHANNEL_WORDS: Record<InstructionChannel, string> = {
  email: "email",
  phone: "phone",
  in_person: "in person",
  other: "another way",
};

export const channelLabel = (channel: string | null | undefined) =>
  CHANNEL_WORDS[(channel ?? "") as InstructionChannel] ?? "another way";

export type Instruction = { channel?: string | null; at?: string | null; reference?: string | null; person?: string | null; title?: string | null };

/** A date-only value (an instruction's "YYYY-MM-DD") is that calendar day wherever it is shown. */
const day = (at: string | null | undefined, timeZone?: string) =>
  at && /^\d{4}-\d{2}-\d{2}$/.test(at)
    ? formatAbsolute(`${at}T12:00:00Z`, { dateStyle: "medium", timeZone: "UTC" })
    : formatAbsolute(at, { dateStyle: "medium", timeZone });

/** "by email on Dec 4, 2026 (ref. Re: launch)" */
function instructionTail(i: Instruction, timeZone?: string): string {
  const how = i.channel === "in_person" ? "in person" : `by ${channelLabel(i.channel)}`;
  return `${how} on ${day(i.at, timeZone)}${i.reference ? ` (${i.reference})` : ""}`;
}

const whoAndTitle = (person: string | null | undefined, title: string | null | undefined) =>
  [person, title].filter((x) => x && x.trim()).join(", ") || "the customer";

/** "Dana Smith, Owner, by email on Dec 11, 2026 (Re: the photo)": who at the customer asked, and how. */
export function instructionLine(i: Instruction, timeZone?: string): string {
  return `${whoAndTitle(i.person, i.title)}, ${instructionTail(i, timeZone)}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------------------------------

export type LaunchEvent = {
  id: string;
  review_id: string;
  kind: string;
  asset_id: string | null;
  actor_kind: "customer" | "owner" | "operator";
  actor_name: string | null;
  instructed: Instruction | null;
  details: Record<string, unknown>;
  created_at: string;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * One history line in plain words. Per-machine release lines return null: the page counts those instead of listing
 * one line per machine. An owner's line always says that Mulemark recorded it on the customer's instruction.
 */
export function eventLine(e: LaunchEvent, timeZone?: string): string | null {
  const actor = e.actor_name?.trim() || "Someone";
  const onInstruction = e.actor_kind === "owner";
  const i = e.instructed ?? {};
  switch (e.kind) {
    case "prepared":
      return `${actor} at Mulemark prepared this version (${num(e.details.included)} machines).`;
    case "superseded":
      return `Replaced by version ${num(e.details.by_version) || "a newer one"}.`;
    case "changes_requested":
      return onInstruction
        ? `${actor} at Mulemark recorded changes asked for by ${whoAndTitle(i.person, i.title)}, ${instructionTail(i, timeZone)}.`
        : `${actor} asked for changes.`;
    case "approved":
      return onInstruction
        ? `${actor} at Mulemark recorded an approval given by ${whoAndTitle(i.person, i.title)}, ${instructionTail(i, timeZone)}.`
        : `${actor} approved this version.`;
    case "withdrawn":
      return onInstruction
        ? `${actor} at Mulemark recorded a withdrawal asked for by ${whoAndTitle(i.person, i.title)}, ${instructionTail(i, timeZone)}.`
        : `${actor} withdrew the approval.`;
    case "release_started":
      return e.details.resume ? "Publishing resumed." : "Publishing started.";
    case "release_finished": {
      const held = num(e.details.not_released);
      return `Publishing finished: ${num(e.details.released)} live${held ? `, ${held} held back` : ""}.`;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------------------------------------------------

export type LaunchApproval = {
  id: string;
  review_id: string;
  approver_kind: "customer" | "owner_on_instruction";
  typed_name: string;
  typed_title: string;
  recorded_by_name: string | null;
  instructed_channel: string | null;
  instructed_at: string | null;
  instructed_reference: string | null;
  ack_version: string;
  ack_text: string;
  ack_sha256: string;
  content_sha256: string;
  review_label: string;
  created_at: string;
};

/**
 * Who approved, in one line. The customer's own approval and Mulemark's record of the customer's instruction never
 * read alike: the second always names who at Mulemark recorded it, and how the customer gave it.
 */
export function approvalLine(a: LaunchApproval, timeZone?: string): string {
  const who = whoAndTitle(a.typed_name, a.typed_title);
  if (a.approver_kind === "customer") return `Approved in the app by ${who} on ${day(a.created_at, timeZone)}.`;
  return `Approved by ${who}, ${instructionTail(
    { channel: a.instructed_channel, at: a.instructed_at, reference: a.instructed_reference },
    timeZone
  )}. Recorded by ${a.recorded_by_name ?? "Mulemark"} at Mulemark on their instruction.`;
}

/** The approval text with the typed title in place, for the live form (the server renders the stored text). */
export function ackWithTitle(text: string, title: string): string {
  const t = title.trim();
  return t ? text.replace("[your title]", t) : text;
}
