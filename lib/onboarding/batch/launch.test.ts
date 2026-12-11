import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { BatchRefusal } from "@/lib/onboarding/batch/apply";
import {
  buildLaunchVersion,
  excludedNote,
  followsRelease,
  launchReportHtml,
  manifestCsv,
  preparePayload,
  rasterSvg,
  tagArtwork,
  tagBaseIssue,
  tagChoice,
  tagOrderComplete,
  versionChanges,
  type LaunchVersionDraft,
  type ManifestRow,
  type TagOrder,
} from "@/lib/onboarding/batch/launch";
import type { LedgerItem, MachineCheck } from "@/lib/onboarding/batch/report";
import { PLAN_SCHEMA, type BatchPlan, type PlannedAsset, type PlannedModel, type Reason } from "@/lib/onboarding/batch/types";
import { buildQrSvg } from "@/lib/qr/svg";
import { decodeRaster } from "@/scripts/lib/qr-raster-decode.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORDER: TagOrder = { size: null, material: "Aluminum", mounting: null, ship_to: "12 Yard Rd, Langley BC", contact: "Pat" };

const reason = (over: Partial<Reason>): Reason => ({ level: "row", code: "x", severity: "warning", who: null, message: "a note", ...over });

function asset(code: string, over: Partial<PlannedAsset> = {}): PlannedAsset {
  return {
    item_key: `asset:${code}`,
    code,
    code_key: code,
    model_key: "bigtex.35sa",
    action: "create",
    target_id: `id-${code}`,
    values: { asset_name: `Trailer ${code}` },
    page: null,
    cover: null,
    tag: { kind: "new" },
    updates: {},
    review_state: "READY",
    reasons: [],
    source_ref: {},
    ...over,
  };
}

function model(key: string, over: Partial<PlannedModel> = {}): PlannedModel {
  return { item_key: `model:${key}`, model_key: key, make: "Big Tex", model: "35SA", configuration: null, asset_codes: [], manual: { kind: "none" }, review_state: "READY", reasons: [], ...over };
}

function plan(assets: PlannedAsset[], models: PlannedModel[] = [model("bigtex.35sa")], organization_reasons: Reason[] = []): BatchPlan {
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
    organization_reasons,
    review_state: "READY",
    counts: {},
  };
}

const done = (item_key: string, result: Record<string, unknown> = {}): [string, LedgerItem] => [item_key, { item_key, kind: item_key.split(":")[0], status: "done", last_error: null, result }];
const REVIEWED: [string, LedgerItem] = done("model:bigtex.35sa", { review: { reviewer: "Josh", at: "2026-12-04T10:00:00Z" } });

function version(
  p: BatchPlan,
  opts: { ledger?: [string, LedgerItem][]; checks?: MachineCheck[]; held?: string[]; existing?: string[]; exclude?: string[]; order?: TagOrder; names?: [string, string][]; leftOut?: string[] } = {}
): LaunchVersionDraft {
  const ids = p.assets.map((a) => a.target_id);
  return buildLaunchVersion({
    plan: p,
    ledger: new Map(opts.ledger ?? [REVIEWED, ...p.assets.map((a) => done(a.item_key))]),
    checks: opts.checks ?? [],
    held: new Set(opts.held ?? ids),
    existing: new Set(opts.existing ?? ids),
    exclude: opts.exclude ?? [],
    tagOrder: opts.order ?? ORDER,
    ...(opts.names ? { names: new Map(opts.names) } : {}),
    ...(opts.leftOut ? { leftOut: opts.leftOut } : {}),
  });
}

