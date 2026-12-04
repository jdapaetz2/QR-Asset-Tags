/**
 * Engineering Phase E4B — the second PDF reading behind content-inspect.mjs, run in a worker thread that the parent
 * terminates at its deadline. Same protocol as content-inspect-worker.mjs: the file's bytes arrive as workerData and
 * exactly one message is posted, `{ pages, problems }`, with the same problem codes; `pages` is null when the file
 * cannot be judged (pdf_unparsable, pdf_encrypted).
 *
 * Why a second parser: pdf-lib reads a file front to back and never parses stream data or comments, so an object that a
 * crafted cross-reference table places inside them is invisible to it — yet viewers follow that table. pdf.js reads a
 * PDF the way viewers do, through the cross-reference table, and its API reports what a viewer acts on:
 *   - getMetadata(): any encryption (EncryptFilterName) → pdf_encrypted; an XFA form → pdf_xfa;
 *   - getJSActions(): document scripts (the /Names script tree, a script /OpenAction, the catalog's /AA)
 *     → pdf_javascript, plus pdf_open_action or pdf_additional_actions by where the script sits;
 *   - getOpenAction(): an open action pdf.js runs as an action (a named action), not a destination → pdf_open_action;
 *   - getAttachments() → pdf_embedded_file;
 *   - getAnnotationsByType(null) — every annotation on every page, hidden ones included, read without evaluating page
 *     content (page.getAnnotations() would also extract the text under every link) — and getFieldObjects(): attachment,
 *     media and 3D subtypes, scripts (those run on an event are additional actions), link targets (pdf-link-rule.mjs)
 *     and GoToE jumps into an attachment (pdf_remote_goto);
 *   - every page's getJSActions() (its /AA scripts) and the whole outline tree (getOutline(): targets and GoToE jumps).
 * pdf.js shows some actions only by their target (Launch, GoToR) and others not at all (SubmitForm, ImportData, a
 * script on a link or an outline item, an /AA action that is not a script); finding those stays with the pdf-lib walk,
 * and the parent refuses a file the two readings disagree on (a failure on one side only, or different page counts).
 *
 * Nothing in the file is executed, rendered or fetched: the bytes are given in memory, with no URL for fonts, CMaps or
 * wasm and no worker fetch, no eval, no font loading, no system fonts, no XFA, no scripting. Under Node pdf.js runs its
 * "worker" in this thread, so the parent's deadline and heap cap bound all of it. Any pdf.js failure after the file
 * opened (a page or name tree it cannot read) makes the file pdf_unparsable.
 */
import { parentPort, workerData } from "node:worker_threads";

import { unsafeLink } from "./pdf-link-rule.mjs";

// pdf.js narrates on the console — its Node rendering polyfills ("Cannot polyfill DOMMatrix/Path2D": @napi-rs/canvas
// is an empty stub here, nothing is rendered) while its module loads, then unimplemented features and recoveries — so
// the console is quieted before the import. The posted verdict is the only output that matters.
for (const method of ["debug", "error", "info", "log", "warn"]) console[method] = () => {};
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");

/** Read the bytes as data; never evaluate, render, fetch or load anything on their behalf. */
const LOAD_OPTIONS = {
  isEvalSupported: false,
  disableFontFace: true,
  useSystemFonts: false,
  stopAtErrors: true,
  verbosity: 0,
  enableXfa: false,
  useWorkerFetch: false,
  useWasm: false,
  disableAutoFetch: true,
  disableStream: true,
  disableRange: true,
};

/** Annotation subtypes that are a problem (compared ignoring case): attachments, players and 3D. */
const SUBTYPE_PROBLEMS = new Map([
  ["fileattachment", "pdf_embedded_file"],
  ["richmedia", "pdf_richmedia"],
  ["movie", "pdf_multimedia"],
  ["sound", "pdf_multimedia"],
  ["screen", "pdf_multimedia"],
  ["3d", "pdf_3d"],
]);
/** The names pdf.js files the catalog's /AA scripts under; any other name in getJSActions() is a named script. */
const DOCUMENT_TRIGGERS = new Set(["WillClose", "WillSave", "DidSave", "WillPrint", "DidPrint"]);

