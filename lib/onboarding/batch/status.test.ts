import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { deriveStage, loadStageEvidence, STAGES, statusLines, tagInstaller, type StageEvidence, type VerificationLine, type VersionEvidence } from "@/lib/onboarding/batch/status";
import { editWorkbook } from "@/scripts/phase-e/intake/test-helpers.mjs";
import { QUEUE_DATES, readTagOrder, readVerification, tagOrderXlsx, VERIFICATION_LINES, verificationXlsx } from "@/scripts/phase-e/intake/trackers.mjs";

// Engineering Phase E5B — `status`: one of twelve stages per batch, from records that already exist (never the rental
// state), with who owns the next step and which draft to send. deriveStage is pure; the loader reads stages 1–4 from
// the batch folder alone, before any organization is recorded.

const T = "2026-12-09T17:00:00.000Z";
const DRAFTS = ["email-1-welcome.txt", "check\\questions-email.txt", "check\\received-email.txt", "check\\email-03-v1.txt", "check\\email-03-v2.txt", "check\\email-04-v1.txt", "check\\email-04-v2.txt"];

function ev(over: Partial<StageEvidence> = {}): StageEvidence {
  return {
    welcome: { file: "email-1-welcome.txt", at: "2026-12-01T16:00:00.000Z" },
    inbox: { list: null, list_at: null, files: 0 },
    check: null,
    preflight: null,
    plan: null,
    batch: null,
    groups: null,
    versions: [],
    tags: null,
    tagOrder: null,
    verification: null,
    drafts: DRAFTS,
    database: true,
    ...over,
  };
}
const check = (over: Partial<NonNullable<StageEvidence["check"]>> = {}): NonNullable<StageEvidence["check"]> => ({
  checked_at: T,
  machines: 25,
  customer_items: 0,
  mulemark_items: 0,
  questions_email_version: null,
  received_email: false,
  target_date: null,
  first_subset: null,
  left_out: [],
  ...over,
});
const PLAN = { version: 1, sha256: "a".repeat(64), at: T, machines: 25, models: 10 };
const version = (over: Partial<VersionEvidence> = {}): VersionEvidence => ({
  version: 1,
  label: "v1-0a1b2c3d",
  status: "open",
  included_count: 24,
  created_at: "2026-12-10T18:00:00.000Z",
  status_changed_at: "2026-12-10T18:00:00.000Z",
  release_finished_at: null,
  excluded: [],
  skipped_changed: 0,
  stopped: 0,
  new_tags: 24,
  change_request: null,
  ...over,
});
const RELEASED = version({ status: "released", status_changed_at: "2026-12-11T19:00:00.000Z", release_finished_at: "2026-12-11T19:05:00.000Z" });
const TAGS = { label: RELEASED.label, dir: "tags/v1-0a1b2c3d", rows: 24, ready: 24, test: false, at: "2026-12-11T19:10:00.000Z" };
const NO_ORDER = { proof: null, proof_scan: null, ordered: null, shipped: null, delivered: null, installer: null };
const lines = (set: Record<number, Partial<VerificationLine>> = {}): VerificationLine[] =>
  VERIFICATION_LINES.map((l) => ({ n: l.n, physical: Boolean(l.physical), result: null, evidence: null, by: null, on: null, ...(set[l.n] ?? {}) }));
const pass = (by = "Dana Ortiz", on = "2026-12-15"): Partial<VerificationLine> => ({ result: "Pass", by, on, evidence: "checked" });
const allPassed = () => lines(Object.fromEntries(VERIFICATION_LINES.map((l) => [l.n, l.n === 6 ? { result: "Not applicable" } : pass()])));