describe("buildLaunchVersion", () => {
  it("includes a held, drafted machine of a reviewed model group with no blockers", () => {
    const draft = version(plan([asset("00101"), asset("00102"), asset("00103", { tag: { kind: "none" } })]));
    expect(draft.items.map((i) => [i.code, i.state, i.tag])).toEqual([
      ["00101", "READY", "new"],
      ["00102", "READY", "new"],
      ["00103", "READY", "none"],
    ]);
    expect(draft.excluded).toEqual([]);
    expect(draft.included_codes_summary).toBe("00101–00103");
    expect(draft.excluded_note).toBe("");
    expect(draft.tag_order).toMatchObject({ ship_to: ORDER.ship_to, new_tags: 2 });
    expect(draft.groups).toEqual([
      expect.objectContaining({ key: "bigtex.35sa", label: "Big Tex 35SA", count: 3, codes_summary: "00101–00103", preview_asset_id: "id-00101", manual: "none", reviewed_by: "Josh" }),
    ]);
  });

  it("a group whose review was carried from an earlier plan says so, in the groups and the launch report", () => {
    const p = plan([asset("00101")]);
    const carried = done("model:bigtex.35sa", {
      review: { reviewer: "Josh", at: "2026-12-04T10:00:00Z", plan_version: 1, batch_version: 1, carried: { at: "2026-12-09T18:00:00Z", from_batch_version: 1 } },
    });
    const draft = version(p, { ledger: [carried, done("asset:00101")] });
    expect(draft.groups).toEqual([expect.objectContaining({ reviewed_by: "Josh", reviewed_carried_from: "plan v1" })]);
    expect(draft.items.map((i) => i.code)).toEqual(["00101"]);
    const html = launchReportHtml({ company: "Synthetic Rentals", target: "local", label: "v2-00000000", previousLabel: null, draft, diff: [], generatedAt: "2026-12-09T19:00:00Z", reviewUrl: null, consoleUrl: null });
    expect(html).toContain("Josh, 2026-12-04 (carried from plan v1)");
    // A review recorded on this plan says nothing more.
    expect(version(p).groups).toEqual([expect.objectContaining({ reviewed_by: "Josh", reviewed_carried_from: null })]);
  });

  it("warnings (the machine's and its model group's) make it ready with warnings, each once", () => {
    const p = plan(
      [asset("00101", { reasons: [reason({ message: "No photo." }), reason({ message: "No photo." })] })],
      [model("bigtex.35sa", { reasons: [reason({ level: "model", message: "Manual is a link." })] })]
    );
    const [item] = version(p).items;
    expect(item).toMatchObject({ state: "READY_WITH_WARNINGS", warnings: ["No photo.", "Manual is a link."] });
  });

  it("leaves machines out, each with its reason", () => {
    const p = plan([
      asset("00101"),
      asset("00102", { reasons: [reason({ severity: "blocker", who: "customer", message: "Which model is it?" })] }),
      asset("00103", { reasons: [reason({ severity: "blocker", who: "mulemark", message: "Photo rights unknown." })] }),
      asset("00104"),
      asset("00105"),
      asset("00106", { action: "skip", review_state: "CUSTOMER_INPUT_REQUIRED", reasons: [reason({ severity: "blocker", who: "customer", message: "Duplicate code?" })] }),
      asset("00107", { action: "conflict", review_state: "MULEMARK_REVIEW" }),
      asset("00108"),
      asset("EX-1", { action: "adopt" }),
    ]);
    const draft = version(p, {
      exclude: ["00104"],
      checks: [{ code: "00105", check: "page exists", ok: false }],
      held: p.assets.filter((a) => a.code !== "00108").map((a) => a.target_id),
    });
    expect(draft.items.map((i) => i.code)).toEqual(["00101"]);
    expect(draft.excluded).toEqual([
      { code: "00102", reason: "waiting", why: "Which model is it?" },
      { code: "00103", reason: "finishing", why: "Photo rights unknown." },
      { code: "00104", reason: "requested", why: "left out at the customer's request" },
      { code: "00105", reason: "finishing", why: "machine checks: page exists" },
      { code: "00106", reason: "waiting", why: "Duplicate code?" },
      { code: "00107", reason: "finishing", why: "not drafted" },
    ]);
    expect(draft.already_live).toEqual(["00108"]);
    expect(draft.adopted).toEqual(["EX-1"]);
    expect(draft.excluded_note).toBe(" Not included yet: 00102, 00106 (waiting on your answers); 00103, 00105, 00107 (we're still finishing them); 00104 (left out at your request).");
  });

  it("a machine not drafted yet, rolled back, or whose model group is not reviewed is left out as finishing", () => {
    const p = plan([asset("00101"), asset("00102"), asset("00103")]);
    const draft = version(p, {
      ledger: [done("asset:00101"), done("asset:00102", { rolled_back: true }), done("asset:00103"), done("model:bigtex.35sa")],
      existing: ["id-00101", "id-00102"],
    });
    expect(draft.items).toEqual([]);
    expect(draft.excluded).toEqual([
      { code: "00101", reason: "finishing", why: "model group bigtex.35sa is not reviewed yet (review --approve)" },
      { code: "00102", reason: "finishing", why: "not drafted yet (run apply)" },
      { code: "00103", reason: "finishing", why: "not drafted yet (run apply)" },
    ]);
  });

  it("a customer blocker on the model group holds every machine of it", () => {
    const p = plan([asset("00101")], [model("bigtex.35sa", { reasons: [reason({ level: "model", severity: "blocker", who: "customer", message: "Send the manual." })] })]);
    expect(version(p).excluded).toEqual([{ code: "00101", reason: "waiting", why: "Send the manual." }]);
  });

  it("names the machines the customer chose to leave out for now (never drafted) as left out at their request (E5B)", () => {
    const draft = version(plan([asset("00101")]), { leftOut: ["PC-07", "R-1", "PC-07"] });
    expect(draft.items.map((i) => i.code)).toEqual(["00101"]);
    expect(draft.excluded).toEqual([
      { code: "PC-07", reason: "requested", why: "left out for now at the customer's request (not drafted)" },
      { code: "R-1", reason: "requested", why: "left out for now at the customer's request (not drafted)" },
    ]);
    expect(draft.excluded_note).toBe(" Not included yet: PC-07, R-1 (left out at your request).");
    // A code the plan has is the plan's to decide: never listed twice.
    expect(version(plan([asset("00101")]), { leftOut: ["00101"] }).excluded).toEqual([]);
  });

  it("refuses an --exclude code that is not in the batch", () => {
    expect(() => version(plan([asset("00101")]), { exclude: ["00999"] })).toThrow(BatchRefusal);
  });

  it("names each machine as it is now: a draft corrected after apply shows its new name, as the version stores it", () => {
    const p = plan([asset("00101"), asset("00102")]);
    expect(version(p, { names: [["id-00102", "Trailer 00102 - Yard 2"]] }).items.map((i) => [i.code, i.name])).toEqual([
      ["00101", "Trailer 00101"],
      ["00102", "Trailer 00102 - Yard 2"],
    ]);
    expect(launchReportHtml({ company: "Synthetic Rentals", target: "local", label: "v2-00000000", previousLabel: null, draft: version(p, { names: [["id-00102", "Trailer 00102 - Yard 2"]] }), diff: [], generatedAt: "2026-12-07T00:00:00Z", reviewUrl: null, consoleUrl: null })).toContain(
      "Trailer 00102 - Yard 2"
    );
  });

  it("warns when new tags are wanted and the ship-to address is missing; carries the organization's warnings", () => {
    const p = plan([asset("00101")], undefined, [reason({ level: "organization", message: "Plan renews in May." }), reason({ level: "organization", severity: "blocker", message: "not a warning" })]);
    const draft = version(p, { order: { ...ORDER, ship_to: "  " } });
    expect(draft.warnings).toEqual(["Plan renews in May.", "The tag order has no ship-to address yet: tags can't be made until we have it."]);
    expect(version(plan([asset("00101", { tag: { kind: "none" } })]), { order: { ...ORDER, ship_to: null } }).warnings).toEqual([]);
  });
});

