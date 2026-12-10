/**
 * Engineering Phase E3 — the onboarding commands (kit 2.1 since E5B), end to end in a temporary private root outside
 * the repo: onboard:start lays out the batch (inbox folders included), never overwrites one, warns about a
 * near-duplicate customer folder and remembers your name; onboard:check fills MODELS and ASSETS from the customer's list
 * only while ASSETS is empty (after a backup), keeps everything typed, checks, and writes the to-do list and plain-text
 * drafts. It removes a questions email that's no longer needed and writes the received email on Day 0 instead, removes
 * kit 2.0's early preview and go-live drafts (launch and release write the real ones), refuses the repository, asks
 * which list to use, reads a list under a title line, says what to do with an old Excel export, flags plain-number unit
 * numbers, and says to close Excel when it can't write the workbook.
 *
 * E4B: --list must be a file really inside inbox\; a linked inbox\ is refused before anything is read; questions name
 * the row of the customer's own list; the questions email is numbered (questions-email-v<n>.txt) each time its
 * questions change, marked new / still open against the version before, with the answered ones listed at the end.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TABS } from "./field-mapping.mjs";
import { PATHS, REPO } from "./kit-config.mjs";
import { INBOX_FOLDERS, TO_SEND, WORKBOOK, checkBatch, companyDir, startBatch } from "./onboard.mjs";
import { questionId } from "./outputs.mjs";
import { readWorkbook } from "./read.mjs";
import { editWorkbook } from "./test-helpers.mjs";

vi.setConfig({ testTimeout: 60_000 });
const FLEET = path.join(REPO, "scripts", "phase-e", "intake", "fixtures", "fleet-export.csv");

let root;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "mulemark-onboard-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const batchDir = (n = 1, company = "Example Rentals") => path.join(companyDir(company, root), `batch-${n}`);
const check = (...parts) => path.join(batchDir(), "check", ...parts);
/** Type answers onto the CALL SHEET of a batch's workbook, by question label. */
async function answer(answers, n = 1) {
  const file = path.join(batchDir(n), WORKBOOK);
  writeFileSync(
    file,
    await editWorkbook(readFileSync(file), (wb) => {
      const call = wb.getWorksheet(TABS.company);
      for (let r = 1; r <= 80; r++) {
        const label = call.getCell(r, 2).value;
        if (label in answers) call.getCell(r, 3).value = answers[label];
      }
    }),
  );
}
/** Answer everything the one-trailer list below leaves to ask (the call sheet, and an Administrator). */
async function answerAll(n = 1) {
  const file = path.join(batchDir(n), WORKBOOK);
  writeFileSync(
    file,
    await editWorkbook(readFileSync(file), (wb) => {
      const call = wb.getWorksheet(TABS.company);
      const set = (label, v) => {
        for (let r = 1; r <= 80; r++) if (call.getCell(r, 2).value === label) call.getCell(r, 3).value = v;
      };
      set("Support phone renters see", "604-555-0100");
      set("Who approves the pages: name", "Robin Vale");
      set("Approver's job title", "Owner");
      set("Approver's email", "robin@example.com");
      set("Where renter reports go (one email)", "rentals@example.com");
      set("Ship tags to", "100 Example Street, Example City");
      call.getCell(6, 6).value = "Robin Vale";
      call.getCell(6, 7).value = "robin@example.com";
      call.getCell(6, 8).value = "Administrator";
    }),
  );
}
const ONE_TRAILER = "Unit #,Description,Make,Model\r\nT-1,Utility trailer 12 ft,Big Tex,35SA\r\n";
const versionFiles = () => readdirSync(check()).filter((n) => /^questions-email-v\d+\.txt$/.test(n)).sort();