describe("the twelve stages", () => {
  it("are the twelve of the runbook, in order, distinct from any rental state", () => {
    expect(STAGES.map((s) => s.key)).toEqual([
      "intake_requested",
      "received",
      "preflight_incomplete",
      "customer_correction",
      "preparing_drafts",
      "internal_qa",
      "customer_review",
      "approved",
      "software_published",
      "tags_in_production",
      "installed_verified",
      "pilot_active",
    ]);
    expect(STAGES.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("1 and 2: waiting on the list, then the list is in", () => {
    expect(deriveStage(ev())).toMatchObject({ stage: 1, owner: "customer", message: "email-1-welcome.txt", since: "2026-12-01" });
    const s = deriveStage(ev({ inbox: { list: "fleet.csv", list_at: "2026-12-03T20:00:00.000Z", files: 1 } }));
    expect(s).toMatchObject({ stage: 2, owner: "mulemark", message: null, since: "2026-12-03" });
    expect(s.next).toMatch(/Fill the setup workbook from the call/);
  });

  it("4: open customer questions, with Mulemark's own to-do and any preflight blocker as notes", () => {
    const s = deriveStage(ev({ check: check({ customer_items: 3, mulemark_items: 5, questions_email_version: 2 }), preflight: { at: T, blockers: ["No active Administrator yet."] } }));
    expect(s).toMatchObject({ stage: 4, key: "customer_correction", owner: "customer", message: "check\\questions-email.txt" });
    expect(s.next).toContain("Waiting on 3 answers (questions email v2)");
    expect(s.notes).toEqual(["Stops the batch: No active Administrator yet.", "Mulemark's own to-do meanwhile: 5 items (check\\to-do.md)."]);
  });

  it("3: nothing to ask, but preflight found an organization blocker", () => {
    const s = deriveStage(ev({ check: check({ mulemark_items: 4 }), preflight: { at: "2026-12-09T18:30:00.000Z", blockers: ["The plan needs 25 tags; the organization allows 10."] } }));
    expect(s).toMatchObject({ stage: 3, key: "preflight_incomplete", owner: "mulemark", message: null });
    expect(s.next).toBe("Preflight found 1 organization blocker: fix it in the owner console, then run preflight again.");
  });

  it("Day 0 (5): nothing left to ask; Mulemark's routine to-do never holds it back; the received email and the target", () => {
    const s = deriveStage(ev({ check: check({ mulemark_items: 12, received_email: true, target_date: "2026-12-14", first_subset: { fits: false, subset_machines: 180, total_machines: 250 } }) }));
    expect(s).toMatchObject({ stage: 5, owner: "mulemark", message: "check\\received-email.txt", since: "2026-12-09" });
    expect(s.notes).toEqual([
      "Day 0: 2026-12-09. Preview target: 2026-12-14 (a target, not a promise).",
      "Proposed first subset: 180 of 250 machines (see the received email).",
      "Mulemark's own to-do: 12 items (check\\to-do.md), the work of Days 1–2.",
    ]);
  });

  it("E5B cold read: dates are Pacific Time, like the target (an evening check is still that day)", () => {
    // 5:30 PM Pacific on December 9 is already December 10 in UTC.
    const s = deriveStage(ev({ check: check({ checked_at: "2026-12-10T01:30:00.000Z", received_email: true, target_date: "2026-12-14" }) }));
    expect(s.since).toBe("2026-12-09");
    expect(s.notes).toContain("Day 0: 2026-12-09. Preview target: 2026-12-14 (a target, not a promise).");
    // A date typed on the tag order stays that date.
    const shipped = deriveStage(ev({ versions: [RELEASED], tags: TAGS, tagOrder: { ...NO_ORDER, shipped: "2026-12-18" } }));
    expect(shipped.since).toBe("2026-12-18");
  });

  it("E5B cold read: once preflight is clear, the console steps come next (not preflight again)", () => {
    const s = deriveStage(ev({ check: check({ received_email: true }), preflight: { at: "2026-12-09T19:00:00.000Z", blockers: [] } }));
    expect(s).toMatchObject({ stage: 5, owner: "mulemark", message: "check\\received-email.txt", since: "2026-12-09" });
    expect(s.next).toMatch(/^Preflight is clear\. In the owner console, enter the company contact and invite the people report\.html lists; then plan and apply\./);
  });

  it("notes the machines the customer chose to leave out for now, at every stage after the check", () => {
    const left = ["PC-07", "00412"];
    for (const e of [ev({ check: check({ left_out: left, received_email: true }) }), ev({ check: check({ left_out: left }), plan: PLAN, versions: [version()] })]) {
      expect(deriveStage(e).notes).toContain("Left out for now at the customer's request: PC-07, 00412. Not drafted in this batch until ASSETS › This batch says Include.");
    }
  });

  it("5: a plan, then apply running, stopped or aborted", () => {
    expect(deriveStage(ev({ check: check(), plan: PLAN })).next).toMatch(/^Plan v1 is written \(25 machines, 10 model groups\): check it, then apply --approved-plan\.$/);
    const batch = (status: string, open = 0, docs = 0) => ({ version: 1, status, open_items: open, documents_waiting: docs, updated_at: T });
    expect(deriveStage(ev({ plan: PLAN, batch: batch("applying") })).next).toMatch(/run apply again with the same approved plan to resume/);
    expect(deriveStage(ev({ plan: PLAN, batch: batch("partial", 7, 2) }))).toMatchObject({ stage: 5, next: expect.stringContaining("Apply stopped with 7 open items") });
    expect(deriveStage(ev({ plan: PLAN, batch: batch("aborted") })).next).toMatch(/aborted: run apply again to resume, or rollback/);
    const rolled = deriveStage(ev({ plan: PLAN, batch: batch("rolled_back") }));
    expect(rolled).toMatchObject({ stage: 5 });
    expect(rolled.notes).toContain("Batch v1 was rolled back.");
  });

  it("6: applied (or only manuals wait for their groups' review); the groups to review, then report and launch", () => {
    const applied = { version: 1, status: "applied", open_items: 0, documents_waiting: 0, updated_at: T };
    expect(deriveStage(ev({ plan: PLAN, batch: applied, groups: { total: 10, reviewed: 3 } })).next).toMatch(/^Review the model groups \(3 of 10 done\)/);
    expect(deriveStage(ev({ plan: PLAN, batch: applied, groups: { total: 10, reviewed: 10 } })).next).toBe('Run report, check report.html, then launch --operator="Your Name".');
    // Reviews carried from an earlier plan count as done, and the line says how many were carried.
    expect(deriveStage(ev({ plan: PLAN, batch: applied, groups: { total: 10, reviewed: 8, carried: 8 } })).next).toMatch(/^Review the model groups \(8 of 10 done, 8 carried from an earlier plan\)/);
    expect(deriveStage(ev({ plan: PLAN, batch: applied, groups: { total: 10, reviewed: 10, carried: 8 } })).next).toBe('Run report, check report.html, then launch --operator="Your Name".');
    const manuals = { ...applied, status: "partial", open_items: 4, documents_waiting: 4 };
    expect(deriveStage(ev({ plan: PLAN, batch: manuals, groups: { total: 10, reviewed: 9 } })).next).toMatch(/then apply again to link their manuals\.$/);
    expect(deriveStage(ev({ plan: PLAN, batch: manuals, groups: { total: 10, reviewed: 10 } }))).toMatchObject({ stage: 6, next: expect.stringMatching(/^Every group is reviewed: run apply again/) });
  });

  it("7: a version open for the customer's review, with email 03; a change request goes back to 5, a withdrawal to 6", () => {
    expect(deriveStage(ev({ plan: PLAN, versions: [version()] }))).toMatchObject({ stage: 7, owner: "customer", message: "check\\email-03-v1.txt", since: "2026-12-10" });
    const asked = deriveStage(ev({ plan: PLAN, versions: [version({ status: "changes_requested", change_request: "Fix the hitch pin note." })] }));
    expect(asked).toMatchObject({ stage: 5, owner: "mulemark" });
    expect(asked.next).toContain('"Fix the hitch pin note."');
    // E5B cold read: page content is the customer's Administrator's to edit in the app; facts go through the workbook.
    expect(asked.next).toContain("page content: their Administrator in the app, or Mulemark in the owner console on their instruction");
    expect(asked.next).toContain("review the groups that changed");
    // Once a new plan is written after the request, the stage follows that work and the request stays as a note.
    const request = version({ status: "changes_requested", status_changed_at: "2026-12-11T17:00:00.000Z", change_request: "Make the XP-2000 manual staff only." });
    const replanned = deriveStage(ev({ plan: { ...PLAN, version: 4, at: "2026-12-11T18:00:00.000Z" }, versions: [request] }));
    expect(replanned).toMatchObject({ stage: 5, next: expect.stringMatching(/^Plan v4 is written/) });
    expect(replanned.notes).toContain('The customer asked for changes to v1-0a1b2c3d: "Make the XP-2000 manual staff only.". In progress: once the new plan is applied and its groups reviewed, launch a new version.');
    const applied = { version: 2, status: "applied", open_items: 0, documents_waiting: 0, updated_at: "2026-12-11T18:30:00.000Z" };
    expect(deriveStage(ev({ plan: { ...PLAN, version: 4, at: "2026-12-11T18:00:00.000Z" }, batch: applied, groups: { total: 10, reviewed: 3 }, versions: [request] }))).toMatchObject({
      stage: 6,
      next: expect.stringMatching(/^Review the model groups \(3 of 10 done\)/),
    });
    // An open version with a newer plan behind it: still the customer's turn, with a note.
    const open = deriveStage(ev({ plan: { ...PLAN, version: 4, at: "2026-12-11T18:00:00.000Z" }, versions: [version()] }));
    expect(open).toMatchObject({ stage: 7, owner: "customer" });
    expect(open.notes).toContain("Plan v4 was written after v1-0a1b2c3d was prepared. If it replaces v1-0a1b2c3d: apply it, review its groups again, then launch a new version.");
    expect(deriveStage(ev({ plan: PLAN, versions: [version({ status: "withdrawn" })] }))).toMatchObject({ stage: 6, next: expect.stringContaining("was withdrawn") });
    // A draft that isn't on disk is never offered.
    expect(deriveStage(ev({ plan: PLAN, versions: [version()], drafts: [] })).message).toBeNull();
  });

  it("8: approved, or a release to resume", () => {
    expect(deriveStage(ev({ versions: [version({ status: "approved" })] }))).toMatchObject({ stage: 8, owner: "mulemark", next: expect.stringContaining("run release") });
    expect(deriveStage(ev({ versions: [version({ status: "releasing" })] })).next).toMatch(/^Run release again to finish v1-0a1b2c3d/);
  });

  it("9: published, with email 04 to send; what was held back is named", () => {
    const s = deriveStage(ev({ versions: [{ ...RELEASED, status: "partly_released", skipped_changed: 1, excluded: [{ code: "PC-07", reason: "waiting" }] }, version({ version: 2, label: "v2-11111111", included_count: 1 })] }));
    expect(s).toMatchObject({ stage: 9, message: "check\\email-04-v1.txt", since: "2026-12-11" });
    // E5B cold read: tags first, since email 04's tag status comes from the tag order that `tags` writes.
    expect(s.next).toBe("Run tags. Then fill in the tag status in check\\email-04-v1.txt, attach the two sheets in to-send\\ and send it.");
    expect(s.notes).toEqual([
      "1 machine of v1-0a1b2c3d changed after approval and stay held: prepare a version for them (launch).",
      "1 machine left out of v1-0a1b2c3d (waiting on answers, still being finished or at the customer's request).",
      "v2-11111111 (1 machine): waiting for the customer's review (send check\\email-03-v2.txt if you haven't).",
    ]);
  });

  it("10: tag files exist; the step comes from the dates typed on the tag order; delivered hands it to the installer", () => {
    const base = { versions: [RELEASED], tags: TAGS };
    expect(deriveStage(ev({ ...base, tagOrder: NO_ORDER }))).toMatchObject({ stage: 10, owner: "mulemark", next: expect.stringMatching(/^Artwork ready: send it for a proof/) });
    expect(deriveStage(ev({ ...base, tagOrder: NO_ORDER })).next).toMatch(/Send check\\email-04-v1\.txt if you haven't\.$/);
    expect(deriveStage(ev({ ...base, tagOrder: { ...NO_ORDER, proof: "2026-12-12" } })).next).toMatch(/^Proof approved 2026-12-12: scan the printed proof/);
    expect(deriveStage(ev({ ...base, tagOrder: { ...NO_ORDER, proof: "2026-12-12", proof_scan: "2026-12-14", ordered: "2026-12-14" } })).next).toMatch(/^Ordered 2026-12-14/);
    expect(deriveStage(ev({ ...base, tagOrder: { ...NO_ORDER, shipped: "2026-12-18" } }))).toMatchObject({ since: "2026-12-18", next: expect.stringMatching(/^Shipped 2026-12-18/) });
    const delivered = deriveStage(ev({ ...base, tagOrder: { ...NO_ORDER, delivered: "2026-12-21", installer: "Customer" } }));
    expect(delivered).toMatchObject({ stage: 10, owner: "installer", owner_words: "the customer" });
    expect(delivered.next).toMatch(/mulemark-tag-install\.pdf/);
    // The customer puts the tags on unless the order says Mulemark (D5, 2026-12-11); an older "Not decided" and a blank
    // mean the customer, and a name typed on the order is shown as typed.
    const words = (installer: string | null) => deriveStage(ev({ ...base, tagOrder: { ...NO_ORDER, delivered: "2026-12-21", installer } })).owner_words;
    expect(words("Not decided")).toBe("the customer");
    expect(words(null)).toBe("the customer");
    expect(words("Mulemark")).toBe("Mulemark");
    expect(words("Pat at the yard")).toBe("Pat at the yard");
    // A version that needed no new tag reaches 10 without tag files.
    expect(deriveStage(ev({ versions: [{ ...RELEASED, new_tags: 0 }] }))).toMatchObject({ stage: 10, owner: "installer" });
    // Tag files of an older version don't count for the newest released one.
    const newer = { ...RELEASED, version: 2, label: "v2-22222222" };
    const s = deriveStage(ev({ versions: [RELEASED, newer], tags: TAGS }));
    expect(s).toMatchObject({ stage: 9 });
    expect(s.notes).toContain("v2-22222222 has no tag files yet: run tags.");
  });

  it("11 and 12: only a REAL verification sheet counts, and lines 9 and 10 need a named person", () => {
    const base = { versions: [RELEASED], tags: TAGS, tagOrder: { ...NO_ORDER, delivered: "2026-12-21" } };
    const sheet = (mode: string | null, l: VerificationLine[]) => ({ verification: { file: "check\\pilot-verification.xlsx", mode, lines: l } });
    expect(deriveStage(ev({ ...base, ...sheet("REAL", allPassed()) }))).toMatchObject({ stage: 12, key: "pilot_active", since: "2026-12-15" });
    const eleven = deriveStage(ev({ ...base, ...sheet("REAL", lines({ 8: pass("tags command"), 9: pass(), 10: pass("Sam Yard", "2026-12-22") })) }));
    expect(eleven).toMatchObject({ stage: 11, since: "2026-12-22" });
    expect(eleven.next).toContain("lines 1, 2, 3, 4, 5, 6, 7, 11 still open");
    // A pass with no name, or a simulated sheet, never moves the batch past 10.
    expect(deriveStage(ev({ ...base, ...sheet("REAL", lines({ 9: pass(), 10: { result: "Pass", evidence: "screenshot" } })) })).stage).toBe(10);
    const simulated = deriveStage(ev({ ...base, ...sheet("SIMULATED", allPassed()) }));
    expect(simulated.stage).toBe(10);
    expect(simulated.notes).toContain("The pilot verification sheet is SIMULATED: only a REAL sheet counts.");
  });

  it("prints the stage, the owner's next step, the draft and the notes", () => {
    const s = deriveStage(ev({ check: check({ customer_items: 1, questions_email_version: 1 }) }));
    expect(statusLines("Synthetic Rentals", "C:\\x\\synthetic-rentals\\batch-1", s)).toEqual([
      "Synthetic Rentals · batch-1",
      "Stage 4 of 12: Customer correction (since 2026-12-09)",
      "Next, for the customer: Waiting on 1 answer (questions email v1). Type their answers into the workbook (files they send go in inbox\\'s folders), then run onboard:check again.",
      "Draft to send (nothing is sent for you): check\\questions-email.txt",
    ]);
  });
});

describe("the evidence, from the batch folder alone", () => {
  const root = mkdtempSync(path.join(tmpdir(), "mulemark-status-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "synthetic-rentals", "batch-1");
  const put = (rel: string, data: string | Buffer) => {
    const file = path.join(dir, ...rel.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  const stageNow = async () => deriveStage(await loadStageEvidence({ batchDir: dir, supabase: null, organizationId: null }));

  it("walks stages 1 → 2 → 4 → 3 → Day 0 without a database", async () => {
    put("email-1-welcome.txt", "Subject: hi\n");
    expect((await stageNow()).stage).toBe(1);
    put("inbox/fleet.csv", "Unit #\r\nT-1\r\n");
    expect((await stageNow()).stage).toBe(2);
    put("check/run.json", JSON.stringify({ checked_at: T, summary: { total: 1 }, items: { customer: 2, mulemark: 1 }, questions_email_version: 1 }));
    put("check/questions-email.txt", "Subject: questions\n");
    expect(await stageNow()).toMatchObject({ stage: 4, message: "check\\questions-email.txt" });
    put("check/run.json", JSON.stringify({ checked_at: T, summary: { total: 1 }, items: { customer: 0, mulemark: 1 }, received_email: "received-email.txt", target_date: "2026-12-14" }));
    put("check/preflight.json", JSON.stringify({ organization_reasons: [{ severity: "blocker", message: "No active Administrator yet." }, { severity: "warning", message: "No logo." }] }));
    expect(await stageNow()).toMatchObject({ stage: 3, notes: ["Stops the batch: No active Administrator yet."] });
    put("check/preflight.json", JSON.stringify({ organization_reasons: [] }));
    put("check/received-email.txt", "Subject: received\n");
    expect(await stageNow()).toMatchObject({ stage: 5, message: "check\\received-email.txt" });
  });

  it("reads the typed queue dates from the tag order and the people's lines from the verification sheet", async () => {
    const order = await editWorkbook(await tagOrderXlsx({ company: "Synthetic Rentals", version: "v1-0a1b2c3d", installer: "Customer" }, []), (wb: import("exceljs").Workbook) => {
      const h = wb.getWorksheet("HANDOFF")!;
      for (let r = 1; r <= 60; r++) {
        const label = String(h.getCell(r, 1).value ?? "");
        if (label === QUEUE_DATES[0][1]) h.getCell(r, 2).value = new Date("2026-12-12T00:00:00Z");
        if (label === "Shipped on") h.getCell(r, 2).value = "2026-12-18";
      }
    });
    expect(await readTagOrder(order)).toMatchObject({ proof: "2026-12-12", shipped: "2026-12-18", delivered: null, installer: "Customer" });
    put("tags/v1-0a1b2c3d/manifest.json", JSON.stringify({ rows: [{ artwork_ready: true }, { artwork_ready: false }] }));
    put("tags/v1-0a1b2c3d/tag-order-v1-0a1b2c3d.xlsx", order);
    const sheet = await verificationXlsx({ company: "Synthetic Rentals", version: "v1-0a1b2c3d", mode: "SIMULATED", prefill: { 8: { result: "Pass", evidence: "decoded", by: "tags command", on: "2026-12-11" } } });
    expect((await readVerification(sheet)).lines[7]).toMatchObject({ n: 8, result: "Pass", by: "tags command", on: "2026-12-11" });
    put("check/pilot-verification.xlsx", sheet);
    const e = await loadStageEvidence({ batchDir: dir, supabase: null, organizationId: null });
    expect(e.tags).toMatchObject({ label: "v1-0a1b2c3d", rows: 2, ready: 1, test: false });
    expect(e.tagOrder).toMatchObject({ proof: "2026-12-12", shipped: "2026-12-18", installer: "Customer" });
    expect(e.verification).toMatchObject({ mode: "SIMULATED" });
    expect(e.database).toBe(false);
    expect(e.versions).toEqual([]);
  });
});

describe("who puts the tags on (D5, decided 2026-12-11)", () => {
  it("is the customer unless the workbook says Mulemark; a blank and an older Not decided read as Customer", () => {
    expect(tagInstaller("Mulemark")).toBe("Mulemark");
    expect(tagInstaller("Customer")).toBe("Customer");
    expect(tagInstaller("Not decided")).toBe("Customer");
    expect(tagInstaller("")).toBe("Customer");
    expect(tagInstaller(null)).toBe("Customer");
    expect(tagInstaller(undefined)).toBe("Customer");
  });
});
