/**
 * Engineering Phase E4B — the inbox is untrusted too. listUpload walks it with lstat and never follows a link; a link,
 * junction or other reparse point, an alternate data stream, a control or invisible character, a Windows device name
 * or a name ending in a dot or space comes back refused (a Mulemark item, never a crash, never read). A list named for
 * the check (--list) must really be inside inbox\.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listUpload, resolveInboxFile, shownName, unsafeName } from "./check.mjs";

let root;
let inbox;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "mulemark-inbox-"));
  inbox = path.join(root, "inbox");
  mkdirSync(inbox);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const put = (rel, data = "x") => {
  const full = path.join(inbox, ...rel.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, data);
  return full;
};

describe("inbox names", () => {
  it("refuses names Windows can't handle safely, or that disguise a file, and nothing else", () => {
    const refused = [
      ["CON", /devices/],
      ["con.txt", /devices/],
      ["Nul.tar.gz", /devices/],
      ["COM1.pdf", /devices/],
      ["lpt9", /devices/],
      ["COM¹.txt", /devices/],
      ["report.", /dot or a space/],
      ["report ", /dot or a space/],
      ["photo.jpg:hidden", /colon/],
      ["invoice‮fdp.exe", /invisible or text-direction/],
      ["zero​width.jpg", /invisible or text-direction/],
      ["﻿bom.pdf", /invisible or text-direction/],
      ["iso⁦late.pdf", /invisible or text-direction/],
      ["tab\tname.pdf", /control/],
      ["del\u007F.pdf", /control/],
      ["a\\b.pdf", /separator/],
      ["a/b.pdf", /separator/],
      ["..", /no usable name/],
    ];
    for (const [name, why] of refused) expect(unsafeName(name), JSON.stringify(name)).toMatch(why);
    for (const name of ["Photo café 1.jpg", "IMG 7001.jpg", "CONSOLE.txt", "con-tract.pdf", "Nullarbor.pdf", "COM10.txt", ".hidden-but-fine", "Model documents", "35SA side.jpg"]) expect(unsafeName(name), name).toBeNull();
    expect(shownName("invoice‮fdp.exe")).toBe("invoice<U+202E>fdp.exe");
  });

  it("lists inbox without following links, refusing what could disguise or redirect a file", async () => {
    put("fleet.csv", "Unit #\r\n1\r\n");
    put("Photos/00412/IMG_1.jpg");
    put("Model documents/Big Tex 35SA/manual.pdf");
    put("report.");
    put("CON");
    put("invoice‮fdp.exe");
    put("Photos/bad /a.jpg");
    const outside = path.join(root, "elsewhere");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "secret.pdf"), "secret");
    symlinkSync(outside, path.join(inbox, "Photos", "linked"), "junction");
    const items = await listUpload(inbox);
    expect(items.filter((i) => !i.refused)).toEqual([
      { path: "fleet.csv", bytes: 11, list: true },
      { path: "Model documents/Big Tex 35SA/manual.pdf", bytes: 1 },
      { path: "Photos/00412/IMG_1.jpg", bytes: 1 },
    ]);
    expect(items.filter((i) => i.refused).map(({ path: p, refused }) => [p, refused])).toEqual([
      ["CON", "inbox-unsafe-name"],
      ["invoice<U+202E>fdp.exe", "inbox-unsafe-name"],
      ["Photos/bad ", "inbox-unsafe-name"],
      ["Photos/linked", "inbox-link"],
      ["report.", "inbox-unsafe-name"],
    ]);
    // Nothing behind the link, or inside a refused folder, is listed.
    expect(JSON.stringify(items)).not.toMatch(/secret|a\.jpg/);
  });

  it("refuses a file's symbolic link (where Windows lets this account make one)", async (ctx) => {
    const target = path.join(root, "target.pdf");
    writeFileSync(target, "x");
    try {
      symlinkSync(target, path.join(inbox, "manual.pdf"), "file");
    } catch (error) {
      if (error.code === "EPERM") return ctx.skip();
      throw error;
    }
    expect(await listUpload(inbox)).toEqual([{ path: "manual.pdf", bytes: 0, refused: "inbox-link" }]);
    await expect(resolveInboxFile(inbox, "manual.pdf")).rejects.toThrow(/is a link/);
  });

  it("refuses an inbox that is itself a link", async () => {
    const real = path.join(root, "real-inbox");
    mkdirSync(real);
    symlinkSync(real, path.join(root, "linked-inbox"), "junction");
    await expect(listUpload(path.join(root, "linked-inbox"))).rejects.toMatchObject({ code: "inbox-link", message: expect.stringMatching(/a link to another folder/) });
  });
});

describe("the list named for the check", () => {
  it("must really be inside inbox\\, links resolved, with a safe name", async () => {
    put("fleet.csv");
    put("branch/other.csv");
    put("report.");
    writeFileSync(path.join(root, "outside.csv"), "x");
    mkdirSync(path.join(root, "away"));
    writeFileSync(path.join(root, "away", "x.csv"), "x");
    symlinkSync(path.join(root, "away"), path.join(inbox, "away"), "junction");
    expect(await resolveInboxFile(inbox, "fleet.csv")).toMatchObject({ rel: "fleet.csv" });
    expect(await resolveInboxFile(inbox, path.join(inbox, "branch", "other.csv"))).toMatchObject({ rel: "branch/other.csv" });
    await expect(resolveInboxFile(inbox, "../outside.csv")).rejects.toThrow(/must be a file inside the batch's inbox/);
    await expect(resolveInboxFile(inbox, path.join(root, "outside.csv"))).rejects.toThrow(/must be a file inside the batch's inbox/);
    await expect(resolveInboxFile(inbox, "away/x.csv")).rejects.toThrow(/must be a file inside the batch's inbox/);
    await expect(resolveInboxFile(inbox, "missing.csv")).rejects.toThrow(/doesn't exist/);
    await expect(resolveInboxFile(inbox, "branch")).rejects.toThrow(/isn't a file/);
    await expect(resolveInboxFile(inbox, "report.")).rejects.toThrow(/dot or a space at the end/);
  });
});
