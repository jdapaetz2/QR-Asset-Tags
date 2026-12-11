/**
 * Mulemark edits a machine's page on the customer's instruction (after E5B, 2026-12-11: the operator decided Mulemark
 * must be able to change a drafted or live page, rarely, when the customer asks). Pure: the machine's state words, what a
 * save changed, and the words of the record. The actions are lib/owner/page-edit-actions.ts; the record is one
 * activity_log line per save (OWNER_PAGE_EDIT_ACTION), with the customer's instruction.
 */
import { EQUIPMENT_TEXT_FIELDS, type EquipmentPageInput } from "@/lib/assets/equipment";
import { DOCUMENT_TYPE_LABELS, type DocumentType } from "@/lib/documents/validate";
import type { BadgeTone } from "@/lib/ui/status";

/** The activity_log action of every save the owner's editor makes. */
export const OWNER_PAGE_EDIT_ACTION = "owner.page_edited";

export type PageEditChange = "text" | "photo" | "document_added" | "document_edited" | "document_removed";

/** The `?done=` words on the machine's edit page after a save. */
export const DONE_WORDS: Record<PageEditChange, string> = {
  text: "The page text is saved and recorded.",
  photo: "The photo and return checklist are saved and recorded.",
  document_added: "The document is added and recorded.",
  document_edited: "The document is saved and recorded.",
  document_removed: "The document is removed and recorded.",
};

export const SHOWCASE_REFUSAL = "Editing is off for the showcase organization: its pages come from the reviewed showcase dataset.";
export const MACHINE_NOT_FOUND = "This machine was not found. Reload the page.";
export const NOTHING_CHANGED = "Nothing changed: the machine already says this.";

// ---------------------------------------------------------------------------------------------------------------------
// The machine's state
// ---------------------------------------------------------------------------------------------------------------------

export type MachineState = "held" | "live" | "draft" | "archived";

export function machineState(m: { archived_at: string | null; public_status: string | null; held: boolean }): MachineState {
  if (m.archived_at) return "archived";
  if (m.held) return "held";
  return m.public_status === "public" ? "live" : "draft";
}

const STATE: Record<MachineState, { label: string; tone: BadgeTone; afterSave: string }> = {
  held: {
    label: "Held",
    tone: "warning",
    afterSave:
      "Waiting for its launch approval: renters can't see it yet. After you save, the customer's review page shows this machine as changed. An open version needs a new one (run launch) before they can approve. An approved version leaves this machine out of its release; it goes in the next version.",
  },
  live: { label: "Live", tone: "success", afterSave: "Live: renters see the change as soon as you save." },
  draft: { label: "Draft", tone: "neutral", afterSave: "Not live: a save changes the draft only." },
  archived: { label: "Archived", tone: "neutral", afterSave: "Archived: renters can't open it." },
};

export const machineStateLabel = (s: MachineState) => STATE[s].label;
export const machineStateTone = (s: MachineState) => STATE[s].tone;
export const afterSaveNotice = (s: MachineState) => STATE[s].afterSave;

// ---------------------------------------------------------------------------------------------------------------------
// What a save changed
// ---------------------------------------------------------------------------------------------------------------------

export const PAGE_TEXT_LABELS: Record<(typeof EQUIPMENT_TEXT_FIELDS)[number], string> = {
  headline: "Headline",
  quick_start_text: "Quick start",
  safety_notes: "Safety notes",
  fuel_power_notes: "Fuel / power notes",
  return_notes: "Return notes",
  troubleshooting_notes: "Troubleshooting",
  emergency_notes: "Emergency / support notes",
};

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "") === (b ?? "");

/** The page sections whose text a save changes, by their labels, in the editor's order. */
export function pageTextChanges(
  before: Partial<Record<(typeof EQUIPMENT_TEXT_FIELDS)[number], string | null>> | null,
  after: EquipmentPageInput
): string[] {
  return EQUIPMENT_TEXT_FIELDS.filter((f) => !same(before?.[f], after[f])).map((f) => PAGE_TEXT_LABELS[f]);
}

/** "Photo added" / "Photo replaced" / "Photo removed", or null when the photo stays. */
export function photoChange(before: string | null, after: string | null): string | null {
  if (same(before, after)) return null;
  if (!before) return "Photo added";
  return after ? "Photo replaced" : "Photo removed";
}

export type DocumentWords = { title: string; document_type: string; visibility: string; url: string | null };

const typeWord = (t: string) => DOCUMENT_TYPE_LABELS[t as DocumentType] ?? t;
export const visibilityWord = (v: string) => (v === "public" ? "public" : "staff only");

/** What an edit changed in one document, one phrase each. */
export function documentChanges(before: DocumentWords, after: DocumentWords): string[] {
  const out: string[] = [];
  if (!same(before.title, after.title)) out.push(`title "${before.title}" → "${after.title}"`);
  if (!same(before.document_type, after.document_type)) out.push(`type ${typeWord(before.document_type)} → ${typeWord(after.document_type)}`);
  if (!same(before.visibility, after.visibility)) out.push(`${visibilityWord(before.visibility)} → ${visibilityWord(after.visibility)}`);
  if (!same(before.url, after.url)) out.push("new link address");
  return out;
}

/** The record's one-line summary of a document added. */
export function documentAddedSummary(d: DocumentWords & { kind: "file" | "link" }): string {
  return `Added "${d.title}" (${typeWord(d.document_type)}, ${d.kind === "file" ? "a file" : "a link"}, ${visibilityWord(d.visibility)})`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------------------------------------------------

export type PageEditRecord = {
  created_at: string;
  change: PageEditChange;
  summary: string;
  recorded_by: string | null;
  instruction: { channel?: string; at?: string; reference?: string; person?: string; title?: string };
};

/** A stored activity_log line of the owner's editor, read back for the machine's history (anything else: null). */
export function readPageEditRecord(row: { created_at: string; metadata_json: unknown }): PageEditRecord | null {
  const m = row.metadata_json as Record<string, unknown> | null;
  if (!m || typeof m.summary !== "string" || typeof m.change !== "string") return null;
  const i = (m.instruction ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    created_at: row.created_at,
    change: m.change as PageEditChange,
    summary: m.summary,
    recorded_by: text(m.recorded_by) ?? null,
    instruction: { channel: text(i.channel), at: text(i.at), reference: text(i.reference), person: text(i.person), title: text(i.title) },
  };
}