describe("tag choices and the left-out note", () => {
  it("the tag order is complete with a ship-to address; blank choices mean the agreement's standard", () => {
    expect(tagOrderComplete(ORDER)).toBe(true);
    expect(tagOrderComplete({ ...ORDER, ship_to: " " })).toBe(false);
    expect(tagOrderComplete(null)).toBe(false);
    expect(tagChoice(null)).toBe("agreement standard");
    expect(tagChoice("  ")).toBe("agreement standard");
    expect(tagChoice(" Aluminum ")).toBe("Aluminum");
  });

  it("the note reads as the kit's sentence, singular and plural", () => {
    expect(excludedNote([])).toBe("");
    expect(excludedNote([{ code: "00105", reason: "finishing", why: "x" }])).toBe(" Not included yet: 00105 (we're still finishing it).");
  });
});

describe("preparePayload", () => {
  it("sends the database only what it stores", () => {
    const draft = version(plan([asset("00101", { reasons: [reason({ message: "No photo." })] })]));
    const payload = preparePayload(draft, { preparedBy: "Josh", storageOrigin: "http://127.0.0.1:54321", batchRef: { intake_ref: "synthetic/batch-1" } });
    expect(payload.items).toEqual([{ asset_id: "id-00101", group_key: "bigtex.35sa", state: "READY_WITH_WARNINGS", warnings: ["No photo."] }]);
    expect(payload).toMatchObject({ prepared_by: "Josh", storage_origin: "http://127.0.0.1:54321", included_codes_summary: "00101", excluded_note: "" });
    expect(Object.keys(payload).sort()).toEqual(
      ["batch_ref", "excluded", "excluded_note", "groups", "included_codes_summary", "items", "prepared_by", "storage_origin", "tag_order", "warnings"].sort()
    );
  });
});

