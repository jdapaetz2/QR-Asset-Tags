import { describe, expect, it } from "vitest";

import { assetIdFor, pageIdFor, uuidV5 } from "@/lib/onboarding/batch/ids";
import { buildPlan, pageTemplateForCategory, UPDATABLE_FIELDS, updateProblems, type ContractManifest, type PlanInputs } from "@/lib/onboarding/batch/plan";
import { machineChecks } from "@/lib/onboarding/batch/report";
import type { OrgSnapshot, SnapshotAsset } from "@/lib/onboarding/batch/snapshot";
import { IMPORT_COLUMNS } from "@/lib/onboarding/import";
import { planHash } from "@/scripts/lib/content-library.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const SHA = (n: number) => n.toString(16).padStart(64, "0");

function csv(rows: Partial<Record<(typeof IMPORT_COLUMNS)[number], string>>[]): string {
  return [IMPORT_COLUMNS.join(","), ...rows.map((r) => IMPORT_COLUMNS.map((c) => r[c] ?? "").join(","))].join("\n") + "\n";
}

function snapshot(overrides: Partial<OrgSnapshot> = {}): OrgSnapshot {
  return {
    organization: { id: ORG, name: "Synthetic Rentals", slug: "synthetic-rentals", status: "active", plan_key: "standard", asset_limit: 100, support_phone: "604-555-0100", support_email: "rentals@example.com" },
    assets: [],
    pages: [],
    documents: [],
    qrAssetIds: [],
    heldAssetIds: [],
    orgTemplates: new Map(),
    categoryDefaults: [],
    categories: [],
    people: [],
    tenantRevisions: [],
    libraryRevisions: [],
    ...overrides,
  };
}

const MANIFEST: ContractManifest = {
  organization: { name: "Synthetic Rentals" },
  sources: [
    { source_id: "src-35sa-manual", kind: "oem-manual", title: "Big Tex 35SA manual", url: "https://www.bigtextrailers.com/manual.pdf", rights: { status: "unknown", redistribution: "link-only" } },
    { source_id: "src-e20-manual", kind: "customer-file", title: "E20 manual.pdf", rights: { status: "unknown", redistribution: "public-host" } },
    { source_id: "src-photos-00101", kind: "photo", title: "Photos/00101/", rights: { status: "customer-supplied", redistribution: "public-host" } },
  ],
  models: [
    { model_key: "bigtex.35sa", manufacturer: "Big Tex", model: "35SA", category: "Utility trailer", manual: { source_id: "src-35sa-manual", delivery: "link" }, review: { status: "READY_WITH_WARNINGS" } },
    { model_key: "bobcat.e20", manufacturer: "Bobcat", model: "E20", category: "Compact excavator", manual: { source_id: "src-e20-manual", delivery: "hosted" }, review: { status: "READY" } },
  ],
  assets: [
    { asset_code: "00101", model_key: "bigtex.35sa", qr: { create: true }, photo: { source_id: "src-photos-00101" }, review: { status: "READY_WITH_WARNINGS" } },
    { asset_code: "00102", model_key: "bigtex.35sa", qr: { create: true }, review: { status: "READY_WITH_WARNINGS" } },
    { asset_code: "EX-1", model_key: "bobcat.e20", qr: { create: false }, review: { status: "READY" } },
  ],
};

const IMPORT = csv([
  { asset_code: "00101", asset_name: "Trailer 101", category: "Utility trailer", make: "Big Tex", model: "35SA", publish_asset: "true" },
  { asset_code: "00102", asset_name: "Trailer 102", category: "Utility trailer", make: "Big Tex", model: "35SA" },
  { asset_code: "EX-1", asset_name: "Excavator 1", category: "Compact excavator", make: "Bobcat", model: "E20" },
]);

const FILES = [
  { path: "inbox/Photos/00101/IMG_1.jpg", role: "inbox", bytes: 1000, sha256: SHA(1) },
  { path: "inbox/Model documents/Bobcat E20/E20 manual.pdf", role: "inbox", bytes: 2000, sha256: SHA(2) },
];

