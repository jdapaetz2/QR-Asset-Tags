import Link from "next/link";
import { notFound } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/roles";
import { isUuid } from "@/lib/storage/direct-upload";
import { sanitizeSearch } from "@/lib/assets/list";
import { machineState, machineStateLabel, machineStateTone } from "@/lib/owner/page-edit";
import { OwnerOrgSubnav } from "@/components/owner/org-subnav";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { AssetCodeChip } from "@/components/ui/asset-code-chip";

// The customer's machines, for the platform owner (after E5B, 2026-12-11): each one's state, its draft preview, and
// the page editor Mulemark uses on the customer's instruction. Read through the owner's own row-level access, always
// filtered by the organization in the URL. Nothing here writes.
export const dynamic = "force-dynamic";

const LIMIT = 200;

type MachineRow = {
  id: string;
  asset_code: string;
  asset_name: string;
  make: string | null;
  model: string | null;
  public_status: string;
  archived_at: string | null;
};

export default async function OwnerMachinesPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireRole(ROLES.PLATFORM_OWNER);
  const { organizationId } = await params;
  if (!isUuid(organizationId)) notFound();
  const sp = await searchParams;
  const raw = Array.isArray(sp.q) ? sp.q[0] : sp.q;
  const search = sanitizeSearch(raw ?? "");

  const supabase = await createClient();
  const { data: org } = await supabase.from("organizations").select("id, name, plan_key").eq("id", organizationId).maybeSingle();
  if (!org) notFound();

  let query = supabase
    .from("assets")
    .select("id, asset_code, asset_name, make, model, public_status, archived_at")
    .eq("organization_id", organizationId)
    .order("asset_code", { ascending: true })
    .limit(LIMIT + 1);
  if (search) query = query.or(`asset_code.ilike.*${search}*,asset_name.ilike.*${search}*`);
  const [{ data: rows }, { data: holds }] = await Promise.all([
    query,
    supabase.from("launch_holds").select("asset_id").eq("organization_id", organizationId).is("released_at", null),
  ]);
  const all = (rows ?? []) as MachineRow[];
  const machines = all.slice(0, LIMIT);
  const held = new Set(((holds ?? []) as { asset_id: string }[]).map((h) => h.asset_id));
  const base = `/owner/organizations/${organizationId}`;
  const showcase = org.plan_key === "demo";

  return (
    <div className="flex flex-col gap-6">
      <OwnerOrgSubnav orgId={organizationId} orgName={org.name} active="machines" />
      <PageHeader
        title="Machines"
        description={
          showcase
            ? "The showcase organization's pages come from the reviewed showcase dataset: preview only."
            : "Preview a machine's page, or change it when the customer asks. Every change is recorded with their instruction."
        }
      />

      <form method="get" className="flex max-w-md items-center gap-2" role="search">
        <label htmlFor="machine-filter" className="sr-only">
          Filter by unit number or name
        </label>
        <input
          id="machine-filter"
          name="q"
          defaultValue={raw ?? ""}
          placeholder="Unit number or name"
          className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <button type="submit" className="min-h-11 rounded-md border px-3 text-sm hover:bg-accent">
          Filter
        </button>
      </form>

      {machines.length === 0 ? (
        <EmptyState
          title={search ? "No machine matches that filter" : "No machines yet"}
          description={search ? "Try part of the unit number or the name." : "Machines appear here once the onboarding batch drafts them."}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="border-b bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Unit</th>
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Model</th>
                <th className="px-4 py-2 font-medium">State</th>
                <th className="px-4 py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {machines.map((m) => {
                const state = machineState({ archived_at: m.archived_at, public_status: m.public_status, held: held.has(m.id) });
                return (
                  <tr key={m.id} className="border-b last:border-0" data-testid="owner-machine-row">
                    <td className="px-4 py-2">
                      <AssetCodeChip code={m.asset_code} />
                    </td>
                    <td className="px-4 py-2 font-medium">{m.asset_name}</td>
                    <td className="px-4 py-2 text-muted-foreground">{[m.make, m.model].filter(Boolean).join(" ") || "—"}</td>
                    <td className="px-4 py-2">
                      <Badge tone={machineStateTone(state)}>{machineStateLabel(state)}</Badge>
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex items-center justify-end gap-3">
                        <Link className="underline-offset-4 hover:underline" href={`${base}/assets/${m.id}/preview`}>
                          Preview<span className="sr-only"> {m.asset_code}</span>
                        </Link>
                        {showcase ? null : (
                          <Link className="underline-offset-4 hover:underline" href={`${base}/assets/${m.id}/edit`}>
                            Edit<span className="sr-only"> {m.asset_code}</span>
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {all.length > LIMIT ? (
        <p className="text-sm text-muted-foreground">Showing the first {LIMIT}. Filter by unit number or name to find the others.</p>
      ) : null}
    </div>
  );
}
