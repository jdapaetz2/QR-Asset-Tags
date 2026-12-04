/**
 * Engineering Phase E4A — what a file really is, and whether a PDF is safe to host in the manual library.
 *
 * WHY: a manual copied from a manufacturer's site is then served from Mulemark storage to anyone who scans a tag, so the
 * library must not become a carrier for active content. Before a file enters it, its type is proven from its bytes (a
 * declared MIME type is a claim, not evidence), and a PDF is refused if it carries anything that can act on a reader's
 * machine: scripts, launch / submit / import actions, attachments, XFA forms, rich media, additional or open actions,
 * jumps into other files, multimedia players, 3D, and links to anything but the web, mail or a phone number.
 * Web links and in-document GoTo destinations stay allowed; manuals are full of them.
 *
 * Nothing in the file is executed or rendered. Two parsers read it, each in its own worker thread, with its own deadline
 * and heap cap: pdf-lib walks every object it finds reading the file front to back (content-inspect-worker.mjs), and
 * pdf.js reads it the way viewers do, through the cross-reference table (content-inspect-pdfjs-worker.mjs, Engineering
 * Phase E4B). That closes the front-to-back walk's known limit: an object a crafted cross-reference table hides inside
 * stream data or a comment is never parsed by pdf-lib, but pdf.js follows the table to it. A PDF is accepted only when
 * both parsers accept it; their problems are merged, and when they do not see the same file (one of them cannot read
 * it, or they count different pages) it is refused as `pdf_parsers_disagree`. Every failure (a parse error, a crash, a
 * timeout, a garbled answer) refuses the file.
 */
import { Worker } from "node:worker_threads";

export const PDF_TYPE = "application/pdf";
export const DEFAULT_TIMEOUT_MS = 20_000;

/** Every problem code, in the order inspectContent reports them. An empty list means the file is acceptable. */
export const PROBLEMS = [
  "empty",
  "type_unknown",
  "type_mismatch",
  "pdf_unparsable",
  "pdf_encrypted",
  "pdf_no_pages",
  "pdf_javascript",
  "pdf_launch",
  "pdf_embedded_file",
  "pdf_xfa",
  "pdf_richmedia",
  "pdf_submit_form",
  "pdf_import_data",
  "pdf_additional_actions",
  "pdf_open_action",
  "pdf_remote_goto",
  "pdf_multimedia",
  "pdf_3d",
  "pdf_unsafe_link",
  "pdf_parsers_disagree",
  "timeout",
];

const WORKER_URL = new URL("./content-inspect-worker.mjs", import.meta.url);
const PDFJS_WORKER_URL = new URL("./content-inspect-pdfjs-worker.mjs", import.meta.url);
/**
 * The heap caps turn an out-of-memory parse into a refused file instead of a dead process. A worker needs none of the
 * parent's CLI flags, and some (--input-type) would stop it loading at all.
 */
const WORKER_OPTIONS = { resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 }, execArgv: [] };
/** The codes a worker may answer with; whether the two parsers agree is decided here. */
const WORKER_PROBLEMS = new Set(PROBLEMS.filter((code) => code.startsWith("pdf_") && code !== "pdf_parsers_disagree"));
/** The codes that mean a parser could not judge the file at all. */
const FAILURES = new Set(["pdf_unparsable", "pdf_encrypted", "timeout"]);
const unparsable = () => ({ pages: null, problems: ["pdf_unparsable"] });
const failed = ({ problems }) => problems.some((code) => FAILURES.has(code));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

const startsWith = (bytes, signature, at = 0) => signature.every((byte, i) => bytes[at + i] === byte);

/** Whether "%PDF-" lies within the first 1024 bytes, where viewers look for it. */
function hasPdfHeader(bytes) {
  const end = Math.min(bytes.length, 1024) - PDF_HEADER.length;
  for (let at = 0; at <= end; at++) if (startsWith(bytes, PDF_HEADER, at)) return true;
  return false;
}

/**
 * The type a file's magic bytes prove, or null. A file that is both an image and a PDF (a polyglot) is neither.
 * @param {Uint8Array} bytes
 * @returns {"application/pdf"|"image/png"|"image/jpeg"|"image/webp"|null}
 */
