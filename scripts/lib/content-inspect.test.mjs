import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";

import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

import { PDF_TYPE, PROBLEMS, inspectContent, sniffContentType } from "./content-inspect.mjs";

// What a file really is, and whether a PDF is safe to host (scripts/lib/content-inspect.mjs, Engineering Phases E4A and
// E4B). Every fixture is generated here: with pdf-lib where it can express the case, as raw PDF text where it cannot.
// Each PDF inspection starts two workers, pdf-lib's and pdf.js's (~0.3 s, mostly loading the libraries), so those groups
// run concurrently, use the test context's `expect`, and get a longer per-test budget: under the full suite's CPU load a
// worker can take seconds.
const WORKER_SUITE = { concurrent: true, timeout: 30_000 };
const PDF_LIB_WORKER = new URL("./content-inspect-worker.mjs", import.meta.url);
const PDFJS_WORKER = new URL("./content-inspect-pdfjs-worker.mjs", import.meta.url);

const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");
const inspectPdf = (bytes, options = {}) => inspectContent(bytes, { declaredType: PDF_TYPE, ...options });
const script = () => PDFString.of("app.alert(1)");
const pdf = (pages, problems) => ({ contentType: PDF_TYPE, pages, problems });

/** One parser's own reading, straight from its worker (inspectContent always runs both and merges them). */
function readingOf(workerUrl, bytes) {
  return new Promise((resolve, reject) => {
    const copy = new Uint8Array(bytes);
    const worker = new Worker(workerUrl, { workerData: copy, transferList: [copy.buffer], execArgv: [] });
    worker.once("message", ({ pages, problems }) => {
      void worker.terminate();
      resolve({ pages, problems: PROBLEMS.filter((code) => problems.includes(code)) });
    });
    worker.once("error", reject);
  });
}

