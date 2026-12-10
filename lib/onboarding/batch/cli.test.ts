import { describe, expect, it } from "vitest";

import { workingDaysBetween } from "@/lib/onboarding/batch/cli";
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
