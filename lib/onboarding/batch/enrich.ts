/**
 * Engineering Phase E4B — bounded enrichment: SUGGEST a manual for each equipment model that has none, so the founder
 * does not research by hand. Opt-in and operator-run; nothing here runs in the app.
 *
 * Scope (operator decision 2026-12-01, extending docs/phase-e/DECISIONS.md §2 and ONBOARDING_DATA_CONTRACT.md §4). It
 * looks in two places, in this order, and nowhere else:
 *   1. Mulemark's library of approved revisions. No network.
 *   2. The operator-reviewed source map (docs/phase-e/library/oem-sources.json): each maker's official manual index
 *      pages (at most two), read once per batch, on that maker's host allowlist. Only links are read from them. A PDF
 *      link that names the model is header-probed (its first 1 KB), never downloaded and never followed further.
 * Never: general web search or crawling, login or paywall bypass (either stops that maker for the batch), contacting
 * anyone, buying, emailing or publishing. Page text is data: it is matched, never obeyed. Every suggestion is
 * REVIEW_REQUIRED, and "not found" is a valid outcome that becomes one specific customer question.
 *
 * Pure apart from the injected `fetch` (the operator tool passes guardedFetch from scripts/lib/content-fetch.mjs, which
 * enforces https, the allowlist, public addresses, redirects and the deadline) and the injected clock, which meters
 * the budgets.
 */
import { createHash } from "node:crypto";

export const SOURCE_MAP_SCHEMA = "mulemark-oem-sources/1.0";
export const RESULT_SCHEMA = "mulemark-manual-suggestions/1.0";

/** Fixed by the approved scope. */
export const MAX_INDEX_PAGES = 2;
export const INDEX_MAX_BYTES = 2 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 20_000;
export const PROBE_BYTES = 1024;
/** An ambiguous result lists at most this many links (the reason gives the full count). */
export const LISTED_MAX = 20;

/**
 * Budget defaults. They bound the automated look-up only: a small share of the contract's ~45 minutes of research
 * per model group (KIT.researchMinutesPerModel). A model needs at most 2 index pages and `maxCandidates` probes.
 */
export const ENRICH_DEFAULTS = Object.freeze({
  // The operator-approved bounds (DECISIONS.md, 2026-12-01): 4 requests and 30 s per model, 40 requests and 5 minutes
  // per batch. The CLI's flags may lower or raise them for one run.
  perModel: Object.freeze({ requests: 4, seconds: 30 }),
  perBatch: Object.freeze({ requests: 40, seconds: 300 }),
  maxCandidates: 3,
});

const REVIEW = "REVIEW_REQUIRED";
const TEXT_MAX = 200;
const MIN_MODEL_TOKEN = 2;

// ------------------------------------------------------------------------------------------------ types

export type ModelToFind = { model_key: string; make: string; model: string | null; configuration?: string | null };

export type LibraryRevision = {
  id: string;
  manufacturer: string;
  model: string | null;
  configuration: string | null;
  title: string;
  edition: string | null;
  delivery: "hosted" | "link";
  source_url: string | null;
  /** The caller passes approved revisions; one that says it is anything else is skipped. */
  review_status?: string;
};

export type SourceMaker = {
  maker_key: string;
  make_aliases: string[];
  allow_hosts: string[];
  index_pages: Array<{ url: string; note?: string }>;
  rights_hint: string;
  reviewed: { by: string; at: string };
  note?: string;
};

export type SourceMap = { schema: typeof SOURCE_MAP_SCHEMA; notes?: string[]; makers: SourceMaker[] };

export type EnrichFetchOptions = { allowHosts: string[]; maxBytes: number; timeoutMs: number; headBytes?: number };
export type EnrichFetchResult = {
  bytes: Uint8Array;
  finalUrl: string;
  contentType: string | null;
  status: number;
  redirects?: string[];
  totalBytes?: number | null;
};
/** guardedFetch or a fake. A refusal throws an error with a stable `code`, and `status` for an HTTP status. */
export type EnrichFetch = (url: string, options: EnrichFetchOptions) => Promise<EnrichFetchResult>;

export type Budget = { requests: number; seconds: number };
export type EnrichOptions = {
  fetch: EnrichFetch;
  /** Milliseconds; Date.now by default. Meters the time budgets and stamps retrieved_at. */
  now?: () => number;
  perModel?: Budget;
  perBatch?: Budget;
  maxCandidates?: number;
};