/** A one-page PDF saved by pdf-lib (object streams on, its default), after `build(doc, page)` adds to it. */
async function pdfWith(build = () => {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  await build(doc, page);
  return doc.save();
}

/** Put one annotation (a plain object, converted by pdf-lib) on the page. */
function annotate(doc, page, annotation) {
  const ref = doc.context.register(doc.context.obj({ Type: "Annot", Rect: [10, 10, 60, 60], ...annotation }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
}

/**
 * A classic-xref PDF from object bodies (object n is bodies[n - 1]). `extra` appends later definitions of existing
 * object numbers that the cross-reference table does NOT point at.
 */
function rawPdf(bodies, { trailer = "", extra = [] } = {}) {
  let text = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  for (const [i, body] of bodies.entries()) {
    offsets.push(text.length);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  for (const [number, body] of extra) text += `${number} 0 obj\n${body}\nendobj\n`;
  const xref = text.length;
  text += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  text += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  text += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

const CATALOG = "<< /Type /Catalog /Pages 2 0 R >>";
const PAGES = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
const PAGE = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>";
const LINKED_PAGE = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R] >>";
const STANDARD_SECURITY = "<< /Filter /Standard /V 1 /R 2 /O <00> /U <00> /P -4 >>";
/** A raw one-page PDF whose link annotation (object 4) runs `action`; `more` adds objects 5, 6, … */
const rawLink = (action, more = []) =>
  rawPdf([CATALOG, PAGES, LINKED_PAGE, `<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A ${action} >>`, ...more]);
/** A raw one-page PDF whose only annotation is object 4; `more` adds objects 5, 6, … */
const rawAnnotated = (annotation, more = []) => rawPdf([CATALOG, PAGES, LINKED_PAGE, annotation, ...more]);
const SCRIPT_ACTION = "<< /S /JavaScript /JS (app.alert\\(1\\)) >>";

/**
 * A classic-xref PDF that hides objects from a front-to-back reader. Objects 1…n are `bodies`, written as usual; objects
 * n+1… are `hidden`: written inside the data of one more, unreferenced stream object (`carrier: "stream"`), or each on a
 * comment line (`carrier: "comment"`, one-line bodies only). pdf-lib never parses an object in either place; the
 * cross-reference table points straight at them, and a viewer follows it.
 */
function xrefHiddenPdf(bodies, hidden, { carrier = "stream", root = 1 } = {}) {
  let text = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  for (const [i, body] of bodies.entries()) {
    offsets.push(text.length);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  if (carrier === "comment") {
    for (const body of hidden) {
      offsets.push(text.length + 2); // past the "% "
      text += `% ${offsets.length} 0 obj ${body} endobj\n`;
    }
  } else {
    let data = "";
    const inData = [];
    for (const [i, body] of hidden.entries()) {
      inData.push(data.length);
      data += `${bodies.length + i + 1} 0 obj\n${body}\nendobj\n`;
    }
    const head = `${bodies.length + hidden.length + 1} 0 obj\n<< /Length ${data.length} >>\nstream\n`;
    offsets.push(...inData.map((at) => text.length + head.length + at), text.length);
    text += `${head}${data}\nendstream\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  text += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  text += `trailer\n<< /Size ${offsets.length + 1} /Root ${root} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

/** RC4, which the standard security handler's revision 2 uses (Node's OpenSSL no longer offers it). */
function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

/**
 * A PDF "protected" by an owner password only (standard security handler, revision 2, an empty user password): every
 * viewer opens it without asking, as manufacturers' locked-for-editing manuals do.
 */
function ownerPasswordOnlyPdf() {
  const padding = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
  const md5 = (...parts) => createHash("md5").update(Buffer.concat(parts)).digest();
  const id = Buffer.alloc(16, 7);
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-4);
  const owner = rc4(md5(padding).subarray(0, 5), padding); // /O, for an empty owner password
  const user = rc4(md5(padding, owner, permissions, id).subarray(0, 5), padding); // /U: what the empty user password opens
  const security = `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString("hex")}> /U <${user.toString("hex")}> /P -4 >>`;
  return rawPdf([CATALOG, PAGES, PAGE, security], { trailer: `/Encrypt 4 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>] ` });
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const WEBP_HEAD = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x1a, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const HTML = Buffer.from("<!doctype html><title>Manual</title><script>alert(1)</script>");

describe("sniffContentType", () => {
  it.each([
    ["a PNG", PNG_1X1, "image/png"],
    ["a JPEG", JPEG_HEAD, "image/jpeg"],
    ["a WebP", WEBP_HEAD, "image/webp"],
    ["a PDF", Buffer.from("%PDF-1.4\n"), PDF_TYPE],
    ["a PDF header within the first 1024 bytes", Buffer.concat([Buffer.alloc(1000, 0x20), Buffer.from("%PDF-1.7")]), PDF_TYPE],
    ["a PDF header that does not fit in the first 1024 bytes", Buffer.concat([Buffer.alloc(1020, 0x20), Buffer.from("%PDF-1.7")]), null],
    ["HTML", HTML, null],
    ["a RIFF file that is not WebP", Buffer.from("RIFF\x1a\0\0\0WAVEfmt ", "latin1"), null],
    ["a short JPEG prefix", Buffer.from([0xff, 0xd8]), null],
    ["nothing", Buffer.alloc(0), null],
    ["an image/PDF polyglot", Buffer.concat([PNG_1X1.subarray(0, 8), Buffer.from("tEXt%PDF-1.7")]), null],
  ])("%s → %s", (_name, bytes, type) => {
    expect(sniffContentType(bytes)).toBe(type);
  });
});

describe("inspectContent: types", () => {
  it("accepts images whose signature matches the declared type, without parsing them", async () => {
    expect(await inspectContent(PNG_1X1, { declaredType: "image/png" })).toEqual({ contentType: "image/png", pages: null, problems: [] });
    expect(await inspectContent(JPEG_HEAD, { declaredType: "image/jpeg" })).toEqual({ contentType: "image/jpeg", pages: null, problems: [] });
    expect(await inspectContent(WEBP_HEAD, { declaredType: "Image/WebP" })).toEqual({ contentType: "image/webp", pages: null, problems: [] });
  });

  it("refuses a forged MIME type and content it cannot identify", async () => {
    expect(await inspectPdf(PNG_1X1)).toEqual({ contentType: "image/png", pages: null, problems: ["type_mismatch"] });
    expect(await inspectContent(JPEG_HEAD, { declaredType: "image/png" })).toMatchObject({ problems: ["type_mismatch"] });
    expect(await inspectContent(Buffer.from("%PDF-1.7\n"), { declaredType: "image/png" })).toEqual({ contentType: PDF_TYPE, pages: null, problems: ["type_mismatch"] });
    expect(await inspectPdf(HTML)).toEqual({ contentType: null, pages: null, problems: ["type_unknown"] });
  });

  it("refuses an empty file", async () => {
    expect(await inspectPdf(new Uint8Array(0))).toEqual({ contentType: null, pages: null, problems: ["empty"] });
  });

  it("requires a declared type and a sensible deadline", async () => {
    await expect(inspectContent(PNG_1X1, {})).rejects.toThrow(TypeError);
    await expect(inspectContent(PNG_1X1, { declaredType: "image/png", timeoutMs: 0 })).rejects.toThrow(TypeError);
  });
});

describe("inspectContent: PDFs that are accepted", WORKER_SUITE, () => {
  it("a plain one-page PDF, whatever the MIME parameters and case", async ({ expect }) => {
    expect(await inspectContent(await pdfWith(), { declaredType: "Application/PDF; charset=binary" })).toEqual(pdf(1, []));
  });

  it("plain URI links, GoTo destinations and an OpenAction that is only a destination", async ({ expect }) => {
    const bytes = await pdfWith((doc, page) => {
      const link = (rect, more) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: rect, ...more }));
      page.node.set(
        PDFName.of("Annots"),
        doc.context.obj([
          link([0, 0, 50, 50], { A: { S: "URI", URI: PDFString.of("https://example.com/manual") } }),
          link([60, 0, 110, 50], { Dest: [page.ref, "Fit"] }),
          link([120, 0, 170, 50], { A: { S: "GoTo", D: [page.ref, "Fit"] } }),
          // mail, phone and a scheme-less name (sloppy, but it reaches no file or program)
          link([0, 60, 50, 110], { A: { S: "URI", URI: PDFString.of("mailto:service@example.com") } }),
          link([60, 60, 110, 110], { A: { S: "URI", URI: PDFString.of("tel:+18005550100") } }),
          link([120, 60, 170, 110], { A: { S: "URI", URI: PDFString.of("www.example.com/parts") } }),
        ])
      );
      doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj([page.ref, "Fit"]));
    });
    expect(await inspectPdf(bytes)).toEqual(pdf(1, []));
  });

  it("a multi-page manual with text, web links and cross-references, which both parsers read alike", async ({ expect }) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = [1, 2, 3].map((n) => {
      const page = doc.addPage([300, 400]);
      page.drawText(`Section ${n}: check the coupler and the lug nuts.`, { x: 20, y: 360, size: 10, font });
      return page;
    });
    for (const [i, page] of pages.entries()) {
      const link = (more) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [20, 20, 120, 40], ...more }));
      const next = pages[(i + 1) % pages.length];
      page.node.set(
        PDFName.of("Annots"),
        doc.context.obj([link({ A: { S: "URI", URI: PDFString.of(`https://example.com/manual#s${i + 1}`) } }), link({ Dest: [next.ref, "Fit"] })])
      );
    }
    const bytes = await doc.save();
    expect(await readingOf(PDFJS_WORKER, bytes)).toEqual({ pages: 3, problems: [] });
    expect(await inspectPdf(bytes)).toEqual(pdf(3, []));
  });
});

