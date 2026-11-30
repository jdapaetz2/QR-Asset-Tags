/**
 * Engineering Phase E4A — the PDF half of content-inspect.mjs, run in a worker thread that the parent terminates at its
 * deadline. It receives the file's bytes as workerData, posts exactly one message, `{ pages, problems }`, and executes
 * nothing from the file: pdf-lib only parses the object graph.
 *
 * How the walk stays honest:
 *   - every indirect object is visited, including those pdf-lib unpacks from compressed object streams, AND every
 *     earlier definition of the same object number: pdf-lib keeps only the last definition it meets in the file, while a
 *     viewer follows the cross-reference table, which can point at an earlier, hostile copy.
 *   - names are compared after decoding #xx escapes in either case, ignoring case: pdf-lib decodes only upper-case hex,
 *     so `/#4aavaScript` would otherwise not read as /JavaScript.
 *   - a value given by reference (`/S 12 0 R`) is judged by every definition of the object it points to.
 * Known limit: pdf-lib reads the file front to back and skips stream data and comments, so an object that a crafted
 * cross-reference table points at INSIDE those bytes is never seen; refusing that would take a second, xref-driven parser.
 */
import { parentPort, workerData } from "node:worker_threads";

import {
  EncryptedPDFError,
  ParseSpeeds,
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFStream,
  PDFString,
} from "pdf-lib";

const LOAD_OPTIONS = { ignoreEncryption: false, throwOnInvalidObject: true, updateMetadata: false, parseSpeed: ParseSpeeds.Fastest };
// pdf-lib is compiled to ES5, where `instanceof` fails on its Error subclasses; its own message identifies the error.
const ENCRYPTED_MESSAGE = new EncryptedPDFError().message;

/** Dictionary keys whose mere presence is a problem, wherever the dictionary sits. */
const KEY_PROBLEMS = new Map([
  ["js", "pdf_javascript"], // a JavaScript action's script
  ["javascript", "pdf_javascript"], // the document-level script name tree (catalog /Names)
  ["ef", "pdf_embedded_file"], // a file specification that carries the file itself
  ["embeddedfiles", "pdf_embedded_file"], // the attachment name tree (catalog /Names)
  ["xfa", "pdf_xfa"],
  ["richmediacontent", "pdf_richmedia"],
  ["aa", "pdf_additional_actions"], // actions run on open, close, focus, keystroke, …
  ["oninstantiate", "pdf_javascript"], // a 3D stream's script (it carries no /JS key)
  ["3dd", "pdf_3d"], // a 3D annotation's model
]);
/** Action types (/S) that are a problem. /URI and /GoTo are not here: manuals link and cross-reference. */
const ACTION_PROBLEMS = new Map([
  ["javascript", "pdf_javascript"],
  ["launch", "pdf_launch"],
  ["submitform", "pdf_submit_form"],
  ["importdata", "pdf_import_data"],
  // Another file: on Windows a network-share path makes the viewer send the user's credentials to that server.
  ["gotor", "pdf_remote_goto"],
  ["gotoe", "pdf_remote_goto"],
  ["rendition", "pdf_multimedia"],
  ["movie", "pdf_multimedia"],
  ["sound", "pdf_multimedia"],
  ["goto3dview", "pdf_3d"],
]);
/** /Type or /Subtype values that are a problem: attachments, players and 3D (whose engine runs scripts). */
const TYPE_PROBLEMS = new Map([
  ["embeddedfile", "pdf_embedded_file"],
  ["richmedia", "pdf_richmedia"],
  ["movie", "pdf_multimedia"],
  ["sound", "pdf_multimedia"],
  ["screen", "pdf_multimedia"],
  ["3d", "pdf_3d"],
  ["u3d", "pdf_3d"],
  ["prc", "pdf_3d"],
]);
/** Link schemes a manual may use. A target with no scheme (a relative name) is allowed; a network share is not. */
const SAFE_LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/** Whether a /URI target could reach a file, a network share or another program (file:, smb:, javascript:, ms-…:). */
function unsafeLink(text) {
  const target = text.trim();
  // A Windows path (a network share starts with two backslashes) or //host without a scheme.
  if (/^(\\|\/\/)/.test(target)) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1]?.toLowerCase();
  return scheme !== undefined && !SAFE_LINK_SCHEMES.has(scheme);
}

