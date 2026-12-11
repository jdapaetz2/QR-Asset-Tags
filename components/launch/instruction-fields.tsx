"use client";

import { useState } from "react";

import { channelLabel, INSTRUCTION_CHANNELS } from "@/lib/launch/view";

// The owner's record of how the customer gave an instruction (E5A), shared by the launch review's owner forms and the
// owner's page editor. lib/launch/instruction.ts reads it on the server. Text fields are controlled, so a refused
// submission keeps what was typed (React resets uncontrolled fields).

export const inputClass =
  "min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

export function ErrorLine({ error }: { error?: string }) {
  return error ? (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

/** A controlled text value that survives a refused submission. */
export function useText(initial = "") {
  const [value, setValue] = useState(initial);
  return { value, onChange: (e: { target: { value: string } }) => setValue(e.target.value) };
}

/** Today's date in the browser's own calendar, for the instruction date. */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The owner's record of how the customer gave the instruction: who and their title (when asked), how, when, a reference. */
export function InstructionFields({ withPerson }: { withPerson: boolean }) {
  const person = useText();
  const personTitle = useText();
  const channel = useText("email");
  const at = useText(today());
  const reference = useText();
  return (
    <fieldset className="flex flex-col gap-3 rounded-md border border-iron-200 p-3">
      <legend className="px-1 text-sm font-medium">How the customer gave this instruction</legend>
      {withPerson ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Their name">
            <input name="person" required maxLength={120} autoComplete="off" className={inputClass} {...person} />
          </Field>
          <Field label="Their title">
            <input name="person_title" required maxLength={120} autoComplete="off" className={inputClass} {...personTitle} />
          </Field>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="How">
          <select name="channel" required className={inputClass} {...channel}>
            {INSTRUCTION_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {sentence(channelLabel(c))}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Date">
          <input name="at" type="date" required className={inputClass} {...at} />
        </Field>
        <Field label="Reference" hint="Optional. An email subject or a note.">
          <input name="reference" maxLength={300} autoComplete="off" className={inputClass} {...reference} />
        </Field>
      </div>
    </fieldset>
  );
}
