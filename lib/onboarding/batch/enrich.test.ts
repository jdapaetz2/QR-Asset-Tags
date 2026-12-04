import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import libraryManifest from "../../../docs/phase-e/library/library-manifest.json";
import oemSourcesJson from "../../../docs/phase-e/library/oem-sources.json";
import { REQUEST_HEADERS, guardedFetch } from "../../../scripts/lib/content-fetch.mjs";
import {
  ENRICH_DEFAULTS,
  INDEX_MAX_BYTES,
  containsModelToken,
  customerQuestion,
  findManuals,
  normalizeToken,
  scanHtml,
  sourceMapProblems,
  suggestionId,
  type EnrichFetch,
  type EnrichFetchOptions,
  type EnrichFetchResult,
  type EnrichOptions,
  type LibraryRevision,
  type ModelToFind,
  type SourceMap,
} from "./enrich";

// Bounded enrichment (lib/onboarding/batch/enrich.ts, Engineering Phase E4B). Hermetic: every page is a fake.

const OEM_SOURCES = oemSourcesJson as SourceMap;
/** Mulemark's library as the tracked manifest records it (all four revisions are approved in E4A). */
const LIBRARY: LibraryRevision[] = libraryManifest.entries.map((entry) => ({
  id: entry.entry_id,
  manufacturer: entry.revision.manufacturer,
  model: entry.revision.model,
  configuration: entry.revision.configuration,
  title: entry.revision.title,
  edition: entry.revision.edition,
  delivery: entry.delivery as "hosted" | "link",
  source_url: entry.revision.source_url,
}));

const HOST = "www.acme-equipment.example";
const FILES = "files.acme-equipment.example";
const INDEX = `https://${HOST}/support/manuals/`;
const ACME: SourceMap = {
  schema: "mulemark-oem-sources/1.0",
  makers: [
    {
      maker_key: "acme",
      make_aliases: ["Acme", "Acme Equipment"],
      allow_hosts: [HOST, FILES],
      index_pages: [{ url: INDEX }],
      rights_hint: "Link to the maker's copy.",
      reviewed: { by: "Operator", at: "2026-12-01" },
    },
  ],
};
const T0 = Date.UTC(2026, 11, 4, 15, 0, 0);
const PDF_HEAD = "%PDF-1.7\n%\u00e2\u00e3\n1 0 obj\n";

type Route = (url: string, options: EnrichFetchOptions) => EnrichFetchResult;

