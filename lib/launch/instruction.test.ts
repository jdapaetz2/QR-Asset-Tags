import { describe, expect, it } from "vitest";

import { readInstruction } from "./instruction";
import { instructionLine } from "./view";

const fd = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe("readInstruction", () => {
  it("reads how, when and the reference, and who and their title when asked for", () => {
    expect(readInstruction(fd({ channel: "phone", at: "2026-12-11" }), false)).toEqual({ value: { channel: "phone", at: "2026-12-11" } });
    expect(
      readInstruction(fd({ channel: "email", at: "2026-12-11", reference: " Re: photo ", person: " Dana Smith ", person_title: "Owner" }), true)
    ).toEqual({ value: { channel: "email", at: "2026-12-11", reference: "Re: photo", person: "Dana Smith", title: "Owner" } });
  });

  it("names the first thing missing", () => {
    expect(readInstruction(fd({ channel: "fax", at: "2026-12-11" }), false)).toEqual({ error: "Choose how the customer gave the instruction." });
    expect(readInstruction(fd({ channel: "email", at: "11/12/2026" }), false)).toEqual({
      error: "Enter the date the customer gave the instruction.",
    });
    expect(readInstruction(fd({ channel: "email", at: "2026-12-11", person: "Dana" }), true)).toEqual({
      error: "Enter who at the customer gave the instruction, and their title.",
    });
  });
});

describe("instructionLine", () => {
  it("says who asked and how; a date-only day never shifts", () => {
    expect(instructionLine({ person: "Dana Smith", title: "Owner", channel: "email", at: "2026-12-11", reference: "Re: photo" }, "America/Los_Angeles")).toBe(
      "Dana Smith, Owner, by email on Dec 11, 2026 (Re: photo)"
    );
    expect(instructionLine({ channel: "in_person", at: "2026-12-01" })).toBe("the customer, in person on Dec 1, 2026");
  });
});