function inputs(over: Partial<PlanInputs> = {}): PlanInputs {
  return {
    target: "local",
    organizationId: ORG,
    intakeRef: "synthetic-rentals/batch-1",
    packageSha256: SHA(99),
    packageFiles: FILES,
    manifest: MANIFEST,
    importCsv: IMPORT,
    snapshot: snapshot(),
    commit: null,
    retrievedAt: "2026-12-04T00:00:00Z",
    ...over,
  };
}

describe("buildPlan", () => {
  it("drafts every valid machine with deterministic ids, private and unpublished, whatever the file asks", () => {
    const plan = buildPlan(inputs());
    expect(plan.counts).toMatchObject({ machines: 3, create: 3, conflict: 0, skip: 0, models: 2 });
    const a = plan.assets.find((x) => x.code === "00101")!;
    expect(a.target_id).toBe(assetIdFor(ORG, "00101"));
    expect(a.values).toMatchObject({ organization_id: ORG, asset_code: "00101", public_status: "private" });
    expect(a.page?.values.is_published).toBe(false);
    expect(a.page?.target_id).toBe(pageIdFor(ORG, "00101"));
    expect(a.cover).toMatchObject({ package_path: "inbox/Photos/00101/IMG_1.jpg", sha256: SHA(1) });
  });

  it("is reproducible: the same inputs give the same plan hash", () => {
    expect(planHash(buildPlan(inputs()))).toBe(planHash(buildPlan(inputs())));
  });

  it("stays the same after a partial apply (the batch's own rows and categories do not change it)", () => {
    const before = buildPlan(inputs());
    const created: SnapshotAsset[] = before.assets.map((a) => ({
      id: a.target_id,
      asset_code: a.code,
      asset_name: String(a.values.asset_name),
      make: null,
      model: null,
      category: String(a.values.category),
      public_status: "private",
      archived_at: null,
      cover_image_url: null,
      serial_number: null,
      year: null,
      updated_at: "2026-12-04T00:00:00Z",
    }));
    const after = buildPlan(
      inputs({
        snapshot: snapshot({
          assets: created,
          // The launch gate holds every draft the batch created (migration 0044's insert trigger).
          heldAssetIds: created.map((a) => a.id),
          categories: ["Utility trailer", "Compact excavator"],
          pages: [{ id: pageIdFor(ORG, "00101"), asset_id: assetIdFor(ORG, "00101"), updated_at: "2026-12-04T00:00:00Z" }],
        }),
      })
    );
    expect(planHash(after)).toBe(planHash(before));
  });

  it("an exact code that exists and is not the batch's own is a conflict, unless adopted", () => {
    const foreign = { id: "99999999-9999-4999-8999-999999999999", asset_code: "EX-1", asset_name: "Old", make: null, model: null, category: null, public_status: "public", archived_at: null, cover_image_url: null, serial_number: null, year: null, updated_at: "x" };
    const plan = buildPlan(inputs({ snapshot: snapshot({ assets: [foreign] }) }));
    expect(plan.assets.find((a) => a.code === "EX-1")).toMatchObject({ action: "conflict", review_state: "MULEMARK_REVIEW" });
    const adopted = buildPlan(inputs({ snapshot: snapshot({ assets: [foreign] }), adopt: ["EX-1"] }));
    expect(adopted.assets.find((a) => a.code === "EX-1")).toMatchObject({ action: "adopt", target_id: foreign.id });
  });

  it("a near-match is never auto-corrected: skipped for review until confirmed", () => {
    const foreign = { id: "99999999-9999-4999-8999-999999999999", asset_code: "ex-1", asset_name: "Old", make: null, model: null, category: null, public_status: "private", archived_at: null, cover_image_url: null, serial_number: null, year: null, updated_at: "x" };
    const plan = buildPlan(inputs({ snapshot: snapshot({ assets: [foreign] }) }));
    const row = plan.assets.find((a) => a.code === "EX-1")!;
    expect(row.action).toBe("skip");
    expect(row.reasons.map((r) => r.code)).toContain("code-near-match");
    expect(buildPlan(inputs({ snapshot: snapshot({ assets: [foreign] }), distinct: ["EX-1"] })).assets.find((a) => a.code === "EX-1")?.action).toBe("create");
  });

  it("a look-alike of another code in the same list waits for the customer; the plain one is drafted", () => {
    const withTwin = csv([
      { asset_code: "EX-1", asset_name: "Excavator 1", category: "Compact excavator", make: "Bobcat", model: "E20" },
      { asset_code: "EX-１", asset_name: "Excavator 1b", category: "Compact excavator", make: "Bobcat", model: "E20" },
    ]);
    const plan = buildPlan(inputs({ importCsv: withTwin }));
    expect(plan.assets.find((a) => a.code === "EX-1")?.action).toBe("create");
    const odd = plan.assets.find((a) => a.code === "EX-１")!;
    expect(odd).toMatchObject({ action: "skip", review_state: "CUSTOMER_INPUT_REQUIRED" });
    expect(odd.reasons.map((r) => r.code)).toContain("code-lookalike");
    expect(buildPlan(inputs({ importCsv: withTwin, distinct: ["EX-１"] })).assets.find((a) => a.code === "EX-１")?.action).toBe("create");
  });

  it("counts tags against the plan's coverage and blocks the organization on a shortfall", () => {
    const plan = buildPlan(inputs({ snapshot: snapshot({ organization: { ...snapshot().organization, asset_limit: 1 } }) }));
    expect(plan.tags).toMatchObject({ requested: 2, limit: 1, remaining: 1, shortfall: 1 });
    expect(plan.organization_reasons.map((r) => r.code)).toContain("plan-coverage-short");
    expect(plan.organization_reasons.find((r) => r.code === "plan-coverage-short")?.message).toMatch(/needs 2 new tags; the plan covers 1 more \(1 short\)/);
  });

  it("one manual per model group: a link for the maker's copy, a staff-only hosted file without a rights basis", () => {
    const plan = buildPlan(inputs());
    const trailer = plan.models.find((m) => m.model_key === "bigtex.35sa")!;
    const excavator = plan.models.find((m) => m.model_key === "bobcat.e20")!;
    expect(trailer.manual).toMatchObject({ kind: "link", url: "https://www.bigtextrailers.com/manual.pdf", visibility: "public" });
    expect(excavator.manual).toMatchObject({ kind: "hosted", package_path: "inbox/Model documents/Bobcat E20/E20 manual.pdf", visibility: "private" });
    expect(excavator.reasons.map((r) => r.code)).toContain("manual-staff-only");
    // Two trailers share one link revision: two document links, one ingest key.
    const docs = plan.documents.filter((d) => d.model_key === "bigtex.35sa");
    expect(docs.map((d) => d.asset_id).sort()).toEqual([assetIdFor(ORG, "00101"), assetIdFor(ORG, "00102")].sort());
  });

  it("a package for another company stops the whole batch", () => {
    const plan = buildPlan(inputs({ manifest: { ...MANIFEST, organization: { name: "Another Rentals" } } }));
    expect(plan.organization_reasons.find((r) => r.code === "organization-mismatch")?.severity).toBe("blocker");
  });

  it("refuses codes with hidden characters through the shared importer validation", () => {
    const plan = buildPlan(inputs({ importCsv: csv([{ asset_code: "EX‮1", asset_name: "Spoof", category: "Compact excavator" }]) }));
    expect(plan.assets[0]).toMatchObject({ action: "skip" });
    expect(plan.assets[0].reasons[0].message).toMatch(/hidden or control character/);
  });

  it("lists categories new to the organization", () => {
    expect(buildPlan(inputs()).new_categories.sort()).toEqual(["Compact excavator", "Utility trailer"]);
    expect(buildPlan(inputs({ snapshot: snapshot({ assets: [{ id: "x", asset_code: "Z", asset_name: "z", make: null, model: null, category: "Utility trailer", public_status: "private", archived_at: null, cover_image_url: null, serial_number: null, year: null, updated_at: "x" }] }) })).new_categories).toEqual(["Compact excavator"]);
  });
});