/** A fake site: URL → answer (unknown URLs: HTTP 404). Each request takes `msPerRequest` on the fake clock. */
function site(routes: Record<string, Route>, { msPerRequest = 1_000 } = {}) {
  let t = T0;
  const calls: Array<{ url: string; options: EnrichFetchOptions }> = [];
  const fetch: EnrichFetch = async (url, options) => {
    calls.push({ url, options });
    t += msPerRequest;
    const route = routes[url];
    if (!route) throw Object.assign(new Error("HTTP 404"), { code: "http_status", status: 404 });
    return route(url, options);
  };
  return { fetch, calls, now: () => t };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const page = (body: string, extra: Partial<EnrichFetchResult> = {}): Route => (url) => ({
  bytes: bytes(`<!doctype html><html><head><title>Manuals</title></head><body>${body}</body></html>`),
  finalUrl: url,
  contentType: "text/html; charset=UTF-8",
  status: 200,
  redirects: [],
  ...extra,
});
const pdf = (totalBytes: number | null = 123_456): Route => (url) => ({
  bytes: bytes(PDF_HEAD),
  finalUrl: url,
  contentType: "application/pdf",
  status: 206,
  redirects: [],
  totalBytes,
});
const refuse = (code: string, status: number | null = null): Route => () => {
  throw Object.assign(new Error(code), { code, status });
};

const doc = (file: string) => `https://${HOST}/docs/${file}`;
const model = (model_key: string, model: string | null, more: Partial<ModelToFind> = {}): ModelToFind => ({
  model_key,
  make: "Acme",
  model,
  ...more,
});
const run = (
  models: ModelToFind[],
  fake: ReturnType<typeof site>,
  more: Partial<EnrichOptions> = {},
  sources: SourceMap = ACME,
  library: LibraryRevision[] = []
) => findManuals(models, library, sources, { fetch: fake.fetch, now: fake.now, ...more });

describe("normalizeToken and containsModelToken", () => {
  it("compares makes and models without case, spaces, hyphens or dots, after NFKC", () => {
    expect(normalizeToken("Big-Tex 35.SA")).toBe("bigtex35sa");
    expect(normalizeToken("\uff13\uff15\uff33\uff21")).toBe("35sa"); // full-width "35SA"
    expect(normalizeToken("Bobcat\u2011E20")).toBe("bobcate20"); // non-breaking hyphen
    expect(normalizeToken(null)).toBe("");
  });

  it.each(["35SA Owners Manual", "Big Tex 35SA", "35SA-10", "BT-35SA.pdf", "35 SA", "35-sa", "35_SA", "/docs/35sa/owners.pdf"])(
    "finds 35SA as a whole token in %j",
    (text) => expect(containsModelToken(text, "35sa")).toBe(true)
  );

  it.each(["135SA", "35SAX", "BT35SA", "35 SAX", "35/SA", "Model 35", ""])("does not find 35SA in %j", (text) => {
    expect(containsModelToken(text, "35sa")).toBe(false);
  });

  it("reads a dotted model as one token, but never as part of a longer number", () => {
    expect(containsModelToken("Cat 301.5 Mini Excavator", "3015")).toBe(true);
    expect(containsModelToken("Cat 301.55", "3015")).toBe(false);
    expect(containsModelToken("1301.5", "3015")).toBe(false);
  });

  it("matches nothing for a one-character token", () => {
    expect(containsModelToken("a b c", "a")).toBe(false);
  });
});

describe("scanHtml", () => {
  it("keeps anchors only, with decoded hrefs and plain text; script, style, comments and templates are not links", () => {
    const { anchors, restriction } = scanHtml(`
      <p>Read the 35SA manual at /docs/plain-text.pdf</p>
      <script>document.write('<a href="/docs/35SA-script.pdf">35SA</a>')</script>
      <style>a[href="/docs/35SA-style.pdf"] { color: red }</style>
      <!-- <a href="/docs/35SA-comment.pdf">35SA</a> -->
      <template><a href="/docs/35SA-template.pdf">35SA</a></template>
      <A HREF='&#x2F;docs&#x2F;35SA&#45;manual.pdf?lang=en&amp;v=2'><span>35SA</span><br>Owner&rsquo;s&nbsp;Manual</A>
      <a href=/docs/unquoted.pdf>Unquoted</a>
      <a name="top">no href</a>
      <a href="?a=1&copy=2">raw ampersand</a>`);
    expect(anchors).toEqual([
      { href: "/docs/35SA-manual.pdf?lang=en&v=2", text: "35SA Owner\u2019s Manual" },
      { href: "/docs/unquoted.pdf", text: "Unquoted" },
      { href: null, text: "no href" },
      { href: "?a=1&copy=2", text: "raw ampersand" },
    ]);
    expect(restriction).toBeNull();
  });

  it.each([
    ['<form method="post"><input name="user"><input type="PASSWORD" name="pw"></form>', "a sign-in form (password field)"],
    ['<form action="/cart/add" method="post"><button>Buy</button></form>', "a cart or checkout form"],
    ['<a href="/manuals/?add-to-cart=812" class="button">Add to cart</a>', "an add-to-cart control"],
    ['<div class="article paywall-gate">Subscribe to read</div>', "a paywall"],
  ])("reports a login, cart or paywall marker in %s", (markup, reason) => {
    expect(scanHtml(markup).restriction).toBe(reason);
  });

  it("does not treat a plain cart link, a site search form or marker words in a script as a restriction", () => {
    const markup = `<header><a href="/cart/">Cart (0)</a><form action="/" method="get"><input type="text" name="s"></form></header>
      <script>var login = '<input type="password">'; var paywall = "add-to-cart";</script>`;
    expect(scanHtml(markup).restriction).toBeNull();
  });
});

describe("findManuals: the library first, with no network", () => {
  it("answers with an approved revision that names the make and model", async () => {
    const fake = site({});
    const { models: results } = await run([{ model_key: "e20", make: "BOBCAT", model: "E-20" }], fake, {}, OEM_SOURCES, LIBRARY);
    expect(fake.calls).toEqual([]);
    expect(results[0]).toMatchObject({ model_key: "e20", outcome: "library", requests: 0, attempts: [] });
    expect(results[0].suggestions).toEqual([
      {
        id: suggestionId("e20", "library:bobcat-e20-omm-link"),
        source: "library",
        url: "https://shop.bobcat.com/ca/e20-excavator-operation-and-maintenance-digital-manual-7255004enuspdf",
        title: "E20 Compact Excavator Operation & Maintenance Manual, 7255004 ENUS",
        matched_on: "make and model",
        retrieved_at: null,
        http_status: null,
        content_type: null,
        total_bytes: null,
        rights_hint: "Approved library revision: link to the maker's copy.",
        page_refs: null,
        review: "REVIEW_REQUIRED",
        library_revision_id: "bobcat-e20-omm-link",
      },
    ]);
    expect(results[0].customer_question).toBeUndefined();
  });

  it("skips a revision that is not approved, and one whose configuration differs", async () => {
    const draft = { ...LIBRARY.find((r) => r.id === "bobcat-e20-omm-link")!, id: "draft", review_status: "review_required" };
    const cab = { ...LIBRARY.find((r) => r.id === "bobcat-e20-omm-link")!, id: "cab", configuration: "Cab" };
    const { models: results } = await run(
      [{ model_key: "e20", make: "Bobcat", model: "E20", configuration: "Canopy" }],
      site({}),
      {},
      OEM_SOURCES,
      [draft, cab]
    );
    expect(results[0]).toMatchObject({ outcome: "not_found", suggestions: [] });
  });

  it("falls back to the maker-wide revisions, for every alias of the maker (Big Tex)", async () => {
    const fake = site({});
    const { models: results } = await run(
      [
        { model_key: "35sa", make: "Big Tex", model: "35SA" },
        { model_key: "14lp", make: "big-tex trailers", model: "14LP", configuration: "Dump trailers" },
      ],
      fake,
      {},
      OEM_SOURCES,
      LIBRARY
    );
    expect(fake.calls).toEqual([]);
    expect(results.map((r) => r.outcome)).toEqual(["library", "library"]);
    expect(results[0].reason).toContain("maker-wide");
    expect(results[0].suggestions.map((s) => [s.library_revision_id, s.source])).toEqual([
      ["bigtex-owners-2020", "library-maker-wide"],
      ["bigtex-owners-2020-dump", "library-maker-wide"],
    ]);
    expect(results[0].suggestions[0]).toMatchObject({
      matched_on: "make; a maker-wide revision (no model named): check it fits this model",
      rights_hint: "Approved library revision: Mulemark hosts this copy under the rights recorded for it.",
      review: "REVIEW_REQUIRED",
    });
    // the dump-trailer manual comes first for a model recorded as a dump trailer
    expect(results[1].suggestions.map((s) => s.library_revision_id)).toEqual(["bigtex-owners-2020-dump", "bigtex-owners-2020"]);
    expect(results[1].suggestions[0].matched_on).toMatch(/^make and configuration/);
  });

  it("needs the source map's aliases to see that two spellings are one maker", async () => {
    const { models: results } = await run([{ model_key: "35sa", make: "Big Tex", model: "35SA" }], site({}), {}, ACME, LIBRARY);
    expect(results[0]).toMatchObject({ outcome: "not_found", requests: 0 });
    expect(results[0].reason).toBe('No reviewed manual source lists the make "Big Tex".');
  });
});

describe("findManuals: the maker's index pages", () => {
  const INDEX_PAGE = page(`
    <nav><a href="/products/35sa/">35SA</a><a href="/cart/">Cart</a></nav>
    <div class="manual-card"><a href="/docs/ACME-35SA-Owners-Manual.pdf#page=2"><img src="icon.svg" alt=""></a>
      <p><a href="/docs/ACME-35SA-Owners-Manual.pdf">35SA Owner&rsquo;s Manual</a></p></div>
    <div class="manual-card"><a href="https://${FILES}/m/70CH.pdf">Tandem utility manual</a></div>`);

  it("suggests the one PDF whose link names the model, after a 1 KB header probe", async () => {
    const url = doc("ACME-35SA-Owners-Manual.pdf");
    const fake = site({ [INDEX]: INDEX_PAGE, [url]: pdf() });
    const result = await run([model("m-35sa", "35SA")], fake);
    expect(Object.keys(result)).toEqual(["schema", "models", "totals"]); // the batch CLI reads `models`
    expect(result.schema).toBe("mulemark-manual-suggestions/1.0");
    const { models: results, totals } = result;
    expect(fake.calls).toEqual([
      { url: INDEX, options: { allowHosts: [HOST, FILES], maxBytes: INDEX_MAX_BYTES, timeoutMs: 20_000 } },
      { url, options: { allowHosts: [HOST, FILES], maxBytes: INDEX_MAX_BYTES, timeoutMs: 20_000, headBytes: 1024 } },
    ]);
    expect(results[0]).toMatchObject({ outcome: "suggested", requests: 2, seconds: 2 });
    expect(results[0].suggestions).toEqual([
      {
        id: suggestionId("m-35sa", url),
        source: "oem-index",
        url,
        title: "35SA Owner\u2019s Manual",
        matched_on: 'model "35SA" in the link text and the URL path',
        retrieved_at: new Date(T0 + 2_000).toISOString(),
        http_status: 206,
        content_type: "application/pdf",
        total_bytes: 123_456,
        rights_hint: "Link to the maker's copy.",
        page_refs: null,
        review: "REVIEW_REQUIRED",
        library_revision_id: null,
      },
    ]);
    expect(results[0].attempts).toEqual([
      { url: INDEX, status: 200, ms: 1_000, bytes: expect.any(Number) },
      { url, status: 206, ms: 1_000, bytes: PDF_HEAD.length + 2 },
    ]);
    expect(totals).toMatchObject({ models: 1, requests: 2, seconds: 2, outcomes: { suggested: 1, not_found: 0 } });
  });

  it("matches the model in the URL path alone, on another allowed host", async () => {
    const url = `https://${FILES}/m/70CH.pdf`;
    const { models: results } = await run([model("m-70ch", "70-CH")], site({ [INDEX]: INDEX_PAGE, [url]: pdf(null) }));
    expect(results[0].outcome).toBe("suggested");
    expect(results[0].suggestions[0]).toMatchObject({
      url,
      title: "Tandem utility manual",
      matched_on: 'model "70-CH" in the URL path',
      total_bytes: null,
    });
  });

  it("does not match a model inside a longer token, and then asks the customer", async () => {
    const fake = site({
      [INDEX]: page(`<a href="/docs/135SA.pdf">135SA Manual</a><a href="/docs/35SAX.pdf">35SAX Manual</a>
        <a href="/docs/owners.pdf">BT35SA Owners Manual</a>`),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(fake.calls.map((call) => call.url)).toEqual([INDEX]);
    expect(results[0]).toMatchObject({
      outcome: "not_found",
      reason: 'No PDF link on acme\'s index pages names the model "35SA".',
      suggestions: [],
      customer_question: "Do you have the operator's manual for your Acme 35SA? A PDF or the link you use is enough.",
    });
  });

  it("ignores links that are not https on the maker's allowlist, and links that are not PDFs", async () => {
    const fake = site({
      [INDEX]: page(`
        <a href="http://${HOST}/docs/35SA.pdf">plain http</a>
        <a href="https://evil.example.org/docs/35SA.pdf">another host</a>
        <a href="//evil.example.org/docs/35SA.pdf">protocol-relative, another host</a>
        <a href="https://${HOST}:8443/docs/35SA.pdf">another port</a>
        <a href="https://user:pw@${HOST}/docs/35SA.pdf">credentials</a>
        <a href="https://203.0.113.7/docs/35SA.pdf">an address</a>
        <a href="javascript:alert('35SA.pdf')">script</a>
        <a href="mailto:manuals@acme-equipment.example?subject=35SA.pdf">mail</a>
        <a href="/products/35SA/">35SA product page</a>`),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0].outcome).toBe("not_found");
    expect(fake.calls).toHaveLength(1);
  });

  it("never takes a link from script, style or comment content", async () => {
    const fake = site({
      [INDEX]: page(`<script type="application/ld+json">{"url":"https://${HOST}/docs/35SA.pdf","name":"35SA"}</script>
        <script>document.write('<a href="/docs/35SA.pdf">35SA Manual</a>')</script>
        <style>/* <a href="/docs/35SA.pdf">35SA</a> */</style>
        <!-- <a href="/docs/35SA.pdf">35SA Manual</a> -->`),
      [doc("35SA.pdf")]: pdf(),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0].outcome).toBe("not_found");
    expect(fake.calls.map((call) => call.url)).toEqual([INDEX]);
  });

  it("decodes entity-encoded hrefs before resolving them against the page", async () => {
    const url = doc("35SA-manual.pdf?lang=en&v=2");
    const fake = site({
      [INDEX]: page('<a href="&#x2F;docs&#x2F;35SA&#45;manual.pdf?lang=en&amp;v=2">Owners manual</a>'),
      [url]: pdf(),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0]).toMatchObject({ outcome: "suggested", suggestions: [{ url, matched_on: 'model "35SA" in the URL path' }] });
    expect(fake.calls[1].url).toBe(url);
  });

  it("resolves relative links against the page the index finally came from", async () => {
    const moved = `https://${FILES}/manuals/index.html`;
    const url = `https://${FILES}/manuals/35SA.pdf`;
    const fake = site({ [INDEX]: page('<a href="35SA.pdf">35SA</a>', { finalUrl: moved }), [url]: pdf() });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0].suggestions[0]?.url).toBe(url);
  });

  it("calls more than maxCandidates matches ambiguous and probes none of them", async () => {
    const fake = site({
      [INDEX]: page(["Standard", "Tilt", "Ramp", "Gate"].map((v) => `<a href="/docs/35SA-${v}.pdf">35SA ${v}</a>`).join("")),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(fake.calls).toHaveLength(1);
    expect(results[0]).toMatchObject({
      outcome: "ambiguous",
      reason: '4 PDF links name the model "35SA": more than 3, so none was probed.',
    });
    expect(results[0].suggestions.map((s) => [s.url, s.http_status, s.review])).toEqual(
      ["Standard", "Tilt", "Ramp", "Gate"].map((v) => [doc(`35SA-${v}.pdf`), null, "REVIEW_REQUIRED"])
    );
    expect(results[0].suggestions[0].retrieved_at).toBe(new Date(T0 + 1_000).toISOString());
    expect(results[0].customer_question).toBeUndefined();
  });

  it("lets the configuration pick one of many matches, and probes only that one", async () => {
    const fake = site({
      [INDEX]: page(["Standard", "Tilt", "Ramp", "Gate"].map((v) => `<a href="/docs/35SA-${v}.pdf">35SA ${v}</a>`).join("")),
      [doc("35SA-Tilt.pdf")]: pdf(),
    });
    const { models: results } = await run([model("m-35sa", "35SA", { configuration: "tilt" })], fake);
    expect(fake.calls.map((call) => call.url)).toEqual([INDEX, doc("35SA-Tilt.pdf")]);
    expect(results[0]).toMatchObject({ outcome: "suggested", suggestions: [{ url: doc("35SA-Tilt.pdf") }] });
  });

  it("calls several reachable PDFs ambiguous when the configuration cannot tell them apart", async () => {
    const routes = {
      [INDEX]: page('<a href="/docs/35SA-2019.pdf">35SA (2019)</a><a href="/docs/35SA-2024.pdf">35SA (2024)</a>'),
      [doc("35SA-2019.pdf")]: pdf(1_000),
      [doc("35SA-2024.pdf")]: pdf(2_000),
    };
    const ambiguous = await run([model("m-35sa", "35SA", { configuration: "Ramp gate" })], site(routes));
    expect(ambiguous.models[0]).toMatchObject({ outcome: "ambiguous", requests: 3 });
    expect(ambiguous.models[0].suggestions.map((s) => s.total_bytes)).toEqual([1_000, 2_000]);

    const picked = await run([model("m-35sa", "35SA", { configuration: "2024" })], site(routes));
    expect(picked.models[0]).toMatchObject({ outcome: "suggested", suggestions: [{ url: doc("35SA-2024.pdf"), total_bytes: 2_000 }] });
  });

  it("drops a match that does not answer with a PDF, and keeps the one that does", async () => {
    const fake = site({
      [INDEX]: page('<a href="/docs/35SA-a.pdf">35SA</a><a href="/docs/35SA-b.pdf">35SA</a><a href="/docs/35SA-c.pdf">35SA</a>'),
      [doc("35SA-a.pdf")]: page("<p>Not found</p>"),
      [doc("35SA-c.pdf")]: pdf(),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0]).toMatchObject({ outcome: "suggested", suggestions: [{ url: doc("35SA-c.pdf") }] });
    expect(results[0].attempts.map((a) => [a.status, a.error])).toEqual([
      [200, undefined],
      [200, "not_pdf"],
      [404, "http_status"],
      [206, undefined],
    ]);
  });

  it("reads each index page and probes each file once per batch", async () => {
    const url = doc("35SA.pdf");
    const fake = site({ [INDEX]: page('<a href="/docs/35SA.pdf">35SA</a><a href="/docs/14LP.pdf">14LP</a>'), [url]: pdf() });
    const { models: results, totals } = await run([model("a", "35SA"), model("b", "35-SA"), model("c", "99ZZ")], fake);
    expect(fake.calls.map((call) => call.url)).toEqual([INDEX, url]);
    expect(results.map((r) => [r.outcome, r.requests])).toEqual([
      ["suggested", 2],
      ["suggested", 0],
      ["not_found", 0],
    ]);
    expect(results[1].attempts).toEqual([
      { url: INDEX, status: 200, ms: 0, bytes: expect.any(Number), cached: true },
      { url, status: 206, ms: 0, bytes: PDF_HEAD.length + 2, cached: true },
    ]);
    expect(totals).toMatchObject({ models: 3, requests: 2, outcomes: { suggested: 2, not_found: 1 } });
  });

  it("treats a model with no recorded model, or a make with no reviewed source, as a question for the customer", async () => {
    const fake = site({});
    const { models: results } = await run([model("nomodel", null), { model_key: "other", make: "Wacker Neuson", model: "BS60-2" }], fake);
    expect(fake.calls).toEqual([]);
    expect(results.map((r) => [r.outcome, r.customer_question])).toEqual([
      ["not_found", "Which model is your Acme, and do you have its operator's manual? A PDF or the link you use is enough."],
      ["not_found", "Do you have the operator's manual for your Wacker Neuson BS60-2? A PDF or the link you use is enough."],
    ]);
  });

  it("reports an index page that cannot be read as not found, with the failure in the attempts", async () => {
    const { models: results } = await run([model("m-35sa", "35SA")], site({ [INDEX]: refuse("timeout") }));
    expect(results[0]).toMatchObject({
      outcome: "not_found",
      attempts: [{ url: INDEX, status: null, bytes: 0, error: "timeout" }],
      customer_question: expect.stringContaining("Acme 35SA"),
    });
  });
});

describe("findManuals: logins, paywalls and carts stop the maker", () => {
  it("stops on a 403 index page, and asks no more of that maker in the batch", async () => {
    const fake = site({ [INDEX]: refuse("http_status", 403) });
    const { models: results } = await run([model("a", "35SA"), model("b", "14LP")], fake);
    expect(fake.calls).toHaveLength(1);
    expect(results.map((r) => r.outcome)).toEqual(["access_restricted", "access_restricted"]);
    expect(results[0].reason).toBe(`Stopped for acme: HTTP 403 from ${HOST}.`);
    expect(results[1]).toMatchObject({ requests: 0, reason: `acme was stopped earlier in this batch: HTTP 403 from ${HOST}.` });
    expect(results[1].customer_question).toContain("Acme 14LP");
  });

  it("stops on an index page with a sign-in form", async () => {
    const fake = site({
      [INDEX]: page('<form action="/account"><input type="email" name="u"><input type="password" name="p"></form><a href="/docs/35SA.pdf">35SA</a>'),
      [doc("35SA.pdf")]: pdf(),
    });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0]).toMatchObject({ outcome: "access_restricted", suggestions: [] });
    expect(results[0].reason).toContain("a sign-in form (password field)");
    expect(fake.calls).toHaveLength(1);
  });

  it("stops on an index page that sells the manuals", async () => {
    const fake = site({ [INDEX]: page('<a href="/docs/35SA.pdf">35SA</a><a href="/shop/?add-to-cart=35">Buy the 35SA manual</a>') });
    const { models: results } = await run([model("m-35sa", "35SA")], fake);
    expect(results[0].outcome).toBe("access_restricted");
    expect(results[0].reason).toContain("an add-to-cart control");
  });

  it("stops when a candidate answers 401, or lands on a sign-in page", async () => {
    const listing = page('<a href="/docs/35SA.pdf">35SA</a>');
    const denied = await run([model("m", "35SA")], site({ [INDEX]: listing, [doc("35SA.pdf")]: refuse("http_status", 401) }));
    expect(denied.models[0]).toMatchObject({ outcome: "access_restricted", reason: `Stopped for acme: HTTP 401 from ${HOST}.` });

    const signIn: Route = () => ({
      bytes: bytes("<html><body><h1>Sign in</h1>"),
      finalUrl: `https://${HOST}/login/?next=/docs/35SA.pdf`,
      contentType: "text/html",
      status: 200,
      redirects: [`https://${HOST}/login/?next=/docs/35SA.pdf`],
      totalBytes: null,
    });
    const redirected = await run([model("m", "35SA")], site({ [INDEX]: listing, [doc("35SA.pdf")]: signIn }));
    expect(redirected.models[0]).toMatchObject({ outcome: "access_restricted", customer_question: expect.any(String) });
    expect(redirected.models[0].reason).toContain("sign-in page");
  });
});

describe("findManuals: budgets", () => {
  const routes = { [INDEX]: page('<a href="/docs/35SA.pdf">35SA</a><a href="/docs/14LP.pdf">14LP</a>'), [doc("35SA.pdf")]: pdf(), [doc("14LP.pdf")]: pdf() };

  it("stops a model at its request budget", async () => {
    const fake = site(routes);
    const { models: results } = await run([model("m", "35SA")], fake, { perModel: { requests: 1, seconds: 120 } });
    expect(fake.calls).toHaveLength(1);
    expect(results[0]).toMatchObject({
      outcome: "budget_exhausted",
      requests: 1,
      reason: "Stopped before probing every match: the per-model limit of 1 request was reached.",
    });
  });

  it("stops the batch at its request budget, while reused pages and the library still answer", async () => {
    const fake = site(routes);
    const models = [model("a", "35SA"), model("b", "14LP"), model("c", "99ZZ"), { model_key: "e20", make: "Bobcat", model: "E20" }];
    const { models: results, totals } = await run(models, fake, { perBatch: { requests: 2, seconds: 900 } }, ACME, LIBRARY);
    expect(results.map((r) => r.outcome)).toEqual(["suggested", "budget_exhausted", "not_found", "library"]);
    expect(results[1].reason).toBe("Stopped before probing every match: the batch limit of 2 requests was reached.");
    expect(totals.requests).toBe(2);
  });

  it("stops a model at its time budget, and never gives a request more time than the budget has left", async () => {
    const slow = site(routes, { msPerRequest: 25_000 });
    const tight = await run([model("m", "35SA")], slow, { perModel: { requests: 6, seconds: 30 } });
    expect(slow.calls.map((call) => call.options.timeoutMs)).toEqual([20_000, 5_000]);
    expect(tight.models[0]).toMatchObject({ outcome: "suggested", seconds: 50 });

    const slower = site(routes, { msPerRequest: 30_000 });
    const out = await run([model("m", "35SA")], slower, { perModel: { requests: 6, seconds: 25 } });
    expect(slower.calls).toHaveLength(1);
    expect(out.models[0]).toMatchObject({
      outcome: "budget_exhausted",
      reason: "Stopped before probing every match: the per-model limit of 25 s was reached.",
    });
  });

  it("stops the batch at its time budget", async () => {
    const fake = site(routes, { msPerRequest: 10_000 });
    const { models: results } = await run([model("a", "35SA"), model("b", "14LP")], fake, { perBatch: { requests: 100, seconds: 20 } });
    expect(results.map((r) => r.outcome)).toEqual(["suggested", "budget_exhausted"]);
    expect(results[1].reason).toBe("Stopped before probing every match: the batch limit of 20 s was reached.");
  });

  it("with no request budget at all, answers from the library only", async () => {
    const fake = site(routes);
    const both: SourceMap = { ...ACME, makers: [...ACME.makers, ...OEM_SOURCES.makers] };
    const models = [model("a", "35SA"), { model_key: "35sa-bt", make: "Big Tex", model: "35SA" }];
    const { models: results } = await run(models, fake, { perBatch: { requests: 0, seconds: 0 } }, both, LIBRARY);
    expect(fake.calls).toEqual([]);
    expect(results.map((r) => r.outcome)).toEqual(["budget_exhausted", "library"]);
    expect(results[0].reason).toBe("Stopped before an index page: the batch limit of 0 requests was reached.");
  });

  it("uses the operator-approved defaults (DECISIONS.md, 2026-12-01)", () => {
    expect(ENRICH_DEFAULTS).toEqual({ perModel: { requests: 4, seconds: 30 }, perBatch: { requests: 40, seconds: 300 }, maxCandidates: 3 });
  });
});

describe("findManuals: ids, questions and inputs", () => {
  it("gives each suggestion a stable id from its model and URL", async () => {
    const url = doc("35SA.pdf");
    const routes = { [INDEX]: page('<a href="/docs/35SA.pdf">35SA</a>'), [url]: pdf() };
    const first = await run([model("m-35sa", "35SA")], site(routes));
    const again = await run([model("m-35sa", "35SA")], site(routes));
    const other = await run([model("m-35sa-b", "35SA")], site(routes));
    expect(first.models[0].suggestions[0].id).toBe(again.models[0].suggestions[0].id);
    expect(first.models[0].suggestions[0].id).toBe(suggestionId("m-35sa", url));
    expect(first.models[0].suggestions[0].id).toMatch(/^sug_[0-9a-f]{24}$/);
    expect(other.models[0].suggestions[0].id).not.toBe(first.models[0].suggestions[0].id);
  });

  it("asks one specific question, naming the configuration when there is one", () => {
    expect(customerQuestion({ model_key: "k", make: " Big  Tex ", model: "14LP", configuration: "Dump trailer" })).toBe(
      "Do you have the operator's manual for your Big Tex 14LP (Dump trailer)? A PDF or the link you use is enough."
    );
  });

  it("refuses a missing fetch, duplicate model keys, nonsense limits and an unusable source map", async () => {
    const fake = site({});
    await expect(findManuals([], [], ACME, {} as never)).rejects.toThrow(TypeError);
    await expect(run([model("a", "35SA"), model("a", "14LP")], fake)).rejects.toThrow(TypeError);
    await expect(run([], fake, { maxCandidates: 0 })).rejects.toThrow(TypeError);
    await expect(run([], fake, { perModel: { requests: 1.5, seconds: 10 } })).rejects.toThrow(TypeError);
    const broken = { ...ACME, makers: [{ ...ACME.makers[0], index_pages: [{ url: "http://www.acme-equipment.example/" }] }] };
    await expect(run([], fake, {}, broken)).rejects.toThrow(/source map cannot be used/);
  });
});

describe("the tracked source map (docs/phase-e/library/oem-sources.json)", () => {
  it("is valid, and lists Big Tex's official owners-manuals page on Big Tex's own hosts", () => {
    expect(sourceMapProblems(OEM_SOURCES)).toEqual([]);
    expect(OEM_SOURCES.makers.map((m) => m.maker_key)).toEqual(["bigtex"]);
    expect(OEM_SOURCES.makers[0]).toMatchObject({
      allow_hosts: ["bigtextrailers.com", "www.bigtextrailers.com"],
      index_pages: [{ url: "https://bigtextrailers.com/owners-manuals/" }],
      reviewed: { by: "Operator", at: "2026-12-01" },
    });
  });

  it("finds no per-model manual on a page shaped like Big Tex's (maker-wide manuals), so the library answers first", async () => {
    const files = [
      ["2023/07/hoist-manual.pdf", "Hoist Manual"],
      ["2023/11/Big-Tex-Trailers_Owners-Manual_2020.pdf", "Owners Manual"],
      ["2023/11/Big-Tex-Trailers_Owners-Manual_2020-Dump-Trailers-2.pdf", "Owners Manual (Dump Trailers)"],
    ];
    const cards = files
      .map(([file, title]) => {
        const href = `https://bigtextrailers.com/wp-content/uploads/${file}`;
        return `<div class="manual-card"><a href="${href}" target="_blank"><svg viewBox="0 0 152 184"><path d="M2 182V2.9"/></svg></a>
          <p><a href="${href}" target="_blank">${title}</a></p></div>`;
      })
      .join("\n");
    const index = "https://bigtextrailers.com/owners-manuals/";
    const markup = `<header><form action="/" method="get"><input type="text" name="s"></form></header>
      <section class="manuals-results-section">${cards}</section>`;
    expect(scanHtml(markup).anchors).toHaveLength(6);

    const fake = site({ [index]: page(markup) });
    const models = [
      { model_key: "35sa", make: "Big Tex", model: "35SA" },
      { model_key: "14lp", make: "Big Tex Trailers", model: "14LP" },
    ];
    const withoutLibrary = await run(models, fake, {}, OEM_SOURCES, []);
    expect(withoutLibrary.models.map((r) => r.outcome)).toEqual(["not_found", "not_found"]);
    expect(fake.calls).toEqual([
      { url: index, options: { allowHosts: ["bigtextrailers.com", "www.bigtextrailers.com"], maxBytes: INDEX_MAX_BYTES, timeoutMs: 20_000 } },
    ]);
    const withLibrary = await run(models, site({}), {}, OEM_SOURCES, LIBRARY);
    expect(withLibrary.models.map((r) => r.outcome)).toEqual(["library", "library"]);
  });
});

describe("findManuals with the real guarded fetcher (fake DNS and network)", () => {
  it("reads the index page with the fixed headers and probes the match with a 1 KB range", async () => {
    const pdfUrl = doc("ACME-35SA.pdf");
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const answers: Record<string, () => { status: number; headers: Record<string, string>; body: Readable }> = {
      [INDEX]: () => ({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: Readable.from([Buffer.from('<a href="/docs/ACME-35SA.pdf">35SA Owners Manual</a>')]),
      }),
      [pdfUrl]: () => ({
        status: 206,
        headers: { "content-type": "application/pdf", "content-range": "bytes 0-1023/2048000" },
        body: Readable.from([Buffer.concat([Buffer.from(PDF_HEAD), Buffer.alloc(1024 - PDF_HEAD.length, 0x20)])]),
      }),
    };
    const transport = async (request: { url: URL; headers: Record<string, string> }) => {
      seen.push({ url: request.url.href, headers: { ...request.headers } });
      const answer = answers[request.url.href];
      return answer ? answer() : { status: 404, headers: {}, body: Readable.from([]) };
    };
    const lookup = async () => [{ address: "93.184.216.34" }];
    const fetch: EnrichFetch = (url, options) => guardedFetch(url, { ...options, lookup, transport });

    const { models: results } = await findManuals([model("m-35sa", "35SA")], [], ACME, { fetch });
    expect(results[0]).toMatchObject({
      outcome: "suggested",
      suggestions: [{ url: pdfUrl, http_status: 206, content_type: "application/pdf", total_bytes: 2_048_000 }],
    });
    expect(seen).toEqual([
      { url: INDEX, headers: { ...REQUEST_HEADERS } },
      { url: pdfUrl, headers: { ...REQUEST_HEADERS, "Accept-Encoding": "identity", Range: "bytes=0-1023" } },
    ]);
  });
});
