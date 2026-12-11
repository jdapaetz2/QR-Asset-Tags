/**
 * How the customer instructed Mulemark: the channel, the date and an optional reference, plus who and their title when
 * asked for. Read from the owner's forms (components/launch/instruction-fields.tsx): the launch review's owner actions
 * (E5A, lib/launch/actions.ts) and the owner's page editor (lib/owner/page-edit-actions.ts). Pure.
 */
import { INSTRUCTION_CHANNELS } from "./view";

export type InstructionValue = { channel: string; at: string; reference?: string; person?: string; title?: string };

const field = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

/** The instruction on the form, or the first thing missing, in words for the form's error line. */
export function readInstruction(fd: FormData, withPerson: boolean): { value: InstructionValue } | { error: string } {
  const channel = field(fd, "channel");
  if (!(INSTRUCTION_CHANNELS as readonly string[]).includes(channel)) return { error: "Choose how the customer gave the instruction." };
  const at = field(fd, "at");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) return { error: "Enter the date the customer gave the instruction." };
  const value: InstructionValue = { channel, at };
  const reference = field(fd, "reference");
  if (reference) value.reference = reference.slice(0, 300);
  if (withPerson) {
    const person = field(fd, "person");
    const title = field(fd, "person_title");
    if (!person || !title) return { error: "Enter who at the customer gave the instruction, and their title." };
    value.person = person.slice(0, 120);
    value.title = title.slice(0, 120);
  }
  return { value };
}