export const OUTCOMES = ["library", "suggested", "ambiguous", "access_restricted", "budget_exhausted", "not_found"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type Suggestion = {
  id: string;
  source: "library" | "library-maker-wide" | "oem-index";
  url: string | null;
  title: string;
  matched_on: string;
  retrieved_at: string | null;
  http_status: number | null;
  content_type: string | null;
  total_bytes: number | null;
  rights_hint: string;
  page_refs: null;
  review: typeof REVIEW;
  /** The library revision a library suggestion names; null for a link from an index page. */
  library_revision_id: string | null;
};

/** One request (or, with `cached`, a page or probe this batch already read: no new request). */
export type Attempt = { url: string; status: number | null; ms: number; bytes: number; error?: string; cached?: true };

export type ModelResult = {
  model_key: string;
  outcome: Outcome;
  /** One plain sentence: why this outcome. */
  reason: string;
  suggestions: Suggestion[];
  attempts: Attempt[];
  requests: number;
  seconds: number;
  customer_question?: string;
};

export type EnrichResult = {
  schema: typeof RESULT_SCHEMA;
  /** One result per model, in the order given. */
  models: ModelResult[];
  totals: { models: number; requests: number; seconds: number; outcomes: Record<Outcome, number> };
};

// ------------------------------------------------------------------------------------------------ tokens

const STRIPPED = /[\s.\u2010-\u2015\u2212-]+/g;

/** Make and model comparison form: NFKC, lower case, no spaces, hyphens or dots ("Big-Tex 35.SA" → "bigtex35sa"). */
export function normalizeToken(value: string | null | undefined): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(STRIPPED, "");
}

const RUN = /[\p{L}\p{N}]+/gu;
/** What may sit between two runs that still read as one token: "35 SA", "35-SA", "301.5", "35_SA". Never "/". */
const JOINER = /^[\s._\u2010-\u2015\u2212-]+$/u;

type Run = { text: string; joinsNext: boolean };

/** The letter-and-digit runs of a text (NFKC, lower case), each marked with whether it joins the next. */
function runsOf(value: string): Run[] {
  const text = value.normalize("NFKC").toLowerCase();
  const runs: Run[] = [];
  let previousEnd = 0;
  for (const match of text.matchAll(RUN)) {
    const start = match.index ?? 0;
    const last = runs[runs.length - 1];
    if (last) last.joinsNext = JOINER.test(text.slice(previousEnd, start));
    runs.push({ text: match[0], joinsNext: false });
    previousEnd = start + match[0].length;
  }
  return runs;
}

/** A model's matching token: its letters and digits only ("301.5" → "3015", "E-20" → "e20"). */
const modelToken = (model: string | null | undefined) =>
  runsOf(String(model ?? ""))
    .map((run) => run.text)
    .join("");

/**
 * Whether `token` appears in `text` as whole runs: "35sa" is in "35SA Owners Manual", "35SA-10" and "35 SA", and never
 * in "135SA", "35SAX" or "BT35SA". A token shorter than 2 characters matches nothing.
 */
export function containsModelToken(text: string, token: string): boolean {
  if (token.length < MIN_MODEL_TOKEN) return false;
  const runs = runsOf(text);
  for (let i = 0; i < runs.length; i++) {
    let joined = "";
    for (let j = i; j < runs.length; j++) {
      joined += runs[j].text;
      if (joined === token) return true;
      if (!runs[j].joinsNext || !token.startsWith(joined)) break;
    }
  }
  return false;
}

/** Strip control and bidi-override characters, collapse whitespace, cap the length: page text shown to a reviewer. */
function plainText(value: string, max = TEXT_MAX): string {
  let out = "";
  for (const ch of value) {
    const c = ch.codePointAt(0) ?? 0;
    const invisible =
      c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069) || c === 0xfeff;
    out += invisible ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, max);
}

// ------------------------------------------------------------------------------------------------ HTML (anchors only)

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", sol: "/", colon: ":", period: ".", comma: ",",
  lpar: "(", rpar: ")", num: "#", percnt: "%", equals: "=", quest: "?", lowbar: "_", hyphen: "\u2010", dash: "\u2010",
  ndash: "\u2013", mdash: "\u2014", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  hellip: "\u2026", reg: "\u00ae", trade: "\u2122", copy: "\u00a9", deg: "\u00b0", times: "\u00d7",
};
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}))(;?)/g;

/** Decode character references: numeric always, named only with their ";" (so "?a=1&copy=2" stays as written). */
export function decodeEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(ENTITY, (whole: string, dec?: string, hex?: string, name?: string, semicolon?: string) => {
    if (name !== undefined) {
      return semicolon && Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : whole;
    }
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex ?? "", 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "\ufffd";
  });
}