// pdf-lib narrates its recoveries with console.warn; the posted verdict is the only output that matters.
console.warn = () => {};

/** Object number → every object parsed under it, in file order (superseded definitions included). */
const definitions = new Map();
const assign = PDFContext.prototype.assign;
PDFContext.prototype.assign = function recordEveryDefinition(ref, object) {
  const seen = definitions.get(ref.objectNumber) ?? [];
  seen.push(object);
  definitions.set(ref.objectNumber, seen);
  return assign.call(this, ref, object);
};

/** A name's text, #xx escapes decoded in either case, lower-cased for comparison. */
const nameText = (name) =>
  name
    .decodeText()
    .replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .toLowerCase();

/** What a value can stand for: itself, or every definition of the object it refers to. */
const meanings = (value) => (value instanceof PDFRef ? (definitions.get(value.objectNumber) ?? []) : [value]);
const namesOf = (value) => meanings(value).filter((v) => v instanceof PDFName).map(nameText);

/** Whether the raw file declares encryption: a /Encrypt key, not /EncryptMetadata and the like. */
const declaresEncryption = (bytes) =>
  /\/Encrypt(?![A-Za-z0-9])/.test(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1"));

/** Add the problem `table` lists for each of `names`, if any. */
function flag(problems, table, names) {
  for (const name of names) if (table.has(name)) problems.add(table.get(name));
}

function inspectDict(dict, problems) {
  for (const [key, value] of dict.entries()) {
    const name = nameText(key);
    flag(problems, KEY_PROBLEMS, [name]);
    if (name === "s") flag(problems, ACTION_PROBLEMS, namesOf(value));
    if (name === "type" || name === "subtype") flag(problems, TYPE_PROBLEMS, namesOf(value));
    if (name === "uri") {
      for (const target of meanings(value)) {
        if ((target instanceof PDFString || target instanceof PDFHexString) && unsafeLink(target.decodeText())) problems.add("pdf_unsafe_link");
      }
    }
    // A destination array only moves the view; an action dictionary runs something when the file opens.
    if (name === "openaction" && meanings(value).some((v) => v instanceof PDFDict || v instanceof PDFStream)) {
      problems.add("pdf_open_action");
    }
  }
}

/** Walk every object (indirect, superseded, and every dictionary and array nested in them) collecting problems. */
function scan(doc) {
  const problems = new Set();
  const roots = new Set(doc.context.enumerateIndirectObjects().map(([, object]) => object));
  for (const seen of definitions.values()) for (const object of seen) roots.add(object);
  const stack = [...roots];
  while (stack.length > 0) {
    let object = stack.pop();
    if (object instanceof PDFStream) object = object.dict;
    if (object instanceof PDFArray) {
      for (const item of object.asArray()) stack.push(item);
    } else if (object instanceof PDFDict) {
      inspectDict(object, problems);
      for (const value of object.values()) stack.push(value);
    }
  }
  return problems;
}

async function inspectPdf(bytes) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, LOAD_OPTIONS);
  } catch (err) {
    // Encrypted object streams cannot be parsed without the key, so such a file usually fails as a parse error first.
    const encrypted = err?.message === ENCRYPTED_MESSAGE || declaresEncryption(bytes);
    return { pages: null, problems: [encrypted ? "pdf_encrypted" : "pdf_unparsable"] };
  }
  let pages;
  try {
    pages = doc.getPageCount();
  } catch {
    return { pages: null, problems: ["pdf_unparsable"] };
  }
  const problems = scan(doc);
  if (pages === 0) problems.add("pdf_no_pages");
  return { pages, problems: [...problems] };
}

parentPort.postMessage(await inspectPdf(workerData));
