import { describe, expect, it } from "vitest";

import { changesNote, contactFirstName, launchEmail, liveCodes, liveEmail, notificationLine, notLiveNote, type NotificationSettings } from "@/lib/onboarding/batch/emails";
import type { LaunchVersionDraft, ReleaseOutcome } from "@/lib/onboarding/batch/launch";
import { DRAFT_COMMERCIAL, REVIEWED } from "@/scripts/phase-e/intake/documents.mjs";

// Engineering Phase E5B — the batch tool's email drafts (lib/onboarding/batch/emails.ts): who they greet, email 03 from a
// launch version, and email 04 from what a release actually published, with the notification address as the app has it
// stored. Nothing here sends anything.

const outcome = (code: string, status: string): ReleaseOutcome => ({ asset_id: `id-${code}`, code, status, short_code: status === "released" ? "abcd2345" : null });
const SETTINGS: NotificationSettings = { notification_email: "yard@example.com", notify_damage_reports: true, notify_support_requests: true };
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);

describe("who the emails greet", () => {
  it("greets the first Administrator on the CALL SHEET, else the approver; never an unknown answer", () => {
    const people = [
      { name: "Sam Staff", email: "sam@example.com", role: "Staff" },
      { name: "Dana Ortiz", email: "dana@example.com", role: "Administrator" },
    ];
    expect(contactFirstName({ "approver.name": "Robin Vale" }, people)).toBe("Dana");
    expect(contactFirstName({ "approver.name": "Robin Vale" }, [people[0]])).toBe("Robin");
    expect(contactFirstName({ "approver.name": "Not sure" }, [{ name: "Not sure", email: null, role: "Administrator" }])).toBeNull();
  });
});

describe("email 03 (launch)", () => {
  it("names the version and its machines, and leaves nothing for the sender but what they choose", () => {
    const draft = { items: [{}, {}, {}], included_codes_summary: "00101–00103", excluded_note: " Not included yet: PC-07 (waiting on your answers)." } as unknown as LaunchVersionDraft;
    const text = launchEmail({ cv: { "approver.name": "Dana Ortiz", "approver.title": "Operations manager" }, company: "Northridge Rentals", label: "v2-0a1b2c3d", draft, reviewUrl: "http://localhost:3000/dashboard/launch", sender: "Sam Example" });
    expect(text).toContain("content version v2-0a1b2c3d");
    expect(text).toContain("Included: 3 machines (00101–00103). Not included yet: PC-07 (waiting on your answers).");
    expect(text).toContain("http://localhost:3000/dashboard/launch");
    expect(text).toContain("Settings › Notifications");
    expect(placeholders(text)).toEqual([]);
    // The first version says nothing about changes and leaves no gap where the note would be.
    expect(text).not.toContain("This version replaces");
    expect(text).not.toMatch(/\n{3,}/);
  });

  it("E5B cold read: a version that replaces another says what's different", () => {
    expect(changesNote(null, [])).toBe("");
    expect(changesNote("v1-290c7280", [])).toBe("This version replaces v1-290c7280. Its machines and pages are the same as before.");
    expect(
      changesNote("v1-290c7280", [
        { asset_id: "a", asset_code: "GN-020", change: "changed", fields: ["Documents"] },
        { asset_id: "b", asset_code: "GN-021", change: "changed", fields: ["Documents"] },
        { asset_id: "c", asset_code: "TE-024", change: "added" },
        { asset_id: "d", asset_code: "00102", change: "removed" },
      ])
    ).toBe("This version replaces v1-290c7280. What's different: changed: GN-020, GN-021; new: TE-024; no longer in it: 00102. The review page shows each change.");
    const draft = { items: [{}], included_codes_summary: "GN-020", excluded_note: "" } as unknown as LaunchVersionDraft;
    const note = changesNote("v1-290c7280", [{ asset_id: "a", asset_code: "GN-020", change: "changed", fields: ["Documents"] }]);
    const text = launchEmail({ cv: { "approver.name": "Dana Ortiz" }, company: "Northridge Rentals", label: "v2-11111111", draft, reviewUrl: "http://localhost:3000/dashboard/launch", sender: "Sam Example", changesNote: note });
    expect(text).toContain("Your pages are ready to check: http://localhost:3000/dashboard/launch\n\nThis version replaces v1-290c7280. What's different: changed: GN-020.");
    // Notifications may already be set by now: the ask says so.
    expect(text).toContain("If it isn't set yet, please open Settings › Notifications");
  });

  it("E5B: a version after a released one follows it, and the machines already live stay live", () => {
    const corrected = [{ asset_id: "a", asset_code: "TG 5762", change: "changed" as const, fields: ["Quick start"] }];
    expect(changesNote("v1-ffeb8a21", corrected, { follows: true, keptLive: 23 })).toBe(
      "This version follows v1-ffeb8a21. The 23 machines it put live stay live, though the review page lists them as removed from this version. What's different: changed: TG 5762."
    );
    expect(changesNote("v1-ffeb8a21", [], { follows: true, keptLive: 1 })).toBe(
      "This version follows v1-ffeb8a21. The machine it put live stays live, though the review page lists it as removed from this version."
    );
    expect(changesNote("v1-ffeb8a21", corrected, { follows: true })).toBe("This version follows v1-ffeb8a21. What's different: changed: TG 5762.");
    // Without a release before it, a version still replaces the one before.
    expect(changesNote("v1-ffeb8a21", corrected, { follows: false, keptLive: 0 })).toBe(
      "This version replaces v1-ffeb8a21. What's different: changed: TG 5762. The review page shows each change."
    );
  });
});

