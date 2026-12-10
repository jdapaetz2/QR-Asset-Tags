/**
 * Engineering Phase E3 — the check behind `onboard:check` (kit 2.1): reads a setup workbook, assesses it under the
 * content contract's rules and writes into the batch's check\ folder:
 *
 *   to-do.md                   what to ask the customer, Mulemark's own work, warnings, then the details
 *   questions-email.txt        the one consolidated questions email (customer items only, each machine question with
 *                              its choices; removed when there are none)
 *   received-email.txt         Day 0 (E5B): nothing is left to ask the customer, so this confirms receipt with the
 *                              target date (3 working days, Pacific Time), any first subset and the machines they
 *                              chose to leave out for now (ASSETS › This batch); removed while questions are open
 *   current-import.csv         today's importer (private drafts, flags off); manifest.json (content contract 1.3.0,
 *                              validated); readiness.xlsx; run.json
 *   questions-email-v<n>.txt   a numbered copy of the questions email each time its content changes, marked against
 *                              the version before (new, still open, answered); questions-email-versions.json records
 *                              each version's question ids. Drafts only: nothing is ever sent.
 * The email drafts are plain text, ready to paste. Before any machine is on ASSETS, the questions email can only hold
 * the call's questions, and no received email is written. Since kit 2.1 the preview email (03) comes from `launch`, the go-live email (04) from `release`
 * and the tag order from `tags`, each from what that version actually includes; kit 2.0's early drafts are removed.
 *
 * Customer data never goes into Git or OneDrive: the output folder must be outside this repository and outside every
 * OneDrive folder, links resolved (normally %USERPROFILE%\Mulemark-Customer-Intake\<company>\<batch>\check\). The
 * synthetic example is the one exception, and only its own folder (docs/phase-e/intake/example-run), written by the kit
 * build. The command itself is onboard.mjs.
 *
 * The inbox listing (listUpload) walks without following links and refuses, as Mulemark items rather than crashes,
 * anything that could disguise or redirect a file: links, junctions and other reparse points, alternate data streams,
 * control and invisible characters, Windows device names, and names ending in a dot or space.
 */
import { constants, existsSync, realpathSync } from "node:fs";
import { access, lstat, mkdir, open, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { EMAILS } from "./documents.mjs";
import { KIT, PATHS, REPO } from "./kit-config.mjs";
import {
  buildManifest,
  currentImportCsv,
  emailValues,
  fillTemplate,
  firstSubset,
  leftOutNote,
  missingItems,
  missingItemsMarkdown,
  questionsEmailList,
  reportWorkbook,
  scopeNote,
  sha256,
  targetDate,
  todoMarkdown,
  validateManifest,
} from "./outputs.mjs";
import { readWorkbook } from "./read.mjs";
import { allReasons, assessIntake } from "./readiness.mjs";
import { emailDraftText, plainText } from "./render-docx.mjs";

/** The email drafts the check writes, by template. */
export const DRAFTS = { questions: "questions-email.txt", received: "received-email.txt" };
/** Kit 2.0's early drafts: removed by the check, since launch and release write the real ones (E5B). */
export const RETIRED_DRAFTS = ["email-3-preview-ready.txt", "email-4-live.txt"];
/** The record of the questions email's versions (question ids per version). */
export const QUESTION_VERSIONS = "questions-email-versions.json";
export const QUESTION_VERSIONS_SCHEMA = "mulemark-questions-email/1.0";
const VERSION_FILE = /^questions-email-v(\d+)\.txt$/;

/** True when child is parent or inside it (path rules of this platform; case-insensitive on Windows). */
export function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Where a path really is, links resolved, even before it exists (its deepest existing folder is resolved). */
export function realLocation(target) {
  let current = path.resolve(target);
  const rest = [];
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(target);
    rest.unshift(path.basename(current));
    current = parent;
  }
  try {
    return path.join(realpathSync.native(current), ...rest);
  } catch {
    return path.resolve(target);
  }
}