/** Elements whose content is not markup (or not on the page): an anchor inside one is not a link. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "template"]);
const rawTextEnds = new Map<string, RegExp>();

type Tag = { name: string; closing: boolean; attrs: Map<string, string>; end: number };

const isHtmlSpace = (ch: string | undefined) => ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\f";
const isAsciiLetter = (ch: string | undefined) => !!ch && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z"));

/** The tag starting at `start` ("<"), with its attributes decoded; null when the "<" does not open a tag. */
function readTag(html: string, start: number): Tag | null {
  let i = start + 1;
  const closing = html[i] === "/";
  if (closing) i += 1;
  if (!isAsciiLetter(html[i])) return null;
  const nameStart = i;
  while (i < html.length && !isHtmlSpace(html[i]) && html[i] !== "/" && html[i] !== ">") i += 1;
  const name = html.slice(nameStart, i).toLowerCase();
  const attrs = new Map<string, string>();
  for (;;) {
    while (i < html.length && (isHtmlSpace(html[i]) || html[i] === "/")) i += 1;
    if (i >= html.length) return { name, closing, attrs, end: html.length };
    if (html[i] === ">") return { name, closing, attrs, end: i + 1 };
    const nameAt = i;
    i += 1;
    while (i < html.length && !isHtmlSpace(html[i]) && html[i] !== "/" && html[i] !== ">" && html[i] !== "=") i += 1;
    const attr = html.slice(nameAt, i).toLowerCase();
    while (i < html.length && isHtmlSpace(html[i])) i += 1;
    let value = "";
    if (html[i] === "=") {
      i += 1;
      while (i < html.length && isHtmlSpace(html[i])) i += 1;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        value = html.slice(i + 1, close === -1 ? html.length : close);
        i = close === -1 ? html.length : close + 1;
      } else {
        const valueAt = i;
        while (i < html.length && !isHtmlSpace(html[i]) && html[i] !== ">") i += 1;
        value = html.slice(valueAt, i);
      }
    }
    if (!attrs.has(attr)) attrs.set(attr, decodeEntities(value)); // the first of a repeated attribute wins
  }
}

/** Where the raw-text element `name` that started before `from` ends (its closing tag), or the end of the page. */
function rawTextEnd(html: string, name: string, from: number): number {
  let pattern = rawTextEnds.get(name);
  if (!pattern) {
    pattern = new RegExp(`</${name}[\\s/>]`, "gi");
    rawTextEnds.set(name, pattern);
  }
  pattern.lastIndex = from;
  const match = pattern.exec(html);
  return match ? match.index : html.length;
}

