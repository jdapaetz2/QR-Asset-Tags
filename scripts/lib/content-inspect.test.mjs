import { PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { PDF_TYPE, PROBLEMS, inspectContent, sniffContentType } from "./content-inspect.mjs";

// What a file really is, and whether a PDF is safe to host (scripts/lib/content-inspect.mjs, Engineering Phase E4A).
// Every fixture is generated here: with pdf-lib where it can express the case, as raw PDF text where it cannot.
// Each PDF inspection starts a worker (~0.3 s, mostly loading pdf-lib), so those groups run concurrently, use the test
// context's `expect`, and get a longer per-test budget: under the full suite's CPU load a worker can take seconds.
const WORKER_SUITE = { concurrent: true, timeout: 30_000 };

const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");
const inspectPdf = (bytes, options = {}) => inspectContent(bytes, { declaredType: PDF_TYPE, ...options });
const script = () => PDFString.of("app.alert(1)");
const pdf = (pages, problems) => ({ contentType: PDF_TYPE, pages, problems });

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
    // E4A review: what reaches outside the file, plays media or runs 3D
    ["a GoToR link into another file on a network share", { Subtype: "Link", A: { S: "GoToR", F: PDFString.of("\\\\files.example\\share\\parts.pdf"), D: [0, "Fit"] } }, "pdf_remote_goto"],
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
  ])("%s", async ([, annotation, problem], { expect }) => {
    expect(await inspectPdf(await pdfWith((doc, page) => annotate(doc, page, annotation)))).toEqual(pdf(1, [problem]));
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

describe("inspectContent: PDFs that cannot be judged are refused", WORKER_SUITE, () => {
  it("an encrypted PDF", async ({ expect }) => {
    const encrypted = rawPdf([CATALOG, PAGES, PAGE, STANDARD_SECURITY], { trailer: "/Encrypt 4 0 R /ID [<01> <01>] " });
    expect(await inspectPdf(encrypted)).toEqual(pdf(null, ["pdf_encrypted"]));
    // an escaped key hides /Encrypt from a byte search; pdf-lib's own encrypted-PDF error still identifies it
    const escaped = rawPdf([CATALOG, PAGES, PAGE, STANDARD_SECURITY], { trailer: "/Encr#79pt 4 0 R /ID [<01> <01>] " });
    expect(latin1(escaped)).not.toContain("/Encrypt");
    expect(await inspectPdf(escaped)).toEqual(pdf(null, ["pdf_encrypted"]));
  });

  it("an encrypted PDF whose object streams cannot be parsed without the key is still reported as encrypted", async ({ expect }) => {
    const sealed = Buffer.from([0x9c, 0x13, 0x55, 0xaa, 0x01, 0x77, 0x42, 0xfe, 0x10, 0x20, 0x30, 0x40]).toString("latin1");
    const objectStream = `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length 12 >>\nstream\n${sealed}\nendstream`;
    const encrypted = rawPdf([CATALOG, PAGES, PAGE, STANDARD_SECURITY, objectStream], { trailer: "/Encrypt 4 0 R /ID [<01> <01>] " });
    expect(await inspectPdf(encrypted)).toEqual(pdf(null, ["pdf_encrypted"]));
    // the same broken object stream without /Encrypt is simply unparsable
    expect(await inspectPdf(rawPdf([CATALOG, PAGES, PAGE, "<< /Producer (x) >>", objectStream]))).toEqual(pdf(null, ["pdf_unparsable"]));
  });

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

  it("a worker that does not answer in time is stopped, and the file refused with `timeout`", async ({ expect }) => {
    const started = Date.now();
    const hang = inlineWorker("setInterval(() => {}, 60_000);");
    expect(await inspectPdf(await pdfWith(), { timeoutMs: 50, workerUrl: hang })).toEqual(pdf(null, ["timeout"]));
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it.for([
    ["crashes", "throw new Error('boom');"],
    ["exits without answering", "process.exit(0);"],
    ["answers with an unknown code", answer("{ pages: 1, problems: ['all_clear'] }")],
    ["answers with a malformed page count", answer("{ pages: -1, problems: [] }")],
    ["answers with nothing", answer("null")],
  ])("a worker that %s means the file is unparsable", async ([, code], { expect }) => {
    expect(await inspectPdf(await pdfWith(), { workerUrl: inlineWorker(code) })).toEqual(pdf(null, ["pdf_unparsable"]));
  });

  it("the caller's bytes are left intact", async ({ expect }) => {
    const bytes = await pdfWith();
    const before = Buffer.from(bytes);
    expect(await inspectPdf(bytes)).toEqual(pdf(1, []));
    expect(Buffer.from(bytes).equals(before)).toBe(true);
  });
});
