import { describe, expect, it } from "vitest";

import {
  carrySummary,
  changesPhrase,
  decideCarry,
  groupChanges,
  groupFingerprint,
  reviewedIn,
  type EarlierReview,
  type GroupReview,
} from "@/lib/onboarding/batch/carry";
import { PLAN_SCHEMA, type BatchPlan, type ManualPlan, type PlannedAsset, type PlannedModel } from "@/lib/onboarding/batch/types";

const ORG = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-11T18:00:00.000Z";

function manual(over: { sha256?: string; title?: string; visibility?: "public" | "private"; retrieved_at?: string; package_path?: string } = {}): ManualPlan {
  const sha = over.sha256 ?? "a".repeat(64);
  return {
    kind: "hosted",
    entry: {
      entry_id: "onb-kubota-kx040",
      scope: "tenant",
      delivery: "hosted",
      file: { package_path: over.package_path ?? "v1/inbox/Model documents/KX040/manual.pdf", sha256: sha, bytes: 1000, content_type: "application/pdf" },
      revision: { manufacturer: "Kubota", model: "KX040", title: over.title ?? "KX040 operator's manual", retrieved_at: over.retrieved_at ?? "2026-12-01T00:00:00Z", redistribution: "public-host", rights_status: "customer-supplied" },
    },
    ingest_key: `key-${over.retrieved_at ?? "1"}`,
    package_path: over.package_path ?? "v1/inbox/Model documents/KX040/manual.pdf",
    sha256: sha,
    bytes: 1000,
    content_type: "application/pdf",
    visibility: over.visibility ?? "public",
  };
}

function machine(code: string, modelKey = "kubota-kx040", over: Partial<PlannedAsset> = {}): PlannedAsset {
  return {
    item_key: `asset:${code}`,
    code,
    code_key: code,
    model_key: modelKey,
    action: "create",
    target_id: `id-${code}`,
    values: { asset_code: code, asset_name: `Excavator ${code}`, category: "Excavators", make: "Kubota", model: "KX040", serial_number: `SN-${code}`, year: 2019, support_phone_override: null },
    page: {
      item_key: `page:${code}`,
      target_id: `page-${code}`,
      template_key: "excavator",
      values: { asset_id: `id-${code}`, organization_id: ORG, headline: "Compact excavator", quick_start_text: "Walk around first.", is_published: false },
    },
    cover: { item_key: `cover:${code}`, package_path: `v1/inbox/Machine photos/${code}.jpg`, sha256: `${code}`.padEnd(64, "0"), bytes: 2000 },
    tag: { kind: "new" },
    updates: {},
    review_state: "READY",
    reasons: [],
    source_ref: {},
    ...over,
  };
}

function group(key: string, over: Partial<PlannedModel> = {}): PlannedModel {
  return { item_key: `model:${key}`, model_key: key, make: "Kubota", model: "KX040", configuration: null, asset_codes: [], manual: manual(), review_state: "READY", reasons: [], ...over };
}

function plan(assets: PlannedAsset[], models: PlannedModel[] = [group("kubota-kx040")]): BatchPlan {
  return {
    schema: PLAN_SCHEMA,
    target: "local",
    organization: { id: ORG, slug: "synthetic", name: "Synthetic Rentals" },
    intake_ref: "synthetic/batch-1",
    package_sha256: "0".repeat(64),
    commit: null,
    policy: { forceDraft: true, chunkSize: 25 },
    assets,
    models,
    documents: [],
    tags: { requested: 0, limit: null, covered: 0, remaining: null, shortfall: 0 },
    new_categories: [],
    organization_reasons: [],
    review_state: "READY",
    counts: {},
  };
}

const V1 = plan([machine("KX-1"), machine("KX-2")]);
const codeOf = (key: string) => key.replace(/^asset:/, "");

/** The group's review as `review --approve` stores it on plan v1 (batch v1). */
function reviewOn(p: BatchPlan, over: Partial<GroupReview> = {}): GroupReview {
  return { reviewer: "Jordan Reviewer", note: null, at: "2026-12-10T17:30:00.000Z", fingerprint: groupFingerprint(p, p.models[0]), plan_version: 1, batch_version: 1, ...over };
}

const earlier = (review: unknown, batch_version = 1, batch_status = "applied"): EarlierReview => ({ batch_version, batch_status, review });

function decide(next: BatchPlan, from: EarlierReview[] = [earlier(reviewOn(V1))]) {
  return decideCarry(groupFingerprint(next, next.models[0]), from, codeOf, AT);
}