describe("inspectContent: PDFs with active content are refused", WORKER_SUITE, () => {
  it("document-level JavaScript (the catalog /Names /JavaScript tree)", async ({ expect }) => {
    const withAction = await pdfWith((doc) => {
      const action = doc.context.register(doc.context.obj({ S: "JavaScript", JS: script() }));
      doc.catalog.set(PDFName.of("Names"), doc.context.obj({ JavaScript: { Names: [PDFString.of("init"), action] } }));
    });
    expect(await inspectPdf(withAction)).toEqual(pdf(1, ["pdf_javascript"]));
    // the tree alone is enough, even when it names nothing
    const treeOnly = await pdfWith((doc) => doc.catalog.set(PDFName.of("Names"), doc.context.obj({ JavaScript: { Names: [] } })));
    expect(await inspectPdf(treeOnly)).toEqual(pdf(1, ["pdf_javascript"]));
  });

  it("an /OpenAction action dictionary, along with what it runs", async ({ expect }) => {
    const js = await pdfWith((doc) => doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj({ S: "JavaScript", JS: script() })));
    expect(await inspectPdf(js)).toEqual(pdf(1, ["pdf_javascript", "pdf_open_action"]));
    const goTo = await pdfWith((doc, page) => doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj({ S: "GoTo", D: [page.ref, "Fit"] })));
    expect(await inspectPdf(goTo)).toEqual(pdf(1, ["pdf_open_action"]));
  });

  it.for([
    ["a Launch link", { Subtype: "Link", A: { S: "Launch", F: PDFString.of("calc.exe") } }, "pdf_launch"],
    ["a SubmitForm action", { Subtype: "Link", A: { S: "SubmitForm", F: { FS: "URL", F: PDFString.of("https://collector.example/") } } }, "pdf_submit_form"],
    ["an ImportData action", { Subtype: "Link", A: { S: "ImportData", F: PDFString.of("answers.fdf") } }, "pdf_import_data"],
    ["a JavaScript link", { Subtype: "Link", A: { S: "JavaScript", JS: script() } }, "pdf_javascript"],
    ["a RichMedia annotation", { Subtype: "RichMedia", RichMediaContent: { Assets: { Names: [] } } }, "pdf_richmedia"],
    ["a form field with additional actions", { Subtype: "Widget", FT: "Tx", T: PDFString.of("name"), AA: { K: { S: "URI", URI: PDFString.of("https://example.com/") } } }, "pdf_additional_actions"],
    // E4A review: what reaches outside the file, plays media or runs 3D. pdf.js reads a GoToR as a link to its file,
    // which here is a Windows path: an unsafe link too.
    ["a GoToR link into another file on a network share", { Subtype: "Link", A: { S: "GoToR", F: PDFString.of("\\\\files.example\\share\\parts.pdf"), D: [0, "Fit"] } }, ["pdf_remote_goto", "pdf_unsafe_link"]],
    ["a GoToE action", { Subtype: "Link", A: { S: "GoToE", D: [0, "Fit"] } }, "pdf_remote_goto"],
    ["a Rendition action", { Subtype: "Link", A: { S: "Rendition", OP: 0 } }, "pdf_multimedia"],
    ["a Screen annotation", { Subtype: "Screen" }, "pdf_multimedia"],
    ["a Sound annotation", { Subtype: "Sound" }, "pdf_multimedia"],
    ["a 3D annotation", { Subtype: "3D" }, "pdf_3d"],
    ["a file: link", { Subtype: "Link", A: { S: "URI", URI: PDFString.of("file:///C:/Windows/System32/calc.exe") } }, "pdf_unsafe_link"],
    // a hex string keeps the two leading backslashes exactly (a literal string would need them escaped)
    ["a network-share link", { Subtype: "Link", A: { S: "URI", URI: PDFHexString.fromText("\\\\files.example\\share\\manual.pdf") } }, "pdf_unsafe_link"],
    ["a scheme-relative link", { Subtype: "Link", A: { S: "URI", URI: PDFString.of("//files.example/share/manual.pdf") } }, "pdf_unsafe_link"],
    ["a protocol-handler link", { Subtype: "Link", A: { S: "URI", URI: PDFString.of("search-ms:query=manual") } }, "pdf_unsafe_link"],
    ["a javascript: link", { Subtype: "Link", A: { S: "URI", URI: PDFString.of(" JavaScript:app.alert(1)") } }, "pdf_unsafe_link"],
    // read as a browser's URL parser reads them: a leading control character and a tab inside the scheme are dropped
    ["a file: link behind a control character", { Subtype: "Link", A: { S: "URI", URI: PDFHexString.fromText("\x01file:///C:/x") } }, "pdf_unsafe_link"],
    ["a file: link with a tab inside its scheme", { Subtype: "Link", A: { S: "URI", URI: PDFHexString.fromText("fi\tle:///C:/x") } }, "pdf_unsafe_link"],
    ["a /\\host link", { Subtype: "Link", A: { S: "URI", URI: PDFHexString.fromText("/\\files.example/share/manual.pdf") } }, "pdf_unsafe_link"],
  ])("%s", async ([, annotation, problems], { expect }) => {
    expect(await inspectPdf(await pdfWith((doc, page) => annotate(doc, page, annotation)))).toEqual(pdf(1, [problems].flat()));
  });

  it("additional actions (/AA) on a page, even when the action itself is only a link", async ({ expect }) => {
    const bytes = await pdfWith((doc, page) => page.node.set(PDFName.of("AA"), doc.context.obj({ O: { S: "URI", URI: PDFString.of("https://example.com/") } })));
    expect(await inspectPdf(bytes)).toEqual(pdf(1, ["pdf_additional_actions"]));
  });

  it("an attachment", async ({ expect }) => {
    const bytes = await pdfWith((doc) => doc.attach(Buffer.from("hello"), "notes.txt", { mimeType: "text/plain" }));
    expect(latin1(bytes)).toContain("/EmbeddedFile");
    expect(await inspectPdf(bytes)).toEqual(pdf(1, ["pdf_embedded_file"]));
  });

  it("an XFA form", async ({ expect }) => {
    const bytes = await pdfWith((doc) => doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [], XFA: PDFString.of("<xdp:xdp/>") })));
    expect(await inspectPdf(bytes)).toEqual(pdf(1, ["pdf_xfa"]));
  });

  it("JavaScript stored inside a compressed object stream", async ({ expect }) => {
    const bytes = await pdfWith((doc, page) => {
      const action = doc.context.register(doc.context.obj({ S: "JavaScript", JS: script() }));
      annotate(doc, page, { Subtype: "Link", A: action });
    });
    expect(latin1(bytes)).toContain("/ObjStm"); // the fixture really hides it: no readable trace in the file
    expect(latin1(bytes)).not.toContain("JavaScript");
    expect(await inspectPdf(bytes)).toEqual(pdf(1, ["pdf_javascript"]));
  });

  it.for([
    ["an escaped action type and key (/Java#53cript, /J#53)", ["<< /S /Java#53cript /J#53 (app.alert\\(1\\)) >>"], "pdf_javascript"],
    ["a lower-case hex escape, which pdf-lib leaves undecoded (/#4caunch)", ["<< /S /#4caunch /F (calc.exe) >>"], "pdf_launch"],
    ["an action type in another case (/javascript)", ["<< /S /javascript >>"], "pdf_javascript"],
    ["an action type given by reference (/S 5 0 R)", ["<< /S 5 0 R /F (calc.exe) >>", "/Launch"], "pdf_launch"],
    ["a link target given as a hex string (file:///C:/x)", ["<< /S /URI /URI <66696C653A2F2F2F433A2F78> >>"], "pdf_unsafe_link"],
    ["a link target given by reference", ["<< /S /URI /URI 5 0 R >>", "(smb://files.example/share)"], "pdf_unsafe_link"],
  ])("%s", async ([, [action, ...more], problem], { expect }) => {
    expect(await inspectPdf(rawLink(action, more))).toEqual(pdf(1, [problem]));
  });

  it.for([
    ["an embedded file stream on its own (/Type /EmbeddedFile in a stream dictionary)", [PAGE, "<< /Type /EmbeddedFile /Length 5 >>\nstream\nhello\nendstream"], "pdf_embedded_file"],
    ["a RichMedia annotation without its content dictionary", [LINKED_PAGE, "<< /Type /Annot /Subtype /RichMedia /Rect [0 0 50 50] >>"], "pdf_richmedia"],
    ["a 3D stream's script (/OnInstantiate, which carries no /JS key)", [PAGE, "<< /OnInstantiate (app.alert\\(1\\)) >>"], "pdf_javascript"],
    ["a U3D model stream", [PAGE, "<< /Type /3D /Subtype /U3D /Length 0 >>\nstream\n\nendstream"], "pdf_3d"],
  ])("%s", async ([, objects, problem], { expect }) => {
    expect(await inspectPdf(rawPdf([CATALOG, PAGES, ...objects]))).toEqual(pdf(1, [problem]));
  });

  it("JavaScript in an earlier definition of an object, which pdf-lib's final view drops", async ({ expect }) => {
    // Object 4 is defined twice. The cross-reference table points at the JavaScript copy (what a viewer would use);
    // pdf-lib keeps the later, harmless copy.
    const bodies = ["<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>", PAGES, PAGE, "<< /S /JavaScript /JS (app.alert\\(1\\)) >>"];
    const shadowed = rawPdf(bodies, { extra: [[4, "[3 0 R /Fit]"]] });
    expect((await inspectPdf(shadowed)).problems).toContain("pdf_javascript");
  });

  it("several problems at once, each reported once, in the PROBLEMS order", async ({ expect }) => {
    const bytes = await pdfWith(async (doc, page) => {
      annotate(doc, page, { Subtype: "Link", A: { S: "Launch", F: PDFString.of("calc.exe") }, AA: { E: { S: "JavaScript", JS: script() } } });
      doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj({ S: "JavaScript", JS: script() }));
      await doc.attach(Buffer.from("a"), "a.txt");
      await doc.attach(Buffer.from("b"), "b.txt");
    });
    const { problems } = await inspectPdf(bytes);
    expect(problems).toEqual(["pdf_javascript", "pdf_launch", "pdf_embedded_file", "pdf_additional_actions", "pdf_open_action"]);
    expect(problems).toEqual(PROBLEMS.filter((code) => problems.includes(code)));
  });
});