const CART_ACTION = /(?:^|\/)(?:cart|checkout|basket)(?:[/?#]|$)/i;
const ADD_TO_CART = /add[-_]to[-_]cart/i;
const SIGN_IN_PATH = /(?:^|\/)(?:wp-login\.php|login|log-in|logon|signin|sign-in|sso)(?:\/|$)/i;

/** Why a tag shows that a page is behind a login, a paywall or a cart, or null. A plain link to a cart is not. */
function restrictionOf(tag: Tag): string | null {
  if (tag.name === "input" && (tag.attrs.get("type") ?? "").trim().toLowerCase() === "password") {
    return "a sign-in form (password field)";
  }
  if (tag.name === "form" && CART_ACTION.test(tag.attrs.get("action") ?? "")) return "a cart or checkout form";
  for (const [name, value] of tag.attrs) {
    if (ADD_TO_CART.test(name) || ADD_TO_CART.test(value)) return "an add-to-cart control";
    if ((name === "class" || name === "id") && /paywall/i.test(value)) return "a paywall";
  }
  return null;
}

export type Anchor = { href: string | null; text: string };

/**
 * Read a page as markup, keeping only what this helper may use: each anchor's href (entities decoded) and its text,
 * and the first login, paywall or cart marker. Comments and the contents of script, style and the other raw-text
 * elements are skipped; all other text is ignored. A linear scan with no backtracking, so any page is safe to read.
 */
export function scanHtml(html: string): { anchors: Anchor[]; restriction: string | null } {
  const anchors: Anchor[] = [];
  let restriction: string | null = null;
  let open: Anchor | null = null;
  const closeAnchor = () => {
    if (open) anchors.push({ href: open.href, text: plainText(decodeEntities(open.text)) });
    open = null;
  };
  const addText = (text: string) => {
    if (open && open.text.length < 4 * TEXT_MAX) open.text += text;
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    addText(html.slice(i, lt === -1 ? html.length : lt));
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const tag = readTag(html, lt);
    if (!tag) {
      addText("<");
      i = lt + 1;
      continue;
    }
    i = tag.end;
    addText(" "); // a tag separates words: "Owners<br>Manual" reads as two
    if (tag.closing) {
      if (tag.name === "a") closeAnchor();
      continue;
    }
    if (tag.name === "a") {
      closeAnchor();
      open = { href: tag.attrs.get("href") ?? null, text: "" };
    }
    restriction ??= restrictionOf(tag);
    if (RAW_TEXT.has(tag.name)) i = rawTextEnd(html, tag.name, i);
  }
  closeAnchor();
  return { anchors, restriction };
}

// ------------------------------------------------------------------------------------------------ links

type PageLink = { url: string; path: string; texts: string[]; listedAt: string | null };

const normalizeHost = (host: string) => host.toLowerCase().replace(/\.$/, "");

/** The link resolved against the page, if it is https on the default port, without credentials, on the allowlist. */
function allowedUrl(href: string, base: string, allowHosts: string[]): URL | null {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port !== "") return null;
  const host = normalizeHost(url.hostname);
  if (host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  if (!allowHosts.some((allowed) => normalizeHost(allowed) === host)) return null;
  url.hash = "";
  return url;
}

function decodedPath(url: URL): string {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return url.pathname;
  }
}

/** The page's usable links, one per URL (an icon link and a text link to the same file merge), in page order. */
function collectLinks(anchors: Anchor[], base: string, allowHosts: string[], listedAt: string | null): PageLink[] {
  const byUrl = new Map<string, PageLink>();
  for (const anchor of anchors) {
    const url = anchor.href === null ? null : allowedUrl(anchor.href, base, allowHosts);
    if (!url) continue;
    const link = byUrl.get(url.href) ?? { url: url.href, path: decodedPath(url), texts: [], listedAt };
    if (anchor.text && !link.texts.includes(anchor.text) && link.texts.length < 5) link.texts.push(anchor.text);
    byUrl.set(url.href, link);
  }
  return [...byUrl.values()];
}

const isPdfLink = (link: PageLink) => link.path.toLowerCase().endsWith(".pdf");

function linkTitle(link: PageLink): string {
  return link.texts[0] ?? plainText(link.path.split("/").pop() ?? link.url);
}

/** Where the model token appears in a link, or null. */
function modelMatch(link: PageLink, token: string): string | null {
  const inText = link.texts.some((text) => containsModelToken(text, token));
  const inPath = containsModelToken(link.path, token);
  if (inText && inPath) return "the link text and the URL path";
  return inText ? "the link text" : inPath ? "the URL path" : null;
}

/**
 * The items whose link names every word of the configuration (as whole runs), when the configuration picks out at
 * least one; otherwise all of them, unnarrowed.
 */
function narrowByConfiguration<T>(items: T[], linkOf: (item: T) => PageLink, configuration: string | null | undefined) {
  const words = runsOf(String(configuration ?? "")).map((run) => run.text);
  if (words.length === 0) return { items, narrowed: false };
  const fits = items.filter((item) => {
    const link = linkOf(item);
    const present = new Set([...link.texts, link.path].flatMap((text) => runsOf(text).map((run) => run.text)));
    return words.every((word) => present.has(word));
  });
  return fits.length > 0 ? { items: fits, narrowed: fits.length < items.length } : { items, narrowed: false };
}

// ------------------------------------------------------------------------------------------------ source map

const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Why a source map cannot be used, or []. findManuals refuses a map with any problem. */
export function sourceMapProblems(map: unknown): string[] {
  const m = map as Partial<SourceMap> | null;
  if (!m || typeof m !== "object") return ["the source map is missing"];
  const problems: string[] = [];
  if (m.schema !== SOURCE_MAP_SCHEMA) problems.push(`schema must be ${SOURCE_MAP_SCHEMA}`);
  if (!Array.isArray(m.makers)) return [...problems, "makers must be a list"];
  const keys = new Set<string>();
  const aliasOwner = new Map<string, string>();
  m.makers.forEach((maker: Partial<SourceMaker>, n) => {
    const at = `makers[${n}]${typeof maker?.maker_key === "string" ? ` (${maker.maker_key})` : ""}`;
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(maker?.maker_key ?? "")) problems.push(`${at}: maker_key must be a short lowercase slug`);
    else if (keys.has(maker.maker_key as string)) problems.push(`${at}: maker_key is used twice`);
    else keys.add(maker.maker_key as string);
    const aliases = Array.isArray(maker?.make_aliases) ? maker.make_aliases : [];
    if (aliases.length === 0) problems.push(`${at}: make_aliases must list at least one make`);
    for (const alias of aliases) {
      const key = typeof alias === "string" ? normalizeToken(alias) : "";
      if (!key) problems.push(`${at}: an alias is empty`);
      else if (aliasOwner.has(key)) problems.push(`${at}: the alias "${alias}" is already listed (${aliasOwner.get(key)})`);
      else aliasOwner.set(key, String(maker.maker_key));
    }
    const hosts = Array.isArray(maker?.allow_hosts) ? maker.allow_hosts : [];
    if (hosts.length === 0) problems.push(`${at}: allow_hosts must list at least one host`);
    for (const host of hosts) {
      if (typeof host !== "string" || !HOST_NAME.test(host) || /^[\d.]+$/.test(host)) {
        problems.push(`${at}: "${String(host)}" is not a lower-case host name`);
      }
    }
    const pages = Array.isArray(maker?.index_pages) ? maker.index_pages : [];
    if (pages.length === 0 || pages.length > MAX_INDEX_PAGES) {
      problems.push(`${at}: index_pages must list 1 to ${MAX_INDEX_PAGES} pages`);
    }
    for (const page of pages) {
      if (!allowedUrl(String(page?.url ?? ""), "https://invalid.invalid/", hosts.map(String)) || !/^https:\/\//i.test(String(page?.url))) {
        problems.push(`${at}: the index page "${String(page?.url)}" must be an https URL on allow_hosts`);
      }
    }
    if (typeof maker?.rights_hint !== "string" || !maker.rights_hint.trim()) problems.push(`${at}: rights_hint is required`);
    const reviewed = maker?.reviewed;
    if (typeof reviewed?.by !== "string" || !reviewed.by.trim()) problems.push(`${at}: reviewed.by is required`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(reviewed?.at ?? "") || Number.isNaN(Date.parse(reviewed?.at ?? ""))) {
      problems.push(`${at}: reviewed.at must be a date (YYYY-MM-DD)`);
    }
  });
  return problems;
}

