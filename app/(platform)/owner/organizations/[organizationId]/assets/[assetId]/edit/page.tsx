import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { instructionLine } from "@/lib/launch/view";
import { loadOwnerMachine, loadPageEditHistory } from "@/lib/owner/machine";
import {
  afterSaveNotice,
  DONE_WORDS,
  machineStateLabel,
  machineStateTone,
  SHOWCASE_REFUSAL,
  type PageEditChange,
} from "@/lib/owner/page-edit";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Badge } from "@/components/ui/badge";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";
import { RelativeTime } from "@/components/relative-time";

// Mulemark changes one machine's page on the customer's instruction (after E5B, 2026-12-11): what happens after a save,
// the three things that can change, and every earlier change with the instruction it was made on. Owner only, always
// filtered by the organization in the URL (lib/owner/machine.ts); the saves are lib/owner/page-edit-actions.ts.
export const dynamic = "force-dynamic";

export default async function OwnerMachineEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string; assetId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId, assetId } = await params;
  const supabase = await createClient();
  const machine = await loadOwnerMachine(supabase, organizationId, assetId);
  if (!machine) notFound();
  const sp = await searchParams;
  const doneKey = (Array.isArray(sp.done) ? sp.done[0] : sp.done) as PageEditChange | undefined;
  const done = doneKey && doneKey in DONE_WORDS ? DONE_WORDS[doneKey] : null;
  const history = await loadPageEditHistory(supabase, organizationId, assetId);
  const base = `/owner/organizations/${organizationId}/assets/${assetId}`;
  const { asset } = machine;

  const parts = [
    { href: `${base}/edit/text`, label: "Page text", hint: "The headline and the six sections renters read." },
    { href: `${base}/edit/photo`, label: "Photo and return checklist", hint: "The cover photo, and the checklist renters fill in when they return it." },
    { href: `${base}/edit/documents`, label: "Documents", hint: "Add a file or a link, change a title, type or who sees it, or remove one." },
  ];

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={machine.org.name} active="machines" />
      <PageHeader
        title="Change this machine's page"
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AssetCodeChip code={asset.asset_code} />
            <span>{asset.asset_name}</span>
            <Badge tone={machineStateTone(machine.state)}>{machineStateLabel(machine.state)}</Badge>
          </span>
        }
        actions={
          <Link className="text-sm underline-offset-4 hover:underline" href={`${base}/preview`}>
            Preview the page
          </Link>
        }
      />

      {done ? (
        <p role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-sm">
          {done}
        </p>
      ) : null}

      {machine.showcase ? (
        <p className="max-w-prose text-sm text-muted-foreground">{SHOWCASE_REFUSAL}</p>
      ) : (
        <>
          <p
            data-testid="after-save-notice"
            className="max-w-prose rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-muted-foreground"
          >
            {afterSaveNotice(machine.state)}
          </p>
          <SectionCard
            title="What to change"
            description="Make only the changes the customer asked for. Each save asks who asked and how, and is recorded below."
          >
            <ul className="flex flex-col divide-y">
              {parts.map((p) => (
                <li key={p.href} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
                  <Link className="font-medium underline-offset-4 hover:underline" href={p.href}>
                    {p.label}
                  </Link>
                  <span className="text-sm text-muted-foreground">{p.hint}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              The name, unit number, make, model, serial number, year and support contacts change through the onboarding
              batch (its --update option), so the batch keeps them.
            </p>
          </SectionCard>
        </>
      )}

      <SectionCard title="Changes Mulemark made" description="Newest first. The customer's own changes aren't listed here.">
        {history.length ? (
          <ul className="flex flex-col gap-3 text-sm" data-testid="page-edit-history">
            {history.map((r, i) => (
              <li key={`${r.created_at}-${i}`} className="flex flex-col gap-0.5">
                <span className="font-medium">{r.summary}</span>
                <span className="text-muted-foreground">
                  Asked by {instructionLine(r.instruction)}. Recorded by {r.recorded_by ?? "Mulemark"},{" "}
                  <RelativeTime value={r.created_at} />.
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">None yet.</p>
        )}
      </SectionCard>
    </div>
  );
}