describe("inspectContent: what only the cross-reference table reaches is judged too (E4B)", WORKER_SUITE, () => {
  it("a script /OpenAction hidden inside another object's stream data: pdf-lib alone accepts the file, the check refuses it", async ({ expect }) => {
    const bytes = xrefHiddenPdf(["<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>", PAGES, PAGE], [SCRIPT_ACTION]);
    // the fixture really hides it: object 4 lies inside object 5's stream data, and the xref points straight at it
    const text = latin1(bytes);
    const at = text.indexOf("4 0 obj");
    expect(text.lastIndexOf("stream\n", at)).toBeGreaterThan(text.indexOf("5 0 obj"));
    expect(text.indexOf("endstream")).toBeGreaterThan(at);
    expect(text).toContain(`\n${String(at).padStart(10, "0")} 00000 n \n`);
    // front to back, pdf-lib never parses object 4: the /OpenAction points at nothing and the file looks clean
    expect(await readingOf(PDF_LIB_WORKER, bytes)).toEqual({ pages: 1, problems: [] });
    // pdf.js follows the table to the script, as a viewer does
    expect(await readingOf(PDFJS_WORKER, bytes)).toEqual({ pages: 1, problems: ["pdf_javascript", "pdf_open_action"] });
    expect(await inspectPdf(bytes)).toEqual(pdf(1, ["pdf_javascript", "pdf_open_action"]));
  });

  it.for([
    ["a script /OpenAction on a comment line", ["<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>", PAGES, PAGE], [SCRIPT_ACTION], { carrier: "comment" }, ["pdf_javascript", "pdf_open_action"]],
    // the trailer names the hidden catalog; pdf-lib, finding no such object, falls back to the harmless catalog it read
    ["a whole catalog", [CATALOG, PAGES, PAGE], [`<< /Type /Catalog /Pages 2 0 R /OpenAction ${SCRIPT_ACTION} >>`], { root: 4 }, ["pdf_javascript", "pdf_open_action"]],
    ["a link annotation to a file", [CATALOG, PAGES, LINKED_PAGE], ["<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /URI /URI (file:///C:/Windows/System32/calc.exe) >> >>"], {}, ["pdf_unsafe_link"]],
    [
      "an attachment",
      ["<< /Type /Catalog /Pages 2 0 R /Names 4 0 R >>", PAGES, PAGE],
      ["<< /EmbeddedFiles << /Names [(notes.txt) << /Type /Filespec /F (notes.txt) /EF << /F 5 0 R >> >>] >> >>", "<< /Type /EmbeddedFile /Length 5 >>\nstream\nhello\nendstream"],
      {},
      ["pdf_embedded_file"],
    ],
    ["a form button's script", ["<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>", PAGES, PAGE], [`<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (go) /Rect [0 0 50 20] /A ${SCRIPT_ACTION} >>`], {}, ["pdf_javascript"]],
  ])("%s, hidden from pdf-lib, is refused too", async ([, bodies, hidden, options, problems], { expect }) => {
    const bytes = xrefHiddenPdf(bodies, hidden, options);
    expect(await readingOf(PDF_LIB_WORKER, bytes)).toEqual({ pages: 1, problems: [] });
    expect(await inspectPdf(bytes)).toEqual(pdf(1, problems));
  });
});