describe("buildPlan — machines that are already live (E5A)", () => {
  const live = (code: string, id = assetIdFor(ORG, code)): SnapshotAsset => ({
    id,
    asset_code: code,
    asset_name: `Live ${code}`,
    make: null,
    model: null,
    category: "Utility trailer",
    public_status: "public",
    archived_at: null,
    cover_image_url: null,
    serial_number: null,
    year: null,
    updated_at: "2026-12-04T00:00:00Z",
  });

  it("a machine the batch created and a launch released (not held) gets no photo, no tag, staff-only documents", () => {
    const id = assetIdFor(ORG, "00101");
    const plan = buildPlan(inputs({ snapshot: snapshot({ assets: [live("00101")], heldAssetIds: [] }) }));
    const a = plan.assets.find((x) => x.code === "00101")!;
    expect(a.action).toBe("create");
    expect(a.cover).toBeNull();
    expect(a.tag).toEqual({ kind: "none" });
    expect(a.reasons.find((r) => r.code === "machine-live")).toMatchObject({ severity: "warning" });
    const docs = plan.documents.filter((d) => d.asset_id === id);
    expect(docs.length).toBeGreaterThan(0);
    for (const d of docs) expect(d.visibility).toBe("private");
    // Its twin, not yet launched, keeps its public manual link and its new tag.
    const other = plan.assets.find((x) => x.code === "00102")!;
    expect(other.tag).toEqual({ kind: "new" });
    for (const d of plan.documents.filter((x) => x.asset_id === other.target_id)) expect(d.visibility).toBe("public");
  });

  it("a held draft is not live: it keeps its photo and its tag", () => {
    const plan = buildPlan(inputs({ snapshot: snapshot({ assets: [{ ...live("00101"), public_status: "private" }], heldAssetIds: [assetIdFor(ORG, "00101")] }) }));
    const a = plan.assets.find((x) => x.code === "00101")!;
    expect(a.reasons.map((r) => r.code)).not.toContain("machine-live");
    expect(a.cover).not.toBeNull();
    expect(a.tag).toEqual({ kind: "new" });
  });

  it("an adopted machine is live too: its manual is added staff-only and nothing renters see changes", () => {
    const foreign = live("EX-1", "99999999-9999-4999-8999-999999999999");
    const plan = buildPlan(inputs({ snapshot: snapshot({ assets: [foreign] }), adopt: ["EX-1"] }));
    const a = plan.assets.find((x) => x.code === "EX-1")!;
    expect(a).toMatchObject({ action: "adopt", cover: null, tag: { kind: "none" } });
    expect(a.reasons.map((r) => r.code)).toContain("machine-live");
    const docs = plan.documents.filter((d) => d.asset_id === foreign.id);
    expect(docs.length).toBeGreaterThan(0);
    for (const d of docs) expect(d.visibility).toBe("private");
  });

  it("an approved field update is not applied to a live machine", () => {
    const plan = buildPlan(inputs({ snapshot: snapshot({ assets: [live("00101")] }), updates: ["00101.asset_name"] }));
    const a = plan.assets.find((x) => x.code === "00101")!;
    expect(a.updates).toEqual({});
    expect(a.reasons.find((r) => r.code === "update-live")).toMatchObject({ severity: "warning", who: "operator" });
  });
});

