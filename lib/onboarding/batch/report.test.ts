import { describe, expect, it } from "vitest";

import { pacificDay, reportHtml, type LedgerItem } from "@/lib/onboarding/batch/report";
import { PLAN_SCHEMA, type BatchPlan, type PlannedAsset, type Reason } from "@/lib/onboarding/batch/types";

// Engineering Phase E5B (cold read) — the batch report. Every page starts as its category's template, so each machine
// carries the red "page-seeded" item until its model group is reviewed; the review is where a person checks that text,
// and `launch` counts it. Once the review is recorded the report shows the item as accepted there, not as a blocker.
// Dates read as the operator's calendar has them (Pacific Time), like Day 0 and the target.

const ORG = "11111111-1111-4111-8111-111111111111";
const SEEDED: Reason = {
  level: "model",
  code: "page-seeded",
  severity: "blocker",
  who: "mulemark",
  message: "00101: the page text is a category template (draft text only).",
  action: "Prepare the page from the manual and the customer's rules, then review it.",
};

function plan(): BatchPlan {
  const asset: PlannedAsset = {
    item_key: "asset:00101",
    code: "00101",
    code_key: "00101",
    model_key: "bigtex.35sa",
    action: "create",
    target_id: "id-00101",
    values: { asset_name: "Trailer 00101" },
    page: null,
    cover: null,
    tag: { kind: "new" },
    updates: {},
    review_state: "MULEMARK_REVIEW",
    reasons: [SEEDED],
    source_ref: {},
  };
  return {
    schema: PLAN_SCHEMA,
    target: "local",
    organization: { id: ORG, slug: "synthetic", name: "Synthetic Rentals" },
    intake_ref: "synthetic/batch-1",
    package_sha256: "0".repeat(64),
    commit: null,
    policy: { forceDraft: true, chunkSize: 25 },
    assets: [asset],
    models: [{ item_key: "model:bigtex.35sa", model_key: "bigtex.35sa", make: "Big Tex", model: "35SA", configuration: null, asset_codes: ["00101"], manual: { kind: "none" }, review_state: "MULEMARK_REVIEW", reasons: [] }],
    documents: [],
    tags: { requested: 1, limit: null, covered: 0, remaining: null, shortfall: 0 },
    new_categories: [],
    organization_reasons: [],
    review_state: "MULEMARK_REVIEW",
    counts: {},
  };
}

const html = (items?: Map<string, LedgerItem>, extra: Partial<Parameters<typeof reportHtml>[0]> = {}) =>
  reportHtml({ plan: plan(), planSha: "a".repeat(64), company: "Synthetic Rentals", packageVersion: 1, generatedAt: "2026-12-09T18:00:00Z", reviewBaseUrl: null, items, ...extra });

describe("the batch report", () => {
  it("shows the template-text item as a blocker until the group is reviewed, then as accepted at the review", () => {
    const before = html();
    expect(before).toContain("<b>Blocker</b> · ");
    expect(before).toContain("the page text is a category template");

    // Reviewed at 6:30 PM Pacific on December 4: already December 5 in UTC.
    const review = { item_key: "model:bigtex.35sa", kind: "model", status: "done", last_error: null, result: { review: { reviewer: "Josh", at: "2026-12-05T02:30:00Z" } } };
    const after = html(new Map([[review.item_key, review]]));
    expect(after).toContain('<li class="done"><b>Accepted at the group review</b> (Josh): 00101: the page text is a category template (draft text only).</li>');
    expect(after).not.toContain("<b>Blocker</b>");
    expect(after).toContain("Reviewed by Josh on 2026-12-04");
  });

  it("says where a carried review came from, and what changed in a group that wasn't carried", () => {
    const carried = {
      item_key: "model:bigtex.35sa",
      kind: "model",
      status: "done",
      last_error: null,
      result: { review: { reviewer: "Josh", at: "2026-12-05T02:30:00Z", plan_version: 1, batch_version: 1, carried: { at: "2026-12-09T18:00:00Z", from_batch_version: 1 } } },
    };
    expect(html(new Map([[carried.item_key, carried]]))).toContain("Reviewed by Josh on 2026-12-04 (carried from plan v1)");
    const changed = { ...carried, result: { changed_since: { since: "plan v1", changes: ["manual"] } } };
    expect(html(new Map([[changed.item_key, changed]]))).toContain("<b>Not reviewed yet</b>: manual changed since plan v1 (run review)");
  });

  it("names the plan's package version, no phase names, and the customer's waiting hours from the CALL SHEET", () => {
    const page = html(undefined, { packageVersion: 4, timeline: { dates: [], runs: [], wait_hours: 1.5 } });
    expect(page).toContain("package v4 ");
    expect(page).not.toMatch(/\(E\d[A-Z]?\)/);
    expect(page).toContain("Hours waiting on the customer (CALL SHEET): 1.5, which pause the target.");
    expect(html(undefined, { timeline: { dates: [], runs: [], wait_hours: null } })).toContain("Hours waiting on the customer (CALL SHEET): none typed.");
  });

  it("dates in Pacific Time; a date-only value stays, anything else is shown as given", () => {
    expect(pacificDay("2026-12-05T02:30:00Z")).toBe("2026-12-04");
    expect(pacificDay("2026-12-05T20:00:00Z")).toBe("2026-12-05");
    expect(pacificDay("2026-12-18")).toBe("2026-12-18");
    expect(pacificDay("not a date")).toBe("not a date");
    expect(pacificDay("2026-13-45T00:00:00Z")).toBe("2026-13-45");
    expect(pacificDay(null)).toBe("");
  });
});
