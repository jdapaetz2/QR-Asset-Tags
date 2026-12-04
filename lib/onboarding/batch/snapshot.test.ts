import { describe, expect, it } from "vitest";

import { loadOrgSnapshot } from "@/lib/onboarding/batch/snapshot";

// The batch reads with the service role, so scoping must be explicit: this fake client records every query and the
// test fails on any query that does not name the organization (or read the shared library's approved revisions).

const ORG = "11111111-1111-4111-8111-111111111111";

type Recorded = { table: string; calls: [string, unknown[]][] };

function recordingClient(rowsFor: (table: string) => unknown[] = () => []) {
  const queries: Recorded[] = [];
  const client = {
    from(table: string) {
      const q: Recorded = { table, calls: [] };
      queries.push(q);
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "order", "range", "in", "limit"]) {
        chain[method] = (...args: unknown[]) => {
          q.calls.push([method, args]);
          return chain;
        };
      }
      chain.maybeSingle = async () => {
        q.calls.push(["maybeSingle", []]);
        return {
          data: { id: ORG, name: "Synthetic Rentals", slug: "synthetic-rentals", status: "active", plan_key: "standard", asset_limit: 100, support_phone: null, support_email: null },
          error: null,
        };
      };
      chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: rowsFor(table), error: null });
      return chain;
    },
  };
  return { client, queries };
}

const has = (q: Recorded, method: string, ...args: unknown[]) =>
  q.calls.some(([m, a]) => m === method && args.every((v, i) => a[i] === v));

describe("loadOrgSnapshot", () => {
  it("scopes every tenant query to the organization", async () => {
    const { client, queries } = recordingClient();
    await loadOrgSnapshot(client as never, ORG);
    expect(queries.length).toBeGreaterThan(8);
    for (const q of queries) {
      const scoped =
        (q.table === "organizations" && has(q, "eq", "id", ORG)) ||
        has(q, "eq", "organization_id", ORG) ||
        (q.table === "content_revisions" && has(q, "eq", "scope", "library") && has(q, "is", "organization_id", null));
      expect(scoped, `${q.table}: ${JSON.stringify(q.calls)}`).toBe(true);
    }
  });

  it("pages through more than 1000 rows", async () => {
    let served = 0;
    const { client, queries } = recordingClient((table) => {
      if (table !== "assets") return [];
      const batch = served === 0 ? 1000 : 3;
      served += 1;
      return Array.from({ length: batch }, (_, i) => ({ id: `a${served}-${i}`, asset_code: `C${i}`, category: "Trailer" }));
    });
    const snapshot = await loadOrgSnapshot(client as never, ORG);
    expect(snapshot.assets).toHaveLength(1003);
    expect(queries.filter((q) => q.table === "assets")).toHaveLength(2);
    expect(snapshot.categories).toEqual(["Trailer"]);
  });

  it("keeps only active custom page templates", async () => {
    const { client } = recordingClient((table) =>
      table === "equipment_page_templates"
        ? [
            { key: "custom_active", is_active: true, headline: "A" },
            { key: "custom_old", is_active: false, headline: "B" },
          ]
        : []
    );
    const snapshot = await loadOrgSnapshot(client as never, ORG);
    expect([...snapshot.orgTemplates.keys()]).toEqual(["custom_active"]);
  });
});
