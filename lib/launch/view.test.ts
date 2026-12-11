import { describe, expect, it } from "vitest";

import {
  ackWithTitle,
  approvalLine,
  channelLabel,
  eventLine,
  exclusionReason,
  LAUNCH_REVIEW_STATUSES,
  reviewNextStep,
  reviewStatusLabel,
  reviewStatusTone,
  stayLiveLine,
  tagChoice,
  tagOrderComplete,
  type LaunchApproval,
  type LaunchEvent,
} from "./view";

const TZ = "UTC";

function event(over: Partial<LaunchEvent>): LaunchEvent {
  return {
    id: "e1",
    review_id: "r1",
    kind: "prepared",
    asset_id: null,
    actor_kind: "operator",
    actor_name: "Josh",
    instructed: null,
    details: {},
    created_at: "2026-12-04T12:00:00Z",
    ...over,
  };
}

function approval(over: Partial<LaunchApproval>): LaunchApproval {
  return {
    id: "a1",
    review_id: "r1",
    approver_kind: "customer",
    typed_name: "Dana Smith",
    typed_title: "Operations manager",
    recorded_by_name: null,
    instructed_channel: null,
    instructed_at: null,
    instructed_reference: null,
    ack_version: "pilot-1",
    ack_text: "text",
    ack_sha256: "0".repeat(64),
    content_sha256: "1".repeat(64),
    review_label: "v1-0123abcd",
    created_at: "2026-12-04T15:30:00Z",
    ...over,
  };
}

describe("status words", () => {
  it("every status has a label, a tone and a next step for both readers", () => {
    for (const s of LAUNCH_REVIEW_STATUSES) {
      expect(reviewStatusLabel(s), s).not.toBe(s);
      expect(["neutral", "success", "warning", "danger", "info"]).toContain(reviewStatusTone(s));
      expect(reviewNextStep(s, "customer")).toMatch(/\.$/);
      expect(reviewNextStep(s, "owner")).toMatch(/\.$/);
    }
    expect(reviewStatusLabel("open")).toBe("Ready to check");
    expect(reviewStatusLabel("released")).toBe("Live");
    expect(reviewStatusLabel("mystery")).toBe("mystery");
    expect(reviewStatusTone("mystery")).toBe("neutral");
  });

  it("machines an earlier version put live stay live, in plain words (E5B finding 9)", () => {
    expect(stayLiveLine(23, 1)).toBe("23 machines that version 1 put live stay live. This version doesn't change them.");
    expect(stayLiveLine(1, 2)).toBe("1 machine that version 2 put live stays live. This version doesn't change it.");
  });

  it("the customer is told what to do; the owner which command comes next", () => {
    expect(reviewNextStep("open", "customer")).toMatch(/^Check one page for each model/);
    expect(reviewNextStep("approved", "owner")).toMatch(/release command/);
    expect(reviewNextStep("released", "owner")).toMatch(/tags command/);
  });
});

describe("tag order and exclusions", () => {
  it("a blank choice is the agreement's standard; the order is complete with a ship-to address", () => {
    expect(tagChoice("  ")).toBe("agreement standard");
    expect(tagChoice(" 2 x 1 in ")).toBe("2 x 1 in");
    expect(tagOrderComplete({ ship_to: " " })).toBe(false);
    expect(tagOrderComplete({ ship_to: "12 Yard Rd" })).toBe(true);
  });

  it("why a machine is left out, in plain words", () => {
    expect(exclusionReason("waiting")).toBe("Waiting on your answers");
    expect(exclusionReason("requested")).toBe("Left out at your request");
    expect(exclusionReason("other")).toBe("Not included yet");
  });

  it("channels read as words", () => {
    expect(channelLabel("in_person")).toBe("in person");
    expect(channelLabel("email")).toBe("email");
    expect(channelLabel("fax")).toBe("another way");
    expect(channelLabel(null)).toBe("another way");
  });
});

describe("eventLine", () => {
  const instructed = { channel: "email", at: "2026-12-03T00:00:00Z", reference: "Re: pages", person: "Dana Smith", title: "Owner" };

  it("the customer's own actions read as theirs", () => {
    expect(eventLine(event({ kind: "changes_requested", actor_kind: "customer", actor_name: "Dana" }), TZ)).toBe("Dana asked for changes.");
    expect(eventLine(event({ kind: "approved", actor_kind: "customer", actor_name: "Dana" }), TZ)).toBe("Dana approved this version.");
    expect(eventLine(event({ kind: "withdrawn", actor_kind: "customer", actor_name: "Dana" }), TZ)).toBe("Dana withdrew the approval.");
  });

  it("the owner's actions always say Mulemark recorded them on the customer's instruction, with who and how", () => {
    for (const kind of ["changes_requested", "approved", "withdrawn"]) {
      const line = eventLine(event({ kind, actor_kind: "owner", actor_name: "Josh", instructed }), TZ)!;
      expect(line, kind).toMatch(/^Josh at Mulemark recorded /);
      expect(line, kind).toContain("Dana Smith, Owner, by email on Dec 3, 2026 (Re: pages)");
    }
    const inPerson = eventLine(event({ kind: "approved", actor_kind: "owner", actor_name: "Josh", instructed: { ...instructed, channel: "in_person", reference: null } }), TZ);
    expect(inPerson).toBe("Josh at Mulemark recorded an approval given by Dana Smith, Owner, in person on Dec 3, 2026.");
  });

  it("operator lines, and per-machine release lines left to the counts", () => {
    expect(eventLine(event({ kind: "prepared", details: { included: 25 } }), TZ)).toBe("Josh at Mulemark prepared this version (25 machines).");
    expect(eventLine(event({ kind: "superseded", details: { by_version: 2 } }), TZ)).toBe("Replaced by version 2.");
    expect(eventLine(event({ kind: "release_started", details: { resume: true } }), TZ)).toBe("Publishing resumed.");
    expect(eventLine(event({ kind: "release_finished", details: { released: 23, not_released: 2 } }), TZ)).toBe("Publishing finished: 23 live, 2 held back.");
    expect(eventLine(event({ kind: "release_finished", details: { released: 25, not_released: 0 } }), TZ)).toBe("Publishing finished: 25 live.");
    for (const kind of ["asset_released", "asset_skipped_changed", "asset_stopped"]) expect(eventLine(event({ kind }), TZ)).toBeNull();
  });
});

describe("approvalLine", () => {
  it("the customer's own approval and Mulemark's record of an instruction never read alike", () => {
    const own = approvalLine(approval({}), TZ);
    expect(own).toBe("Approved in the app by Dana Smith, Operations manager on Dec 4, 2026.");
    const recorded = approvalLine(
      approval({
        approver_kind: "owner_on_instruction",
        recorded_by_name: "Josh Paetz",
        instructed_channel: "phone",
        instructed_at: "2026-12-02T00:00:00Z",
        instructed_reference: null,
      }),
      TZ
    );
    expect(recorded).toBe(
      "Approved by Dana Smith, Operations manager, by phone on Dec 2, 2026. Recorded by Josh Paetz at Mulemark on their instruction."
    );
    expect(own).not.toContain("instruction");
    expect(recorded).not.toContain("in the app");
  });
});

describe("ackWithTitle", () => {
  it("fills the typed title into the wording once, and leaves the placeholder while it is blank", () => {
    const text = "I confirm, as [your title], that I have reviewed the content.";
    expect(ackWithTitle(text, "  ")).toBe(text);
    expect(ackWithTitle(text, " Owner ")).toBe("I confirm, as Owner, that I have reviewed the content.");
  });
});
