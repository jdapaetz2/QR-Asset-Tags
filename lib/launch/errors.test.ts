import { describe, expect, it } from "vitest";

import { LAUNCH_HOLD_MESSAGE, isLaunchHoldError, launchErrorMessage } from "./errors";

describe("isLaunchHoldError", () => {
  it("recognises the gate by its SQLSTATE or its message prefix", () => {
    expect(isLaunchHoldError({ code: "MH001", message: "anything" })).toBe(true);
    expect(isLaunchHoldError({ code: "P0001", message: "launch_hold_active: this machine goes live when…" })).toBe(true);
    expect(isLaunchHoldError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isLaunchHoldError({ message: "the launch_hold_active rule" })).toBe(false);
    expect(isLaunchHoldError(null)).toBe(false);
    expect(isLaunchHoldError(undefined)).toBe(false);
  });
});

describe("launchErrorMessage", () => {
  it("shows the gate's refusal in plain words", () => {
    expect(launchErrorMessage({ code: "MH001", message: "launch_hold_active: this page's machine is not available" })).toBe(LAUNCH_HOLD_MESSAGE);
  });

  it("maps each launch function error to its plain line, never the database text", () => {
    const cases: [string, string, RegExp][] = [
      ["42501", "launch_forbidden: only an active Administrator of this organization can approve", /^Only an active Administrator/],
      ["ML002", "launch_not_open: this version is no longer open for approval", /^This version is no longer open/],
      ["ML003", "launch_replay: this version is already approved", /^This version is already approved/],
      ["ML004", "launch_mismatch: the version you reviewed is not this one; reload it", /^The version on your screen is not the current one/],
      ["ML001", "launch_stale: 2 machine(s) changed after this version was prepared; a new version is needed", /^Something changed after this version was prepared/],
      ["ML005", "launch_capacity: the plan covers 10 machines; 9 are covered and this release adds 2", /^The plan doesn't cover enough machines/],
      ["ML006", "launch_lease: another release of this version is running", /^Another release of this version is running/],
    ];
    for (const [code, message, plain] of cases) {
      const line = launchErrorMessage({ code, message });
      expect(line, message).toMatch(plain);
      expect(line, message).not.toContain("launch_");
    }
  });

  it("passes a validation message through as a sentence", () => {
    expect(launchErrorMessage({ code: "22023", message: "launch_invalid: the title must be 1 to 120 characters" })).toBe("The title must be 1 to 120 characters.");
    expect(launchErrorMessage({ code: "22023", message: "launch_invalid: confirm that you checked one page for each model and the list of machines" })).toBe(
      "Confirm that you checked one page for each model and the list of machines."
    );
    expect(launchErrorMessage({ code: "22023", message: "launch_invalid: Already a sentence!" })).toBe("Already a sentence!");
    expect(launchErrorMessage({ code: "22023", message: "launch_invalid:   " })).toBe("Check the form and try again.");
    expect(launchErrorMessage({ code: "22023", message: "launch_invalid: line one\nline two" })).toBe("Line one\nline two.");
  });

  it("returns null for anything that is not a launch error", () => {
    expect(launchErrorMessage({ code: "23505", message: "duplicate key value violates unique constraint" })).toBeNull();
    expect(launchErrorMessage({ code: "42501", message: "permission denied for function launch_approve" })).toBeNull();
    expect(launchErrorMessage({ code: "P0001", message: "launch_unknown_kind: something" })).toBeNull();
    expect(launchErrorMessage(null)).toBeNull();
  });
});
