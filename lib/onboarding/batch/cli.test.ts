import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { planFileVersion, runCommand, workingDaysBetween, type StatusContext } from "@/lib/onboarding/batch/cli";
import { targetDate } from "@/scripts/phase-e/intake/outputs.mjs";

// Engineering Phase E5B — the report's "Time and dates" section counts working days from Day 0 (Monday to Friday;
// public holidays are not known to the tool, so the runbook says to count them by hand).

describe("working days after Day 0", () => {
  it("counts Monday to Friday after the first date, up to and including the second", () => {
    expect(workingDaysBetween("2026-12-09", "2026-12-09")).toBe(0);
    expect(workingDaysBetween("2026-12-09", "2026-12-10")).toBe(1);
    // Wednesday to the next Monday: Thursday, Friday, Monday.
    expect(workingDaysBetween("2026-12-09", "2026-12-14")).toBe(3);
    // A Friday Day 0: the weekend doesn't count.
    expect(workingDaysBetween("2026-12-11", "2026-12-14")).toBe(1);
    // A Saturday Day 0 to the next Wednesday: Monday, Tuesday, Wednesday.
    expect(workingDaysBetween("2026-12-12", "2026-12-16")).toBe(3);
    // A date before Day 0 counts nothing.
    expect(workingDaysBetween("2026-12-14", "2026-12-09")).toBe(0);
  });

  it("agrees with the preview target: the target is always 3 working days after Day 0", () => {
    for (const day0 of ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]) {
      expect(workingDaysBetween(day0, (targetDate(day0) as { iso: string }).iso)).toBe(3);
    }
  });
});

// E5B cold read: the intake, the call and the correspondence come before the organization is recorded, so `time` only
// writes the batch folder's time log and needs no database.
describe("time, before an organization is recorded", () => {
  it("logs hands-on minutes to the batch folder; every other command still needs the organization", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mulemark-time-"));
    try {
      const lines: string[] = [];
      const ctx = (over: Partial<StatusContext> = {}): StatusContext => ({
        repoRoot: dir,
        target: "local",
        command: "time",
        company: "Synthetic Rentals",
        batchDir: dir,
        organizationId: null,
        supabase: null,
        git: { commit: null, clean: true },
        flags: { activity: "call", minutes: "30" },
        reviewBaseUrl: null,
        tagBaseUrl: null,
        storageOrigin: "",
        log: (line) => lines.push(line),
        facts: {},
        ...over,
      });
      expect(await runCommand(ctx())).toBe(0);
      expect(lines).toEqual(["logged 30 min of call"]);
      expect(JSON.parse(readFileSync(path.join(dir, "check", "time-log.jsonl"), "utf8").trim())).toMatchObject({ activity: "call", minutes: 30, note: null });
      await expect(runCommand(ctx({ flags: { activity: "lunch", minutes: "5" } }))).rejects.toThrow(/--activity must be one of/);
      await expect(runCommand(ctx({ flags: { activity: "call", minutes: "0" } }))).rejects.toThrow(/--minutes must be 1 to 600/);
      await expect(runCommand(ctx({ command: "preflight" }))).rejects.toThrow(/--org=<organization uuid> is required/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// E5B cold read: report.html named "package v0" after `report`; it names the plan file's own package version.
describe("the package version of a plan file", () => {
  it("comes from the plan-v<k>.json name that plan writes, else is unknown", () => {
    expect(planFileVersion(path.join("C:", "batch-1", "check", "plan-v4.json"))).toBe(4);
    expect(planFileVersion("plan-v12.json")).toBe(12);
    expect(planFileVersion("my-plan.json")).toBeNull();
  });
});
