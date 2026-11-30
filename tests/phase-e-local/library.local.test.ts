import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type pg from "pg";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getPublicDocuments } from "@/lib/public/documents-server";

import { FIXTURE_PASSWORD } from "./fixture";
import { anonClient, count, db, packagePathFrom, runTool, runToolAsync, serviceClient, signIn, tempRoot } from "./support";

/**
 * Engineering Phase E4A — the content library's local rehearsal (docs/phase-e/CONTENT_LIBRARY.md §7), with SYNTHETIC
 * data only: two fictional tenants, two generated PDFs, a manifest and a source vault in a temp folder. It runs the real
 * operator tools against the LOCAL stack and is independent of rehearsal.local.test.ts (its own ids, all `e4a…`).
 *
 *   ingest     two identical ingests started at once converge on one file row and one revision; a repeat is a no-op
 *   share      one approved manual linked from both tenants' public documents; the scan page's own loader serves
 *              both from the same stored file
 *   restore    both tenants and the library archived, wiped, restored: the same rows, both links serve the same bytes,
 *              the second tenant's restore re-hashes the shared file instead of uploading it again
 *   unlink     one tenant removing its link (as its own admin) leaves the other tenant's document served
 *   cleanup    a stored object with no row is reported, quarantined and put back; a file in use is never moved
 */

const CONTENT = "scripts/content/content-library.mjs";
const ARCHIVE = "scripts/phase-e/showcase-archive.mjs";
const RESTORE = "scripts/phase-e/showcase-restore.mjs";

const ORG_A = "e4a00000-0000-4000-8000-00000000000a";
const ORG_B = "e4a00000-0000-4000-8000-00000000000b";
const T = {
  A: { org: ORG_A, asset: "e4a10000-0000-4000-8000-00000000000a", qr: "e4a20000-0000-4000-8000-00000000000a", doc: "e4a30000-0000-4000-8000-00000000000a", code: "e4a-lib-a" },
  B: { org: ORG_B, asset: "e4a10000-0000-4000-8000-00000000000b", qr: "e4a20000-0000-4000-8000-00000000000b", doc: "e4a30000-0000-4000-8000-00000000000b", code: "e4a-lib-b" },
} as const;
const B_ADMIN = { auth: "e4a40000-0000-4000-8000-00000000000b", profile: "e4a50000-0000-4000-8000-00000000000b", email: "library.b.admin@phase-e-fixture.invalid" };
const OLD_URL = "https://docs.synthetic-works.invalid/sw-10-manual";