describe("groupFingerprint and decideCarry", () => {
  it("carries the review when the group's content is the same, from a new package version", () => {
    // A new package: other paths and another date on the manual (so another revision key), same files and words.
    const v2 = plan(
      [
        machine("KX-1", "kubota-kx040", { cover: { item_key: "cover:KX-1", package_path: "v2/inbox/Machine photos/KX-1.jpg", sha256: "KX-1".padEnd(64, "0"), bytes: 2000 } }),
        machine("KX-2"),
      ],
      [group("kubota-kx040", { manual: manual({ retrieved_at: "2026-12-09T00:00:00Z", package_path: "v2/inbox/Model documents/KX040/manual.pdf" }) })]
    );
    const d = decide(v2);
    expect(d.kind).toBe("carry");
  });

  it("keeps the original reviewer, date and plan, and adds where it was carried from", () => {
    const d = decide(plan([machine("KX-1"), machine("KX-2")]));
    if (d.kind !== "carry") throw new Error(`expected a carry, got ${d.kind}`);
    expect(d.from).toBe("plan v1");
    expect(d.review).toMatchObject({ reviewer: "Jordan Reviewer", at: "2026-12-10T17:30:00.000Z", plan_version: 1, batch_version: 1, carried: { at: AT, from_batch_version: 1 } });
  });

  it("a changed manual file, title or visibility is reviewed again", () => {
    for (const changed of [manual({ sha256: "b".repeat(64) }), manual({ title: "KX040 service manual" }), manual({ visibility: "private" })]) {
      const d = decide(plan([machine("KX-1"), machine("KX-2")], [group("kubota-kx040", { manual: changed })]));
      expect(d).toEqual({ kind: "changed", since: "plan v1", changes: ["manual"] });
    }
  });

  it("a changed manual link is reviewed again", () => {
    const link = (url: string): ManualPlan => ({ kind: "link", entry: { entry_id: "onb-kubota-kx040", revision: { title: "Manual", source_url: url } }, ingest_key: url, url, visibility: "public" });
    const before = plan([machine("KX-1")], [group("kubota-kx040", { manual: link("https://dead.invalid/manual.pdf") })]);
    const after = plan([machine("KX-1")], [group("kubota-kx040", { manual: link("https://maker.example/manual.pdf") })]);
    expect(decide(after, [earlier(reviewOn(before))])).toEqual({ kind: "changed", since: "plan v1", changes: ["manual"] });
  });

  it("a changed photo, page text or renter-visible field names the machine", () => {
    const photo = decide(plan([machine("KX-1", "kubota-kx040", { cover: { item_key: "cover:KX-1", package_path: "p", sha256: "c".repeat(64), bytes: 1 } }), machine("KX-2")]));
    expect(photo).toEqual({ kind: "changed", since: "plan v1", changes: ["KX-1 photo"] });

    const base = machine("KX-2");
    const text = decide(plan([machine("KX-1"), machine("KX-2", "kubota-kx040", { page: { ...base.page!, values: { ...base.page!.values, quick_start_text: "Check the hitch pin." } } })]));
    expect(text).toEqual({ kind: "changed", since: "plan v1", changes: ["KX-2 page text"] });

    const name = decide(plan([machine("KX-1", "kubota-kx040", { values: { ...machine("KX-1").values, asset_name: "Mini excavator KX-1" } }), machine("KX-2")]));
    expect(name).toEqual({ kind: "changed", since: "plan v1", changes: ["KX-1 details"] });

    const contact = decide(plan([machine("KX-1", "kubota-kx040", { values: { ...machine("KX-1").values, support_phone_override: "604-555-0100" } }), machine("KX-2")]));
    expect(contact).toEqual({ kind: "changed", since: "plan v1", changes: ["KX-1 details"] });
  });

  it("a machine added to or removed from the group is reviewed again", () => {
    expect(decide(plan([machine("KX-1"), machine("KX-2"), machine("KX-3")]))).toMatchObject({ kind: "changed", changes: ["the machines in it"] });
    expect(decide(plan([machine("KX-1")]))).toMatchObject({ kind: "changed", changes: ["the machines in it"] });
  });

  it("a corrected serial number, year or tag choice still carries (renters never see them)", () => {
    const v2 = plan([machine("KX-1", "kubota-kx040", { values: { ...machine("KX-1").values, serial_number: "SN-CORRECTED", year: 2021 }, tag: { kind: "none" } }), machine("KX-2")]);
    expect(decide(v2).kind).toBe("carry");
  });

  it("another group's change has no effect", () => {
    const two = (otherSha: string) =>
      plan(
        [machine("KX-1"), machine("KX-2"), machine("TB-1", "takeuchi-tb216", { values: { ...machine("TB-1").values, model: "TB216" } })],
        [group("kubota-kx040"), group("takeuchi-tb216", { model: "TB216", manual: manual({ sha256: otherSha }) })]
      );
    const v1 = two("d".repeat(64));
    const v2 = two("e".repeat(64));
    const kx = (p: BatchPlan) => groupFingerprint(p, p.models[0]);
    const tb = (p: BatchPlan) => groupFingerprint(p, p.models[1]);
    expect(groupChanges(kx(v1), kx(v2), codeOf)).toEqual([]);
    expect(groupChanges(tb(v1), tb(v2), codeOf)).toEqual(["manual"]);
  });

  it("a machine that went live since counts as unchanged (a batch writes nothing renters see to it)", () => {
    const live = machine("KX-1", "kubota-kx040", {
      cover: null,
      tag: { kind: "none" },
      reasons: [{ level: "row", code: "machine-live", severity: "warning", who: null, message: "KX-1 is already live" }],
    });
    expect(decide(plan([live, machine("KX-2")])).kind).toBe("carry");
    // The other way round (live when reviewed, written to now) is reviewed again.
    const liveBefore = plan([live, machine("KX-2")]);
    expect(decide(plan([machine("KX-1"), machine("KX-2")]), [earlier(reviewOn(liveBefore))])).toMatchObject({ kind: "changed", changes: ["KX-1 no longer live"] });
  });

  it("never carries from a rolled-back version", () => {
    expect(decide(V1, [earlier(reviewOn(V1), 1, "rolled_back")])).toEqual({ kind: "none" });
    // An older version that wasn't rolled back still counts.
    const d = decide(V1, [earlier(reviewOn(V1, { plan_version: 2, batch_version: 2 }), 2, "rolled_back"), earlier(reviewOn(V1), 1, "applied")]);
    expect(d).toMatchObject({ kind: "carry", from: "plan v1" });
  });

  it("never carries a review recorded without a fingerprint (before reviews carried)", () => {
    expect(decide(V1, [earlier({ reviewer: "Jordan Reviewer", note: null, at: "2026-12-04T10:00:00Z" })])).toEqual({ kind: "none" });
    // Not even when an older review has one: the newest review decides.
    expect(decide(V1, [earlier({ reviewer: "Jordan Reviewer", note: null, at: "2026-12-05T10:00:00Z" }, 2), earlier(reviewOn(V1), 1)])).toEqual({ kind: "none" });
  });

  it("the newest review decides: content that matched an older review but not the newest is reviewed again", () => {
    const v2 = plan([machine("KX-1"), machine("KX-2")], [group("kubota-kx040", { manual: manual({ sha256: "f".repeat(64) }) })]);
    const d = decide(V1, [earlier(reviewOn(v2, { plan_version: 2, batch_version: 2 }), 2), earlier(reviewOn(V1), 1)]);
    expect(d).toEqual({ kind: "changed", since: "plan v2", changes: ["manual"] });
  });

  it("a carried review carries again, still naming the plan a person reviewed", () => {
    const first = decide(plan([machine("KX-1"), machine("KX-2")]));
    if (first.kind !== "carry") throw new Error("expected a carry");
    const again = decideCarry(groupFingerprint(V1, V1.models[0]), [earlier(first.review, 2), earlier(reviewOn(V1), 1)], codeOf, AT);
    expect(again).toMatchObject({ kind: "carry", from: "plan v1", review: { reviewer: "Jordan Reviewer", carried: { from_batch_version: 2 } } });
  });

  it("no earlier review: nothing to carry", () => {
    expect(decide(V1, [])).toEqual({ kind: "none" });
    expect(decide(V1, [earlier(null, 1)])).toEqual({ kind: "none" });
  });
});