/** The OneDrive folders Windows names in the environment. */
const ONEDRIVE_VARS = ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"];
/** A OneDrive root as it sits on disk: "OneDrive", or "OneDrive - <organization>" (case as created by OneDrive). */
const ONEDRIVE_FOLDER = /^OneDrive(?: - .+)?$/;

/**
 * Refuse to write customer outputs inside the repository (the example's own folder excepted) or inside OneDrive,
 * which copies everything to the cloud. Links and junctions are resolved first, so a link into either is caught.
 */
export function assertPrivateOut(outDir, { allowInside = null, env = process.env } = {}) {
  const out = path.resolve(outDir);
  const real = realLocation(out);
  const inside = isInside(out, REPO) || isInside(real, REPO);
  if (inside && !(allowInside && path.resolve(allowInside) === out)) {
    throw new Error(`Refusing to write customer files inside the repository (${out}). Use private storage, e.g. ${path.join(PATHS.privateRoot, "<company>", "<batch>")}.`);
  }
  const synced = ONEDRIVE_VARS.some((name) => env[name] && (isInside(out, env[name]) || isInside(real, env[name]))) || real.split(path.sep).some((part) => ONEDRIVE_FOLDER.test(part));
  if (synced) throw new Error(`Refusing to write customer files inside OneDrive (${out}): it copies them to the cloud. Use private storage, e.g. ${path.join(PATHS.privateRoot, "<company>", "<batch>")}.`);
  return out;
}

const exists = async (p) => {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
};

/** Fail early, with a plain message, when Excel (or anything else) has a file open that's about to be written. */
export async function assertWritable(file) {
  if (!(await exists(file))) return;
  let handle;
  try {
    handle = await open(file, "r+");
  } catch (error) {
    if (error.code === "EBUSY" || error.code === "EPERM" || error.code === "EACCES") throw new Error(`${path.basename(file)} is open in another program. Close it in Excel, then run this again.`);
    throw error;
  } finally {
    await handle?.close();
  }
}

/** A spreadsheet at the top of inbox\ is the customer's own equipment list, not a file for their pages. */
export const isListFile = (relPath) => !/[\\/]/.test(relPath) && /\.(csv|xlsx)$/i.test(relPath);
/** An equipment list in a format the check can't read (old Excel, text, other spreadsheet apps). */
export const isUnreadableList = (relPath) => !/[\\/]/.test(relPath) && /\.(xls|xlsm|xlsb|txt|tsv|ods|numbers)$/i.test(relPath);

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** Characters that hide or reorder a name on screen: zero-width and direction marks, bidi embeddings and isolates, BOM. */
const INVISIBLE_CHARS = /[​-‏‪-‮⁦-⁩﻿]/;
/** Windows device names, with or without an extension (NUL.txt is NUL), in any case. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\..*)?$/i;

/**
 * Why a file or folder name in inbox\ is refused, or null: names Windows can't handle safely (device names, a dot or
 * space at the end), alternate data streams (a colon), path separators, control characters, and characters that
 * disguise a name on screen (zero-width, direction controls, BOM).
 */
export function unsafeName(name) {
  const s = String(name ?? "");
  if (s === "" || s === "." || s === "..") return "no usable name";
  if (CONTROL_CHARS.test(s)) return "a control character";
  if (INVISIBLE_CHARS.test(s)) return "an invisible or text-direction character";
  if (/[\\/]/.test(s)) return "a path separator";
  if (s.includes(":")) return "a colon (an alternate data stream)";
  if (RESERVED_NAME.test(s)) return "a name Windows keeps for devices (like CON or NUL)";
  if (/[. ]$/.test(s)) return "a dot or a space at the end";
  return null;
}