describe("a first subset goes live, then the rest of the batch is applied (E5B)", () => {
  // Every machine drafted and held, as the approved plan's first apply leaves them; then 00101's launch releases it.
  const drafts: SnapshotAsset[] = ["00101", "00102", "EX-1"].map((code) => ({
    id: assetIdFor(ORG, code),
    asset_code: code,
    asset_name: code,
    make: null,
    model: null,
    category: code === "EX-1" ? "Compact excavator" : "Utility trailer",
    public_status: "private",
    archived_at: null,
    cover_image_url: null,
    serial_number: null,
    year: null,
    updated_at: "2026-12-09T00:00:00Z",
  }));
  const pages = drafts.map((a) => ({ id: pageIdFor(ORG, a.asset_code), asset_id: a.id, updated_at: "2026-12-09T00:00:00Z" }));
  const drafted = snapshot({ assets: drafts, heldAssetIds: drafts.map((a) => a.id), pages, categories: ["Utility trailer", "Compact excavator"] });
  const approved = buildPlan(inputs({ snapshot: drafted }));
  const sha = planHash(approved);
  const id101 = assetIdFor(ORG, "00101");
  const releasedBy = (plan: string): OrgSnapshot =>
    snapshot({
      ...drafted,
      assets: drafts.map((a) => (a.id === id101 ? { ...a, public_status: "public" } : a)),
      heldAssetIds: drafts.filter((a) => a.id !== id101).map((a) => a.id),
      qrAssetIds: [id101],
      releasedBy: { [id101]: plan },
    });

  it("applying the approved plan again computes the same plan: its own launch released 00101", () => {
    expect(approved.tags).toMatchObject({ requested: 2, covered: 0 });
    expect(planHash(buildPlan(inputs({ snapshot: releasedBy(sha), asOfPlan: sha })))).toBe(sha);
  });

  it("a new plan, or a launch of another plan, sees 00101 as live (no photo, no new tag, staff-only manual)", () => {
    for (const plan of [buildPlan(inputs({ snapshot: releasedBy(sha) })), buildPlan(inputs({ snapshot: releasedBy(SHA(7)), asOfPlan: sha }))]) {
      expect(planHash(plan)).not.toBe(sha);
      const a = plan.assets.find((x) => x.code === "00101")!;
      expect(a.reasons.map((r) => r.code)).toContain("machine-live");
      expect(a.tag).toEqual({ kind: "none" });
      for (const d of plan.documents.filter((x) => x.asset_id === id101)) expect(d.visibility).toBe("private");
    }
  });

  it("the machine checks pass a released machine as live and still flag a draft made public outside a launch", () => {
    const done = new Map(approved.assets.map((a) => [a.item_key, { item_key: a.item_key, kind: "asset", status: "done", last_error: null, result: {} }]));
    const checks = machineChecks(approved, releasedBy(sha), done);
    const of = (code: string) => checks.filter((c) => c.code === code);
    expect(of("00101").every((c) => c.ok), JSON.stringify(of("00101"))).toBe(true);
    expect(of("00101").map((c) => c.check)).toContain("released by a launch version (live)");
    expect(of("00101").map((c) => c.check)).not.toContain("no tag code created (released in E5A)");
    expect(of("00102").find((c) => c.check === "machine is a private draft")?.ok).toBe(true);
    // Public without a launch releasing it (no released hold): still a failed check.
    const published = snapshot({ ...drafted, assets: drafts.map((a) => (a.asset_code === "00102" ? { ...a, public_status: "public" } : a)) });
    expect(machineChecks(approved, published, done).find((c) => c.code === "00102" && c.check === "machine is a private draft")?.ok).toBe(false);
  });
});

