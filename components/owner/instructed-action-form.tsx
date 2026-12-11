"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { ErrorLine, InstructionFields } from "@/components/launch/instruction-fields";
import type { OwnerEditState } from "@/lib/owner/page-edit-actions";

type Action = (state: OwnerEditState, fd: FormData) => Promise<OwnerEditState>;

/**
 * One owner action taken on the customer's instruction, with nothing else to fill in (removing a document from a
 * machine's page): the instruction and one button. Inline error, pending label, no toasts.
 */
export function InstructedActionForm({
  action,
  submitLabel,
  pendingLabel,
  intro,
}: {
  action: Action;
  submitLabel: string;
  pendingLabel: string;
  intro?: string;
}) {
  const [state, formAction, pending] = useActionState<OwnerEditState, FormData>(action, {});
  return (
    <form action={formAction} className="flex max-w-xl flex-col gap-3">
      {intro ? <p className="text-sm text-muted-foreground">{intro}</p> : null}
      <ErrorLine error={state.error} />
      <InstructionFields withPerson />
      <Button type="submit" variant="destructive" disabled={pending} className="self-start">
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