describe("inspectContent: a PDF the two parsers read differently is refused (E4B)", WORKER_SUITE, () => {
  it("a page tree whose /Count understates its pages: pdf-lib counts the pages, pdf.js trusts the count", async ({ expect }) => {
    const bytes = rawPdf([CATALOG, "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 1 >>", PAGE, PAGE]);
    expect(await readingOf(PDF_LIB_WORKER, bytes)).toEqual({ pages: 2, problems: [] });
    expect(await readingOf(PDFJS_WORKER, bytes)).toEqual({ pages: 1, problems: [] });
    expect(await inspectPdf(bytes)).toEqual(pdf(null, ["pdf_parsers_disagree"]));
  });

  it("a page tree defined twice: the xref points at two pages, pdf-lib keeps the later, one-page copy", async ({ expect }) => {
    const bytes = rawPdf([CATALOG, "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", PAGE, PAGE], { extra: [[2, PAGES]] });
    expect(await readingOf(PDF_LIB_WORKER, bytes)).toEqual({ pages: 1, problems: [] });
    expect(await readingOf(PDFJS_WORKER, bytes)).toEqual({ pages: 2, problems: [] });
    expect(await inspectPdf(bytes)).toEqual(pdf(null, ["pdf_parsers_disagree"]));
  });
});