describe("onboard:start", () => {
  it("lays out the batch: the setup workbook with the name, inbox and its folders, the two files to send and the welcome email", async () => {
    const { dir, warnings } = await startBatch("Example Rentals", { root });
    expect(dir).toBe(batchDir());
    expect(readdirSync(dir).sort()).toEqual(["email-1-welcome.txt", "inbox", WORKBOOK, "to-send"].sort());
    expect(readdirSync(path.join(dir, "inbox")).sort()).toEqual([...INBOX_FOLDERS].sort());
    expect(readdirSync(path.join(dir, "to-send")).sort()).toEqual([...TO_SEND].sort());
    for (const f of TO_SEND) expect(Buffer.compare(readFileSync(path.join(dir, "to-send", f)), readFileSync(path.join(PATHS.customer, f))), f).toBe(0);
    const intake = await readWorkbook(readFileSync(path.join(dir, WORKBOOK)));
    expect(intake.company.values["company.name"]).toBe("Example Rentals");
    expect(intake.assets).toEqual([]);
    const welcome = readFileSync(path.join(dir, "email-1-welcome.txt"), "utf8");
    expect(welcome.startsWith("Subject: Getting Example Rentals set up on Mulemark\n")).toBe(true);
    expect(welcome).not.toMatch(/\*\*/);
    expect([...welcome.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()).toEqual(["call_times", "contact_first_name", "sender_name"]);
    // Until the commercial review, it says the one-pager isn't ready for a real customer.
    expect(warnings.some((w) => w.includes("DRAFT wording"))).toBe(true);
  });

  it("remembers your name once given, and fills it into every draft", async () => {
    await startBatch("Example Rentals", { root, sender: "Sam Example" });
    expect(readFileSync(path.join(root, "sender.txt"), "utf8")).toBe("Sam Example\n");
    expect(readFileSync(path.join(batchDir(), "email-1-welcome.txt"), "utf8")).toMatch(/\nSam Example\nMulemark\n$/);
    const { dir } = await startBatch("Other Rentals", { root });
    expect(readFileSync(path.join(dir, "email-1-welcome.txt"), "utf8")).toMatch(/\nSam Example\nMulemark\n$/);
    copyFileSync(FLEET, path.join(batchDir(), "inbox", "fleet.csv"));
    await checkBatch("Example Rentals", { root });
    expect(readFileSync(check("questions-email.txt"), "utf8")).toMatch(/\nSam Example\nMulemark\n$/);
  });

  it("never overwrites a batch; a new one needs --batch", async () => {
    await startBatch("Example Rentals", { root });
    await expect(startBatch("Example Rentals", { root })).rejects.toThrow(/already exists.*onboard:check.*--batch 2/);
    const { dir } = await startBatch("Example Rentals", { root, batch: 2 });
    expect(dir).toBe(batchDir(2));
  });

  it("warns when a similarly named customer folder already exists", async () => {
    await startBatch("Example Rentals", { root });
    const { warnings } = await startBatch("Example Rentals, LLC", { root });
    expect(warnings.some((w) => w.startsWith("A similar customer folder already exists") && w.includes("example-rentals"))).toBe(true);
  });

  it("refuses a folder inside the repository and a name that makes no folder", async () => {
    await expect(startBatch("Example Rentals", { root: path.join(REPO, "docs") })).rejects.toThrow(/Refusing/);
    await expect(startBatch("!!!", { root })).rejects.toThrow(/doesn't make a folder name/);
    await expect(startBatch("", { root })).rejects.toThrow(/Name the customer/);
  });
});

describe("onboard:check", () => {
  it("before the list arrives: says so, lists what to ask, and writes no drafts", async () => {
    await startBatch("Example Rentals", { root });
    const { filled, run, notes } = await checkBatch("Example Rentals", { root });
    expect(filled).toBeNull();
    expect(notes).toEqual(["No equipment list in inbox\\ yet: save the customer's list there (CSV or Excel), then run this again."]);
    expect(run.summary.total).toBe(0);
    const todo = readFileSync(check("to-do.md"), "utf8");
    expect(todo).toContain("**No machines yet.**");
    expect(todo).toContain("Which phone number or email should renters use to reach you?");
    expect(todo).toContain("Where should we ship the tags, and who will sign for them?");
    // The call's questions can go out before the list; nothing else is drafted until there are machines.
    for (const f of ["received-email.txt", "email-3-preview-ready.txt", "email-4-live.txt", "tag-order.xlsx"]) expect(existsSync(check(f)), f).toBe(false);
  });

  it("fills MODELS and ASSETS from the list once, after a backup, keeping the call sheet; then only checks", async () => {
    await startBatch("Example Rentals", { root });
    await answer({ "Who approves the pages: name": "Robin Vale" });
    const typed = readFileSync(path.join(batchDir(), WORKBOOK));
    copyFileSync(FLEET, path.join(batchDir(), "inbox", "Example fleet.csv"));

    const first = await checkBatch("Example Rentals", { root });
    expect(first.filled).toEqual({ from: "Example fleet.csv", backup: "setup-workbook.before-fill.xlsx", rows: 5 });
    expect(Buffer.compare(readFileSync(path.join(batchDir(), "setup-workbook.before-fill.xlsx")), typed)).toBe(0);
    const intake = await readWorkbook(readFileSync(path.join(batchDir(), WORKBOOK)));
    expect(intake.assets.map((a) => a.values["asset.code"])).toEqual(["00412", "00413", "00414", "E20-07", "PC-11"]);
    expect(intake.company.values).toMatchObject({ "company.name": "Example Rentals", "approver.name": "Robin Vale" });
    // New models start with "Manual changes by year or serial?" = Not sure, so checking it is on the to-do list.
    expect(intake.models.map((m) => m.values["model.manual_depends"])).toEqual(["Not sure", "Not sure", "Not sure"]);
    expect(JSON.parse(readFileSync(check("fleet-mapping.json"), "utf8")).unmapped_columns).toEqual(["Daily Rate", "Location"]);
    expect(first.run.manifest).toMatchObject({ written: true, valid: true, assets: 5 });
    expect(first.run.inbox).toEqual({ checked: true, files: 1 });
    // Kit 2.1: no early preview or go-live draft and no tag order (launch, release and tags write those).
    expect(readdirSync(check()).sort()).toEqual([
      "current-import.csv",
      "fleet-mapping.json",
      "manifest.json",
      "questions-email-v1.txt",
      "questions-email-versions.json",
      "questions-email.txt",
      "readiness.xlsx",
      "run.json",
      "to-do.md",
    ]);
    // The question names the machine's row in the customer's own list.
    expect(readFileSync(check("questions-email.txt"), "utf8")).toContain("PC-11 (Plate compactor, row 6 of your list): which make and model is it?");

    const again = await checkBatch("Example Rentals", { root });
    expect(again.filled).toBeNull();
    expect(readdirSync(batchDir()).filter((n) => n.startsWith("setup-workbook.before-fill"))).toEqual(["setup-workbook.before-fill.xlsx"]);
    expect(again.run.summary).toEqual(first.run.summary);
  });

  it("removes the questions email once there's nothing left to ask, and writes the received email (Day 0) instead", async () => {
    await startBatch("Example Rentals", { root, sender: "Sam Example" });
    writeFileSync(path.join(batchDir(), "inbox", "fleet.csv"), ONE_TRAILER);
    const first = await checkBatch("Example Rentals", { root });
    expect(existsSync(check("questions-email.txt"))).toBe(true);
    expect(existsSync(check("received-email.txt"))).toBe(false);
    expect(first.run).toMatchObject({ received_email: null, target_date: null });
    // A kit 2.0 batch may still hold the early drafts: the check removes them.
    for (const f of ["email-3-preview-ready.txt", "email-4-live.txt"]) writeFileSync(check(f), "old draft\n");
    // The call answers everything.
    await answerAll();
    const { run } = await checkBatch("Example Rentals", { root, checkedAt: "2026-12-09T18:00:00.000Z" });
    expect(run.items.customer).toBe(0);
    expect(run.questions_email).toMatch(/^not needed/);
    expect(existsSync(check("questions-email.txt"))).toBe(false);
    for (const f of ["email-3-preview-ready.txt", "email-4-live.txt", "tag-order.xlsx"]) expect(existsSync(check(f)), f).toBe(false);
    // Day 0 is Wednesday 2026-12-09 (Pacific Time): the target is three working days later, Monday 2026-12-14.
    expect(run).toMatchObject({ received_email: "received-email.txt", target_date: "2026-12-14" });
    const received = readFileSync(check("received-email.txt"), "utf8");
    expect(received).toContain("Monday, December 14");
    expect(received).toMatch(/target, not a guarantee/);
    expect(received).toMatch(/\nSam Example\nMulemark\n$/);
    expect(received).not.toMatch(/\{\{(company_name|asset_count|model_count|target_date|scope_note|sender_name)\}\}/);
  });

  it("asks which list to use when inbox\\ has several, and takes --list", async () => {
    await startBatch("Example Rentals", { root });
    copyFileSync(FLEET, path.join(batchDir(), "inbox", "a.csv"));
    copyFileSync(FLEET, path.join(batchDir(), "inbox", "b.csv"));
    await expect(checkBatch("Example Rentals", { root })).rejects.toThrow(/2 spreadsheets \(a\.csv, b\.csv\).*--list/);
    const { filled } = await checkBatch("Example Rentals", { root, list: "b.csv" });
    expect(filled.from).toBe("b.csv");
  });

  it("takes --list only for a file really inside inbox\\, and refuses a linked inbox\\ before reading anything", async () => {
    await startBatch("Example Rentals", { root });
    const wbPath = path.join(batchDir(), WORKBOOK);
    const before = readFileSync(wbPath);
    copyFileSync(FLEET, path.join(root, "elsewhere.csv"));
    await expect(checkBatch("Example Rentals", { root, list: "../setup-workbook.xlsx" })).rejects.toThrow(/must be a file inside the batch's inbox/);
    await expect(checkBatch("Example Rentals", { root, list: path.join(root, "elsewhere.csv") })).rejects.toThrow(/must be a file inside the batch's inbox/);
    await expect(checkBatch("Example Rentals", { root, list: "missing.csv" })).rejects.toThrow(/doesn't exist/);
    // A folder outside, joined into inbox\ by a junction: its list is outside, whatever the path says.
    mkdirSync(path.join(root, "away"));
    copyFileSync(FLEET, path.join(root, "away", "fleet.csv"));
    symlinkSync(path.join(root, "away"), path.join(batchDir(), "inbox", "away"), "junction");
    await expect(checkBatch("Example Rentals", { root, list: "away/fleet.csv" })).rejects.toThrow(/must be a file inside the batch's inbox/);
    expect(Buffer.compare(readFileSync(wbPath), before)).toBe(0);
    // inbox\ itself a junction to a folder elsewhere: refused before the list in it is read.
    rmSync(path.join(batchDir(), "inbox"), { recursive: true, force: true });
    symlinkSync(path.join(root, "away"), path.join(batchDir(), "inbox"), "junction");
    await expect(checkBatch("Example Rentals", { root })).rejects.toMatchObject({ code: "inbox-link" });
    expect(Buffer.compare(readFileSync(wbPath), before)).toBe(0);
    expect(existsSync(path.join(batchDir(), "setup-workbook.before-fill.xlsx"))).toBe(false);
  });

  it("lists refused inbox files for Mulemark, and never reads them", async () => {
    await startBatch("Example Rentals", { root });
    writeFileSync(path.join(batchDir(), "inbox", "fleet.csv"), ONE_TRAILER);
    writeFileSync(path.join(batchDir(), "inbox", "Company", "logo.png."), "x");
    mkdirSync(path.join(root, "away"));
    symlinkSync(path.join(root, "away"), path.join(batchDir(), "inbox", "Photos", "T-1"), "junction");
    const { run } = await checkBatch("Example Rentals", { root });
    const todo = readFileSync(check("to-do.md"), "utf8");
    expect(todo).toContain(String.raw`inbox\Company\logo.png.: its name has a dot or a space at the end, so it wasn't read.`);
    expect(todo).toContain(String.raw`inbox\Photos\T-1 is a link to somewhere else (a shortcut, junction or symbolic link), so it wasn't read.`);
    expect(run.items.mulemark).toBeGreaterThanOrEqual(2);
  });

  it("keeps the questions email current, and numbers a new version, marked, each time its questions change", async () => {
    await startBatch("Example Rentals", { root });
    await answer({ "Support phone renters see": "604-555-0100" });
    writeFileSync(path.join(batchDir(), "inbox", "fleet.csv"), ONE_TRAILER);
    const first = await checkBatch("Example Rentals", { root });
    const v1 = readFileSync(check("questions-email-v1.txt"), "utf8");
    expect(readFileSync(check("questions-email.txt"), "utf8")).toBe(v1);
    expect(v1).toContain("Who approves your pages before they go live? Their name, job title, email.");
    expect(v1).not.toMatch(/\[New\]|\[Still open\]|Answered since|Which phone number/);
    expect(first.run.questions_email_version).toBe(1);
    expect(first.run.questions.length).toBe(first.run.items.customer);
    expect(first.run.questions.every((q) => q.status === "new" && /^Q-[0-9a-f]{6}$/.test(q.id))).toBe(true);

    // Nothing changed: still version 1.
    const same = await checkBatch("Example Rentals", { root });
    expect(same.run.questions_email_version).toBe(1);
    expect(versionFiles()).toEqual(["questions-email-v1.txt"]);

    // The approver's name given (the question stays open, shorter), the ship-to answered, the phone taken off again.
    await answer({ "Who approves the pages: name": "Robin Vale", "Ship tags to": "100 Example Street, Example City", "Support phone renters see": null });
    const second = await checkBatch("Example Rentals", { root });
    expect(second.run.questions_email_version).toBe(2);
    expect(versionFiles()).toEqual(["questions-email-v1.txt", "questions-email-v2.txt"]);
    const v2 = readFileSync(check("questions-email-v2.txt"), "utf8");
    expect(readFileSync(check("questions-email.txt"), "utf8")).toBe(v2);
    expect(readFileSync(check("questions-email-v1.txt"), "utf8")).toBe(v1);
    expect(v2).toContain("[New] Which phone number or email should renters use to reach you?");
    expect(v2).toContain("[Still open] Who approves your pages before they go live? Their job title, email.");
    expect(v2).toContain("Answered since our last email, thank you:\n\n- Where should we ship the tags, and who will sign for them?");
    const id = (code) => questionId("company", "company", code);
    expect(second.run.questions).toEqual(expect.arrayContaining([{ id: id("support-missing"), status: "new" }, { id: id("approver-missing"), status: "still open" }]));
    expect(second.run.questions_resolved).toEqual([id("tags-ship-to")]);
    const record = JSON.parse(readFileSync(check("questions-email-versions.json"), "utf8"));
    expect(record.schema).toBe("mulemark-questions-email/1.0");
    expect(record.versions.map((v) => [v.version, v.file])).toEqual([
      [1, "questions-email-v1.txt"],
      [2, "questions-email-v2.txt"],
    ]);

    // A rerun re-renders the same marked draft; a lost record never overwrites a numbered copy.
    await checkBatch("Example Rentals", { root });
    expect(readFileSync(check("questions-email.txt"), "utf8")).toBe(v2);
    renameSync(check("questions-email-versions.json"), check("versions-old.json"));
    const lost = await checkBatch("Example Rentals", { root });
    expect(lost.run.questions_email_version).toBe(3);
    expect(readFileSync(check("questions-email-v2.txt"), "utf8")).toBe(v2);

    // Everything answered: the draft goes; the numbered copies and their record stay.
    await answerAll();
    const done = await checkBatch("Example Rentals", { root });
    expect(done.run.items.customer).toBe(0);
    expect(done.run.questions_email_version).toBeNull();
    expect(existsSync(check("questions-email.txt"))).toBe(false);
    expect(versionFiles()).toEqual(["questions-email-v1.txt", "questions-email-v2.txt", "questions-email-v3.txt"]);
    expect(existsSync(check("questions-email-versions.json"))).toBe(true);
  });

  it("reads a list below a title line, and refuses one with no unit-number column", async () => {
    await startBatch("Example Rentals", { root });
    writeFileSync(path.join(batchDir(), "inbox", "fleet.csv"), `Example Rentals - Equipment Master List\r\nPrinted 2026-11-24\r\n\r\n${readFileSync(FLEET, "utf8")}`);
    const { filled, report } = await checkBatch("Example Rentals", { root });
    expect(filled.rows).toBe(5);
    expect(report.reader_notes).toEqual(["Skipped 3 lines above the header row."]);
    await startBatch("Example Rentals", { root, batch: 2 });
    writeFileSync(path.join(batchDir(2), "inbox", "fleet.csv"), "Name,Price\r\nTrailer,59\r\n");
    await expect(checkBatch("Example Rentals", { root })).rejects.toThrow(/no header row with a unit number column/);
  });

  it("says what to do with an old Excel export", async () => {
    await startBatch("Example Rentals", { root });
    writeFileSync(path.join(batchDir(), "inbox", "fleet.xls"), "not really excel");
    const { notes, run } = await checkBatch("Example Rentals", { root });
    expect(notes).toEqual(["inbox\\fleet.xls is an old Excel or text export: open it in Excel and Save As .xlsx into inbox\\, then run this again."]);
    expect(run.items.mulemark).toBeGreaterThan(0);
    expect(readFileSync(check("to-do.md"), "utf8")).toContain("inbox\\fleet.xls: an old Excel or text export the check can't read.");
  });

  it("flags plain-number unit numbers once (a note asks the customer), merges model spellings and leaves out category codes", async () => {
    await startBatch("Example Rentals", { root });
    writeFileSync(
      path.join(batchDir(), "inbox", "fleet.csv"),
      ["Unit #,Description,Mfr,Model #,Class", "401,Utility trailer,Big Tex,30SA-12,TRL-UTIL", "402,Utility trailer,Big Tex,30SA-12,TRL-UTIL", "403,Utility trailer,BIG TEX,30SA12,TRL-UTIL", "PC-4,Plate compactor,Wacker Neuson,,COMP"].join("\r\n"),
    );
    const { report } = await checkBatch("Example Rentals", { root });
    expect(report.plain_number_codes).toBe("401–403");
    expect(report.merged_model_spellings).toEqual([{ kept: "Big Tex 30SA-12", merged: ["BIG TEX 30SA12"] }]);
    expect(report.category_codes_not_used).toEqual(["TRL-UTIL"]);
    const intake = await readWorkbook(readFileSync(path.join(batchDir(), WORKBOOK)));
    expect(intake.models.map((m) => m.values["model.name"])).toEqual(["Big Tex 30SA-12"]);
    expect(intake.models[0].values["model.category"]).toBeNull();
    expect(intake.assets.every((a) => !a.values["asset.category"])).toBe(true);
    expect(intake.notes.map((n) => n.values["note.about"])).toEqual(["Unit numbers"]);
    const questions = readFileSync(check("questions-email.txt"), "utf8");
    expect(questions).toContain("Your list has unit numbers like 401–403. Are they exactly like that on your machines, or do they start with zeros (like 00401)?");
    expect(questions).toContain("PC-4 (Plate compactor, row 5 of your list): which Wacker Neuson model is it?");
    expect(questions).not.toContain("Wacker Neuson (1 machine)");
  });

  it("uses the latest batch unless told otherwise, and picks up prepared.json", async () => {
    await startBatch("Example Rentals", { root });
    await startBatch("Example Rentals", { root, batch: 2 });
    copyFileSync(FLEET, path.join(batchDir(2), "inbox", "fleet.csv"));
    writeFileSync(path.join(batchDir(2), "prepared.json"), JSON.stringify([{ model_name: "Big Tex 35SA", model_key: "bigtex.35sa.12" }]));
    const { dir, run } = await checkBatch("Example Rentals", { root });
    expect(dir).toBe(batchDir(2));
    expect(run.batch_id).toBe("example-rentals-batch-2");
    expect(run.prepared_models).toEqual(["Big Tex 35SA"]);
    await expect(checkBatch("Example Rentals", { root, batch: 5 })).rejects.toThrow(/no batch-5/);
    await expect(checkBatch("Nobody Yet", { root })).rejects.toThrow(/No batch for "Nobody Yet" yet/);
  });

  it("says to close the workbook in Excel when it can't be written, and changes nothing", async () => {
    await startBatch("Example Rentals", { root });
    copyFileSync(FLEET, path.join(batchDir(), "inbox", "fleet.csv"));
    const wbPath = path.join(batchDir(), WORKBOOK);
    const before = readFileSync(wbPath);
    chmodSync(wbPath, 0o444);
    try {
      await expect(checkBatch("Example Rentals", { root })).rejects.toThrow(/setup-workbook\.xlsx is open in another program\. Close it in Excel/);
    } finally {
      chmodSync(wbPath, 0o666);
    }
    expect(Buffer.compare(readFileSync(wbPath), before)).toBe(0);
    expect(existsSync(path.join(batchDir(), "setup-workbook.before-fill.xlsx"))).toBe(false);
  });

  it("says to close a check output in Excel before rewriting anything", async () => {
    await startBatch("Example Rentals", { root });
    copyFileSync(FLEET, path.join(batchDir(), "inbox", "fleet.csv"));
    await checkBatch("Example Rentals", { root });
    const todo = readFileSync(check("to-do.md"));
    chmodSync(check("readiness.xlsx"), 0o444);
    try {
      await expect(checkBatch("Example Rentals", { root })).rejects.toThrow(/readiness\.xlsx is open in another program/);
    } finally {
      chmodSync(check("readiness.xlsx"), 0o666);
    }
    expect(Buffer.compare(readFileSync(check("to-do.md")), todo)).toBe(0);
  });
});
