"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { PrimaryButton } from "@/components/ui/primary-button";
import type { LaunchActionState } from "@/lib/launch/actions";
import { ackWithTitle, channelLabel, INSTRUCTION_CHANNELS } from "@/lib/launch/view";

// Engineering Phase E5A: the launch review's forms. The server action is bound by the page (version id, and for the
// approval the content hash on screen); the database checks everything again. Inline errors, pending labels, no toasts.
// Text fields are controlled, so a refused submission keeps what was typed (React resets uncontrolled fields).

type Action = (state: LaunchActionState, fd: FormData) => Promise<LaunchActionState>;

const inputClass =
  "min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function ErrorLine({ error }: { error?: string }) {
  return error ? (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

/** A controlled text value that survives a refused submission. */
function useText(initial = "") {
  const [value, setValue] = useState(initial);
  return { value, onChange: (e: { target: { value: string } }) => setValue(e.target.value) };
}

/** Today's date in the browser's own calendar, for the instruction date. */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The owner's record of how the customer gave the instruction. */
function InstructionFields({ withPerson }: { withPerson: boolean }) {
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

/**
 * Approve exactly the version on screen: the full wording (the title fills in as it is typed; the server renders the
 * stored text), one tick, the name and the title. The owner's variant records who approved at the customer and how.
 */
export function ApprovalForm({
  action,
  ackText,
  ackVersion,
  label,
  onInstruction = false,
}: {
  action: Action;
  ackText: string;
  ackVersion: string;
  label: string;
  onInstruction?: boolean;
}) {
  const [state, formAction, pending] = useActionState<LaunchActionState, FormData>(action, {});
  const name = useText();
  const title = useText();
  const [checked, setChecked] = useState(false);

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <div className="rounded-md border border-iron-200 bg-bone-50 p-4">
        <p className="mb-2 text-xs text-iron-600">
          Approval wording <span className="font-mono">{ackVersion}</span>
        </p>
        <div className="flex flex-col gap-3 text-sm leading-relaxed" data-testid="launch-ack-text">
          {ackWithTitle(ackText, title.value)
            .split("\n\n")
            .map((p, i) => (
              <p key={i}>{p}</p>
            ))}
        </div>
      </div>

      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="checked"
          required
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-0.5 size-5 shrink-0"
        />
        <span>
          {onInstruction
            ? "The customer told us they checked one page for each model and the list of machines."
            : "I checked one page for each model and the list of machines."}
        </span>
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={onInstruction ? "Who approved at the customer" : "Your name"}>
          <input name="name" required maxLength={120} autoComplete={onInstruction ? "off" : "name"} className={inputClass} {...name} />
        </Field>
        <Field label={onInstruction ? "Their title" : "Your title"}>
          <input
            name="title"
            required
            maxLength={120}
            autoComplete={onInstruction ? "off" : "organization-title"}
            className={inputClass}
            {...title}
          />
        </Field>
      </div>

      {onInstruction ? <InstructionFields withPerson={false} /> : null}

      <ErrorLine error={state.error} />
      <div>
        <PrimaryButton type="submit" disabled={pending} aria-busy={pending} className="h-11 sm:h-[30px]">
          {pending ? "Approving…" : onInstruction ? `Record approval of ${label}` : `Approve ${label}`}
        </PrimaryButton>
      </div>
    </form>
  );
}

/** Ask for changes once: what should change, and optionally which models it concerns. */
export function ChangesForm({
  action,
  groups,
  onInstruction = false,
}: {
  action: Action;
  groups: { key: string; label: string }[];
  onInstruction?: boolean;
}) {
  const [state, formAction, pending] = useActionState<LaunchActionState, FormData>(action, {});
  const changes = useText();
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <Field label={onInstruction ? "What the customer asked to change" : "What should change?"}>
        <textarea name="changes" required rows={4} maxLength={4000} className={inputClass} {...changes} />
      </Field>
      {groups.length > 1 ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">Which models? (optional)</legend>
          {groups.map((g) => (
            <label key={g.key} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                name="groups"
                value={g.key}
                checked={chosen.includes(g.key)}
                onChange={(e) => setChosen((c) => (e.target.checked ? [...c, g.key] : c.filter((k) => k !== g.key)))}
                className="size-5 shrink-0"
              />
              <span>{g.label}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {onInstruction ? <InstructionFields withPerson /> : null}
      <ErrorLine error={state.error} />
      <div>
        <Button type="submit" variant="outline" disabled={pending} aria-busy={pending} className="min-h-11 sm:min-h-9">
          {pending ? "Sending…" : onInstruction ? "Record the changes asked for" : "Ask for changes"}
        </Button>
      </div>
    </form>
  );
}

/** Withdraw an approval before the release starts. A new version is then needed. */
export function WithdrawForm({ action, onInstruction = false }: { action: Action; onInstruction?: boolean }) {
  const [state, formAction, pending] = useActionState<LaunchActionState, FormData>(action, {});
  const reason = useText();
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <Field label={onInstruction ? "Why the customer withdrew it" : "Why are you withdrawing it?"}>
        <textarea name="reason" required rows={3} maxLength={2000} className={inputClass} {...reason} />
      </Field>
      {onInstruction ? <InstructionFields withPerson /> : null}
      <ErrorLine error={state.error} />
      <div>
        <Button
          type="submit"
          variant="outline"
          disabled={pending}
          aria-busy={pending}
          className="min-h-11 border-destructive/40 text-destructive hover:bg-destructive/10 sm:min-h-9"
          onClick={(e) => {
            if (!window.confirm("Withdraw the approval? A new version will be needed before anything goes live.")) e.preventDefault();
          }}
        >
          {pending ? "Withdrawing…" : onInstruction ? "Record the withdrawal" : "Withdraw approval"}
        </Button>
      </div>
    </form>
  );
}