describe("the operator's words", () => {
  it("apply's summary names the plans and the groups to review again", () => {
    const lines = carrySummary({
      carried: Array.from({ length: 8 }, (_, i) => ({ model_key: `group-${i + 1}`, from: "plan v1" })),
      changed: [
        { model_key: "KUB-KX040", since: "plan v1", changes: ["manual"] },
        { model_key: "CAT-301", since: "plan v1", changes: ["CT-1 photo", "CT-2 photo"] },
      ],
      unreviewed: ["TAK-TB216"],
    });
    expect(lines).toEqual([
      "Carried 8 group reviews from plan v1 (nothing in those groups changed).",
      "Review again: KUB-KX040 (manual changed since plan v1), CAT-301 (CT-1 photo and CT-2 photo changed since plan v1).",
      "Not reviewed yet: TAK-TB216.",
    ]);
    expect(carrySummary({ carried: [{ model_key: "a", from: "plan v2" }, { model_key: "b", from: "plan v1" }], changed: [], unreviewed: [] })).toEqual([
      "Carried 2 group reviews from plan v2 and plan v1 (nothing in those groups changed).",
    ]);
    expect(carrySummary({ carried: [{ model_key: "a", from: "plan v1" }], changed: [], unreviewed: [] })).toEqual(["Carried 1 group review from plan v1 (nothing in that group changed)."]);
    // A first plan, or a resumed apply: no earlier review involved, so nothing to say.
    expect(carrySummary({ carried: [], changed: [], unreviewed: ["a", "b"] })).toEqual([]);
  });

  it("long change lists stay short", () => {
    expect(changesPhrase(["A photo", "B photo", "C photo", "D photo", "E photo"])).toBe("A photo, B photo, C photo and 2 more changed");
    expect(changesPhrase(["manual"])).toBe("manual changed");
  });

  it("names the plan a review was made on", () => {
    expect(reviewedIn({ plan_version: 3, batch_version: 4 })).toBe("plan v3");
    expect(reviewedIn({ plan_version: null, batch_version: 4 })).toBe("batch v4");
    expect(reviewedIn({})).toBe("an earlier plan");
  });
});