const sha256 = (bytes: Buffer | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

let client: pg.Client;
let root = "";
let manifestFile = "";
let vault = "";
let manualRevision = "";
let manualObject = "";
let manualSha = "";
let guideSha = "";
const packages: { A?: string; B?: string; library?: string } = {};
let contentBefore = "";

async function syntheticPdf(lines: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(lines[0]);
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  lines.forEach((line, i) => page.drawText(line, { x: 72, y: 700 - i * 24, size: 14, font }));
  return Buffer.from(await pdf.save());
}

function entry(id: string, file: { path: string; bytes: Buffer }, title: string) {
  return {
    entry_id: id,
    scope: "library",
    delivery: "hosted",
    file: { vault_path: file.path, sha256: sha256(file.bytes), bytes: file.bytes.length, content_type: "application/pdf" },
    revision: {
      manufacturer: "Synthetic Works",
      model: "SW-10",
      configuration: null,
      serial_from: null,
      serial_to: null,
      model_years: null,
      applicability_notes: "Synthetic rehearsal content.",
      document_type: "manual",
      title,
      edition: "Rev. A",
      language: "en-US",
      part_number: null,
      version_label: null,
      source_url: null,
      retrieved_at: null,
      source_last_modified: null,
      rights_status: "owned",
      redistribution: "public-host",
      shareable_across_orgs: true,
      license_url: null,
      attribution: "Synthetic Works (fixture)",
      permission_ref: null,
    },
  };
}

const content = (args: string[]) => runTool(CONTENT, ["--target=local", ...args]);
const ingest = (id: string) => ["ingest", `--entry=${id}`, `--manifest=${manifestFile}`, `--vault=${vault}`, "--apply"];

async function servedBytes(assetId: string): Promise<{ titles: string[]; sha: string | null; meta: unknown }> {
  const docs = await getPublicDocuments(anonClient() as never, assetId);
  const manual = docs.find((d) => d.title === "SW-10 operator's manual");
  // An external link is never fetched (its host is a reserved .invalid name): only stored files are hashed.
  if (!manual || manual.external) return { titles: docs.map((d) => d.title), sha: null, meta: manual?.meta ?? null };
  const res = await fetch(manual.href);
  expect(res.status, `download for ${assetId}`).toBe(200);
  return { titles: docs.map((d) => d.title), sha: sha256(Buffer.from(await res.arrayBuffer())), meta: manual.meta ?? null };
}

/** Every content row this rehearsal can see, as the database holds it (to compare before the wipe and after the restore). */
async function contentState(): Promise<string> {
  const files = await client.query(`select to_jsonb(f) as j from public.content_files f order by id`);
  const revisions = await client.query(`select to_jsonb(r) as j from public.content_revisions r order by id`);
  const links = await client.query(
    `select id, organization_id, asset_id, title, visibility, url, content_revision_id from public.documents where organization_id = any($1::uuid[]) order by id`,
    [[ORG_A, ORG_B]]
  );
  return JSON.stringify({ files: files.rows, revisions: revisions.rows, links: links.rows });
}

beforeAll(async () => {
  client = await db();
  root = tempRoot("library");
  vault = path.join(root, "vault");
  mkdirSync(path.join(vault, "synthetic"), { recursive: true });
  const manual = await syntheticPdf(["Synthetic Works SW-10", "Operator's manual (fixture)", `Run ${randomUUID()}`]);
  const guide = await syntheticPdf(["Synthetic Works SW-10", "Quick guide (fixture)", `Run ${randomUUID()}`]);
  writeFileSync(path.join(vault, "synthetic", "sw-10-manual.pdf"), manual);
  writeFileSync(path.join(vault, "synthetic", "sw-10-guide.pdf"), guide);
  manualSha = sha256(manual);
  guideSha = sha256(guide);
  manifestFile = path.join(root, "library-manifest.json");
  writeFileSync(
    manifestFile,
    `${JSON.stringify(
      {
        schema: "mulemark-content-library-manifest/1.0",
        fetch_allow_hosts: [],
        entries: [
          entry("e4a-local-manual", { path: "synthetic/sw-10-manual.pdf", bytes: manual }, "SW-10 operator's manual"),
          entry("e4a-local-guide", { path: "synthetic/sw-10-guide.pdf", bytes: guide }, "SW-10 quick guide"),
        ],
      },
      null,
      2
    )}\n`
  );
});

afterAll(async () => {
  await client?.end();
});

describe("E4A library: two tenants", () => {
  it("builds two synthetic tenants, each with a public asset, a published page, an active tag and a manual link", async () => {
    const admin = serviceClient();
    if (!(await admin.auth.admin.getUserById(B_ADMIN.auth)).data?.user) {
      const { error } = await admin.auth.admin.createUser({ id: B_ADMIN.auth, email: B_ADMIN.email, password: FIXTURE_PASSWORD, email_confirm: true });
      expect(error).toBeNull();
    }
    await client.query("begin");
    try {
      await client.query("set local session_replication_role = replica");
      for (const [key, t] of Object.entries(T)) {
        await client.query(`insert into public.organizations (id, name, slug, status) values ($1, $2, $3, 'active')`, [
          t.org,
          `Synthetic Library Tenant ${key}`,
          `e4a-library-tenant-${key.toLowerCase()}`,
        ]);
        await client.query(
          `insert into public.assets (id, organization_id, asset_code, asset_name, make, model, public_status) values ($1, $2, $3, 'Synthetic SW-10', 'Synthetic Works', 'SW-10', 'public')`,
          [t.asset, t.org, `SW10-${key}`]
        );
        await client.query(`insert into public.equipment_pages (asset_id, organization_id, is_published) values ($1, $2, true)`, [t.asset, t.org]);
        await client.query(
          `insert into public.qr_links (id, organization_id, asset_id, short_code, public_url, status, is_production_primary) values ($1, $2, $3, $4, $5, 'active', true)`,
          [t.qr, t.org, t.asset, t.code, `https://tags.synthetic.invalid/t/${t.code}`]
        );
        await client.query(
          `insert into public.documents (id, organization_id, asset_id, title, document_type, url, visibility, link_status) values ($1, $2, $3, 'SW-10 operator''s manual', 'manual', $4, 'public', 'ok')`,
          [t.doc, t.org, t.asset, OLD_URL]
        );
      }
      await client.query(
        `insert into public.profiles (id, auth_user_id, organization_id, name, email, role, status) values ($1, $2, $3, 'Synthetic Tenant B Admin', $4, 'customer_admin', 'active')`,
        [B_ADMIN.profile, B_ADMIN.auth, ORG_B, B_ADMIN.email]
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    }
    for (const t of Object.values(T)) expect((await servedBytes(t.asset)).titles).toEqual(["SW-10 operator's manual"]);
  });
});

describe("E4A library: ingest", () => {
  it("ingests the manual from the (synthetic) vault under review, and a repeat changes nothing", async () => {
    const first = content(ingest("e4a-local-manual"));
    expect(first.out, first.out).toMatch(/ingested: revision [0-9a-f-]{36} \(review_required\), file [0-9a-f-]{36}/);
    expect(first.status).toBe(0);
    manualRevision = /ingested: revision ([0-9a-f-]{36})/.exec(first.out)![1];
    const again = content(ingest("e4a-local-manual"));
    expect(again.out).toMatch(/already ingested as revision/);
    expect(again.status).toBe(0);
    const file = (await client.query(`select object_path, status, scope, organization_id from public.content_files where sha256 = $1`, [manualSha])).rows;
    expect(file).toHaveLength(1);
    expect(file[0]).toMatchObject({ status: "active", scope: "library", organization_id: null });
    expect(file[0].object_path).toMatch(/^library\/[0-9a-f-]{36}\.pdf$/);
    expect(file[0].object_path).not.toContain(manualSha.slice(0, 12));
    manualObject = file[0].object_path;
  });

  it("two identical ingests started at the same moment converge on one file row and one revision", async () => {
    const [one, two] = await Promise.all([
      runToolAsync(CONTENT, ["--target=local", ...ingest("e4a-local-guide")]),
      runToolAsync(CONTENT, ["--target=local", ...ingest("e4a-local-guide")]),
    ]);
    expect(one.status, one.out).toBe(0);
    expect(two.status, two.out).toBe(0);
    expect(await count(client, `select count(*)::int as n from public.content_files where sha256 = $1`, [guideSha])).toBe(1);
    expect(await count(client, `select count(*)::int as n from public.content_revisions where title = 'SW-10 quick guide'`)).toBe(1);
    const object = (await client.query(`select object_path, status from public.content_files where sha256 = $1`, [guideSha])).rows[0];
    expect(object.status).toBe("active");
    const { data, error } = await serviceClient().storage.from("content-library").download(object.object_path);
    expect(error).toBeNull();
    expect(sha256(Buffer.from(await (data as Blob).arrayBuffer()))).toBe(guideSha);
  });

  it("refuses bytes that differ from the manifest, and --vault on a hosted target", async () => {
    writeFileSync(path.join(vault, "synthetic", "sw-10-manual.pdf"), await syntheticPdf(["Tampered"]));
    const edited = runTool(CONTENT, ["--target=local", "ingest", "--entry=e4a-local-manual", `--manifest=${manifestFile}`, `--vault=${vault}`]);
    // The revision exists already, but the bytes are checked first: nothing is planned on tampered bytes.
    expect(edited.out).toMatch(/do not match the manifest's size and SHA-256/);
    expect(edited.status).toBe(1);
    const hosted = runTool(CONTENT, ["--target=staging", "ingest", "--entry=e4a-local-manual", `--vault=${vault}`], {
      NEXT_PUBLIC_SUPABASE_URL: "https://kwserenxwjxozztyigmw.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "local-placeholder",
    });
    expect(hosted.out).toMatch(/for the local stack only/);
    expect(hosted.status).toBe(1);
  });
});

describe("E4A library: one manual, two tenants", () => {
  it("is linked only once approved, then serves both tenants from the same stored file", async () => {
    const early = content(["link", `--revision=${manualRevision}`, `--document=${T.A.doc}`, "--apply"]);
    expect(early.out).toMatch(/only an approved revision is linked/);
    const approve = content(["approve", `--revision=${manualRevision}`, "--reviewer=Local rehearsal", "--apply"]);
    expect(approve.status, approve.out).toBe(0);
    for (const t of Object.values(T)) {
      const link = content(["link", `--revision=${manualRevision}`, `--document=${t.doc}`, "--apply"]);
      expect(link.out, link.out).toMatch(new RegExp(`linked: document ${t.doc}`));
      expect(link.status).toBe(0);
    }
    const a = await servedBytes(T.A.asset);
    const b = await servedBytes(T.B.asset);
    expect(a.sha).toBe(manualSha);
    expect(b.sha).toBe(manualSha);
    expect(a.meta).toMatchObject({ lines: [expect.stringMatching(/^PDF · .+ · Rev\. A$/), "Courtesy of Synthetic Works (fixture)"] });
    expect(await count(client, `select count(*)::int as n from public.content_files where sha256 = $1`, [manualSha])).toBe(1);
  });
});

describe("E4A library: archive, wipe, restore", () => {
  it("archives both tenants (with the library rows they use) and the whole library", () => {
    for (const key of ["A", "B"] as const) {
      const { status, out } = runTool(ARCHIVE, ["--target=local", `--org=${T[key].org}`, `--root=${tempRoot(`library-${key}`)}`]);
      expect(out, out).toMatch(/local synthetic package/);
      expect(status).toBe(0);
      packages[key] = packagePathFrom(out);
    }
    const lib = content(["archive", `--out=${tempRoot("library-pkg")}`]);
    expect(lib.out, lib.out).toMatch(/archived \d+ revision\(s\)/);
    expect(lib.status).toBe(0);
    packages.library = /to (.+content-library-local-\S+)$/m.exec(lib.out)![1].trim();
    const verify = runTool(CONTENT, ["verify-archive", `--dir=${packages.library}`]);
    expect(verify.out).toMatch(/verified:/);
    expect(verify.status).toBe(0);
  });

  it("wipes both tenants, the library rows and the stored files", async () => {
    contentBefore = await contentState();
    const objects = (await client.query(`select object_path from public.content_files`)).rows.map((r: { object_path: string }) => r.object_path);
    await client.query("begin");
    try {
      await client.query(`delete from public.organizations where id = any($1::uuid[])`, [[ORG_A, ORG_B]]);
      // Approved library rows can never be deleted through the guards; a disaster that loses them is simulated here.
      await client.query("set local session_replication_role = replica");
      await client.query(`delete from public.content_revisions`);
      await client.query(`delete from public.content_files`);
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    }
    const removed = await serviceClient().storage.from("content-library").remove(objects);
    expect(removed.error).toBeNull();
    expect(await count(client, `select count(*)::int as n from public.content_revisions`)).toBe(0);
    expect((await servedBytes(T.A.asset)).titles).toEqual([]);
  });

  it("restores tenant A (bringing back the library rows and file it uses), then tenant B (re-hashing the shared file)", () => {
    const a = runTool(RESTORE, ["stack", `--archive=${packages.A}`]);
    expect(a.out, a.out).toMatch(/VERIFIED/);
    expect(a.status).toBe(0);
    const b = runTool(RESTORE, ["stack", `--archive=${packages.B}`]);
    expect(b.out, b.out).toMatch(/VERIFIED/);
    expect(b.out).toMatch(/"sharedPresent":1/);
    expect(b.status).toBe(0);
  });

  it("restores the rest of the library from its own package; existing rows and files must match", async () => {
    const { status, out } = content(["restore-archive", `--dir=${packages.library}`]);
    expect(out, out).toMatch(/restored \d+ row\(s\) and \d+ object\(s\)/);
    expect(status).toBe(0);
    expect(await contentState()).toBe(contentBefore);
    const again = content(["restore-archive", `--dir=${packages.library}`]);
    expect(again.out).toMatch(/restored 0 row\(s\) and 0 object\(s\)/);
  });

  it("serves both tenants the same bytes again", async () => {
    expect((await servedBytes(T.A.asset)).sha).toBe(manualSha);
    expect((await servedBytes(T.B.asset)).sha).toBe(manualSha);
  });
});

describe("E4A library: one tenant removes its link", () => {
  it("tenant B's admin removes B's document; tenant A's is still served from the same file", async () => {
    const admin = await signIn(B_ADMIN.email, FIXTURE_PASSWORD);
    const removed = await admin.from("documents").delete().eq("id", T.B.doc).select("id");
    expect(removed.error).toBeNull();
    expect(removed.data).toEqual([{ id: T.B.doc }]);
    // B cannot touch A's document or the library.
    const cross = await admin.from("documents").delete().eq("id", T.A.doc).select("id");
    expect(cross.data ?? []).toEqual([]);
    expect((await admin.from("content_files").select("id")).data ?? []).toEqual([]);
    expect((await servedBytes(T.B.asset)).titles).toEqual([]);
    expect((await servedBytes(T.A.asset)).sha).toBe(manualSha);
    expect(await count(client, `select count(*)::int as n from public.content_files where object_path = $1 and status = 'active'`, [manualObject])).toBe(1);
  });
});

describe("E4A library: objects with no row", () => {
  it("are reported, quarantined and put back; a file in use is never moved", async () => {
    const stray = `library/${randomUUID()}.pdf`;
    const up = await serviceClient().storage.from("content-library").upload(stray, await syntheticPdf(["Stray"]), { contentType: "application/pdf" });
    expect(up.error).toBeNull();
    const report = content(["report"]);
    expect(report.out).toMatch(new RegExp(`NO ROW: stored object ${stray}`));
    expect(report.out).not.toMatch(new RegExp(`NO ROW: stored object ${manualObject}`));
    const young = content(["quarantine", `--object=${stray}`, "--apply"]);
    expect(young.out).toMatch(/less than 48 hours old/);
    const inUse = content(["quarantine", `--object=${manualObject}`, "--older-than-hours=0", "--apply"]);
    expect(inUse.out).toMatch(/has a content_files row/);
    const moved = content(["quarantine", `--object=${stray}`, "--older-than-hours=0", "--apply"]);
    expect(moved.status, moved.out).toBe(0);
    const to = /moved \S+ → (quarantine\/\d{8}\/\S+)/.exec(moved.out)![1];
    expect(to.endsWith(stray)).toBe(true);
    const back = content(["quarantine", `--object=${to}`, "--undo", "--apply"]);
    expect(back.status, back.out).toBe(0);
    const { error } = await serviceClient().storage.from("content-library").download(stray);
    expect(error).toBeNull();
  });
});
