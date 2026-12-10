/**
 * Engineering Phase E5B — the batch's run log (scripts/lib/run-log.mjs): one JSON line per command, machine time only.
 * It keeps flags by name (paths cut to their file name, other values hidden), skips a half-written line, and never
 * fails the command that writes it.
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { appendRun, loggedFlags, readRuns, RUN_LOG, RUN_LOG_SCHEMA, runTotals } from "./run-log.mjs";

const root = mkdtempSync(path.join(tmpdir(), "mulemark-run-log-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the run log", () => {
  it("keeps flag names, file names for paths and short harmless values; hides everything else", () => {
    expect(
      loggedFlags({
        apply: true,
        "approved-plan": "C:\\batches\\synthetic\\batch-1\\check\\plan-v2.json",
        model: "bigtex.35sa",
        minutes: "45",
        operator: "Dana Ortiz",
        reviewer: "Dana Ortiz",
        org: "11111111-1111-4111-8111-111111111111",
      })
    ).toEqual({ apply: true, "approved-plan": "plan-v2.json", model: "bigtex.35sa", minutes: "45", operator: "(set)", reviewer: "(set)", org: "(set)" });
  });

  it("appends one line per run, oldest first, with the machine time worked out", () => {
    const dir = path.join(root, "batch-1");
    expect(appendRun(dir, { tool: "batch", command: "plan", target: "local", flags: { root: "C:\\x\\batches" }, started_at: "2026-12-09T17:00:00.000Z", ended_at: "2026-12-09T17:00:02.500Z", exit: 0, commit: "abc1234", clean: true, facts: { machines: 25 } })).toBe(true);
    expect(appendRun(dir, { tool: "batch", command: "apply", started_at: new Date("2026-12-09T17:01:00.000Z"), ended_at: new Date("2026-12-09T17:01:30.000Z"), exit: 3, facts: {} })).toBe(true);
    expect(appendRun(dir, { tool: "batch", command: "apply", started_at: "2026-12-09T17:02:00.000Z", ended_at: "2026-12-09T17:01:59.000Z", exit: 0 })).toBe(true);
    const runs = readRuns(dir);
    expect(runs.map((r) => [r.command, r.ms, r.exit])).toEqual([
      ["plan", 2500, 0],
      ["apply", 30000, 3],
      // A clock that went backwards never gives a negative time.
      ["apply", 0, 0],
    ]);
    expect(runs[0]).toMatchObject({ schema: RUN_LOG_SCHEMA, tool: "batch", target: "local", flags: { root: "batches" }, commit: "abc1234", clean: true, facts: { machines: 25 } });
    // Empty facts are left out rather than written as {}.
    expect("facts" in runs[1]).toBe(false);
    expect(runTotals(runs)).toEqual([
      { command: "plan", runs: 1, ms: 2500 },
      { command: "apply", runs: 2, ms: 30000 },
    ]);
  });

  it("skips a half-written line, and reads nothing from a batch without a log", () => {
    const dir = path.join(root, "batch-2");
    appendRun(dir, { tool: "intake", command: "onboard:check", started_at: "2026-12-09T17:00:00.000Z", ended_at: "2026-12-09T17:00:01.000Z", exit: 0 });
    appendFileSync(path.join(dir, "check", RUN_LOG), '{"schema":"mulemark-onboarding-run/1.0","command":"pla');
    expect(readRuns(dir).map((r) => r.command)).toEqual(["onboard:check"]);
    expect(readRuns(path.join(root, "no-such-batch"))).toEqual([]);
    expect(runTotals([])).toEqual([]);
  });

  it("never throws: a log it can't write returns false and the command goes on", () => {
    const blocked = path.join(root, "a-file");
    writeFileSync(blocked, "not a folder");
    expect(appendRun(blocked, { tool: "batch", command: "plan", started_at: "2026-12-09T17:00:00.000Z", ended_at: "2026-12-09T17:00:01.000Z", exit: 0 })).toBe(false);
    expect(readFileSync(blocked, "utf8")).toBe("not a folder");
  });
});