/** A name that is safe to print: control and invisible characters spelled out, e.g. <U+202E>. */
export const shownName = (name) => String(name).replace(new RegExp(`${CONTROL_CHARS.source}|${INVISIBLE_CHARS.source}`, "g"), (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);

/** Same place on disk (case-insensitive on Windows). */
const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * List inbox\ as [{ path, bytes, list? }] with forward-slash relative paths, sorted. The walk uses lstat and never
 * follows a link. Refused entries come back as { path (printable), bytes: 0, refused, why? } and are never read:
 *   inbox-link         a symbolic link, junction or other reparse point (or anything that resolves elsewhere)
 *   inbox-unsafe-name  see unsafeName (a refused folder's contents aren't listed)
 *   inbox-not-a-file   a device, pipe or socket
 * readiness.mjs turns them into Mulemark items. inbox\ itself must be a normal folder (a link is an Error).
 */
export async function listUpload(dir) {
  const root = path.resolve(dir);
  const top = await lstat(root);
  if (top.isSymbolicLink() || !top.isDirectory()) throw Object.assign(new Error(`${root} is ${top.isSymbolicLink() ? "a link to another folder" : "not a folder"}. inbox\\ must be a normal folder inside the batch folder.`), { code: "inbox-link" });
  const realRoot = await realpath(root);
  const out = [];
  async function walk(dirPath, parts) {
    for (const name of await readdir(dirPath)) {
      const rel = [...parts, name];
      const shown = rel.map(shownName).join("/");
      const why = unsafeName(name);
      if (why) {
        out.push({ path: shown, bytes: 0, refused: "inbox-unsafe-name", why });
        continue;
      }
      const full = path.join(dirPath, name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        out.push({ path: shown, bytes: 0, refused: "inbox-not-a-file" });
        continue;
      }
      if (st.isSymbolicLink()) {
        out.push({ path: shown, bytes: 0, refused: "inbox-link" });
        continue;
      }
      if (!st.isDirectory() && !st.isFile()) {
        out.push({ path: shown, bytes: 0, refused: "inbox-not-a-file" });
        continue;
      }
      // A reparse point lstat can't see as a link still resolves somewhere else.
      let real = null;
      try {
        real = await realpath(full);
      } catch {
        // unreadable: treated like a link below
      }
      if (!real || !samePath(real, path.join(realRoot, ...rel))) {
        out.push({ path: shown, bytes: 0, refused: "inbox-link" });
        continue;
      }
      if (st.isDirectory()) {
        await walk(full, rel);
        continue;
      }
      const relPath = rel.join("/");
      const list = isListFile(relPath) ? { list: true } : isUnreadableList(relPath) ? { list: "unreadable" } : {};
      out.push({ path: relPath, bytes: st.size, ...list });
    }
  }
  await walk(root, []);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * A file named for inbox\ (onboard:check --list, or a package's list): it must really be inside inbox\ once links are
 * resolved, be a normal file (not a link), and every part of its name must be safe. Returns { full, rel } (rel with
 * forward slashes, relative to inbox\), or throws in plain words.
 */
export async function resolveInboxFile(inbox, name) {
  const root = path.resolve(inbox);
  const given = path.resolve(root, String(name ?? ""));
  const refuseUnsafe = (parts) => {
    const bad = parts.map((p) => [p, unsafeName(p)]).find(([, why]) => why);
    if (bad) throw new Error(`inbox\\${parts.map(shownName).join("\\")}: its name has ${bad[1]}. Rename it to a plain name.`);
  };
  // Names first, as written: Windows resolves some unsafe names (a dot or space at the end) to a different file.
  const written = path.relative(root, given);
  if (written && written !== ".." && !written.startsWith(`..${path.sep}`) && !path.isAbsolute(written)) refuseUnsafe(written.split(path.sep));
  let st;
  try {
    st = await lstat(given);
  } catch {
    throw new Error(`${given} doesn't exist.`);
  }
  if (st.isSymbolicLink()) throw new Error(`${given} is a link. Name the real file in inbox\\.`);
  if (!st.isFile()) throw new Error(`${given} isn't a file.`);
  let realRoot;
  let real;
  try {
    realRoot = await realpath(root);
    real = await realpath(given);
  } catch {
    throw new Error(`${given} couldn't be followed to a real file. Name the real file in inbox\\.`);
  }
  if (!isInside(real, realRoot) || samePath(real, realRoot)) throw new Error(`The list must be a file inside the batch's inbox\\ (${root}); ${given} isn't.`);
  const parts = path.relative(realRoot, real).split(path.sep);
  refuseUnsafe(parts);
  return { full: real, rel: parts.join("/") };
}

/** The questions email's version record in a check\ folder ({ schema, versions: [] } when there is none). */
export async function readQuestionVersions(outDir) {
  try {
    const doc = JSON.parse(await readFile(path.join(outDir, QUESTION_VERSIONS), "utf8"));
    if (doc?.schema === QUESTION_VERSIONS_SCHEMA && Array.isArray(doc.versions)) return doc;
  } catch {
    // none yet, or unreadable: start a new record (existing numbered copies are never overwritten)
  }
  return { schema: QUESTION_VERSIONS_SCHEMA, versions: [] };
}

/**
 * Write the questions email: check\questions-email.txt is always the current draft. When its content (without the
 * marks) differs from the newest version, it also becomes questions-email-v<n>.txt, marked against that version:
 * each question new or still open by question id, the answered ones listed at the end. The first version has no
 * marks. Returns { version, questions, resolved }. Numbered copies are never overwritten.
 */
async function writeQuestionsEmail({ outDir, groups, render, checkedAt, fresh }) {
  const at = (name) => path.join(outDir, name);
  const onDisk = (await readdir(outDir)).map((n) => VERSION_FILE.exec(n)).filter(Boolean);
  if (fresh) {
    for (const m of onDisk) await rm(at(m[0]), { force: true });
    await rm(at(QUESTION_VERSIONS), { force: true });
  }
  const record = await readQuestionVersions(outDir);
  const latest = record.versions.at(-1) ?? null;
  const plain = questionsEmailList(groups, null);
  const baseSha256 = sha256(render(plain));
  const same = latest && latest.base_sha256 === baseSha256;
  const highest = Math.max(latest?.version ?? 0, ...(fresh ? [] : onDisk.map((m) => Number(m[1]))));
  const version = same ? latest.version : highest + 1;
  const previous = same ? (record.versions.at(-2) ?? null) : latest;
  const list = questionsEmailList(groups, previous);
  const text = render(list);
  await writeFile(at(DRAFTS.questions), text);
  const file = `questions-email-v${version}.txt`;
  if (!same) {
    await writeFile(at(file), text, { flag: "wx" });
    record.versions.push({ version, file, checked_at: checkedAt, base_sha256: baseSha256, questions: list.questions, resolved: list.resolved });
    await writeFile(at(QUESTION_VERSIONS), `${JSON.stringify(record, null, 2)}\n`);
  } else if (!(await exists(at(file)))) await writeFile(at(file), text);
  return { version, questions: list.questions, resolved: list.resolved };
}

/**
 * Run the check on setup-workbook bytes. Writes into outDir (already vetted by the caller) and returns
 * { intake, result, run }. sender fills {{sender_name}} in the drafts. The kit build sets freshQuestions, so its
 * example's questions email starts at v1.
 */
export async function runCheck({ input, upload = null, prepared = [], batchId, outDir, checkedAt = new Date().toISOString(), fictional = false, sender = null, freshQuestions = false }) {
  const intake = await readWorkbook(input.workbook, { file: input.file });
  const result = assessIntake(intake, { upload, prepared });
  await mkdir(outDir, { recursive: true });
  const at = (name) => path.join(outDir, name);
  // Nothing is written while one of the outputs is open in Excel, so check\ is never left half-rewritten.
  await assertWritable(at("readiness.xlsx"));
  const write = (name, data) => writeFile(at(name), data);

  await write("current-import.csv", currentImportCsv(result));

  const schema = JSON.parse(await readFile(PATHS.schema, "utf8"));
  const { manifest, excluded = [], reason } = buildManifest(intake, result, { batchId, fictional });
  let validation = { ok: false, errors: [reason] };
  if (manifest) {
    validation = validateManifest(manifest, schema);
    await write("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const sourceSha256 = sha256(input.workbook);
  await write("to-do.md", todoMarkdown(intake, result, { batchId, checkedAt, sourceSha256 }));
  await write("readiness.xlsx", await reportWorkbook(intake, result, { batchId, checkedAt }));

  // The drafts, once there are machines; a stale draft never outlives the reason for it.
  // The batch's own machines: a machine the customer chose to leave out for now is neither asked about nor drafted.
  const machines = result.summary.inBatch;
  const values = { ...emailValues(intake, result), ...(sender ? { sender_name: sender } : {}) };
  const draft = (file, extra = {}) => plainText(fillTemplate(emailDraftText(EMAILS.find((e) => e.file === file)), { ...values, ...extra }));
  const groups = missingItems(result, "customer");
  const { count } = missingItemsMarkdown(groups);
  let questions = null;
  if (count > 0) {
    const render = (list) => draft("02-questions", { missing_count: list.count, missing_items: list.text });
    questions = await writeQuestionsEmail({ outDir, groups, render, checkedAt, fresh: freshQuestions });
  } else await rm(at(DRAFTS.questions), { force: true });
  // Day 0: nothing left to ask the customer. The draft confirms receipt with the target date and any first subset.
  const subset = firstSubset(result);
  const target = targetDate(checkedAt);
  const received = machines > 0 && count === 0;
  if (received) await write(DRAFTS.received, draft("02-received", { target_date: target.words, scope_note: [scopeNote(subset), leftOutNote(result)].filter(Boolean).join(" ") }));
  else await rm(at(DRAFTS.received), { force: true });
  for (const name of RETIRED_DRAFTS) await rm(at(name), { force: true });

  const reasons = allReasons(result);
  const warnings = reasons.filter((r) => r.severity === "warning");
  const run = {
    tool: "onboard:check",
    kit: KIT.workbookVersion,
    mapping_version: KIT.mappingVersion,
    workbook_version: intake.meta.workbook_version,
    source: { kind: intake.meta.source, file: intake.meta.file, sha256: sourceSha256 },
    batch_id: batchId,
    checked_at: checkedAt,
    inbox: { checked: result.upload.checked, files: result.upload.count },
    prepared_models: prepared.map((p) => p.model_name),
    summary: result.summary,
    items: {
      customer: count,
      mulemark: reasons.filter((r) => r.severity === "blocker" && r.who === "mulemark").length,
      warnings: warnings.length,
      warning_kinds: new Set(warnings.map((r) => r.code)).size,
    },
    questions_email: count > 0 ? DRAFTS.questions : "not needed: nothing to ask the customer",
    questions_email_version: questions?.version ?? null,
    received_email: received ? DRAFTS.received : null,
    target_date: received ? target.iso : null,
    first_subset: subset,
    left_out: result.assets.filter((a) => a.leftOut).map((a) => a.code ?? `ASSETS row ${a.row}`),
    questions: (questions?.questions ?? []).map(({ id, status }) => ({ id, status })),
    questions_resolved: (questions?.resolved ?? []).map(({ id }) => id),
    manifest: { written: Boolean(manifest), valid: validation.ok, errors: validation.errors, assets: manifest?.assets.length ?? 0, models: manifest?.models.length ?? 0, excluded_from_manifest: excluded },
    reader_notes: intake.meta.notes ?? [],
  };
  await write("run.json", `${JSON.stringify(run, null, 2)}\n`);
  return { intake, result, run };
}
