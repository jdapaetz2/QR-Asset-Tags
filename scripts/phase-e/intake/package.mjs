/**
 * Engineering Phase E4B — freeze a batch's intake into a read-only, hashed package, so a draft onboarding is built from
 * exactly the files that were checked, and can be resumed or re-checked later against the same bytes.
 *
 *   <batch>\package\v<k>\
 *     package.json          { schema, version, created_at, files: [{ path, role, bytes, sha256 }], package_sha256 }
 *     setup-workbook.xlsx   role "workbook"
 *     prepared.json         role "prepared" (when the batch has one)
 *     inbox\<their list>    role "list"
 *     inbox\…               role "inbox": every file the hardened inbox listing accepts (check.mjs listUpload), with
 *                           its relative path kept
 *
 * package_sha256 is the SHA-256 of the canonical JSON (object keys sorted, no spaces) of the files sorted by path, each
 * with path, role, bytes and sha256 only (never a time), so the same files give the same hash whenever they're frozen.
 * A freeze whose hash equals the newest version's reuses that version (no new folder), once it has re-checked it. A new
 * version is copied into a hidden folder and renamed when complete, so a half-made version never looks finished. The
 * copies and package.json are marked read-only. readPackage re-hashes a version and reports anything that changed.
 *
 * Refused (Errors with a code): a package inside the repository or OneDrive, a missing setup workbook, an inbox holding
 * entries the check refuses (links, unsafe names), two candidate lists, a source that isn't a normal file, a source that
 * changes while it's copied, and a newest version that no longer matches its package.json.
 */
import { createHash } from "node:crypto";
import { chmodSync, constants, createReadStream } from "node:fs";
import { access, copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { assertPrivateOut, isInside, listUpload, resolveInboxFile, unsafeName } from "./check.mjs";
import { WORKBOOK } from "./onboard.mjs";

export const PACKAGE_SCHEMA = "mulemark-intake-package/1.0";
/** The folder inside a batch that holds its package versions (v1, v2, …). */
export const PACKAGE_DIR = "package";
export const PACKAGE_ROLES = ["list", "workbook", "prepared", "inbox"];
const VERSION_DIR = /^v(\d+)$/;

/**
 * One file of a package: its path in the version folder (forward slashes), its role, its size and its SHA-256 (hex).
 * @typedef {{ path: string, role: "list" | "workbook" | "prepared" | "inbox", bytes: number, sha256: string }} PackageFile
 */
/**
 * What freezePackage returns. reused: the newest version already held exactly these files (no new folder was made).
 * @typedef {{ version: number, dir: string, package_sha256: string, files: PackageFile[], reused: boolean }} FrozenPackage
 */
/**
 * What readPackage returns: ok when nothing changed; otherwise problems names each path and what's wrong with it.
 * @typedef {{ ok: boolean, dir: string, version: number | null, created_at: string | null, package_sha256: string | null, files: PackageFile[], problems: { path: string, problem: string }[] }} PackageCheck
 */

const refuse = (code, message) => Object.assign(new Error(message), { code });
const exists = async (p) => {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
};

/** JSON with object keys sorted at every depth and no spaces: equal values always give equal text. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const entryOf = (f) => ({ path: f.path, role: f.role, bytes: f.bytes, sha256: f.sha256 });
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The package's hash: SHA-256 of the canonical JSON of its files (path, role, bytes, sha256), sorted by path. */
export function packageSha256(files) {
  const entries = files.filter((f) => f && typeof f === "object").map(entryOf).sort(byPath);
  return createHash("sha256").update(canonicalJson(entries)).digest("hex");
}

/** A file's SHA-256 and size, streamed (inbox files can be large). */
async function hashFile(file) {
  const h = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    h.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: h.digest("hex"), bytes };
}