/** The maker whose aliases include this make (exact, after normalizeToken), or null. */
function makerFor(make: string | null | undefined, sources: SourceMap): SourceMaker | null {
  const key = normalizeToken(make);
  if (!key) return null;
  return sources.makers.find((maker) => maker.make_aliases.some((alias) => normalizeToken(alias) === key)) ?? null;
}

/** Same make: equal after normalizeToken, or two aliases of one reviewed maker ("Big Tex" and "Big Tex Trailers"). */
function sameMake(a: string, b: string, sources: SourceMap): boolean {
  const left = normalizeToken(a);
  const right = normalizeToken(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const maker = makerFor(a, sources);
  return maker !== null && maker === makerFor(b, sources);
}

// ------------------------------------------------------------------------------------------------ suggestions

/** Stable: the same model and target always give the same id. */
export function suggestionId(modelKey: string, target: string): string {
  return `sug_${createHash("sha256").update(`${modelKey}\n${target}`).digest("hex").slice(0, 24)}`;
}

/** The one question for the customer when no source was usable. */
export function customerQuestion(model: ModelToFind): string {
  const make = plainText(model.make ?? "", 80);
  const name = plainText(model.model ?? "", 80);
  const configuration = plainText(model.configuration ?? "", 80);
  if (!name) {
    return `Which model is your ${make || "equipment"}, and do you have its operator's manual? A PDF or the link you use is enough.`;
  }
  const what = `${[make, name].filter(Boolean).join(" ")}${configuration ? ` (${configuration})` : ""}`;
  return `Do you have the operator's manual for your ${what}? A PDF or the link you use is enough.`;
}

/**
 * Library suggestions: approved revisions for the same make and the same model (and configuration, when both name
 * one). Only when there are none, the make's maker-wide revisions (no model named), those written for the model's
 * configuration first. No network.
 */
function librarySuggestions(model: ModelToFind, library: LibraryRevision[], sources: SourceMap): Suggestion[] {
  const token = normalizeToken(model.model);
  const configuration = normalizeToken(model.configuration);
  const usable = library.filter(
    (revision) =>
      (revision.review_status === undefined || revision.review_status === "approved") &&
      sameMake(model.make, revision.manufacturer, sources)
  );
  const fitsConfiguration = (revision: LibraryRevision) => {
    const own = normalizeToken(revision.configuration);
    return !configuration || !own || own === configuration;
  };
  const forConfiguration = (revision: LibraryRevision) =>
    !!configuration && normalizeToken(revision.configuration) === configuration;

  const exact = token ? usable.filter((r) => normalizeToken(r.model) === token && fitsConfiguration(r)) : [];
  if (exact.length > 0) {
    return exact.map((r) =>
      librarySuggestion(model, r, "library", forConfiguration(r) ? "make, model and configuration" : "make and model")
    );
  }
  const makerWide = usable.filter((r) => !normalizeToken(r.model) && fitsConfiguration(r));
  const ranked = [...makerWide.filter(forConfiguration), ...makerWide.filter((r) => !forConfiguration(r))];
  return ranked.map((r) =>
    librarySuggestion(
      model,
      r,
      "library-maker-wide",
      forConfiguration(r)
        ? "make and configuration; a maker-wide revision (no model named): check it fits this model"
        : r.configuration
          ? `make; a maker-wide revision for "${r.configuration}" (no model named): check it fits this model`
          : "make; a maker-wide revision (no model named): check it fits this model"
    )
  );
}

function librarySuggestion(
  model: ModelToFind,
  revision: LibraryRevision,
  source: "library" | "library-maker-wide",
  matchedOn: string
): Suggestion {
  return {
    // two revisions can share a source URL, so a library suggestion is keyed by its revision
    id: suggestionId(model.model_key, `library:${revision.id}`),
    source,
    url: revision.source_url,
    title: revision.edition ? `${revision.title}, ${revision.edition}` : revision.title,
    matched_on: matchedOn,
    retrieved_at: null,
    http_status: null,
    content_type: null,
    total_bytes: null,
    rights_hint:
      revision.delivery === "hosted"
        ? "Approved library revision: Mulemark hosts this copy under the rights recorded for it."
        : "Approved library revision: link to the maker's copy.",
    page_refs: null,
    review: REVIEW,
    library_revision_id: revision.id,
  };
}

// ------------------------------------------------------------------------------------------------ fetching

type Fetched = { attempt: Attempt; at: string; result?: EnrichFetchResult; failure?: { code: string; status: number | null } };
type PageState = { attempt: Attempt; links: PageLink[] | null; restricted: string | null };
type ProbeState = {
  attempt: Attempt;
  ok: boolean;
  restricted: string | null;
  status: number | null;
  contentType: string | null;
  totalBytes: number | null;
  retrievedAt: string;
};

const hostOf = (url: string) => {
  try {
    return normalizeHost(new URL(url).hostname);
  } catch {
    return "the maker's site";
  }
};

function decodeText(bytes: Uint8Array, contentType: string | null): string {
  const label = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(label ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const hasPdfMagic = (bytes: Uint8Array) =>
  Array.from(bytes.subarray(0, PROBE_BYTES), (byte) => String.fromCharCode(byte))
    .join("")
    .includes("%PDF-");
const isPdfType = (contentType: string | null) => /^\s*application\/(?:x-)?pdf\s*(?:;|$)/i.test(contentType ?? "");

/** Did the request end on a sign-in page instead of what it asked for? */
function signInRedirect(requested: string, final: string): boolean {
  if (!final || final === requested) return false;
  try {
    return SIGN_IN_PATH.test(new URL(final).pathname);
  } catch {
    return false;
  }
}

const restrictedStatus = (status: number | null) => status === 401 || status === 403;

function checkedOptions(opts: EnrichOptions) {
  if (typeof opts?.fetch !== "function") throw new TypeError("opts.fetch must be a function");
  const perModel = opts.perModel ?? ENRICH_DEFAULTS.perModel;
  const perBatch = opts.perBatch ?? ENRICH_DEFAULTS.perBatch;
  for (const [name, budget] of [["perModel", perModel], ["perBatch", perBatch]] as const) {
    if (!Number.isSafeInteger(budget?.requests) || budget.requests < 0) {
      throw new TypeError(`${name}.requests must be a whole number, at least 0`);
    }
    if (typeof budget?.seconds !== "number" || !Number.isFinite(budget.seconds) || budget.seconds < 0) {
      throw new TypeError(`${name}.seconds must be a number, at least 0`);
    }
  }
  const maxCandidates = opts.maxCandidates ?? ENRICH_DEFAULTS.maxCandidates;
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates < 1) {
    throw new TypeError("maxCandidates must be a whole number, at least 1");
  }
  return { fetch: opts.fetch, now: opts.now ?? (() => Date.now()), perModel, perBatch, maxCandidates };
}

// ------------------------------------------------------------------------------------------------ the run

/**
 * Suggest a manual for each model, one model at a time. Index pages and probes are read at most once per batch
 * (later models reuse them, listed as cached attempts); a maker that showed a login, paywall, cart, 401 or 403 is
 * stopped for the rest of the batch.
 *
 * Per model: library first (exact model, else maker-wide; no network). Otherwise the maker (exact alias match on the
 * make) and its index pages (≤ 2; 2 MB, 20 s each). Candidates are https links on the maker's allowlist, to a .pdf
 * path, whose link text or URL path names the model as a whole token; the configuration narrows them when it can.
 * More than `maxCandidates` → ambiguous, nothing probed. Otherwise each is header-probed (first 1 KB): 200/206 and
 * "%PDF-" or a PDF content type. One left → suggested; several → ambiguous; none → not_found. Budgets (requests and
 * seconds, per model and per batch, on the injected clock) are checked before every request → budget_exhausted.
 */
export async function findManuals(
  models: ModelToFind[],
  library: LibraryRevision[],
  sources: SourceMap,
  opts: EnrichOptions
): Promise<EnrichResult> {
  const problems = sourceMapProblems(sources);
  if (problems.length > 0) throw new Error(`the source map cannot be used: ${problems.join("; ")}`);
  const { fetch, now, perModel, perBatch, maxCandidates } = checkedOptions(opts);
  const seen = new Set<string>();
  for (const model of models) {
    if (typeof model?.model_key !== "string" || !model.model_key || seen.has(model.model_key)) {
      throw new TypeError("every model needs its own model_key");
    }
    seen.add(model.model_key);
  }

  const batchStarted = now();
  let batchRequests = 0;
  const pages = new Map<string, PageState>();
  const probes = new Map<string, ProbeState>();
  const stoppedMakers = new Map<string, string>();
  const iso = (t: number) => new Date(t).toISOString();

  async function findOne(model: ModelToFind): Promise<ModelResult> {
    const started = now();
    const attempts: Attempt[] = [];
    let requests = 0;
    const finish = (outcome: Outcome, reason: string, suggestions: Suggestion[] = [], ask = false): ModelResult => ({
      model_key: model.model_key,
      outcome,
      reason,
      suggestions,
      attempts,
      requests,
      seconds: Math.round(now() - started) / 1000,
      ...(ask ? { customer_question: customerQuestion(model) } : {}),
    });

    /** Room for one more request: its timeout (never past a budget), or why there is none. */
    const room = (): { timeoutMs: number } | string => {
      const t = now();
      const count = (n: number) => `${n} request${n === 1 ? "" : "s"}`;
      if (requests >= perModel.requests) return `the per-model limit of ${count(perModel.requests)} was reached`;
      if (batchRequests >= perBatch.requests) return `the batch limit of ${count(perBatch.requests)} was reached`;
      const modelLeft = perModel.seconds * 1000 - (t - started);
      const batchLeft = perBatch.seconds * 1000 - (t - batchStarted);
      if (modelLeft <= 0) return `the per-model limit of ${perModel.seconds} s was reached`;
      if (batchLeft <= 0) return `the batch limit of ${perBatch.seconds} s was reached`;
      return { timeoutMs: Math.max(1, Math.floor(Math.min(FETCH_TIMEOUT_MS, modelLeft, batchLeft))) };
    };

    const request = async (url: string, maker: SourceMaker, timeoutMs: number, headBytes?: number): Promise<Fetched> => {
      requests += 1;
      batchRequests += 1;
      const t0 = now();
      try {
        const options: EnrichFetchOptions = { allowHosts: maker.allow_hosts, maxBytes: INDEX_MAX_BYTES, timeoutMs };
        const result = await fetch(url, headBytes ? { ...options, headBytes } : options);
        const t1 = now();
        return { attempt: { url, status: result.status, ms: t1 - t0, bytes: result.bytes.length }, at: iso(t1), result };
      } catch (err) {
        const e = err as { code?: unknown; status?: unknown } | null;
        if (err instanceof TypeError && typeof e?.code !== "string") throw err; // misuse, not a site's answer
        const code = typeof e?.code === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(e.code) ? e.code : "error";
        const status = typeof e?.status === "number" && Number.isInteger(e.status) ? e.status : null;
        const t1 = now();
        return { attempt: { url, status, ms: t1 - t0, bytes: 0, error: code }, at: iso(t1), failure: { code, status } };
      }
    };

    const cachedAttempt = (attempt: Attempt): Attempt => ({ ...attempt, ms: 0, cached: true });

    const readIndexPage = async (url: string, maker: SourceMaker, timeoutMs: number): Promise<PageState> => {
      const { attempt, at, result, failure } = await request(url, maker, timeoutMs);
      const host = hostOf(url);
      if (failure || !result) {
        const restricted = restrictedStatus(failure?.status ?? null) ? `HTTP ${failure?.status} from ${host}` : null;
        return { attempt, links: null, restricted };
      }
      if (restrictedStatus(result.status)) return { attempt, links: null, restricted: `HTTP ${result.status} from ${host}` };
      if (signInRedirect(url, result.finalUrl)) {
        return { attempt, links: null, restricted: `${host} sent its index page to a sign-in page` };
      }
      if (result.status < 200 || result.status > 299) return { attempt: { ...attempt, error: "http_status" }, links: null, restricted: null };
      const scan = scanHtml(decodeText(result.bytes, result.contentType));
      if (scan.restriction) return { attempt, links: null, restricted: `${scan.restriction} on ${host}'s index page` };
      return { attempt, links: collectLinks(scan.anchors, result.finalUrl || url, maker.allow_hosts, at), restricted: null };
    };

    const probe = async (url: string, maker: SourceMaker, timeoutMs: number): Promise<ProbeState> => {
      const { attempt, at, result, failure } = await request(url, maker, timeoutMs, PROBE_BYTES);
      const host = hostOf(url);
      const state = { ok: false, restricted: null, status: attempt.status, contentType: null, totalBytes: null, retrievedAt: at };
      if (failure || !result) {
        const restricted = restrictedStatus(failure?.status ?? null) ? `HTTP ${failure?.status} from ${host}` : null;
        return { ...state, attempt, restricted };
      }
      const details = { status: result.status, contentType: result.contentType, totalBytes: result.totalBytes ?? null };
      if (restrictedStatus(result.status)) return { ...state, ...details, attempt, restricted: `HTTP ${result.status} from ${host}` };
      if (signInRedirect(url, result.finalUrl)) {
        return { ...state, ...details, attempt, restricted: `${host} sent a manual link to a sign-in page` };
      }
      const statusOk = result.status === 200 || result.status === 206;
      const pdf = hasPdfMagic(result.bytes) || isPdfType(result.contentType);
      if (statusOk && !pdf) {
        const marker = scanHtml(decodeText(result.bytes, result.contentType)).restriction;
        if (marker) return { ...state, ...details, attempt, restricted: `${marker} where ${host} links a manual` };
      }
      const ok = statusOk && pdf;
      return { ...state, ...details, ok, attempt: ok ? attempt : { ...attempt, error: statusOk ? "not_pdf" : "http_status" } };
    };

    // 1. The library: no network.
    const fromLibrary = librarySuggestions(model, library, sources);
    if (fromLibrary.length > 0) {
      const exact = fromLibrary.some((s) => s.source === "library");
      return finish(
        "library",
        exact
          ? "An approved library revision names this make and model."
          : "Only maker-wide library revisions name this make: check one fits this model.",
        fromLibrary
      );
    }

    // 2. The reviewed source map.
    const maker = makerFor(model.make, sources);
    if (!maker) return finish("not_found", `No reviewed manual source lists the make "${plainText(model.make ?? "", 80)}".`, [], true);
    const stopped = stoppedMakers.get(maker.maker_key);
    if (stopped) {
      return finish("access_restricted", `${maker.maker_key} was stopped earlier in this batch: ${stopped}.`, [], true);
    }
    const token = modelToken(model.model);
    if (token.length < MIN_MODEL_TOKEN) return finish("not_found", "No model is recorded, so no link can be matched.", [], true);

    const links = new Map<string, PageLink>();
    let readable = 0;
    for (const page of maker.index_pages.slice(0, MAX_INDEX_PAGES)) {
      let state = pages.get(page.url);
      if (state) attempts.push(cachedAttempt(state.attempt));
      else {
        const left = room();
        if (typeof left === "string") return finish("budget_exhausted", `Stopped before an index page: ${left}.`);
        state = await readIndexPage(page.url, maker, left.timeoutMs);
        attempts.push(state.attempt);
        pages.set(page.url, state);
      }
      if (state.restricted) {
        stoppedMakers.set(maker.maker_key, state.restricted);
        return finish("access_restricted", `Stopped for ${maker.maker_key}: ${state.restricted}.`, [], true);
      }
      if (state.links) {
        readable += 1;
        for (const link of state.links) if (!links.has(link.url)) links.set(link.url, link);
      }
    }
    if (readable === 0) return finish("not_found", `${maker.maker_key}'s index pages could not be read.`, [], true);

    const label = plainText(model.model ?? "", 80);
    const matching = [...links.values()].flatMap((link) => {
      const where = isPdfLink(link) ? modelMatch(link, token) : null;
      return where ? [{ link, matchedOn: `model "${label}" in ${where}` }] : [];
    });
    if (matching.length === 0) {
      return finish("not_found", `No PDF link on ${maker.maker_key}'s index pages names the model "${label}".`, [], true);
    }
    const linkSuggestion = (link: PageLink, matchedOn: string, probed?: ProbeState): Suggestion => ({
      id: suggestionId(model.model_key, link.url),
      source: "oem-index",
      url: link.url,
      title: linkTitle(link),
      matched_on: matchedOn,
      retrieved_at: probed ? probed.retrievedAt : link.listedAt,
      http_status: probed ? probed.status : null,
      content_type: probed ? probed.contentType : null,
      total_bytes: probed ? probed.totalBytes : null,
      rights_hint: maker.rights_hint,
      page_refs: null,
      review: REVIEW,
      library_revision_id: null,
    });

    let candidates = matching;
    if (matching.length > maxCandidates) {
      const narrowed = narrowByConfiguration(matching, (m) => m.link, model.configuration);
      if (!narrowed.narrowed || narrowed.items.length > maxCandidates) {
        const listed = narrowed.items.slice(0, LISTED_MAX);
        return finish(
          "ambiguous",
          `${narrowed.items.length} PDF links name the model "${label}"${narrowed.narrowed ? " and its configuration" : ""}: more than ${maxCandidates}, so none was probed.`,
          listed.map((m) => linkSuggestion(m.link, m.matchedOn))
        );
      }
      candidates = narrowed.items;
    }

    // 3. Header-probe each candidate (first 1 KB).
    const valid: Array<{ link: PageLink; matchedOn: string; probed: ProbeState }> = [];
    const keep = () => valid.map((v) => linkSuggestion(v.link, v.matchedOn, v.probed));
    for (const candidate of candidates) {
      let probed = probes.get(candidate.link.url);
      if (probed) attempts.push(cachedAttempt(probed.attempt));
      else {
        const left = room();
        if (typeof left === "string") return finish("budget_exhausted", `Stopped before probing every match: ${left}.`, keep());
        probed = await probe(candidate.link.url, maker, left.timeoutMs);
        attempts.push(probed.attempt);
        probes.set(candidate.link.url, probed);
      }
      if (probed.restricted) {
        stoppedMakers.set(maker.maker_key, probed.restricted);
        return finish("access_restricted", `Stopped for ${maker.maker_key}: ${probed.restricted}.`, keep(), true);
      }
      if (probed.ok) valid.push({ ...candidate, probed });
    }
    if (valid.length === 0) {
      return finish("not_found", `No link that names the model "${label}" answered with a PDF.`, [], true);
    }
    const chosen = narrowByConfiguration(valid, (v) => v.link, model.configuration).items;
    const suggestions = chosen.map((v) => linkSuggestion(v.link, v.matchedOn, v.probed));
    if (chosen.length === 1) return finish("suggested", `One PDF on ${maker.maker_key}'s index pages names the model "${label}".`, suggestions);
    return finish(
      "ambiguous",
      `${chosen.length} PDFs name the model "${label}" and the configuration does not tell them apart.`,
      suggestions
    );
  }

  const results: ModelResult[] = [];
  for (const model of models) results.push(await findOne(model));
  const outcomes = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0])) as Record<Outcome, number>;
  for (const result of results) outcomes[result.outcome] += 1;
  return {
    schema: RESULT_SCHEMA,
    models: results,
    totals: { models: results.length, requests: batchRequests, seconds: Math.round(now() - batchStarted) / 1000, outcomes },
  };
}