describe("email 04 (release)", () => {
  it("says where renter reports are emailed exactly as the app has it stored, or that nothing is set", () => {
    expect(notificationLine(SETTINGS)).toBe("damage reports and support requests are emailed to yard@example.com (Settings › Notifications).");
    expect(notificationLine({ ...SETTINGS, notify_support_requests: false })).toBe("damage reports is emailed to yard@example.com; support requests isn't (Settings › Notifications).");
    expect(notificationLine({ ...SETTINGS, notify_damage_reports: false, notify_support_requests: false })).toBe("not emailed: both switches are off in Settings › Notifications (the address there is yard@example.com).");
    for (const none of [null, { ...SETTINGS, notification_email: null }, { ...SETTINGS, notification_email: "  " }])
      expect(notificationLine(none)).toBe("not emailed yet: no address is set. An Administrator can set one in Settings › Notifications.");
  });

  it("names every machine that isn't live, grouped by why, in the order the operator acts on them", () => {
    const outcomes = [outcome("00101", "released"), outcome("00102", "already_released"), outcome("00103", "skipped_changed"), outcome("00104", "stopped"), outcome("00105", "stopped")];
    const excluded = [
      { code: "PC-07", reason: "waiting" },
      { code: "C301-1", reason: "finishing" },
      { code: "E20-03", reason: "requested" },
    ];
    expect(liveCodes(outcomes)).toEqual(["00101", "00102"]);
    expect(notLiveNote(outcomes, excluded)).toBe(
      " Not live yet: 00103 (changed after you approved, so it stays off until you approve a new version); 00104, 00105 (held while we check them); PC-07 (waiting on your answers); C301-1 (we're still finishing it); E20-03 (left out at your request)."
    );
    expect(notLiveNote([outcome("00101", "released")], [])).toBe("");
  });

  it("is built from what was released: live count and codes, the version, the address as stored, no promise it can't keep", () => {
    const outcomes = [outcome("00101", "released"), outcome("00102", "released"), outcome("00103", "already_released"), outcome("00104", "skipped_changed")];
    const text = liveEmail({ company: "Northridge Rentals", contactFirstName: "Dana", label: "v3-89abcdef", outcomes, excluded: [], notifications: SETTINGS, sender: "Sam Example" });
    expect(text).toMatch(/^(\[DRAFT[^\n]*\]\n\n)?Subject: Northridge Rentals is live on Mulemark\n/);
    if (!REVIEWED.commercial) expect(text.startsWith(`[${DRAFT_COMMERCIAL}`)).toBe(true);
    expect(text).toContain("Hi Dana,");
    expect(text).toContain("Your equipment pages are live: 3 machines (00101–00103), content version v3-89abcdef.");
    expect(text).toContain("Not live yet: 00104 (changed after you approved, so it stays off until you approve a new version).");
    expect(text).toContain("Renter reports: damage reports and support requests are emailed to yard@example.com (Settings › Notifications).");
    expect(text).toContain("Email can be delayed or filtered, so the Submissions page in the app is the record");
    expect(text).toContain("Mulemark is not an emergency service.");
    expect(text).not.toMatch(/24\s*\/\s*7|guarantee|within \d+ (minutes|hours)/i);
    // Only the tag status is the operator's to fill: it comes from the tag order's dates, which no tool knows.
    expect(placeholders(text)).toEqual(["tag_status"]);
    expect(text.trimEnd().endsWith("Sam Example\nMulemark")).toBe(true);
  });

  it("says plainly when no address is set, and leaves an unknown greeting for the sender", () => {
    const text = liveEmail({ company: "Northridge Rentals", contactFirstName: null, label: "v1-00000000", outcomes: [outcome("00101", "released"), outcome("00102", "stopped")], excluded: [], notifications: null, sender: "Sam Example" });
    expect(text).toContain("Your equipment pages are live: 1 machines (00101)");
    expect(text).toContain("Not live yet: 00102 (held while we check it).");
    expect(text).toContain("not emailed yet: no address is set.");
    expect(placeholders(text).sort()).toEqual(["contact_first_name", "tag_status"]);
  });
});