/** A path package.json may name: relative, forward slashes, every part a safe file name. */
function safePackagePath(p) {
  if (typeof p !== "string" || p === "" || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false;
  return p.split("/").every((part) => part !== "" && !unsafeName(part));
}

/** The package versions in <batch>\package\, oldest first: [{ name: "v2", version: 2 }]. */
export async function packageVersions(batchDir) {
  let names = [];
  try {
    names = await readdir(path.join(path.resolve(batchDir), PACKAGE_DIR));
  } catch {
    return [];
  }
  return names
    .map((n) => VERSION_DIR.exec(n))
    .filter(Boolean)
    .map((m) => ({ name: m[0], version: Number(m[1]) }))
    .sort((a, b) => a.version - b.version);
}

/** A source file must be a normal file (not a link or a folder); null when it doesn't exist. */
async function sourceFile(file, what) {
  let st;
  try {
    st = await lstat(file);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) throw refuse("package-source", `${what} (${file}) isn't a normal file, so no package was made.`);
  return st;
}

/** Windows can briefly lock a just-written file (virus scanning): retry a folder rename for a moment. */
async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || (await exists(to))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** Every file under a folder (forward-slash relative paths), without following links; links are listed as entries. */
async function walkFiles(root) {
  const out = [];
  async function walk(dir, parts) {
    for (const name of await readdir(dir)) {
      const full = path.join(dir, name);
      const st = await lstat(full);
      if (st.isDirectory() && !st.isSymbolicLink()) await walk(full, [...parts, name]);
      else out.push([...parts, name].join("/"));
    }
  }
  await walk(root, []);
  return out;
}

/**
 * Freeze a batch: copy its customer list, setup-workbook.xlsx, prepared.json (if present) and every inbox file into
 * <batch>\package\v<k>\, read-only, with package.json. listPath names the customer's list in inbox\ (it must really be
 * inside inbox\); without it, the one spreadsheet at the top of inbox\ is the list (none: no "list" file). now sets
 * created_at. Returns { version, dir, package_sha256, files, reused }: reused when the newest version already holds
 * exactly these files (no new folder).
 *
 * @param {string} batchDir the batch folder (<private root>\<company>\batch-<n>)
 * @param {{ listPath?: string | null, now?: Date | string | number }} [options]
 * @returns {Promise<FrozenPackage>}
 */
export async function freezePackage(batchDir, { listPath = null, now = new Date() } = {}) {
  const batch = assertPrivateOut(batchDir);
  const root = assertPrivateOut(path.join(batch, PACKAGE_DIR));
  const inbox = path.join(batch, "inbox");

  const sources = [];
  const workbook = path.join(batch, WORKBOOK);
  if (!(await sourceFile(workbook, WORKBOOK))) throw refuse("package-no-workbook", `${workbook} is missing, so there's nothing to freeze.`);
  sources.push({ src: workbook, path: WORKBOOK, role: "workbook" });
  const prepared = path.join(batch, "prepared.json");
  if (await sourceFile(prepared, "prepared.json")) sources.push({ src: prepared, path: "prepared.json", role: "prepared" });

  const items = (await exists(inbox)) ? await listUpload(inbox) : [];
  const refused = items.filter((i) => i.refused);
  if (refused.length) {
    const shown = refused.map((i) => `inbox\\${i.path.replace(/\//g, "\\")}`).join(", ");
    throw refuse("package-inbox-refused", `inbox\\ holds ${refused.length === 1 ? "an entry" : `${refused.length} entries`} the check refuses (${shown}). Rename or remove ${refused.length === 1 ? "it" : "them"}, run the check again, then freeze.`);
  }
  let list = null;
  if (listPath) list = (await resolveInboxFile(inbox, listPath)).rel;
  else {
    const lists = items.filter((i) => i.list === true);
    if (lists.length > 1) throw refuse("package-which-list", `inbox\\ has ${lists.length} spreadsheets (${lists.map((i) => i.path).join(", ")}). Name the customer's list with listPath.`);
    list = lists[0]?.path ?? null;
  }
  if (list && !items.some((i) => i.path === list)) throw refuse("package-list", `The list ${list} isn't among the files in inbox\\.`);
  for (const i of items) sources.push({ src: path.join(inbox, ...i.path.split("/")), path: `inbox/${i.path}`, role: i.path === list ? "list" : "inbox" });

  const files = [];
  for (const s of sources) files.push({ ...s, ...(await hashFile(s.src)) });
  files.sort(byPath);
  const entries = files.map(entryOf);
  const sha = packageSha256(entries);

  // The newest version is reused when it holds exactly these files, once it has been re-checked.
  const newest = (await packageVersions(batch)).at(-1) ?? null;
  if (newest) {
    const dir = path.join(root, newest.name);
    const check = await readPackage(dir);
    if (!check.ok) throw refuse("package-tampered", `${dir} no longer matches its package.json (${check.problems.map((p) => `${p.path}: ${p.problem}`).join("; ")}). Find out what changed it before freezing again.`);
    if (check.package_sha256 === sha) return { version: newest.version, dir, package_sha256: sha, files: check.files, reused: true };
  }

  const version = (newest?.version ?? 0) + 1;
  const dir = path.join(root, `v${version}`);
  const partial = path.join(root, `.v${version}.partial-${process.pid}`);
  await mkdir(root, { recursive: true });
  await rm(partial, { recursive: true, force: true });
  try {
    for (const f of files) {
      const dest = path.join(partial, ...f.path.split("/"));
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(f.src, dest, constants.COPYFILE_EXCL);
      chmodSync(dest, 0o444);
      const copied = await hashFile(dest);
      if (copied.sha256 !== f.sha256 || copied.bytes !== f.bytes) throw refuse("package-source-changed", `${f.path} changed while it was being frozen (is it open in Excel?). Close it, then freeze again.`);
    }
    const doc = { schema: PACKAGE_SCHEMA, version, created_at: new Date(now).toISOString(), files: entries, package_sha256: sha };
    const manifest = path.join(partial, "package.json");
    await writeFile(manifest, `${JSON.stringify(doc, null, 2)}\n`, { flag: "wx" });
    chmodSync(manifest, 0o444);
    if (await exists(dir)) throw refuse("package-version-exists", `${dir} appeared while this package was being made (another freeze?). Run it again.`);
    await renameWithRetry(partial, dir);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
  return { version, dir, package_sha256: sha, files: entries, reused: false };
}

/**
 * Re-check a package version folder: package.json is readable and names this schema and version; every listed file is
 * there, a normal file inside the folder, with its recorded size and SHA-256; nothing unlisted was added; and
 * package_sha256 still matches the file list. Returns { ok, dir, version, created_at, package_sha256, files, problems:
 * [{ path, problem }] } (the tamper check).
 *
 * @param {string} dir a version folder (<batch>\package\v<k>)
 * @returns {Promise<PackageCheck>}
 */
export async function readPackage(dir) {
  const root = path.resolve(dir);
  const problems = [];
  const problem = (p, what) => problems.push({ path: p, problem: what });
  let doc;
  try {
    doc = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) problem("package.json", "not a package description");
  } catch (error) {
    problem("package.json", error.code === "ENOENT" ? "missing" : "not readable JSON");
  }
  if (problems.length) return { ok: false, dir: root, version: null, created_at: null, package_sha256: null, files: [], problems };
  if (doc.schema !== PACKAGE_SCHEMA) problem("package.json", `schema ${JSON.stringify(doc.schema)}, expected ${PACKAGE_SCHEMA}`);
  const folder = VERSION_DIR.exec(path.basename(root));
  if (folder && Number(folder[1]) !== doc.version) problem("package.json", `version ${JSON.stringify(doc.version)} in folder ${path.basename(root)}`);
  if (!Array.isArray(doc.files)) problem("package.json", "no file list");
  const files = Array.isArray(doc.files) ? doc.files.filter((f) => f && typeof f === "object") : [];
  const realRoot = await realpath(root).catch(() => root);
  const listed = new Set();
  for (const f of files) {
    if (!safePackagePath(f.path)) {
      problem(String(f.path), "an unsafe path in package.json");
      continue;
    }
    const key = f.path.toLowerCase();
    if (listed.has(key)) problem(f.path, "listed twice");
    listed.add(key);
    if (!PACKAGE_ROLES.includes(f.role)) problem(f.path, `unknown role ${JSON.stringify(f.role)}`);
    const full = path.join(root, ...f.path.split("/"));
    let st;
    try {
      st = await lstat(full);
    } catch {
      problem(f.path, "missing");
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      problem(f.path, "not a normal file");
      continue;
    }
    const real = await realpath(full).catch(() => null);
    if (!real || !isInside(real, realRoot)) {
      problem(f.path, "resolves outside the package (a link on its path)");
      continue;
    }
    if (st.size !== f.bytes) {
      problem(f.path, `${st.size} bytes, recorded ${f.bytes}`);
      continue;
    }
    if ((await hashFile(full)).sha256 !== f.sha256) problem(f.path, "content changed (SHA-256 differs)");
  }
  for (const rel of await walkFiles(root)) if (rel !== "package.json" && !listed.has(rel.toLowerCase())) problem(rel, "not in package.json");
  if (packageSha256(files) !== doc.package_sha256) problem("package.json", "package_sha256 doesn't match its file list");
  return { ok: problems.length === 0, dir: root, version: doc.version ?? null, created_at: doc.created_at ?? null, package_sha256: doc.package_sha256 ?? null, files: files.map(entryOf), problems };
}
