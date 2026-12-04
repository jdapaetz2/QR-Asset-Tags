/**
 * Engineering Phase E4B — the package freeze (package.mjs): a batch's list, setup workbook, prepared.json and every
 * inbox file copied read-only into package\v<k>\ with package.json (paths, roles, sizes, SHA-256s and a package hash
 * that never depends on the time); the newest version reused while nothing changed; readPackage re-hashing a version
 * and naming what changed; and the refusals: the repository, OneDrive, refused inbox entries, an unclear list, no
 * workbook, a tampered newest version. Everything here is fictional (DEMO- units, example.com).
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REPO } from "./kit-config.mjs";
import { PACKAGE_SCHEMA, canonicalJson, freezePackage, packageSha256, packageVersions, readPackage } from "./package.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");

// Real file I/O: on Windows a freeze may retry a folder rename for up to 2 s while virus scanning holds a fresh file,
// and some tests freeze two or three times, so the 5 s default is too tight when the whole suite runs at once.
vi.setConfig({ testTimeout: 30_000 });

let root;
let batch;
const at = (...parts) => path.join(batch, ...parts);
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "mulemark-package-"));
  batch = path.join(root, "example-rentals", "batch-1");
  mkdirSync(at("inbox", "Photos", "DEMO-01"), { recursive: true });
  mkdirSync(at("inbox", "Model documents", "Big Tex 35SA"), { recursive: true });
  mkdirSync(at("inbox", "Company"), { recursive: true });
  writeFileSync(at("setup-workbook.xlsx"), "workbook bytes");
  writeFileSync(at("inbox", "fleet.csv"), "Unit #,Make,Model\r\nDEMO-01,Big Tex,35SA\r\n");
  writeFileSync(at("inbox", "Photos", "DEMO-01", "IMG_1.jpg"), "photo");
  writeFileSync(at("inbox", "Model documents", "Big Tex 35SA", "manual.pdf"), "%PDF-demo");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("freezePackage", () => {
  it("copies the list, the workbook, prepared.json and every inbox file, read-only, with package.json", async () => {
    writeFileSync(at("prepared.json"), "[]\n");
    const pkg = await freezePackage(batch, { now: new Date("2026-12-04T10:00:00Z") });
    expect(pkg).toMatchObject({ version: 1, reused: false, dir: at("package", "v1") });
    expect(pkg.files.map((f) => [f.path, f.role])).toEqual([
      ["inbox/Model documents/Big Tex 35SA/manual.pdf", "inbox"],
      ["inbox/Photos/DEMO-01/IMG_1.jpg", "inbox"],
      ["inbox/fleet.csv", "list"],
      ["prepared.json", "prepared"],
      ["setup-workbook.xlsx", "workbook"],
    ]);
    for (const f of pkg.files) {
      const copy = path.join(pkg.dir, ...f.path.split("/"));
      const source = f.path.startsWith("inbox/") ? at(...f.path.split("/")) : at(f.path);
      expect(readFileSync(copy).equals(readFileSync(source)), f.path).toBe(true);
      expect(f.bytes, f.path).toBe(readFileSync(source).length);
      expect(f.sha256, f.path).toBe(sha(readFileSync(source)));
      expect(statSync(copy).mode & 0o222, `${f.path} is read-only`).toBe(0);
    }
    // The sources stay as they were, and only the finished version is left in package\.
    expect(statSync(at("setup-workbook.xlsx")).mode & 0o200).not.toBe(0);
    expect(readdirSync(at("package"))).toEqual(["v1"]);

    const doc = JSON.parse(readFileSync(path.join(pkg.dir, "package.json"), "utf8"));
    expect(doc).toEqual({ schema: PACKAGE_SCHEMA, version: 1, created_at: "2026-12-04T10:00:00.000Z", files: pkg.files, package_sha256: pkg.package_sha256 });
    expect(statSync(path.join(pkg.dir, "package.json")).mode & 0o222).toBe(0);
    // package_sha256, worked out independently: the files sorted by path, keys in order, no spaces, no time.
    const sorted = [...doc.files].sort((a, b) => (a.path < b.path ? -1 : 1));
    const canonical = `[${sorted.map((f) => `{"bytes":${f.bytes},"path":${JSON.stringify(f.path)},"role":${JSON.stringify(f.role)},"sha256":${JSON.stringify(f.sha256)}}`).join(",")}]`;
    expect(sha(canonical)).toBe(doc.package_sha256);
    expect(packageSha256([...doc.files].reverse())).toBe(doc.package_sha256);
    expect(canonicalJson({ b: 1, a: [{ d: null, c: "x" }] })).toBe('{"a":[{"c":"x","d":null}],"b":1}');
  });

  it("reuses the newest version while nothing changed, whatever the time, and makes the next one when something did", async () => {
    const first = await freezePackage(batch, { now: new Date("2026-12-04T10:00:00Z") });
    const again = await freezePackage(batch, { now: new Date("2026-12-09T16:30:00Z") });
    expect(again).toMatchObject({ version: 1, reused: true, dir: first.dir, package_sha256: first.package_sha256, files: first.files });
    expect(readdirSync(at("package"))).toEqual(["v1"]);

    writeFileSync(at("inbox", "Photos", "DEMO-01", "IMG_2.jpg"), "photo 2");
    const second = await freezePackage(batch, { now: new Date("2026-12-09T16:30:00Z") });
    expect(second).toMatchObject({ version: 2, reused: false, dir: at("package", "v2") });
    expect(second.package_sha256).not.toBe(first.package_sha256);
    expect(second.files.find((f) => f.path === "inbox/Photos/DEMO-01/IMG_2.jpg")).toMatchObject({ role: "inbox", bytes: 7 });
    expect((await packageVersions(batch)).map((v) => v.name)).toEqual(["v1", "v2"]);
    expect(JSON.parse(readFileSync(path.join(second.dir, "package.json"), "utf8")).created_at).toBe("2026-12-09T16:30:00.000Z");
    // The earlier version is kept as it was.
    expect(await readPackage(first.dir)).toMatchObject({ ok: true, version: 1, package_sha256: first.package_sha256, problems: [] });
  });

  it("refuses the repository and OneDrive, by variable or by folder name", async () => {
    await expect(freezePackage(path.join(REPO, "docs"))).rejects.toThrow(/inside the repository/);
    const synced = path.join(root, "OneDrive - Example Org", "example-rentals", "batch-1");
    mkdirSync(synced, { recursive: true });
    writeFileSync(path.join(synced, "setup-workbook.xlsx"), "workbook bytes");
    await expect(freezePackage(synced)).rejects.toThrow(/inside OneDrive/);
    vi.stubEnv("OneDrive", root);
    await expect(freezePackage(batch)).rejects.toThrow(/inside OneDrive/);
    expect(existsSync(at("package"))).toBe(false);
    expect(existsSync(path.join(synced, "package"))).toBe(false);
  });

  it("refuses what the check refuses in inbox\\, a list it can't tell, a list outside inbox\\, and no workbook", async () => {
    mkdirSync(path.join(root, "away"));
    writeFileSync(path.join(root, "away", "other.pdf"), "elsewhere");
    symlinkSync(path.join(root, "away"), at("inbox", "Company", "linked"), "junction");
    writeFileSync(at("inbox", "Company", "logo.png."), "x");
    await expect(freezePackage(batch)).rejects.toMatchObject({ code: "package-inbox-refused", message: expect.stringMatching(/2 entries the check refuses \(inbox\\Company\\linked, inbox\\Company\\logo\.png\.\)/) });
    rmSync(at("inbox", "Company", "linked"));
    rmSync(at("inbox", "Company", "logo.png."));

    writeFileSync(at("inbox", "branch.xlsx"), "second list");
    await expect(freezePackage(batch)).rejects.toMatchObject({ code: "package-which-list" });
    await expect(freezePackage(batch, { listPath: "../setup-workbook.xlsx" })).rejects.toThrow(/must be a file inside the batch's inbox/);
    const pkg = await freezePackage(batch, { listPath: "fleet.csv" });
    expect(pkg.files.filter((f) => f.role === "list").map((f) => f.path)).toEqual(["inbox/fleet.csv"]);
    expect(pkg.files.find((f) => f.path === "inbox/branch.xlsx").role).toBe("inbox");
    expect(readdirSync(at("package"))).toEqual(["v1"]);

    rmSync(at("setup-workbook.xlsx"));
    await expect(freezePackage(batch)).rejects.toMatchObject({ code: "package-no-workbook" });
  });
});

describe("readPackage: the tamper check", () => {
  it("re-hashes a version and names a changed file and an added one; a tampered newest version stops the next freeze", async () => {
    const pkg = await freezePackage(batch);
    expect(await readPackage(pkg.dir)).toMatchObject({ ok: true, version: 1, files: pkg.files, problems: [] });
    const photo = path.join(pkg.dir, "inbox", "Photos", "DEMO-01", "IMG_1.jpg");
    chmodSync(photo, 0o666);
    writeFileSync(photo, "PHOTO");
    writeFileSync(path.join(pkg.dir, "inbox", "extra.txt"), "x");
    const report = await readPackage(pkg.dir);
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual([
      { path: "inbox/Photos/DEMO-01/IMG_1.jpg", problem: "content changed (SHA-256 differs)" },
      { path: "inbox/extra.txt", problem: "not in package.json" },
    ]);
    await expect(freezePackage(batch)).rejects.toMatchObject({ code: "package-tampered", message: expect.stringContaining("inbox/Photos/DEMO-01/IMG_1.jpg: content changed") });
    expect(readdirSync(at("package"))).toEqual(["v1"]);
  });

  it("catches an edited file list: a file dropped from it, an unsafe path added, a size changed", async () => {
    const pkg = await freezePackage(batch);
    const manifest = path.join(pkg.dir, "package.json");
    chmodSync(manifest, 0o666);
    const doc = JSON.parse(readFileSync(manifest, "utf8"));
    doc.files = doc.files.filter((f) => f.path !== "inbox/fleet.csv").map((f) => (f.path === "setup-workbook.xlsx" ? { ...f, bytes: f.bytes + 1 } : f));
    doc.files.push({ path: "../outside.txt", role: "inbox", bytes: 1, sha256: sha("x") });
    writeFileSync(manifest, JSON.stringify(doc));
    const report = await readPackage(pkg.dir);
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual(
      expect.arrayContaining([
        { path: "setup-workbook.xlsx", problem: "14 bytes, recorded 15" },
        { path: "../outside.txt", problem: "an unsafe path in package.json" },
        { path: "inbox/fleet.csv", problem: "not in package.json" },
        { path: "package.json", problem: "package_sha256 doesn't match its file list" },
      ]),
    );
    rmSync(manifest, { force: true });
    expect(await readPackage(pkg.dir)).toMatchObject({ ok: false, problems: [{ path: "package.json", problem: "missing" }] });
  });
});