describe("--update values a batch can't apply (E5B cold read)", () => {
  it("names each value that isn't <code>.<field> with a field a batch updates; codes may hold dots", () => {
    expect([...UPDATABLE_FIELDS].sort()).toEqual(["asset_name", "category", "make", "model", "serial_number", "support_email_override", "support_phone_override", "year"]);
    expect(updateProblems(["00101.asset_name", "C301.5-01.year", "TG 5761.serial_number"])).toEqual([]);
    expect(updateProblems(["GN-020.manual_share", "00101", ".year", "00102.page_text"])).toEqual(["GN-020.manual_share", "00101", ".year", "00102.page_text"]);
  });
});

describe("pageTemplateForCategory", () => {
  it("maps categories to the page templates the app has", () => {
    expect(pageTemplateForCategory("Utility trailer")).toBe("utility_trailer");
    expect(pageTemplateForCategory("Scissor lift")).toBe("scissor_lift");
    expect(pageTemplateForCategory("Skid steer")).toBe("skid_steer");
    expect(pageTemplateForCategory("Widget")).toBeNull();
  });
});

describe("uuidV5", () => {
  it("is RFC 4122 version 5 and stable", () => {
    const id = uuidV5("asset:x");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidV5("asset:x")).toBe(id);
    expect(uuidV5("asset:y")).not.toBe(id);
    // The DNS namespace test vector from RFC 4122 / common implementations.
    expect(uuidV5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
  });
});