describe("launchReportHtml", () => {
  const draft = version(plan([asset("00101"), asset("00102", { reasons: [reason({ severity: "blocker", who: "customer", message: "Which <model>?" })] })]));

  it("escapes every value and marks a test target", () => {
    const html = launchReportHtml({
      company: 'Rentals <script>alert("x")</script>',
      target: "staging",
      label: "v1-abcdef12",
      previousLabel: null,
      draft,
      diff: [],
      generatedAt: "2026-12-04T10:00:00Z",
      reviewUrl: "https://staging.example/dashboard/launch",
      consoleUrl: null,
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("Rentals &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("Which &lt;model&gt;?");
    expect(html).toContain('<span class="test">STAGING</span>');
    expect(html).toContain("This is the first version.");
    expect(html).toContain("Size agreement standard · material Aluminum · mounting agreement standard");
  });

  it("shows what changed since the previous version", () => {
    const html = launchReportHtml({
      company: "Synthetic Rentals",
      target: "production",
      label: "v2-12345678",
      previousLabel: "v1-abcdef12",
      draft,
      diff: [
        { asset_id: "id-00101", asset_code: "00101", change: "changed", fields: ["Headline", "Photo"] },
        { asset_id: "id-00103", asset_code: "00103", change: "removed" },
      ],
      generatedAt: "2026-12-04T10:00:00Z",
      reviewUrl: null,
      consoleUrl: null,
    });
    expect(html).not.toContain('class="test"');
    expect(html).toContain("replaces v1-abcdef12");
    expect(html).toContain("<td>00101</td><td>changed</td><td>Headline, Photo</td>");
    expect(html).toContain("<td>00103</td><td>removed</td><td></td>");
  });

  it("E5B: after a released version, the machines it put live stay live and aren't the new version's changes", () => {
    // The shared diff (lib/launch/diff.ts) reports 00102, which went live with the previous version, as `live`;
    // 00103 never went live, so it really is no longer in it.
    const diff = [
      { asset_id: "id-00101", asset_code: "00101", change: "changed" as const, fields: ["Quick start"] },
      { asset_id: "id-00102", asset_code: "00102", change: "live" as const },
      { asset_id: "id-00103", asset_code: "00103", change: "removed" as const },
      { asset_id: "id-00104", asset_code: "00104", change: "added" as const },
    ];
    const { changes, keptLive } = versionChanges(diff);
    expect(changes.map((d) => d.asset_code)).toEqual(["00101", "00103", "00104"]);
    expect(keptLive).toBe(1);
    const withoutLive = diff.filter((d) => d.change !== "live");
    expect(versionChanges(withoutLive)).toEqual({ changes: withoutLive, keptLive: 0 });

    expect(["released", "partly_released"].map(followsRelease)).toEqual([true, true]);
    expect(["open", "changes_requested", "withdrawn", null, undefined].map(followsRelease)).toEqual([false, false, false, false, false]);

    const base = { company: "Synthetic Rentals", target: "local" as const, label: "v2-12345678", previousLabel: "v1-abcdef12", draft, generatedAt: "2026-12-04T10:00:00Z", reviewUrl: null, consoleUrl: null };
    const html = launchReportHtml({ ...base, previousStatus: "partly_released", keptLive: 23, diff: changes });
    expect(html).toContain("follows v1-abcdef12");
    expect(html).not.toContain("replaces v1-abcdef12");
    expect(html).not.toContain("<td>00102</td><td>removed</td>");
    expect(html).toContain("<td>00103</td><td>removed</td>");
    expect(html).toContain("<p>23 machines put live by v1-abcdef12 stay live; the customer's review page and email 03 both say so.</p>");
    expect(launchReportHtml({ ...base, previousStatus: "released", keptLive: 1, diff: [] })).toContain(
      "<p>None.</p><p>1 machine put live by v1-abcdef12 stays live; the customer's review page and email 03 both say so.</p>"
    );
    // A version replacing an open one says nothing about live machines.
    expect(launchReportHtml({ ...base, previousStatus: "open", diff: changes })).not.toContain("stay live");
  });

  it("E5B: adds the notes the customer sees in the app (once each), and dates the review in Pacific Time", () => {
    const p = plan([asset("00101", { reasons: [reason({ message: "Check the hitch height." })] }), asset("00102")]);
    // Reviewed at 6:30 PM Pacific on December 4: already December 5 in UTC.
    const evening = done("model:bigtex.35sa", { review: { reviewer: "Josh", at: "2026-12-05T02:30:00Z" } });
    const html = launchReportHtml({
      company: "Synthetic Rentals",
      target: "local",
      label: "v1-abcdef12",
      previousLabel: null,
      draft: version(p, { ledger: [evening, ...p.assets.map((a) => done(a.item_key))] }),
      diff: [],
      generatedAt: "2026-12-05T02:40:00Z",
      reviewUrl: null,
      consoleUrl: null,
      appNotes: new Map([
        ["00101", ["Check the hitch height.", "No photo yet."]],
        ["00102", ["No photo yet."]],
      ]),
    });
    expect(html).toContain("Warnings, and the notes the customer sees");
    expect(html).toContain("<td>Check the hitch height. · No photo yet.</td>");
    expect(html.match(/Check the hitch height\./g)).toHaveLength(1);
    expect(html).toContain("<td>New tag</td><td>No photo yet.</td>");
    expect(html).toContain("<td>Josh, 2026-12-04</td>");
  });
});

describe("tagBaseIssue", () => {
  it("needs a site URL; on Production it must be the real https site", () => {
    expect(tagBaseIssue("production", null)).toMatch(/no site URL/);
    expect(tagBaseIssue("production", "http://mulemark.io")).toMatch(/https/);
    expect(tagBaseIssue("production", "https://localhost:3000")).toMatch(/placeholder/);
    expect(tagBaseIssue("production", "https://qr-asset-tags-git-x.vercel.app")).toMatch(/preview/);
    expect(tagBaseIssue("production", "https://mulemark.io")).toBeNull();
    expect(tagBaseIssue("staging", "http://127.0.0.1:3000")).toBeNull();
  });
});

describe("tag artwork", () => {
  const URL_ = "https://mulemark.io/t/ab12cd34ef";

  it("the SVG and the PNG both decode to the exact URL and the same modules", async () => {
    const art = await tagArtwork(URL_);
    expect(art.problems).toEqual([]);
    expect(art.matrixSha256).toMatch(/^[0-9a-f]{64}$/);
    const raw = await sharp(art.png).raw().toBuffer({ resolveWithObject: true });
    const decoded = decodeRaster({ width: raw.info.width, height: raw.info.height, channels: raw.info.channels, data: raw.data });
    expect(decoded.result).toMatchObject({ ok: true, text: URL_ });
    expect(decoded.matrixSha256).toBe(art.matrixSha256);
    expect(decoded.pitch).toBe(20);
  });

  it("is identical on a re-run", async () => {
    const [a, b] = [await tagArtwork(URL_), await tagArtwork(URL_)];
    expect(a.svg).toBe(b.svg);
    expect(Buffer.compare(a.png, b.png)).toBe(0);
  });

  it("rasterizes at whole pixels per module; refuses an SVG without a square viewBox", async () => {
    const svg = await buildQrSvg(URL_);
    const sized = rasterSvg(svg);
    const modules = Number(/viewBox="0 0 (\d+) \d+"/.exec(svg)![1]);
    expect(sized).toContain(` width="${modules * 20}" height="${modules * 20}"`);
    expect(() => rasterSvg('<svg viewBox="0 0 10 12"></svg>')).toThrow(/square viewBox/);
  });
});

describe("manifestCsv", () => {
  const row = (over: Partial<ManifestRow> = {}): ManifestRow => ({
    organization_id: ORG,
    organization: "Synthetic Rentals",
    version: "v1-abcdef12",
    asset_code: "00101",
    asset_name: "Trailer 101",
    make: "Big Tex",
    model: "35SA",
    short_code: "ab12cd34ef",
    url: "https://mulemark.io/t/ab12cd34ef",
    qr_link_id: "q1",
    generator: "qrcode@1.5.4 ec=M quiet=4 png=20px/module",
    svg_file: "00101-ab12cd34ef.svg",
    svg_sha256: "1".repeat(64),
    png_file: "00101-ab12cd34ef.png",
    png_sha256: "2".repeat(64),
    matrix_sha256: "3".repeat(64),
    size: "agreement standard",
    material: "Aluminum",
    mounting: "agreement standard",
    ship_to: "12 Yard Rd, Langley BC",
    quantity: 1,
    replacement: "no",
    artwork_ready: true,
    manufacture_authorized: false,
    test: true,
    problems: [],
    ...over,
  });

  it("writes one header and one CRLF row per tag, quoting where needed", () => {
    const csv = manifestCsv([row()]);
    const lines = csv.split("\r\n");
    expect(lines[0].split(",")[0]).toBe("organization");
    expect(lines[1]).toContain('"12 Yard Rd, Langley BC"');
    expect(lines[1]).toContain(",1,no,true,false,true,");
    expect(lines.at(-1)).toBe("");
  });

  it("never lets a spreadsheet run a cell as a formula", () => {
    const csv = manifestCsv([row({ asset_name: "=HYPERLINK(\"x\")", ship_to: "+1 604", make: "-x", model: "@sum", problems: ["a", "b"] })]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain("'+1 604");
    expect(csv).toContain("'-x");
    expect(csv).toContain("'@sum");
    expect(csv).toContain("a; b");
  });
});