export function sniffContentType(bytes) {
  if (!bytes?.length) return null;
  let image = null;
  if (startsWith(bytes, PNG)) image = "image/png";
  else if (startsWith(bytes, JPEG)) image = "image/jpeg";
  else if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) image = "image/webp";
  const pdf = hasPdfHeader(bytes);
  if (image && pdf) return null;
  return image ?? (pdf ? PDF_TYPE : null);
}

/** A worker's answer, ordered, or null when it is not a well-formed verdict. */
function verdictFrom(message) {
  const { pages, problems } = message ?? {};
  if (!(pages === null || (Number.isSafeInteger(pages) && pages >= 0))) return null;
  if (!Array.isArray(problems) || !problems.every((code) => WORKER_PROBLEMS.has(code))) return null;
  const verdict = { pages, problems: PROBLEMS.filter((code) => problems.includes(code)) };
  // A page count, or the reason there is none: never both, never neither.
  return (pages === null) === failed(verdict) ? verdict : null;
}

/** Run one parser's worker on a private copy of the bytes; settle on its answer, its failure, or the deadline. */
function runWorker(bytes, timeoutMs, workerUrl) {
  return new Promise((resolve) => {
    const copy = new Uint8Array(bytes); // transferred to the worker; the caller's bytes stay untouched
    const worker = new Worker(workerUrl, { ...WORKER_OPTIONS, workerData: copy, transferList: [copy.buffer] });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ pages: null, problems: ["timeout"] }), timeoutMs);
    worker.on("message", (message) => finish(verdictFrom(message) ?? unparsable()));
    worker.on("error", () => finish(unparsable()));
    worker.on("exit", () => finish(unparsable()));
  });
}

/**
 * Both parsers' verdicts as one: every problem either reported, and `pdf_parsers_disagree` when they did not read the
 * same file — exactly one of them could not judge it, or they count different pages.
 */
function merge(first, second) {
  const problems = new Set([...first.problems, ...second.problems]);
  const agree = failed(first) === failed(second) && first.pages === second.pages;
  if (!agree) problems.add("pdf_parsers_disagree");
  return { pages: agree ? first.pages : null, problems: PROBLEMS.filter((code) => problems.has(code)) };
}

/** Read the PDF with pdf-lib and with pdf.js at the same time, each in its own worker under its own deadline. */
async function analysePdf(bytes, timeoutMs, workerUrl, pdfjsWorkerUrl) {
  const [pdfLib, pdfjs] = await Promise.all([runWorker(bytes, timeoutMs, workerUrl), runWorker(bytes, timeoutMs, pdfjsWorkerUrl)]);
  return merge(pdfLib, pdfjs);
}

/**
 * Prove a file's type and, for a PDF, whether it is safe to host.
 *
 * @param {Uint8Array} bytes
 * @param {{ declaredType: string, timeoutMs?: number, workerUrl?: URL, pdfjsWorkerUrl?: URL }} options `declaredType` is
 *   the MIME type the manifest or server claims (parameters and case are ignored). `timeoutMs` is each parser's
 *   deadline; they run side by side. `workerUrl` and `pdfjsWorkerUrl` are test hooks: the pdf-lib and pdf.js workers.
 * @returns {Promise<{ contentType: string|null, pages: number|null, problems: string[] }>} `problems` holds codes from
 *   PROBLEMS, each at most once; empty means acceptable. `pages` is set only for a PDF that both parsers read, and
 *   counted alike.
 */
export async function inspectContent(
  bytes,
  { declaredType, timeoutMs = DEFAULT_TIMEOUT_MS, workerUrl = WORKER_URL, pdfjsWorkerUrl = PDFJS_WORKER_URL } = {}
) {
  if (typeof declaredType !== "string" || declaredType.trim() === "") throw new TypeError("declaredType is required");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("timeoutMs must be a whole number, at least 1");
  if (!bytes?.length) return { contentType: null, pages: null, problems: ["empty"] };
  const contentType = sniffContentType(bytes);
  if (!contentType) return { contentType: null, pages: null, problems: ["type_unknown"] };
  if (contentType !== declaredType.split(";")[0].trim().toLowerCase()) {
    return { contentType, pages: null, problems: ["type_mismatch"] };
  }
  if (contentType !== PDF_TYPE) return { contentType, pages: null, problems: [] };
  const { pages, problems } = await analysePdf(bytes, timeoutMs, workerUrl, pdfjsWorkerUrl);
  return { contentType, pages, problems };
}
