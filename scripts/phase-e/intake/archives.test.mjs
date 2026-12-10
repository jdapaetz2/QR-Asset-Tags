/**
 * Engineering Phase E5B — the kit's two archives (archives.mjs): byte-reproducible ZIPs for Mulemark's own records.
 * The customer ZIP holds only the customer's files, each byte-identical to the kit's copy; neither ZIP is ever emailed
 * (CONTENTS.txt says so). `phase-e:intake:build -- --check` compares the committed hashes; this checks what goes in.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { ARCHIVES, HANDWRITTEN, archiveHashesText, kitArchives } from "./archives.mjs";
import { KIT, PATHS, REPO } from "./kit-config.mjs";
import { readZip } from "./zip.mjs";

vi.setConfig({ testTimeout: 60_000 });
const MANIFEST = JSON.parse(readFileSync(path.join(PATHS.kit, "MANIFEST.json"), "utf8"));
const CUSTOMER_FILES = MANIFEST.files.map((f) => f.file).filter((f) => f.startsWith("customer/"));

describe("the kit archives", () => {
  it("are byte-reproducible: the same kit gives the same ZIPs and hashes", async () => {
    const [a, b] = [await kitArchives(PATHS.kit), await kitArchives(PATHS.kit)];
    expect(a.map((x) => x.name)).toEqual([ARCHIVES.customer, ARCHIVES.internal]);
    expect(a.map((x) => x.name)).toEqual([`mulemark-customer-kit-v${KIT.workbookVersion}.zip`, `mulemark-internal-kit-v${KIT.workbookVersion}.zip`]);
    for (let i = 0; i < a.length; i++) {
      expect(Buffer.compare(a[i].data, b[i].data)).toBe(0);
      expect(a[i].sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(archiveHashesText(a)).toBe(`${a[0].sha256}  ${a[0].name}\n${a[1].sha256}  ${a[1].name}\n`);
  });

  it("gives the same internal ZIP when the hand-written files were checked out with CRLF line endings", async () => {
    const repo = mkdtempSync(path.join(tmpdir(), "mulemark-archives-"));
    try {
      for (const [, rel] of HANDWRITTEN) {
        let text;
        try {
          text = readFileSync(path.join(REPO, rel), "utf8");
        } catch {
          continue; // the runbook arrives with E5B's docs; the archive skips a missing file the same way
        }
        mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        writeFileSync(path.join(repo, rel), text.replace(/\r?\n/g, "\r\n"));
      }
      const [lf, crlf] = [await kitArchives(PATHS.kit), await kitArchives(PATHS.kit, { repo })];
      expect(crlf[1].sha256).toBe(lf[1].sha256);
      for (const [name] of HANDWRITTEN) {
        const entry = readZip(lf[1].data).find((e) => e.name === name);
        if (entry) expect(entry.data.includes(13), name).toBe(false);
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("the customer ZIP holds the customer's files only, each as the kit has it, and says it is never emailed", async () => {
    const [customer] = await kitArchives(PATHS.kit);
    const entries = readZip(customer.data);
    expect(entries.map((e) => e.name)).toEqual(["CONTENTS.txt", ...CUSTOMER_FILES.map((f) => f.replace(/^customer\//, ""))]);
    expect(CUSTOMER_FILES.length).toBe(5);
    for (const e of entries.slice(1)) expect(Buffer.compare(e.data, readFileSync(path.join(PATHS.customer, e.name)))).toBe(0);
    // Nothing internal: no Word copies, no workbook, no drafts.
    expect(entries.some((e) => /\.docx$|setup-workbook|DRAFT|MANIFEST/i.test(e.name))).toBe(false);
    const contents = entries[0].data.toString("utf8");
    expect(contents).toContain("Archive only. Don't email this ZIP: mail filters often block ZIP files.");
    for (const f of entries.slice(1)) expect(contents).toMatch(new RegExp(`  ${f.name.replace(/\./g, "\\.")}: \\S`));
    expect(contents).not.toContain("See the runbook.");
  });

  it("the internal ZIP holds the generated files and the manifest, never the customer's folder or a local path", async () => {
    const [, internal] = await kitArchives(PATHS.kit);
    const entries = readZip(internal.data);
    const names = entries.map((e) => e.name);
    expect(names[0]).toBe("CONTENTS.txt");
    expect(names).toContain("MANIFEST.json");
    for (const f of MANIFEST.files.map((x) => x.file).filter((x) => !x.startsWith("customer/"))) expect(names).toContain(f);
    expect(names.some((n) => n.startsWith("customer/"))).toBe(false);
    expect(names.every((n) => !n.includes("\\") && !n.includes("..") && !/^[A-Za-z]:/.test(n) && !n.startsWith("/"))).toBe(true);
    expect(entries[0].data.toString("utf8")).toContain("Never send these to a customer.");
    for (const e of entries.filter((x) => /\.(md|txt|json|csv|sql)$/.test(x.name))) {
      const text = e.data.toString("utf8");
      expect(text, e.name).not.toMatch(/[A-Za-z]:\\Users\\|\/Users\/[a-z]|SERVICE_ROLE|sb_secret_|eyJhbGciOi/);
    }
  });
});
