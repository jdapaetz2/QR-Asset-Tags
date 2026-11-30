import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  MANIFEST_SCHEMA,
  REVISION_FIELDS,
  applicabilityProblem,
  entryProblems,
  ingestKey,
  planHash,
  revisionRow,
  samePlan,
  vaultFile,
} from "./content-library.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST = JSON.parse(readFileSync(path.join(REPO, "docs/phase-e/library/library-manifest.json"), "utf8"));
const entry = (id) => structuredClone(MANIFEST.entries.find((e) => e.entry_id === id));

describe("the library manifest (E4A)", () => {
  it("is the known schema and every entry can be ingested as written", () => {
    expect(MANIFEST.schema).toBe(MANIFEST_SCHEMA);
    for (const e of MANIFEST.entries) expect(entryProblems(e), e.entry_id).toEqual([]);
  });

  it("hosts only the two Big Tex manuals, credited, on the recorded permission; the Bobcat and Cat manuals are links", () => {
    const hosted = MANIFEST.entries.filter((e) => e.delivery === "hosted");
    expect(hosted.map((e) => e.entry_id).sort()).toEqual(["bigtex-owners-2020", "bigtex-owners-2020-dump"]);
    for (const e of hosted) {
      expect(e.revision).toMatchObject({
        rights_status: "oem-permission",
        redistribution: "public-host",
        attribution: "Big Tex Trailer Manufacturing, LLC",
      });
      expect(e.revision.permission_ref).toMatch(/big-tex-permission-reply\.txt sha256:[0-9a-f]{64}/);
    }
    for (const id of ["bobcat-e20-omm-link", "cat-301-5-omm-link"]) {
      expect(entry(id)).toMatchObject({ delivery: "link", file: null, revision: { redistribution: "link-only", shareable_across_orgs: false } });
    }
  });

  it("records the exact bytes the E2A register recorded for the hosted manuals", () => {
    const register = JSON.parse(readFileSync(path.join(REPO, "docs/phase-e/packs/SOURCES_REGISTER.json"), "utf8"));
    const sources = new Map((register.sources ?? register.entries ?? []).map((s) => [s.source_id, s]));
    for (const e of MANIFEST.entries.filter((x) => x.delivery === "hosted")) {
      const source = sources.get(e.register_source_id);
      expect(source, e.register_source_id).toBeTruthy();
      expect(e.file.sha256).toBe(source.sha256);
      expect(e.file.bytes).toBe(source.bytes);
      expect(e.revision.source_url).toBe(source.url);
    }
  });
});

describe("entryProblems", () => {
  it("refuses hosting without a rights basis, library content that is private, and blocked content", () => {
    const e = entry("bigtex-owners-2020");
    e.revision.rights_status = "unknown";
    expect(entryProblems(e)).toContain("public-host needs a rights basis (not unknown or purchased-private)");
    const p = entry("bigtex-owners-2020");
    p.revision.redistribution = "private-only";
    expect(entryProblems(p)).toContain("library content is public-host or link-only");
    const b = entry("bobcat-e20-omm-link");
    b.revision.redistribution = "blocked";
    expect(entryProblems(b)).toContain("blocked content is never ingested");
  });

  it("requires a permission record for OEM permission, and attribution with a licence for Creative Commons", () => {
    const e = entry("bigtex-owners-2020");
    e.revision.permission_ref = null;
    expect(entryProblems(e)).toContain("oem-permission needs a permission_ref");
    e.revision.rights_status = "cc-by";
    e.revision.permission_ref = null;
    e.revision.license_url = null;
    expect(entryProblems(e)).toContain("Creative Commons content needs an attribution and a licence URL");
  });

  it("keeps a tenant entry inside one named organization, and a library entry outside every organization", () => {
    const t = entry("bigtex-owners-2020");
    t.scope = "tenant";
    t.revision.shareable_across_orgs = false;
    expect(entryProblems(t)).toContain("a tenant entry needs --org=<organization uuid>");
    expect(entryProblems(entry("bigtex-owners-2020"), { organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })).toContain(
      "a library entry belongs to no organization (drop --org)"
    );
  });

  it("refuses a vault path that leaves the vault, and a link entry with a file", () => {
    const e = entry("bigtex-owners-2020");
    e.file.vault_path = "../secrets.pdf";
    expect(entryProblems(e)).toContain("file.vault_path must be a relative path inside the source vault");
    const l = entry("cat-301-5-omm-link");
    l.file = { vault_path: "x.pdf", sha256: "0".repeat(64), bytes: 1, content_type: "application/pdf" };
    expect(entryProblems(l)).toContain("a link entry uploads nothing (file must be null)");
  });
});

describe("ingestKey and the revision row", () => {
  it("is stable for the same entry and changes with any edit or another organization", () => {
    const a = ingestKey(entry("bigtex-owners-2020"));
    expect(ingestKey(entry("bigtex-owners-2020"))).toBe(a);
    const edited = entry("bigtex-owners-2020");
    edited.revision.edition = "Rev. April 2020";
    expect(ingestKey(edited)).not.toBe(a);
    expect(ingestKey(entry("bigtex-owners-2020"), { organizationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })).not.toBe(a);
  });

  it("always starts under review, with every revision field", () => {
    const e = entry("bigtex-owners-2020");
    const row = revisionRow(e, { sourceFileId: "f1", key: ingestKey(e) });
    expect(row).toMatchObject({ scope: "library", organization_id: null, delivery: "hosted", source_file_id: "f1", review_status: "review_required" });
    for (const field of REVISION_FIELDS) expect(row).toHaveProperty(field);
  });
});

describe("applicabilityProblem", () => {
  it("matches the manufacturer and, when named, the model; serials are never compared", () => {
    const bobcat = entry("bobcat-e20-omm-link").revision;
    expect(applicabilityProblem({ make: "Bobcat", model: "E20" }, bobcat)).toBeNull();
    expect(applicabilityProblem({ make: "Bobcat", model: "E35" }, bobcat)).toMatch(/model/);
    expect(applicabilityProblem({ make: "Kubota", model: "U17" }, bobcat)).toMatch(/make/);
    const bigTex = entry("bigtex-owners-2020").revision;
    expect(applicabilityProblem({ make: "Big Tex", model: "35SA" }, bigTex)).toBeNull();
    expect(applicabilityProblem({ make: null, model: "35SA" }, bigTex)).toMatch(/no make/);
  });
});

describe("plans and the vault", () => {
  it("applies only an identical plan", () => {
    const plan = { command: "approve", revision: { id: "r1" }, reviewer: "Operator" };
    expect(samePlan(structuredClone(plan), plan)).toBe(true);
    expect(samePlan({ ...plan, reviewer: "Someone else" }, plan)).toBe(false);
    expect(planHash(plan)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("resolves vault paths inside the vault only", () => {
    const env = { USERPROFILE: path.resolve("/home/operator") };
    expect(vaultFile("e2a/oem/bigtex/manual.pdf", { env })).toBe(path.resolve("/home/operator/Mulemark-Sources/e2a/oem/bigtex/manual.pdf"));
    expect(() => vaultFile("../../etc/passwd", { env })).toThrow(/leaves the source vault/);
  });
});