describe("the pdf.js reading on its own (content-inspect-pdfjs-worker.mjs)", WORKER_SUITE, () => {
  const catalogWith = (entries) => `<< /Type /Catalog /Pages 2 0 R ${entries} >>`;
  const annotation = (subtype, more = "") => rawAnnotated(`<< /Type /Annot /Subtype /${subtype} /Rect [0 0 50 50] ${more}>>`);
  /** A catalog entry naming one attachment, a.pdf, whose file specification is object `number`. */
  const attachment = (number) => `/Names << /EmbeddedFiles << /Names [(a.pdf) ${number} 0 R] >> >>`;
  const FILE_SPEC = "<< /Type /Filespec /F (a.pdf) >>";

  it.for([
    [
      "web, mail and phone links and a destination are fine",
      rawPdf([
        CATALOG,
        PAGES,
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R 5 0 R 6 0 R 7 0 R] >>",
        "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /URI /URI (https://example.com/manual) >> >>",
        "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /URI /URI (mailto:service@example.com) >> >>",
        "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /URI /URI (tel:+18005550100) >> >>",
        "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /Dest [3 0 R /Fit] >>",
      ]),
      [],
    ],
    ["scripts in the /Names tree", rawPdf([catalogWith("/Names << /JavaScript << /Names [(init) 4 0 R] >> >>"), PAGES, PAGE, SCRIPT_ACTION]), ["pdf_javascript"]],
    ["a script /OpenAction", rawPdf([catalogWith(`/OpenAction ${SCRIPT_ACTION}`), PAGES, PAGE]), ["pdf_javascript", "pdf_open_action"]],
    ["a named /OpenAction (print on open)", rawPdf([catalogWith("/OpenAction << /S /Named /N /Print >>"), PAGES, PAGE]), ["pdf_open_action"]],
    ["a script before printing (catalog /AA)", rawPdf([catalogWith(`/AA << /WP ${SCRIPT_ACTION} >>`), PAGES, PAGE]), ["pdf_javascript", "pdf_additional_actions"]],
    ["a script on opening a page (page /AA)", rawPdf([CATALOG, PAGES, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /AA << /O ${SCRIPT_ACTION} >> >>`]), ["pdf_javascript", "pdf_additional_actions"]],
    ["an attachment", rawPdf([catalogWith(attachment(4)), PAGES, PAGE, FILE_SPEC]), ["pdf_embedded_file"]],
    ["a FileAttachment annotation", annotation("FileAttachment", `/FS ${FILE_SPEC} `), ["pdf_embedded_file"]],
    [
      "a GoToE link into an attachment",
      rawPdf([catalogWith(attachment(5)), PAGES, LINKED_PAGE, "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /GoToE /T << /R /C /N (a.pdf) >> >> >>", FILE_SPEC]),
      ["pdf_embedded_file", "pdf_remote_goto"],
    ],
    ["a RichMedia annotation", annotation("RichMedia"), ["pdf_richmedia"]],
    ["a Screen annotation", annotation("Screen"), ["pdf_multimedia"]],
    ["a Sound annotation", annotation("Sound"), ["pdf_multimedia"]],
    ["a Movie annotation", annotation("Movie"), ["pdf_multimedia"]],
    ["a 3D annotation", annotation("3D"), ["pdf_3d"]],
    ["a link to a file on an annotation flagged hidden", annotation("Link", "/F 2 /A << /S /URI /URI (file:///C:/x) >> "), ["pdf_unsafe_link"]],
    [
      "a form field on no page, with a keystroke script",
      rawPdf([catalogWith("/AcroForm << /Fields [4 0 R] >>"), PAGES, PAGE, `<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /Rect [0 0 50 20] /AA << /K ${SCRIPT_ACTION} >> >>`]),
      ["pdf_javascript", "pdf_additional_actions"],
    ],
    [
      "a nested outline item that links to a network share",
      rawPdf([
        catalogWith("/Outlines 4 0 R"),
        PAGES,
        PAGE,
        "<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>",
        "<< /Title (Parts) /Parent 4 0 R /Dest [3 0 R /Fit] /First 6 0 R /Last 6 0 R /Count 1 >>",
        "<< /Title (Ordering) /Parent 5 0 R /A << /S /URI /URI (smb://files.example/share) >> >>",
      ]),
      ["pdf_unsafe_link"],
    ],
    ["an XFA form", rawPdf([catalogWith("/AcroForm << /Fields [] /XFA 4 0 R >>"), PAGES, PAGE, "<< /Length 10 >>\nstream\n<xdp:xdp/>\nendstream"]), ["pdf_xfa"]],
  ])("%s", async ([, bytes, problems], { expect }) => {
    expect(await readingOf(PDFJS_WORKER, bytes)).toEqual({ pages: 1, problems });
  });
});

describe("inspectContent: PDFs that cannot be judged are refused", WORKER_SUITE, () => {
  it("an encrypted PDF", async ({ expect }) => {
    const encrypted = rawPdf([CATALOG, PAGES, PAGE, STANDARD_SECURITY], { trailer: "/Encrypt 4 0 R /ID [<01> <01>] " });
    expect(await inspectPdf(encrypted)).toEqual(pdf(null, ["pdf_encrypted"]));
    // an escaped key hides /Encrypt from a byte search; pdf-lib's own encrypted-PDF error still identifies it
    const escaped = rawPdf([CATALOG, PAGES, PAGE, STANDARD_SECURITY], { trailer: "/Encr#79pt 4 0 R /ID [<01> <01>] " });
    expect(latin1(escaped)).not.toContain("/Encrypt");
    expect(await inspectPdf(escaped)).toEqual(pdf(null, ["pdf_encrypted"]));
  });

  it("an owner-password-only PDF, which pdf.js opens without a password, is refused as encrypted all the same", async ({ expect }) => {
    const bytes = ownerPasswordOnlyPdf();
    // the fixture really needs no password: pdf.js opens it and names its encryption (pdf.js notes on the console, once,
    // that it cannot polyfill its renderer here; nothing is rendered)
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    quiet.mockRestore();
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, isEvalSupported: false });
    try {
      const doc = await task.promise;
      expect([doc.numPages, (await doc.getMetadata()).info.EncryptFilterName]).toEqual([1, "Standard"]);
    } finally {
      await task.destroy();
    }
    expect(await readingOf(PDFJS_WORKER, bytes)).toEqual({ pages: null, problems: ["pdf_encrypted"] });
    expect(await inspectPdf(bytes)).toEqual(pdf(null, ["pdf_encrypted"]));
  });

  it("an encrypted PDF whose object streams cannot be parsed without the key is still reported as encrypted", async ({ expect }) => {
    const sealed = Buffer.from([0x9c, 0x13, 0x55, 0xaa, 0x01, 0x77, 0x42, 0xfe, 0x10, 0x20, 0x30, 0x40]).toString("latin1");
    const objectStream = `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length 12 >>\nstream\n${sealed}\nendstream`;
    const encrypted = rawPdf([CATALOG, PAGES, PAGE, STANDARD_SECURITY, objectStream], { trailer: "/Encrypt 4 0 R /ID [<01> <01>] " });
    expect(await inspectPdf(encrypted)).toEqual(pdf(null, ["pdf_encrypted"]));
    // the same broken object stream without /Encrypt is unparsable for pdf-lib, which reads every object; pdf.js never
    // needs it (nothing refers to it) and reads the file, so the two parsers disagree as well
    expect(await inspectPdf(rawPdf([CATALOG, PAGES, PAGE, "<< /Producer (x) >>", objectStream]))).toEqual(pdf(null, ["pdf_unparsable", "pdf_parsers_disagree"]));
  });

  // pdf.js rebuilds a damaged cross-reference table by scanning the file, but neither parser makes a document of these:
  // no `pdf_parsers_disagree`.
  it.for([0.25, 0.5, 0.75, 0.9])("a PDF truncated to %s of its length", async (fraction, { expect }) => {
    const bytes = await pdfWith((doc, page) => annotate(doc, page, { Subtype: "Link", A: { S: "URI", URI: PDFString.of("https://example.com/") } }));
    expect(await inspectPdf(bytes.subarray(0, Math.floor(bytes.length * fraction)))).toEqual(pdf(null, ["pdf_unparsable"]));
  });

  it("a PDF without pages", async ({ expect }) => {
    const bytes = await (await PDFDocument.create()).save({ addDefaultPage: false });
    expect(await inspectPdf(bytes)).toEqual(pdf(0, ["pdf_no_pages"]));
  });
});

describe("inspectContent: the worker boundary fails closed", WORKER_SUITE, () => {
  /** A worker script given inline, so each failure mode is deterministic and fast. */
  const inlineWorker = (code) => new URL(`data:text/javascript,${encodeURIComponent(code)}`);
  const answer = (message) => `import { parentPort } from "node:worker_threads"; parentPort.postMessage(${message});`;
  const hang = inlineWorker("setInterval(() => {}, 60_000);");

  it("parsers that do not answer in time are stopped, and the file refused with `timeout`", async ({ expect }) => {
    const started = Date.now();
    const bytes = await pdfWith();
    expect(await inspectPdf(bytes, { timeoutMs: 50, workerUrl: hang, pdfjsWorkerUrl: hang })).toEqual(pdf(null, ["timeout"]));
    // one parser late while the other answers: they disagree, too
    const onePage = inlineWorker(answer("{ pages: 1, problems: [] }"));
    expect(await inspectPdf(bytes, { timeoutMs: 3_000, workerUrl: onePage, pdfjsWorkerUrl: hang })).toEqual(pdf(null, ["pdf_parsers_disagree", "timeout"]));
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it.for([
    ["crashes", "throw new Error('boom');"],
    ["exits without answering", "process.exit(0);"],
    ["answers with an unknown code", answer("{ pages: 1, problems: ['all_clear'] }")],
    ["answers with a malformed page count", answer("{ pages: -1, problems: [] }")],
    ["answers with nothing", answer("null")],
    ["claims the verdict only the parent gives", answer("{ pages: 1, problems: ['pdf_parsers_disagree'] }")],
    ["answers with no page count and no reason", answer("{ pages: null, problems: [] }")],
    ["answers with a page count and a failure", answer("{ pages: 1, problems: ['pdf_unparsable'] }")],
  ])("a parser that %s cannot vouch for the file", async ([, code], { expect }) => {
    const bytes = await pdfWith();
    const broken = inlineWorker(code);
    expect(await inspectPdf(bytes, { workerUrl: broken, pdfjsWorkerUrl: broken })).toEqual(pdf(null, ["pdf_unparsable"]));
    // either parser broken while the other reads the file: they disagree, too
    expect(await inspectPdf(bytes, { workerUrl: broken })).toEqual(pdf(null, ["pdf_unparsable", "pdf_parsers_disagree"]));
    expect(await inspectPdf(bytes, { pdfjsWorkerUrl: broken })).toEqual(pdf(null, ["pdf_unparsable", "pdf_parsers_disagree"]));
  });

  it("parsers that count different pages disagree, though each accepts the file", async ({ expect }) => {
    const twoPages = inlineWorker(answer("{ pages: 2, problems: [] }"));
    expect(await inspectPdf(await pdfWith(), { pdfjsWorkerUrl: twoPages })).toEqual(pdf(null, ["pdf_parsers_disagree"]));
  });

  it("a problem only one parser reports refuses the file; agreeing on the pages, they do not disagree", async ({ expect }) => {
    const launch = inlineWorker(answer("{ pages: 1, problems: ['pdf_launch'] }"));
    expect(await inspectPdf(await pdfWith(), { pdfjsWorkerUrl: launch })).toEqual(pdf(1, ["pdf_launch"]));
  });

  it("the caller's bytes are left intact", async ({ expect }) => {
    const bytes = await pdfWith();
    const before = Buffer.from(bytes);
    expect(await inspectPdf(bytes)).toEqual(pdf(1, []));
    expect(Buffer.from(bytes).equals(before)).toBe(true);
  });
});