// What pdf.js returns arrives as Maps (scripts, attachments, form fields, the open action) or plain objects; read both.
const keysOf = (container) => (container instanceof Map ? [...container.keys()] : Object.keys(container ?? {}));
const valuesOf = (container) => (container instanceof Map ? [...container.values()] : Object.values(container ?? {}));
const entry = (container, key) => (container instanceof Map ? container.get(key) : container?.[key]);

/**
 * Document scripts, keyed by where they sit (pdf.js lists only JavaScript actions): a script /OpenAction is an open
 * action, a catalog /AA script an additional action, any other key a script in the /Names tree.
 */
function flagDocumentScripts(problems, scripts) {
  for (const trigger of keysOf(scripts)) {
    problems.add("pdf_javascript");
    if (trigger === "OpenAction") problems.add("pdf_open_action");
    else if (DOCUMENT_TRIGGERS.has(trigger)) problems.add("pdf_additional_actions");
  }
}

/** A page's, annotation's or field's scripts: "Action" is its own /A, every other key an event in its /AA. */
function flagScripts(problems, scripts) {
  for (const trigger of keysOf(scripts)) {
    problems.add("pdf_javascript");
    if (trigger !== "Action") problems.add("pdf_additional_actions");
  }
}

/** Where a link, button or outline item leads: its target as written and as pdf.js resolved it, or an attachment. */
function flagTarget(problems, item) {
  for (const target of [item?.unsafeUrl, item?.url]) {
    if (typeof target === "string" && unsafeLink(target)) problems.add("pdf_unsafe_link");
  }
  // pdf.js names an attachment only for a GoToE action, a jump into a file embedded in this one.
  if (item?.attachmentId || item?.attachment) problems.add("pdf_remote_goto");
}

function flagAnnotation(problems, annotation) {
  const problem = SUBTYPE_PROBLEMS.get(String(annotation?.subtype).toLowerCase());
  if (problem) problems.add(problem);
  flagScripts(problems, annotation?.actions);
  flagTarget(problems, annotation);
}

async function judge(doc) {
  const { info } = await doc.getMetadata();
  // An encrypted file is not judged, even one pdf.js can open without a password (an owner-password-only file).
  if (info?.EncryptFilterName) return { pages: null, problems: ["pdf_encrypted"] };
  const pages = doc.numPages;
  if (!Number.isSafeInteger(pages) || pages < 0) return { pages: null, problems: ["pdf_unparsable"] };

  const problems = new Set();
  if (pages === 0) problems.add("pdf_no_pages");
  if (info?.IsXFAPresent) problems.add("pdf_xfa");
  const [scripts, openAction, attachments, outline, fields, annotations] = await Promise.all([
    doc.getJSActions(),
    doc.getOpenAction(),
    doc.getAttachments(),
    doc.getOutline(),
    doc.getFieldObjects(),
    doc.getAnnotationsByType(null, null),
  ]);
  // null, unlike an empty list, means pdf.js could not set up the annotations at all.
  if (!Array.isArray(annotations)) return { pages: null, problems: ["pdf_unparsable"] };

  flagDocumentScripts(problems, scripts);
  if (entry(openAction, "action")) problems.add("pdf_open_action");
  if (keysOf(attachments).length > 0) problems.add("pdf_embedded_file");
  for (const annotation of annotations) flagAnnotation(problems, annotation);
  // Every form field by name, each with its widgets: also those on no page, which no annotation walk reaches.
  for (const field of valuesOf(fields).flat()) {
    flagScripts(problems, field?.actions);
    flagTarget(problems, field);
  }
  const items = [...(outline ?? [])];
  while (items.length > 0) {
    const item = items.pop();
    flagTarget(problems, item);
    for (const child of item?.items ?? []) items.push(child);
  }
  for (let number = 1; number <= pages; number++) flagScripts(problems, await (await doc.getPage(number)).getJSActions());
  return { pages, problems: [...problems] };
}

async function inspectPdf(bytes) {
  const task = getDocument({ ...LOAD_OPTIONS, data: bytes });
  try {
    return await judge(await task.promise);
  } catch (err) {
    // A file that needs a password is encrypted; any other failure means pdf.js cannot read it.
    return { pages: null, problems: [err?.name === "PasswordException" ? "pdf_encrypted" : "pdf_unparsable"] };
  } finally {
    // Release pdf.js so the thread can also end on its own; the parent terminates it on the verdict anyway.
    task.destroy().catch(() => {});
  }
}

parentPort.postMessage(await inspectPdf(workerData));
