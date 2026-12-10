/**
 * Engineering Phase E4B — synthetic onboarding packages: fictional customers at 25, 100 or 250 machines (any size up to
 * the setup workbook's 1000 rows), written exactly as the E3 kit lays out a batch, so onboard:check and the E4B batch
 * import run on them unchanged and can be measured.
 *
 *   node scripts/onboarding/synthetic.mjs --out=<absolute folder> --company="Synthetic Rentals 25" --assets=25
 *       --shape=reuse|many [--dirty | --concierge] [--seed=<n>] [--list=csv|xlsx] [--no-bomb] [--compact]
 *   node scripts/onboarding/synthetic.mjs --fixtures      rewrites scripts/onboarding/fixtures/clean-12 and messy-12
 *
 * The batch is started with the kit's own startBatch, so <out>\<company slug>\batch-1\ holds everything onboard:start
 * lays out, then it is filled as it looks after the call:
 *  - setup-workbook.xlsx, through the kit's buildIntakeWorkbook: the CALL SHEET's company facts (support phone and
 *    email, approver, ship-to, rules) and the people table with roles; one MODELS row per model; one ASSETS row per
 *    machine; FILES & NOTES only for exceptions;
 *  - inbox\<company> fleet export.csv or .xlsx: the customer's own list, with the columns of the kit's fleet-export.csv;
 *  - inbox\Company\ (a logo), inbox\Photos\<unit number>\ (JPEG photos, a few stored sideways with EXIF orientation 6)
 *    and inbox\Model documents\<model name>\ (PDF manuals and handouts of 1–6 pages, each with a title page naming the
 *    make and model, and model photos);
 *  - prepared.json for the showcase models it uses (Big Tex 35SA and 14LP, Bobcat E20, Cat 301.5: their packs' keys);
 *  - synthetic-summary.json: what was generated and every injected problem (the command prints it too).
 *
 * Shapes: reuse = few models with many machines each (25 → 3 models, 100 → 6, 250 → 10); many = about one model per
 * 2–3 machines. Unit numbers are always text, with leading zeros (00101) and punctuation (EX-017, TR 2041); no two are
 * alike even ignoring case, width, punctuation and leading zeros (nearKey).
 *
 * --dirty adds the problems a validated import has to catch, each listed in summary.injected: a model whose manual file
 * never arrived; a unit number that lost its leading zeros (a plain number in the CSV, a numeric cell in the XLSX and
 * on ASSETS); a duplicate unit number; near-duplicates (EX-1 / ex-1, and EX-1 with a full-width digit); a description
 * that starts with "="; an "Unknown" model and a make with no model; machines whose photos are missing; a photo whose
 * name hides its extension behind a right-to-left override (U+202E); an invalid support email and a phone with words in
 * it; FILES rows pointing at a javascript: and a file:// address; and inbox\Company\bomb.xlsx, a valid ZIP whose sheet
 * declares 2 KB but inflates to 128 MiB, built without ever holding the inflated bytes (skip it with --no-bomb).
 *
 * --concierge (E5B) adds instead the problems a concierge batch meets on its way to launch, each listed in
 * summary.injected with what should catch it (tests/phase-e-concierge rehearses each correction): a model's manual file
 * that is another model's manual (its title page names the other model: only the group review can see it); a manual
 * link at manuals.example.invalid (no tool fetches customer links: only the group review can see it); a model whose
 * manual may change by year or serial ("Not sure", Mulemark's to check); a machine of a by-serial model with neither
 * serial nor year; a machine whose photos never arrived; an "Unknown" model; a duplicate unit number; a staff email
 * without its .com, an approver email with " at " for "@", and a unit support line that reads "call Dave". It never
 * combines with --dirty, and changes nothing without the flag.
 *
 * Deterministic: the same options give the same bytes on a given machine (seeded PRNGs, fixed dates, no clock).
 * Fictional only: people and addresses at example.com, 555-01xx phones, DEMO- serials, clearly synthetic makes besides
 * the four showcase models. It refuses an --out inside this repository, inside OneDrive (it syncs every file) or inside
 * the real customer folder (%USERPROFILE%\Mulemark-Customer-Intake); point the kit's commands at it with --root.
 */
import { realpathSync } from "node:fs";
import { access, cp, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";

import { toCsv } from "../phase-e/intake/csv.mjs";
import { ROWS } from "../phase-e/intake/field-mapping.mjs";
import { KIT, PATHS, REPO } from "../phase-e/intake/kit-config.mjs";
import { WORKBOOK, companyDir, startBatch } from "../phase-e/intake/onboard.mjs";
import { slug } from "../phase-e/intake/outputs.mjs";
import { prefillBanner } from "../phase-e/intake/prefill.mjs";
import { buildIntakeWorkbook } from "../phase-e/intake/workbook.mjs";
import { normalizeOoxml } from "../phase-e/intake/zip.mjs";

const require = createRequire(import.meta.url);
const ExcelJS = require("exceljs");

export const SHAPES = ["reuse", "many"];
export const LIST_FORMATS = ["csv", "xlsx"];
export const MAX_ASSETS = ROWS.assets;
/** --dirty needs room for its injections: two duplicates, three near-duplicates, two unclear models and more. */
export const MIN_DIRTY_ASSETS = 12;
/** --concierge needs room too: a duplicate, an unclear model, a serial question, a missing photo and a unit contact. */
export const MIN_CONCIERGE_ASSETS = 12;
/** The unavailable manual link of --concierge: .invalid never resolves (RFC 6761). */
export const INVALID_LINK_HOST = "manuals.example.invalid";
export const SUMMARY_FILE = "synthetic-summary.json";
export const FIXTURES_DIR = path.join(REPO, "scripts", "onboarding", "fixtures");
/** The two committed packages. They are written compact (800×600 photos), without to-send\ and without the bomb. */
export const FIXTURES = [
  { name: "clean-12", company: "Synthetic Rentals Clean 12", assets: 12, shape: "reuse", seed: 12, list: "xlsx", dirty: false },
  { name: "messy-12", company: "Synthetic Rentals Messy 12", assets: 12, shape: "many", seed: 12, list: "csv", dirty: true, bomb: false },
];
const FIXTURE_OPTIONS = { compact: true, toSend: false };
/** The workbook bomb: a sheet that declares 2 KB and inflates to 128 MiB of spaces (> 120 MB). */
export const BOMB = { path: "inbox/Company/bomb.xlsx", part: "xl/worksheets/sheet1.xml", declaredBytes: 2048, chunkBytes: 1 << 20, chunks: 128 };
const FIXED = KIT.fixedDate;
/** The columns of the kit's fixtures/fleet-export.csv, a typical rental-software export. */
export const LIST_HEADERS = ["Unit #", "Description", "Make", "Model", "Serial #", "Year", "Class", "Daily Rate", "Location"];
const RLO = "\u202E";
const FULLWIDTH_ONE = "\uFF11";

const exists = (p) => access(p).then(
  () => true,
  () => false,
);

// ------------------------------------------------------------------------------------------------ seeded randomness

function hash32(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A small seeded PRNG (mulberry32), one stream per purpose so that one stream's use never shifts another's. */
export function prng(seed, label = "") {
  let a = hash32(`${seed}|${label}`);
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (xs) => xs[Math.floor(next() * xs.length)],
    shuffle: (xs) => {
      const out = [...xs];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------------------------------------ catalog

/** The four showcase models, named as their reusable packs expect (docs/phase-e/packs), with the official manual links. */
const SHOWCASE = [
  {
    name: "Big Tex 35SA utility 12 ft",
    make: "Big Tex",
    number: "35SA",
    version: "12 ft deck",
    category: "Utility trailer",
    classLabel: "Utility Trailer",
    kind: "trailer",
    color: [38, 40, 44],
    fuel: "None",
    depends: "No",
    accessories: "2 ratchet straps, safety chains, spare tire",
    rate: 59,
    assetName: "Utility trailer 12 ft",
    manual: "https://www.bigtextrailers.com/wp-content/uploads/2023/11/Big-Tex-Trailers_Owners-Manual_2020.pdf",
    manualShare: "Link to the maker's copy",
    instructions: "Big Tex 35SA quick start.pdf",
    photo: "35SA side.jpg",
    checklist: "35SA yard checklist.pdf",
    returnRules: "Return swept out, with the straps rolled up.",
    questions: "How do I lower the ramp gate? Which ball size do I need?",
    scheme: { scheme: "zeros5", prefix: "" },
    prepared: { model_key: "bigtex.35sa.12", content_version: "e2a-03f71027105c" },
  },
  {
    name: "Bobcat E20",
    make: "Bobcat",
    number: "E20",
    version: "Canopy",
    category: "Compact excavator",
    classLabel: "Compact Excavator",
    kind: "excavator",
    color: [236, 236, 230],
    fuel: "Diesel",
    depends: "Yes",
    accessories: "Keys, bucket pin",
    rate: 329,
    assetName: "Compact excavator E20",
    manual: "https://shop.bobcat.com/ca/e20-excavator-operation-and-maintenance-digital-manual-7255004enuspdf",
    manualShare: "Link to the maker's copy",
    instructions: "Bobcat E20 handover sheet.pdf",
    photo: null,
    checklist: null,
    returnRules: "Return with a full tank and the bucket scraped clean.",
    questions: "How do I switch the control pattern?",
    scheme: { scheme: "model2", prefix: "E20" },
    prepared: { model_key: "bobcat.e20.b3bl-canopy", content_version: "e2a-153ef9c948a4" },
  },
  {
    name: "Cat 301.5",
    make: "Caterpillar",
    number: "301.5",
    version: "Canopy",
    category: "Mini excavator",
    classLabel: "Mini Excavator",
    kind: "excavator",
    color: [240, 180, 0],
    fuel: "Diesel",
    depends: "Yes",
    accessories: "Keys",
    rate: 299,
    assetName: "Mini excavator 301.5",
    manual: "https://catpublications.com/",
    manualShare: "Link to the maker's copy",
    instructions: null,
    photo: null,
    checklist: null,
    returnRules: "Return with a full tank.",
    questions: null,
    scheme: { scheme: "model2", prefix: "C301" },
    prepared: { model_key: "cat.301-5.canopy", content_version: "e2a-cb4f1858eba8", manual_cleared: true },
  },
  {
    name: "Big Tex 14LP dump 14 ft",
    make: "Big Tex",
    number: "14LP",
    version: "14 ft, low profile",
    category: "Dump trailer",
    classLabel: "Dump Trailer",
    kind: "dump",
    color: [30, 30, 32],
    fuel: "Battery",
    depends: "No",
    accessories: "Hoist remote, tarp",
    rate: 189,
    assetName: "Dump trailer 14 ft",
    manual: "https://www.bigtextrailers.com/wp-content/uploads/2023/11/Big-Tex-Trailers_Owners-Manual_2020-Dump-Trailers-2.pdf",
    manualShare: "Link to the maker's copy",
    instructions: null,
    photo: null,
    checklist: null,
    returnRules: "Return with the bed empty and lowered.",
    questions: "Why won't the bed go up?",
    scheme: { scheme: "dash3", prefix: "DT" },
    prepared: { model_key: "bigtex.14lp.14", content_version: "e2a-69e05038816d" },
  },
];

/** Clearly synthetic makes and models, one template per kind of machine; sizes and generations make as many as needed. */
const TEMPLATES = [
  {
    make: "Demoline",
    category: "Utility trailer",
    classLabel: "Utility Trailer",
    kind: "trailer",
    prefix: "TR",
    schemes: ["zeros5", "space4", "zeros4"],
    sizes: [10, 12, 14, 16, 18, 20],
    number: (s) => `DL-${s}U`,
    name: (m, s) => `Demoline ${m} utility ${s} ft`,
    version: (s) => `${s} ft deck`,
    asset: (m, s) => `Utility trailer ${s} ft`,
    fuel: "None",
    depends: "No",
    accessories: "2 ratchet straps, safety chains",
    rate: 59,
    color: [92, 98, 106],
    returnRules: "Return swept out, with the straps rolled up.",
    questions: "Which ball size do I need?",
  },
  {
    make: "Demoline",
    category: "Dump trailer",
    classLabel: "Dump Trailer",
    kind: "dump",
    prefix: "DT",
    schemes: ["dash3", "space4"],
    sizes: [10, 12, 14, 16],
    number: (s) => `DL-${s}D`,
    name: (m, s) => `Demoline ${m} dump ${s} ft`,
    version: (s) => `${s} ft, low profile`,
    asset: (m, s) => `Dump trailer ${s} ft`,
    fuel: "Battery",
    depends: "No",
    accessories: "Hoist remote, tarp",
    rate: 189,
    color: [34, 72, 140],
    returnRules: "Return with the bed empty and lowered.",
    questions: "Why won't the bed go up?",
  },
  {
    make: "Demoline",
    category: "Equipment trailer",
    classLabel: "Equipment Trailer",
    kind: "trailer",
    prefix: "TR",
    schemes: ["space4", "zeros5"],
    sizes: [16, 18, 20, 22, 24],
    number: (s) => `DL-${s}E`,
    name: (m, s) => `Demoline ${m} equipment ${s} ft`,
    version: (s) => `${s} ft deck, ramps`,
    asset: (m, s) => `Equipment trailer ${s} ft`,
    fuel: "None",
    depends: "No",
    accessories: "4 chains and binders, ramps",
    rate: 99,
    color: [60, 62, 66],
  },
  {
    make: "Examplo Power",
    category: "Portable generator",
    classLabel: "Generator",
    kind: "generator",
    prefix: "GN",
    schemes: ["dash3", "zeros4"],
    sizes: [2, 3, 5, 7, 9],
    number: (s) => `XP-${s}000`,
    name: (m, s) => `Examplo ${m} generator ${s} kW`,
    version: (s) => `${s} kW`,
    asset: (m, s) => `Generator ${s} kW`,
    fuel: "Gasoline",
    depends: "No",
    accessories: "Fuel can, 2 extension cords",
    rate: 75,
    color: [196, 48, 36],
    questions: "How do I reset the breaker?",
  },
  {
    make: "Examplo Power",
    category: "Towable generator",
    classLabel: "Towable Generator",
    kind: "towable",
    prefix: "TG",
    schemes: ["dash3", "space4"],
    sizes: [20, 25, 36, 45, 56, 70],
    number: (s) => `XP-${s}T`,
    name: (m, s) => `Examplo ${m} towable generator ${s} kW`,
    version: (s) => `${s} kW`,
    asset: (m, s) => `Towable generator ${s} kW`,
    fuel: "Diesel",
    depends: "Yes",
    accessories: "Ground rod, cable set",
    rate: 240,
    color: [214, 210, 200],
  },
  {
    make: "Mockwell",
    category: "Plate compactor",
    classLabel: "Compactor",
    kind: "compactor",
    prefix: "PC",
    schemes: ["dash3", "zeros4"],
    sizes: [50, 60, 75, 90],
    number: (s) => `MW-PC${s}`,
    name: (m) => `Mockwell ${m} plate compactor`,
    version: (s) => `${s} cm plate`,
    asset: (m, s) => `Plate compactor ${s} cm`,
    fuel: "Gasoline",
    depends: "No",
    accessories: "Water tank, wheel kit",
    rate: 45,
    color: [236, 170, 24],
    returnRules: "Return with the water tank empty.",
  },
  {
    make: "DemoDig",
    category: "Skid steer",
    classLabel: "Skid Steer",
    kind: "skid",
    prefix: "SS",
    schemes: ["dash3", "model2"],
    sizes: [18, 26, 30, 35],
    number: (s) => `DD-${s}S`,
    name: (m) => `DemoDig ${m} skid steer`,
    version: () => "Cab",
    asset: (m) => `Skid steer ${m}`,
    fuel: "Diesel",
    depends: "Yes",
    accessories: "Keys, bucket, pallet forks",
    rate: 299,
    color: [226, 118, 28],
    questions: "How do I lower the arms if the engine stops?",
  },
  {
    make: "DemoDig",
    category: "Mini excavator",
    classLabel: "Mini Excavator",
    kind: "excavator",
    prefix: "EX",
    schemes: ["dash3", "model2"],
    sizes: [10, 15, 17, 19, 26],
    number: (s) => `DD-${s}X`,
    name: (m) => `DemoDig ${m} mini excavator`,
    version: () => "Canopy",
    asset: (m) => `Mini excavator ${m}`,
    fuel: "Diesel",
    depends: "Yes",
    accessories: "Keys, 2 buckets",
    rate: 329,
    color: [226, 118, 28],
    returnRules: "Return with a full tank and the bucket scraped clean.",
  },
  {
    make: "Samplelift",
    category: "Scissor lift",
    classLabel: "Scissor Lift",
    kind: "lift",
    prefix: "SL",
    schemes: ["dash3", "space4"],
    sizes: [1930, 2632, 2646, 3246],
    number: (s) => `SL-${s}`,
    name: (m) => `Samplelift ${m} scissor lift`,
    version: (s) => `${Math.floor(s / 100)} ft platform`,
    asset: (m, s) => `Scissor lift ${Math.floor(s / 100)} ft`,
    fuel: "Battery",
    depends: "No",
    accessories: "Charger cable",
    rate: 159,
    color: [40, 110, 70],
  },
  {
    make: "Examplo Power",
    category: "Air compressor",
    classLabel: "Compressor",
    kind: "towable",
    prefix: "AC",
    schemes: ["dash3"],
    sizes: [100, 185, 375],
    number: (s) => `XP-${s}C`,
    name: (m, s) => `Examplo ${m} air compressor ${s} cfm`,
    version: (s) => `${s} cfm`,
    asset: (m, s) => `Air compressor ${s} cfm`,
    fuel: "Diesel",
    depends: "No",
    accessories: "50 ft air hose",
    rate: 129,
    color: [214, 210, 200],
  },
  {
    make: "Testora",
    category: "Electrical test equipment",
    classLabel: "Test Equipment",
    kind: "tester",
    prefix: "TE",
    schemes: ["dash3", "zeros4"],
    sizes: [500, 1000, 5000],
    number: (s) => `TA-${s}`,
    name: (m) => `Testora ${m} insulation tester`,
    version: (s) => `${s} V`,
    asset: (m, s) => `Insulation tester ${s} V`,
    fuel: "Battery",
    depends: "No",
    accessories: "Test leads, carry case",
    rate: 35,
    color: [250, 196, 0],
  },
];

const FIRST_NAMES = ["Alex", "Jordan", "Casey", "Riley", "Morgan", "Taylor", "Avery", "Quinn", "Rowan", "Sasha", "Jamie", "Drew", "Robin", "Kendall", "Blake", "Harper"];
const LAST_NAMES = ["Sampleton", "Testwood", "Mockridge", "Exampleby", "Demoford", "Fakesley", "Proxley", "Stubbins", "Fixturo", "O'Placewell"];
const TITLES = ["Owner", "Operations manager", "General manager", "Rental manager"];
const STAFF_NOTES = ["Yard lead", "Counter", "Weekend counter", "Service tech", "Dispatch"];
const ASSET_NOTES = ["Bought used in 2023.", "Lives at the north yard.", "Check tire pressure weekly.", "Back from the body shop in March."];
const BRAND_COLORS = ["#1F5C3A", "#1D4ED8", "#9A3412", "#0F766E", "#7C2D12", "#334155", "#B45309"];
/** Retired in kit 2.1 (no longer written); still drawn, so the random sequence of every package stays the same. */
const HOURS = ["Mon–Fri 7 am–5 pm, Sat 8 am–noon", "Mon–Sat 7 am–6 pm", "Every day 6 am–8 pm"];

// ------------------------------------------------------------------------------------------------ plan

/** MODELS rows for a size and shape: reuse 25 → 3, 100 → 6, 250 → 10; many about one per 2–3 machines. */
export function modelCount(assets, shape) {
  const n = shape === "many" ? Math.round(assets / 2.5) : Math.round(Math.sqrt(assets) / 1.6);
  return Math.min(assets, ROWS.models, Math.max(1, n));
}

/**
 * A unit number folded for near-duplicate checks: NFKC (full-width digits), lower case, letters and digits only,
 * leading zeros dropped (EX-001, ex-1 and EX-１ all give "ex1").
 */
export function nearKey(code) {
  const runs = String(code ?? "").normalize("NFKC").toLowerCase().match(/[a-z]+|\d+/g) ?? [];
  return runs.map((r) => (/^\d/.test(r) ? r.replace(/^0+(?=\d)/, "") : r)).join("");
}

function normalizeOptions(options = {}) {
  const assets = Number(options.assets ?? 25);
  if (!Number.isInteger(assets) || assets < 1 || assets > MAX_ASSETS) throw new Error(`--assets must be a whole number from 1 to ${MAX_ASSETS}, like 25, 100 or 250.`);
  const shape = options.shape ?? "reuse";
  if (!SHAPES.includes(shape)) throw new Error(`--shape must be ${SHAPES.join(" or ")}.`);
  const list = options.list ?? "csv";
  if (!LIST_FORMATS.includes(list)) throw new Error(`--list must be ${LIST_FORMATS.join(" or ")}.`);
  const seed = Number(options.seed ?? 1);
  if (!Number.isSafeInteger(seed)) throw new Error("--seed must be a whole number, like 7.");
  const dirty = Boolean(options.dirty);
  if (dirty && assets < MIN_DIRTY_ASSETS) throw new Error(`--dirty needs at least ${MIN_DIRTY_ASSETS} machines, for the duplicates and the other injected problems.`);
  const concierge = Boolean(options.concierge);
  if (concierge && dirty) throw new Error("--concierge and --dirty make different packages: pick one.");
  if (concierge && assets < MIN_CONCIERGE_ASSETS) throw new Error(`--concierge needs at least ${MIN_CONCIERGE_ASSETS} machines, for the duplicate and the other injected problems.`);
  const company = String(options.company ?? `Synthetic Rentals ${assets}`).trim();
  if (!slug(company, 60)) throw new Error(`--company needs letters or digits, like "Synthetic Rentals ${assets}".`);
  return { out: options.out, company, assets, shape, list, seed, dirty, concierge, bomb: dirty && options.bomb !== false, compact: Boolean(options.compact), toSend: options.toSend !== false };
}

/** Machines per model: reuse is skewed (the first model has the most), many is 2–3 each. Every model gets one or more. */
function groupSizes(n, m, shape, rng) {
  if (shape === "many") {
    const base = Math.floor(n / m);
    const sizes = Array(m).fill(base);
    for (const i of rng.shuffle([...sizes.keys()]).slice(0, n - base * m)) sizes[i]++;
    return sizes;
  }
  const weights = Array.from({ length: m }, (_, k) => 1 / (k + 1) ** 0.7);
  const total = weights.reduce((a, b) => a + b, 0);
  const sizes = weights.map((w) => Math.max(1, Math.round((w / total) * n)));
  let diff = n - sizes.reduce((a, b) => a + b, 0);
  for (let i = 0; diff !== 0; i = (i + 1) % m) {
    if (diff > 0) {
      sizes[i]++;
      diff--;
    } else if (sizes[i] > 1) {
      sizes[i]--;
      diff++;
    }
  }
  return sizes;
}

/**
 * Unit numbers by style: zeros5 (00101), zeros4 (0401), dash3 (EX-017), space4 (TR 2041), model2 (E20-01). Each is
 * unique under nearKey, so a clean package has no near-duplicates; a number below 1000 always keeps a leading zero.
 */
function codeBook(rng) {
  const used = new Set();
  const counters = new Map();
  const blocks = { zeros5: 0, zeros4: 300 };
  const unique = (make) => {
    for (;;) {
      const code = make();
      if (!used.has(nearKey(code))) {
        used.add(nearKey(code));
        return code;
      }
    }
  };
  return ({ scheme, prefix }, count) => {
    let style = scheme;
    if (style === "zeros4" && Math.ceil((blocks.zeros4 + 1) / 100) * 100 + count > 999) style = "zeros5";
    if (style === "zeros5" || style === "zeros4") {
      let n = Math.ceil((blocks[style] + 1) / 100) * 100 + 1;
      const codes = Array.from({ length: count }, () => unique(() => String(n++).padStart(style === "zeros5" ? 5 : 4, "0")));
      blocks[style] = n - 1;
      return codes;
    }
    const key = `${style}:${prefix}`;
    let n = counters.get(key) ?? (style === "space4" ? 1001 + 10 * rng.int(10, 700) : style === "dash3" ? rng.int(11, 40) : 1);
    const codes = Array.from({ length: count }, () =>
      unique(() => {
        const v = n++;
        if (style === "space4") return `${prefix} ${v}`;
        if (style === "dash3") return `${prefix}-${String(v).padStart(3, "0")}`;
        return `${prefix}-${String(v).padStart(count > 99 ? 3 : 2, "0")}`;
      }),
    );
    counters.set(key, n);
    return codes;
  };
}

function syntheticModel(k, order, rng) {
  const t = TEMPLATES[order[k % order.length]];
  const v = Math.floor(k / order.length);
  const size = t.sizes[v % t.sizes.length];
  const gen = Math.floor(v / t.sizes.length);
  const number = `${t.number(size)}${gen ? `-${gen + 1}` : ""}`;
  const stem = number.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const fileManual = rng.chance(0.55);
  const fileShare = rng.pick([null, "Staff only", "Show our copy", "Link to the maker's copy"]);
  const linkShare = rng.chance(0.85) ? "Link to the maker's copy" : "Staff only";
  const instructions = rng.chance(0.5) ? `${number} quick start.pdf` : null;
  const photo = rng.chance(0.5) ? `${number} side.jpg` : null;
  const scheme = rng.pick(t.schemes);
  return {
    showcase: false,
    name: t.name(number, size),
    make: t.make,
    number,
    version: t.version(size),
    category: t.category,
    classLabel: t.classLabel,
    kind: t.kind,
    color: t.color,
    fuel: t.fuel,
    depends: t.depends,
    accessories: t.accessories,
    rate: t.rate,
    assetName: t.asset(number, size),
    manual: fileManual ? `${number} operators manual.pdf` : `https://manuals.example.com/${slug(t.make)}/${slug(number)}.pdf`,
    manualShare: fileManual ? fileShare : linkShare,
    instructions,
    photo,
    checklist: null,
    returnRules: t.returnRules ?? null,
    questions: t.questions ?? null,
    scheme: { scheme, prefix: scheme === "model2" ? stem.slice(0, 6) : t.prefix },
    prepared: null,
  };
}

/** The models, showcase ones interleaved (35SA, synthetic, E20, synthetic, 301.5, synthetic, 14LP, then synthetic). */
function buildModels(o, rng) {
  const order = rng.shuffle(TEMPLATES.map((_, i) => i));
  const models = [];
  let k = 0;
  for (let i = 0; i < modelCount(o.assets, o.shape); i++) {
    const showcase = i % 2 === 0 ? SHOWCASE[i / 2] : null;
    models.push(showcase ? { ...showcase, showcase: true, prepared: { ...showcase.prepared }, scheme: { ...showcase.scheme } } : syntheticModel(k++, order, rng));
  }
  // Every package with two or more models shows a punctuated style (EX-017, TR 2041), whatever the draw.
  if (models.length > 1 && models.every((m) => m.scheme.scheme === "zeros5" || m.scheme.scheme === "zeros4")) {
    const last = models.at(-1);
    last.scheme = { scheme: "dash3", prefix: last.showcase ? "TR" : (TEMPLATES.find((t) => t.make === last.make && t.category === last.category)?.prefix ?? "UN") };
  }
  return models.map((m, index) => ({ ...m, index, stem: m.number.replace(/[^A-Za-z0-9]/g, "").toUpperCase(), noFolder: false }));
}

function buildMachines(o, models, sizes, rng) {
  const codes = codeBook(prng(o.seed, "codes"));
  const machines = [];
  let camera = rng.int(1001, 6999);
  let serial = rng.int(100, 900) * 10;
  models.forEach((m, g) => {
    const list = codes(m.scheme, sizes[g]);
    for (let i = 0; i < sizes[g]; i++) {
      const year = rng.chance(0.85) || m.depends === "Yes" ? rng.int(2016, 2025) : null;
      const hasSerial = rng.chance(0.7);
      const wantsModelPhoto = rng.chance(0.4);
      const usesModelPhoto = Boolean(m.photo) && wantsModelPhoto;
      const count = usesModelPhoto ? 0 : rng.pick([0, 1, 1, 1, 1, 2, 2, 2, 3]);
      const photos = [];
      for (let p = 0; p < count; p++) {
        camera += rng.int(1, 3);
        const style = rng.next();
        const file = style < 0.86 ? `IMG_${camera}.jpg` : style < 0.93 ? `IMG_${camera}.JPG` : `Photo ${camera}.jpeg`;
        photos.push({ file, orientation: rng.chance(0.1) ? 6 : 1, shot: p });
      }
      const answer = usesModelPhoto ? "Use model photo" : count === 0 ? (rng.chance(0.5) ? "No photo yet" : null) : rng.chance(0.5) ? "In Photos folder" : null;
      const fitted = m.kind === "excavator" ? (rng.chance(0.2) ? "Hydraulic thumb" : null) : m.kind === "trailer" ? (rng.chance(0.1) ? "Spare tire" : null) : null;
      const code = list[i];
      machines.push({
        index: machines.length,
        model: m,
        code,
        listCode: code,
        plate: code,
        photoFolder: code,
        name: m.assetName,
        modelName: m.name,
        listMake: m.make,
        listModel: m.number,
        year,
        serial: hasSerial ? `DEMO-${m.stem}-${String((serial += rng.int(1, 9))).padStart(5, "0")}` : null,
        photos,
        photoAnswer: answer,
        tag: null,
        fitted,
        differences: null,
        unitSupport: null,
        notes: rng.chance(0.08) ? rng.pick(ASSET_NOTES) : null,
        rate: Math.round(m.rate * (0.9 + rng.next() * 0.2)),
        location: rng.pick(["Yard 1", "Yard 2", "Yard 3"]),
      });
    }
  });
  // A few realistic touches at fixed places: quotes and a comma in a name, a unit kept off the tag order, a unit
  // that differs from its model, and a unit with its own support line.
  const quoted = machines.find((x) => x.model.index === 1) ?? machines[1];
  if (quoted) quoted.name = `${quoted.name} "HD", ${quoted.model.number}`;
  if (machines.length >= 10) machines.at(-1).tag = "No tag for now";
  if (machines.length >= 25) {
    const trailer = machines.find((x) => x.index > 0 && x.model.kind === "trailer") ?? machines[3];
    trailer.differences = "Ramp gate replaced with a 4 ft gate.";
    machines[2].unitSupport = "604-555-0199 ext 2";
  }
  return machines;
}

function phone(rng) {
  return `604-555-01${String(rng.int(10, 98)).padStart(2, "0")}`;
}

/** example.com addresses, tagged with the company so two synthetic customers never share a sign-in. */
const mailTag = (company) => slug(company, 24) || "synthetic";

function buildPeople(o, rng) {
  const tag = mailTag(o.company);
  const count = o.assets >= 100 ? 4 : o.assets >= 25 ? 3 : 2;
  const firsts = rng.shuffle(FIRST_NAMES);
  const lasts = rng.shuffle(LAST_NAMES);
  return Array.from({ length: count }, (_, i) => {
    const name = `${firsts[i]} ${lasts[i]}`;
    const local = `${firsts[i]}.${lasts[i]}`.toLowerCase().replace(/[^a-z.]/g, "");
    return { name, email: `${local}+${tag}@example.com`, role: i === 0 ? "Administrator" : "Staff", title: i === 0 ? rng.pick(TITLES) : null, notes: i === 0 ? "Approves our pages" : rng.pick(STAFF_NOTES) };
  });
}

function buildCompany(o, people, rng) {
  const tag = mailTag(o.company);
  const support = `rentals+${tag}@example.com`;
  const [admin, other = admin] = people;
  const brandColor = rng.pick(BRAND_COLORS);
  const supportPhone = phone(rng);
  // Kit 2.1 retired support hours (field-mapping RETIRED_KEYS): still drawn, so every later random value stays the same.
  rng.pick(HOURS);
  return {
    "company.name": o.company,
    "company.website": "https://www.example.com",
    "company.logo_file": `${slug(o.company, 40)} logo.png`,
    "company.brand_color": brandColor,
    "company.support_phone": supportPhone,
    "company.support_email": support,
    "rules.fuel": "Return with a full tank, or we refuel at the posted rate.",
    "rules.cleaning": "Return clean. Hose off mud before you bring it back.",
    "rules.accessories": rng.chance(0.6) ? "Everything we send out comes back: straps, pins, remotes and keys." : null,
    "rules.damage_late": "Report damage right away with the Report button on the tag page.",
    "approver.name": admin.name,
    "approver.title": admin.title,
    "approver.email": admin.email,
    "alerts.notification_email": support,
    "alerts.urgent_email": rng.chance(0.5) ? `yard+${tag}@example.com` : null,
    "alerts.return_mode": rng.chance(0.5) ? "Daily exceptions summary" : null,
    "tags.ship_to": `${rng.int(100, 990)} Example Street, Example City, BC`,
    "tags.contact": `${other.name}, ${phone(rng)}`,
    "tags.mounting": rng.pick(["Rivet", "Adhesive", "Screw"]),
    "tags.size": rng.pick(["1.5in square", "2in square", "2in x 1in"]),
    "tags.material": rng.pick(["Anodized aluminum", "Stainless"]),
  };
}

/** --dirty, before the machines are drawn: a model whose manual file never arrived (MODELS names it; no folder). */
function dropManual(models, injected) {
  const m = models.find((x) => !x.showcase) ?? models.at(-1);
  Object.assign(m, { manual: `${m.number} operators manual.pdf`, manualShare: null, instructions: null, photo: null, checklist: null, noFolder: true });
  if (m.prepared) delete m.prepared.manual_cleared;
  injected.push({ kind: "manual-file-missing", model: m.name, file: m.manual, note: "MODELS names this manual file, but inbox\\Model documents has no folder for the model." });
}

/** --dirty: everything else, each on its own machine where it can be, in a fixed order drawn from the seed. */
function injectDirty({ o, models, machines, company, files, injected, rng }) {
  const pool = rng.shuffle(machines.map((m) => m.index));
  const take = (ok = () => true) => {
    const at = pool.findIndex((i) => ok(machines[i]));
    return at < 0 ? null : machines[pool.splice(at, 1)[0]];
  };

  // A spreadsheet dropped the zeros: 00123 became 123. The photos stay under the number on the plate.
  const zeros = (m) => /^0\d+$/.test(m.code);
  const lost = take((m) => zeros(m) && m.photos.length > 0) ?? take(zeros);
  if (lost) {
    const was = lost.code;
    const now = String(Number(was));
    Object.assign(lost, { code: Number(now), listCode: o.list === "xlsx" ? Number(now) : now });
    injected.push({ kind: "lost-leading-zeros", code: now, was, list: o.list === "xlsx" ? "numeric cell in the XLSX list" : "plain number in the CSV list", workbook: "numeric cell on ASSETS", photos_folder: lost.photos.length ? `inbox/Photos/${was}/` : null });
  }

  // An exact duplicate: the next machine of the same model got the same unit number (one Photos folder for both).
  const first = take((m) => machines[m.index + 1]?.model === m.model && pool.includes(m.index + 1));
  if (first) {
    const second = machines[first.index + 1];
    pool.splice(pool.indexOf(second.index), 1);
    Object.assign(second, { code: first.code, listCode: first.code, plate: first.code, photos: [], photoFolder: null, photoAnswer: null });
    injected.push({ kind: "duplicate-code", code: String(first.code), machines: 2, note: "Two rows share the unit number; only the first machine's photos are saved." });
  }

  // Near-duplicates: ex-1 differs from EX-1 only by case (no folder of its own: Windows would merge it), and EX-１ by a
  // full-width digit (NFC keeps it apart, NFKC folds it).
  const [a, b, c] = [take(), take(), take()];
  Object.assign(a, { code: "EX-1", listCode: "EX-1", plate: "EX-1", photoFolder: "EX-1" });
  Object.assign(b, { code: "ex-1", listCode: "ex-1", plate: "ex-1", photos: [], photoFolder: null, photoAnswer: null });
  const wide = `EX-${FULLWIDTH_ONE}`;
  Object.assign(c, { code: wide, listCode: wide, plate: wide, photoFolder: wide });
  injected.push({ kind: "near-duplicate-code", variant: "case", codes: ["EX-1", "ex-1"] });
  injected.push({ kind: "near-duplicate-code", variant: "full-width digit", codes: ["EX-1", wide] });

  // A description that would run as a formula when the list is opened in a spreadsheet.
  const f = take((m) => !m.name.includes('"'));
  f.name = `=HYPERLINK("https://example.com","${f.name}")`;
  injected.push({ kind: "formula-like-text", code: String(f.code), field: "Description on the list, Asset name on ASSETS", value: f.name });

  // Unclear models: "Unknown" on their list, and a make with no model (ASSETS keeps the make in Notes, like the fill).
  const u = take();
  Object.assign(u, { listModel: "Unknown", modelName: "Not sure", notes: "Their list says the model is Unknown." });
  injected.push({ kind: "ambiguous-model", variant: "Unknown", code: String(u.code), list: { make: u.listMake, model: "Unknown" }, workbook: "Not sure" });
  const v = take();
  Object.assign(v, { listModel: "", modelName: null, notes: `Make on their list: ${v.listMake}` });
  injected.push({ kind: "ambiguous-model", variant: "make only", code: String(v.code), list: { make: v.listMake, model: "" }, workbook: "blank, make in Notes" });

  // Photos that never arrived, though ASSETS says they're in the Photos folder.
  const missing = [];
  for (let i = 0; i < Math.max(2, Math.round(o.assets * 0.08)); i++) {
    const m = take((x) => x.photos.length > 0) ?? take();
    if (!m) break;
    Object.assign(m, { photos: [], photoAnswer: "In Photos folder" });
    missing.push(String(m.code));
  }
  injected.push({ kind: "missing-photos", codes: missing, workbook: "In Photos folder", note: "No inbox\\Photos\\<code>\\ folder for these machines." });

  // A photo whose name hides its real extension: IMG_7123<U+202E>fdp.jpg shows as IMG_7123gpj.pdf.
  const h = take((x) => x.photos.length > 0) ?? take() ?? machines.find((x) => x.photoFolder);
  const hostile = `IMG_${rng.int(7000, 7999)}${RLO}fdp.jpg`;
  if (!h.photos.length) h.photoAnswer = null;
  h.photos.push({ file: hostile, orientation: 1, shot: h.photos.length, hostile: true });
  injected.push({ kind: "bidi-file-name", code: String(h.code), path: `inbox/Photos/${h.photoFolder}/${hostile}`, created: null });

  // CALL SHEET: an email with a comma for a dot, and a phone with words around it (no Call button).
  company["company.support_email"] = company["company.support_email"].replace(/\.com$/, ",com");
  company["company.support_phone"] = `Call or text ${company["company.support_phone"]}`;
  injected.push({ kind: "invalid-support-email", value: company["company.support_email"] });
  injected.push({ kind: "non-dialable-phone", value: company["company.support_phone"] });

  // FILES & NOTES rows that point at a script and at someone's own disk instead of a file in inbox\.
  const target = models[0].name;
  const script = "javascript:alert(document.domain)";
  const local = "file:///C:/Users/Public/Documents/manual.pdf";
  files.push({ "file.name": script, "file.kind": "Manual", "file.for": target, "file.source": "From the maker", "file.audience": "Renters, on our pages", "file.notes": "Link copied from their old website" });
  files.push({ "file.name": local, "file.kind": "Manual", "file.for": target, "file.source": "We made it or took it", "file.audience": "Staff only", "file.notes": "Path from their office PC" });
  injected.push({ kind: "unsafe-file-link", scheme: "javascript:", value: script, where: "FILES & NOTES" });
  injected.push({ kind: "unsafe-file-link", scheme: "file:", value: local, where: "FILES & NOTES" });

  injected.push(
    o.bomb
      ? { kind: "zip-bomb", path: BOMB.path, created: null }
      : { kind: "zip-bomb", path: BOMB.path, created: false, skipped: "Left out (--no-bomb, and in the committed fixtures); --dirty writes it on demand." },
  );
}

/**
 * --concierge: the problems of a concierge batch, after the machines are drawn, each on its own machine or model where
 * the package allows, in a fixed order drawn from the seed. Synthetic models carry the manual problems (the showcase
 * models' packs are already cleared).
 */
function injectConcierge({ models, machines, company, people, injected, rng }) {
  const pool = rng.shuffle(machines.map((m) => m.index));
  const take = (ok = () => true) => {
    const at = pool.findIndex((i) => ok(machines[i]));
    return at < 0 ? null : machines[pool.splice(at, 1)[0]];
  };
  const own = models.filter((m) => !m.showcase && !m.noFolder);
  const isLink = (m) => /^https?:\/\//i.test(m.manual ?? "");

  // A wrong manual: the file named for one model is another model's manual. Only a person opening it can tell.
  const wrong = own.find((m) => !isLink(m)) ?? own[0] ?? null;
  if (wrong) {
    if (isLink(wrong)) Object.assign(wrong, { manual: `${wrong.number} operators manual.pdf`, manualShare: "Staff only" });
    const other = models.find((m) => m !== wrong && m.showcase) ?? models.find((m) => m !== wrong);
    wrong.drawnAs = other;
    injected.push({ kind: "wrong-manual", model: wrong.name, file: wrong.manual, drawn_as: `${other.make} ${other.number}`, caught_by: "the model group's review: no tool compares a manual with its model" });
  }

  // A manual link that can never open. No tool fetches customer links (link checking is a non-goal).
  const linked = own.find((m) => m !== wrong);
  if (linked) {
    const url = `https://${INVALID_LINK_HOST}/${slug(linked.make)}/${slug(linked.number)}.pdf`;
    Object.assign(linked, { manual: url, manualShare: "Link to the maker's copy" });
    injected.push({ kind: "unavailable-link", model: linked.name, url, caught_by: "the model group's review: no tool fetches customer links" });
  } else injected.push({ kind: "unavailable-link", skipped: "Only one synthetic model in this package." });

  // Unsure whether the manual changes by year or serial: Mulemark checks it (never guessed).
  const unsure = own.find((m) => m !== wrong && m !== linked) ?? wrong ?? models.at(-1);
  unsure.depends = "Not sure";
  injected.push({ kind: "applicability-unsure", model: unsure.name, workbook: "Not sure" });

  // A machine of a by-serial model with neither serial nor year: the customer is asked (or leaves it out for now).
  const bySerial = models.find((m) => m !== unsure && m.depends === "Yes" && machines.some((x) => x.model === m)) ?? models.find((m) => m !== unsure && machines.some((x) => x.model === m));
  bySerial.depends = "Yes";
  for (const x of machines.filter((y) => y.model === bySerial && !y.year && !y.serial)) x.year = 2018 + (x.index % 6);
  const noSerial = take((x) => x.model === bySerial);
  Object.assign(noSerial, { serial: null, year: null });
  injected.push({ kind: "serial-needed", code: String(noSerial.code), model: bySerial.name });

  // Photos that never arrived, though ASSETS says they're in the Photos folder.
  const photo = take((x) => x.photos.length > 0) ?? take();
  Object.assign(photo, { photos: [], photoAnswer: "In Photos folder" });
  injected.push({ kind: "missing-photo", code: String(photo.code), workbook: "In Photos folder" });

  // An "Unknown" model on their list.
  const unknown = take();
  Object.assign(unknown, { listModel: "Unknown", modelName: "Not sure", notes: "Their list says the model is Unknown." });
  injected.push({ kind: "ambiguous-model", variant: "Unknown", code: String(unknown.code) });

  // A duplicate unit number: the next machine of the same model got the same one (one Photos folder for both).
  const first = take((m) => machines[m.index + 1]?.model === m.model && pool.includes(m.index + 1));
  if (first) {
    const second = machines[first.index + 1];
    pool.splice(pool.indexOf(second.index), 1);
    Object.assign(second, { code: first.code, listCode: first.code, plate: first.code, photos: [], photoFolder: null, photoAnswer: null });
    injected.push({ kind: "duplicate-code", code: String(first.code), machines: 2 });
  }

  // Contacts that can't be used: a staff email without its .com, the approver's with " at ", and "call Dave".
  const staff = people.find((x) => x.role === "Staff") ?? people.at(-1);
  staff.email = staff.email.replace(/\.com$/, "");
  injected.push({ kind: "invalid-person-email", person: staff.name, value: staff.email });
  company["approver.email"] = company["approver.email"].replace("@", " at ");
  injected.push({ kind: "invalid-approver-email", value: company["approver.email"] });
  const unit = take();
  unit.unitSupport = "call Dave";
  injected.push({ kind: "invalid-unit-support", code: String(unit.code), value: unit.unitSupport });
}

/**
 * The whole package as data, with no files written: company, people, models, machines (codes, names, photos), the
 * list, the documents and photos to draw, prepared.json and the injections. Deterministic for the options.
 */
export function planBatch(options) {
  const o = normalizeOptions(options);
  const fleet = prng(o.seed, "fleet");
  const models = buildModels(o, fleet);
  const sizes = groupSizes(o.assets, models.length, o.shape, fleet);
  const injected = [];
  if (o.dirty) dropManual(models, injected);
  const machines = buildMachines(o, models, sizes, prng(o.seed, "machines"));
  const people = buildPeople(o, prng(o.seed, "people"));
  const company = buildCompany(o, people, prng(o.seed, "company"));
  const files = [];
  const listed = models.find((m) => m.checklist && !m.noFolder);
  if (listed) files.push({ "file.name": listed.checklist, "file.kind": "Your instructions", "file.for": listed.name, "file.source": "We made it or took it", "file.audience": "Staff only", "file.notes": "For our yard team, not renters" });
  const notes = [{ "note.about": "Company", "note.text": `Synthetic test data (scripts/onboarding/synthetic.mjs, seed ${o.seed}, ${o.shape}, ${o.assets} machines). Not a real customer.` }];
  if (o.dirty) injectDirty({ o, models, machines, company, files, injected, rng: prng(o.seed, "dirty") });
  if (o.concierge) injectConcierge({ models, machines, company, people, injected, rng: prng(o.seed, "concierge") });

  // A few photos are stored sideways with EXIF orientation 6; make sure there is at least one.
  const shots = machines.flatMap((m) => m.photos.filter((p) => !p.hostile));
  if (shots.length && !shots.some((p) => p.orientation === 6)) shots[Math.min(1, shots.length - 1)].orientation = 6;

  const pages = prng(o.seed, "documents");
  const docs = [];
  const modelPhotos = [];
  for (const m of models) {
    const [manualPages, quickPages] = [pages.int(3, 6), pages.int(1, 2)];
    if (m.noFolder) continue;
    const folder = `inbox/Model documents/${m.name}`;
    if (!/^https?:\/\//i.test(m.manual)) docs.push({ rel: `${folder}/${m.manual}`, type: "manual", pages: manualPages, model: m, ...(m.drawnAs ? { drawnAs: m.drawnAs } : {}) });
    if (m.instructions) docs.push({ rel: `${folder}/${m.instructions}`, type: "quick", pages: quickPages, model: m });
    if (m.checklist) docs.push({ rel: `${folder}/${m.checklist}`, type: "checklist", pages: 1, model: m });
    if (m.photo) modelPhotos.push({ rel: `${folder}/${m.photo}`, kind: m.kind, color: m.color, plate: null, orientation: 1, modelPhoto: true });
  }
  const photos = machines.flatMap((m) => m.photos.map((p) => ({ rel: `inbox/Photos/${m.photoFolder}/${p.file}`, kind: m.model.kind, color: m.model.color, plate: String(m.plate), orientation: p.orientation, hostile: Boolean(p.hostile) })));
  const prepared = models.filter((m) => m.prepared).map((m) => ({ model_name: m.name, ...m.prepared }));
  return { options: o, company, people, models, machines, files, notes, listFile: `${slug(o.company, 40)} fleet export.${o.list}`, docs, modelPhotos, photos, prepared, injected };
}

// ------------------------------------------------------------------------------------------------ workbook and list

/** The line onboard:check's fill puts first in a machine's ASSETS notes (the check reads it back for "row 12 of your list"). */
const listRowLine = (row) => `From their list: row ${row}`;

function workbookData(plan) {
  return {
    company: plan.company,
    people: plan.people.map((p) => ({ "people.name": p.name, "people.email": p.email, "people.role": p.role, "people.notes": p.notes })),
    models: plan.models.map((m) => ({
      "model.name": m.name,
      "model.make": m.make,
      "model.model": m.number,
      "model.manual": m.manual,
      "model.manual_share": m.manualShare,
      "model.version": m.version,
      "model.category": m.category,
      "model.manual_depends": m.depends,
      "model.instructions": m.instructions,
      "model.photo": m.photo ?? "Use asset photos",
      "model.photo_permission": m.photo ? "We took it" : null,
      "model.fuel": m.fuel,
      "model.accessories": m.accessories,
      "model.return_rules": m.returnRules,
      "model.questions": m.questions,
    })),
    // Codes are text; only the dirty package's lost-zeros code is a number (a numeric cell, as a re-saved list leaves it).
    // Notes start with the line the kit's fill writes, pointing at the machine's row in their list (header = row 1).
    assets: plan.machines.map((x, i) => ({
      "asset.code": x.code,
      "asset.name": x.name,
      "asset.model": x.modelName,
      "asset.photo": x.photoAnswer,
      "asset.tag": x.tag,
      "asset.year": x.year ? String(x.year) : null,
      "asset.serial": x.serial,
      "asset.fitted": x.fitted,
      "asset.differences": x.differences,
      "asset.unit_support": x.unitSupport,
      "asset.notes": [listRowLine(i + 2), x.notes].filter(Boolean).join("\n"),
    })),
    files: plan.files,
    notes: plan.notes,
  };
}

/** The customer's list as their software exports it: UTF-8 with a BOM, CRLF, quoted only where CSV needs it. */
function listCsv(plan) {
  const rows = plan.machines.map((m) => [String(m.listCode), m.name, m.listMake, m.listModel, m.serial ?? "", m.year ? String(m.year) : "", m.model.classLabel, `${m.rate}.00`, m.location]);
  return Buffer.from(toCsv(LIST_HEADERS, rows, { mode: "machine", bom: true }), "utf8");
}

/** The same list as an .xlsx: unit numbers are text cells (the dirty lost-zeros one a number), years and rates numbers. */
async function listXlsx(plan) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Fleet software export";
  wb.lastModifiedBy = "Fleet software export";
  wb.created = FIXED;
  wb.modified = FIXED;
  const ws = wb.addWorksheet("Equipment");
  const widths = [12, 40, 16, 12, 22, 8, 20, 12, 10];
  LIST_HEADERS.forEach((header, i) => {
    ws.getColumn(i + 1).width = widths[i];
    const cell = ws.getCell(1, i + 1);
    cell.value = header;
    cell.font = { bold: true };
  });
  ws.getColumn(1).numFmt = "@";
  ws.getColumn(5).numFmt = "@";
  plan.machines.forEach((m, i) => {
    const values = [m.listCode, m.name, m.listMake, m.listModel, m.serial, m.year, m.model.classLabel, m.rate, m.location];
    values.forEach((value, c) => {
      if (value !== null && value !== undefined && value !== "") ws.getCell(i + 2, c + 1).value = value;
    });
    if (typeof m.listCode === "number") ws.getCell(i + 2, 1).numFmt = "0";
    ws.getCell(i + 2, 8).numFmt = "0.00";
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return normalizeOoxml(Buffer.from(await wb.xlsx.writeBuffer()), { date: FIXED });
}

// ------------------------------------------------------------------------------------------------ pictures

/** 5×7 capitals, digits and the punctuation unit numbers use, for the plate in each photo. */
const FONT = Object.fromEntries(
  Object.entries({
    0: "01110 10001 10011 10101 11001 10001 01110",
    1: "00100 01100 00100 00100 00100 00100 01110",
    2: "01110 10001 00001 00010 00100 01000 11111",
    3: "11110 00001 00001 01110 00001 00001 11110",
    4: "00010 00110 01010 10010 11111 00010 00010",
    5: "11111 10000 11110 00001 00001 10001 01110",
    6: "00110 01000 10000 11110 10001 10001 01110",
    7: "11111 00001 00010 00100 01000 01000 01000",
    8: "01110 10001 10001 01110 10001 10001 01110",
    9: "01110 10001 10001 01111 00001 00010 01100",
    A: "01110 10001 10001 11111 10001 10001 10001",
    B: "11110 10001 10001 11110 10001 10001 11110",
    C: "01110 10001 10000 10000 10000 10001 01110",
    D: "11100 10010 10001 10001 10001 10010 11100",
    E: "11111 10000 10000 11110 10000 10000 11111",
    F: "11111 10000 10000 11110 10000 10000 10000",
    G: "01110 10001 10000 10111 10001 10001 01111",
    H: "10001 10001 10001 11111 10001 10001 10001",
    I: "01110 00100 00100 00100 00100 00100 01110",
    J: "00111 00010 00010 00010 00010 10010 01100",
    K: "10001 10010 10100 11000 10100 10010 10001",
    L: "10000 10000 10000 10000 10000 10000 11111",
    M: "10001 11011 10101 10101 10001 10001 10001",
    N: "10001 10001 11001 10101 10011 10001 10001",
    O: "01110 10001 10001 10001 10001 10001 01110",
    P: "11110 10001 10001 11110 10000 10000 10000",
    Q: "01110 10001 10001 10001 10101 10010 01101",
    R: "11110 10001 10001 11110 10100 10010 10001",
    S: "01111 10000 10000 01110 00001 00001 11110",
    T: "11111 00100 00100 00100 00100 00100 00100",
    U: "10001 10001 10001 10001 10001 10001 01110",
    V: "10001 10001 10001 10001 10001 01010 00100",
    W: "10001 10001 10001 10101 10101 10101 01010",
    X: "10001 10001 01010 00100 01010 10001 10001",
    Y: "10001 10001 10001 01010 00100 00100 00100",
    Z: "11111 00001 00010 00100 01000 10000 11111",
    "-": "00000 00000 00000 11111 00000 00000 00000",
    ".": "00000 00000 00000 00000 00000 01100 01100",
    " ": "00000 00000 00000 00000 00000 00000 00000",
  }).map(([ch, rows]) => [ch, rows.split(" ").map((r) => parseInt(r, 2))]),
);

/** An RGB pixel buffer with the few shapes the drawings need (no fonts, no SVG: the same bytes everywhere). */
function canvas(w, h) {
  const px = new Uint8Array(w * h * 3);
  const span = (y, xa, xb, [r, g, b]) => {
    if (y < 0 || y >= h) return;
    for (let x = Math.max(0, Math.round(xa)), end = Math.min(w, Math.round(xb)); x < end; x++) {
      const i = (y * w + x) * 3;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
    }
  };
  const rect = (x0, y0, x1, y1, c) => {
    for (let y = Math.max(0, Math.round(Math.min(y0, y1))), end = Math.min(h, Math.round(Math.max(y0, y1))); y < end; y++) span(y, Math.min(x0, x1), Math.max(x0, x1), c);
  };
  const ellipse = (cx, cy, rx, ry, c) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      const d = (y + 0.5 - cy) / ry;
      if (Math.abs(d) <= 1) span(y, cx - rx * Math.sqrt(1 - d * d), cx + rx * Math.sqrt(1 - d * d), c);
    }
  };
  const poly = (points, c) => {
    const ys = points.map((p) => p[1]);
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(h - 1, Math.ceil(Math.max(...ys))); y++) {
      const sy = y + 0.5;
      const xs = [];
      points.forEach(([ax, ay], i) => {
        const [bx, by] = points[(i + 1) % points.length];
        if (ay <= sy !== by <= sy) xs.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
      });
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) span(y, xs[k], xs[k + 1], c);
    }
  };
  const line = (x0, y0, x1, y1, width, c) => {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const nx = (-(y1 - y0) / len) * (width / 2);
    const ny = ((x1 - x0) / len) * (width / 2);
    poly(
      [
        [x0 + nx, y0 + ny],
        [x1 + nx, y1 + ny],
        [x1 - nx, y1 - ny],
        [x0 - nx, y0 - ny],
      ],
      c,
    );
  };
  const gradient = (y0, y1, top, bottom) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
      const t = (y - y0) / Math.max(1, y1 - y0 - 1);
      span(
        y,
        0,
        w,
        top.map((v, i) => Math.round(v + (bottom[i] - v) * t)),
      );
    }
  };
  const darken = (cx, cy, rx, ry, f) => {
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(h - 1, Math.ceil(cy + ry)); y++) {
      const d = (y + 0.5 - cy) / ry;
      if (Math.abs(d) > 1) continue;
      const dx = rx * Math.sqrt(1 - d * d);
      for (let x = Math.max(0, Math.round(cx - dx)); x < Math.min(w, Math.round(cx + dx)); x++) {
        const i = (y * w + x) * 3;
        px[i] *= f;
        px[i + 1] *= f;
        px[i + 2] *= f;
      }
    }
  };
  const text = (s, x, y, c) => {
    [...s].forEach((ch, n) => {
      FONT[ch]?.forEach((row, ry) => {
        for (let bit = 0; bit < 5; bit++) if ((row >> (4 - bit)) & 1) rect(x + n * 6 + bit, y + ry, x + n * 6 + bit + 1, y + ry + 1, c);
      });
    });
  };
  return { w, h, px, rect, ellipse, poly, line, gradient, darken, text };
}

const TIRE = [26, 26, 28];
const HUB = [160, 160, 166];
const STEEL = [96, 98, 104];
const GLASS = [64, 92, 112];
const tone = (c, f) => c.map((v) => Math.max(0, Math.min(255, Math.round(v * f))));
const wheel = (c, x, y, r) => {
  c.ellipse(x, y, r, r, TIRE);
  c.ellipse(x, y, r * 0.45, r * 0.45, HUB);
};

/** Side views by kind, standing on the ground line g at x, scale s. Each returns where the unit-number plate goes. */
const DRAW = {
  trailer(c, x, g, s, col) {
    c.poly(
      [
        [x - 100 * s, g - 38 * s],
        [x - 152 * s, g - 31 * s],
        [x - 100 * s, g - 28 * s],
      ],
      tone(col, 0.7),
    );
    c.rect(x - 158 * s, g - 35 * s, x - 148 * s, g - 28 * s, STEEL);
    c.rect(x - 138 * s, g - 31 * s, x - 134 * s, g - 6 * s, STEEL);
    c.rect(x - 100 * s, g - 40 * s, x + 96 * s, g - 28 * s, col);
    c.rect(x - 100 * s, g - 64 * s, x + 96 * s, g - 58 * s, col);
    for (let k = 0; k < 6; k++) c.rect(x + (-100 + k * 38.4) * s, g - 64 * s, x + (-96 + k * 38.4) * s, g - 40 * s, col);
    c.rect(x + 94 * s, g - 82 * s, x + 101 * s, g - 28 * s, tone(col, 0.8));
    c.ellipse(x, g - 27 * s, 30 * s, 14 * s, tone(col, 0.85));
    wheel(c, x, g - 15 * s, 15 * s);
    return [x - 80 * s, g - 55 * s];
  },
  dump(c, x, g, s, col) {
    c.poly(
      [
        [x - 100 * s, g - 38 * s],
        [x - 150 * s, g - 31 * s],
        [x - 100 * s, g - 28 * s],
      ],
      tone(col, 0.7),
    );
    c.rect(x - 156 * s, g - 35 * s, x - 146 * s, g - 28 * s, STEEL);
    c.rect(x - 102 * s, g - 86 * s, x + 98 * s, g - 30 * s, col);
    c.rect(x - 102 * s, g - 90 * s, x + 98 * s, g - 84 * s, tone(col, 0.75));
    c.rect(x - 60 * s, g - 34 * s, x - 50 * s, g - 22 * s, STEEL);
    wheel(c, x + 10 * s, g - 15 * s, 15 * s);
    wheel(c, x + 46 * s, g - 15 * s, 15 * s);
    return [x - 85 * s, g - 75 * s];
  },
  excavator(c, x, g, s, col) {
    const dark = tone(col, 0.55);
    c.rect(x - 80 * s, g - 24 * s, x + 60 * s, g, TIRE);
    c.ellipse(x - 80 * s, g - 12 * s, 12 * s, 12 * s, TIRE);
    c.ellipse(x + 60 * s, g - 12 * s, 12 * s, 12 * s, TIRE);
    for (let k = 0; k < 5; k++) c.ellipse(x + (-70 + k * 32) * s, g - 12 * s, 6 * s, 6 * s, HUB);
    c.rect(x - 104 * s, g - 22 * s, x - 88 * s, g - 4 * s, col);
    c.rect(x - 62 * s, g - 58 * s, x + 52 * s, g - 26 * s, col);
    c.rect(x - 56 * s, g - 112 * s, x - 50 * s, g - 58 * s, dark);
    c.rect(x - 14 * s, g - 112 * s, x - 8 * s, g - 58 * s, dark);
    c.rect(x - 60 * s, g - 118 * s, x - 4 * s, g - 110 * s, dark);
    c.rect(x - 46 * s, g - 82 * s, x - 22 * s, g - 70 * s, STEEL);
    c.line(x + 20 * s, g - 50 * s, x + 84 * s, g - 118 * s, 12 * s, col);
    c.line(x + 84 * s, g - 118 * s, x + 122 * s, g - 52 * s, 9 * s, col);
    c.poly(
      [
        [x + 112 * s, g - 58 * s],
        [x + 142 * s, g - 42 * s],
        [x + 120 * s, g - 14 * s],
        [x + 104 * s, g - 36 * s],
      ],
      dark,
    );
    return [x - 2 * s, g - 50 * s];
  },
  skid(c, x, g, s, col) {
    c.rect(x - 70 * s, g - 60 * s, x + 50 * s, g - 20 * s, col);
    c.rect(x - 40 * s, g - 110 * s, x + 30 * s, g - 60 * s, tone(col, 0.6));
    c.rect(x - 32 * s, g - 102 * s, x + 22 * s, g - 64 * s, GLASS);
    c.line(x + 40 * s, g - 90 * s, x + 96 * s, g - 40 * s, 10 * s, tone(col, 0.85));
    c.rect(x + 86 * s, g - 46 * s, x + 128 * s, g - 10 * s, STEEL);
    wheel(c, x - 45 * s, g - 18 * s, 18 * s);
    wheel(c, x + 25 * s, g - 18 * s, 18 * s);
    return [x - 64 * s, g - 54 * s];
  },
  generator(c, x, g, s, col) {
    c.rect(x - 70 * s, g - 16 * s, x + 70 * s, g - 6 * s, STEEL);
    c.rect(x - 64 * s, g - 6 * s, x - 54 * s, g, STEEL);
    c.rect(x + 54 * s, g - 6 * s, x + 64 * s, g, STEEL);
    c.rect(x - 64 * s, g - 86 * s, x + 64 * s, g - 16 * s, col);
    for (let k = 0; k < 6; k++) c.rect(x + 10 * s, g - (78 - k * 10) * s, x + 56 * s, g - (74 - k * 10) * s, tone(col, 0.55));
    c.rect(x - 56 * s, g - 78 * s, x - 8 * s, g - 50 * s, tone(col, 0.7));
    return [x - 54 * s, g - 44 * s];
  },
  towable(c, x, g, s, col) {
    c.poly(
      [
        [x - 90 * s, g - 34 * s],
        [x - 140 * s, g - 28 * s],
        [x - 90 * s, g - 26 * s],
      ],
      STEEL,
    );
    c.rect(x - 92 * s, g - 100 * s, x + 92 * s, g - 30 * s, col);
    for (let k = 0; k < 4; k++) c.rect(x + 20 * s, g - (90 - k * 14) * s, x + 84 * s, g - (84 - k * 14) * s, tone(col, 0.6));
    c.rect(x - 84 * s, g - 92 * s, x - 30 * s, g - 60 * s, tone(col, 0.75));
    wheel(c, x, g - 15 * s, 15 * s);
    return [x - 80 * s, g - 52 * s];
  },
  compactor(c, x, g, s, col) {
    c.rect(x - 52 * s, g - 10 * s, x + 42 * s, g, STEEL);
    c.rect(x - 38 * s, g - 50 * s, x + 22 * s, g - 10 * s, col);
    c.ellipse(x - 8 * s, g - 58 * s, 18 * s, 10 * s, tone(col, 0.8));
    c.line(x + 18 * s, g - 30 * s, x + 92 * s, g - 92 * s, 5 * s, TIRE);
    c.rect(x + 84 * s, g - 100 * s, x + 104 * s, g - 92 * s, TIRE);
    return [x - 34 * s, g - 44 * s];
  },
  lift(c, x, g, s, col) {
    c.rect(x - 84 * s, g - 24 * s, x + 84 * s, g - 8 * s, col);
    for (const k of [-64, 64]) wheel(c, x + k * s, g - 8 * s, 8 * s);
    c.line(x - 70 * s, g - 24 * s, x + 70 * s, g - 104 * s, 5 * s, STEEL);
    c.line(x - 70 * s, g - 104 * s, x + 70 * s, g - 24 * s, 5 * s, STEEL);
    c.rect(x - 90 * s, g - 112 * s, x + 90 * s, g - 102 * s, col);
    c.rect(x - 90 * s, g - 140 * s, x - 86 * s, g - 112 * s, STEEL);
    c.rect(x + 86 * s, g - 140 * s, x + 90 * s, g - 112 * s, STEEL);
    c.rect(x - 90 * s, g - 142 * s, x + 90 * s, g - 138 * s, STEEL);
    return [x - 76 * s, g - 22 * s];
  },
  tester(c, x, g, s, col) {
    c.rect(0, g - 40 * s, c.w, g - 30 * s, [150, 110, 70]);
    c.rect(x - 56 * s, g - 100 * s, x + 56 * s, g - 40 * s, col);
    c.rect(x - 48 * s, g - 92 * s, x + 8 * s, g - 62 * s, [210, 220, 200]);
    c.ellipse(x + 30 * s, g - 74 * s, 14 * s, 14 * s, tone(col, 0.5));
    c.line(x - 40 * s, g - 40 * s, x - 70 * s, g - 30 * s, 3 * s, [200, 30, 30]);
    c.line(x - 30 * s, g - 40 * s, x - 50 * s, g - 30 * s, 3 * s, TIRE);
    return [x - 48 * s, g - 56 * s];
  },
};

/** Photos are drawn at 400×300 and scaled up (4× full size, 2× compact), so they stay small and quick to make. */
const SCENE = { w: 400, h: 300 };
const SKIES = [
  [
    [112, 162, 222],
    [206, 226, 244],
  ],
  [
    [168, 174, 184],
    [216, 219, 224],
  ],
  [
    [92, 112, 162],
    [238, 192, 150],
  ],
];

/** One photo: a yard (or a plain backdrop for a model photo), the machine, and its unit-number plate. */
function paintScene(p, rng) {
  const c = canvas(SCENE.w, SCENE.h);
  const horizon = Math.round(SCENE.h * (0.5 + rng.next() * 0.08));
  const [top, bottom] = p.modelPhoto
    ? [
        [228, 230, 234],
        [246, 246, 247],
      ]
    : rng.pick(SKIES);
  c.gradient(0, horizon, top, bottom);
  c.gradient(horizon, SCENE.h, p.modelPhoto ? [200, 200, 196] : [160, 150, 134], p.modelPhoto ? [176, 176, 172] : [116, 108, 96]);
  if (!p.modelPhoto) {
    const shed = rng.int(-60, 260);
    c.rect(shed, horizon - rng.int(28, 50), shed + rng.int(90, 160), horizon, [150, 154, 160]);
    for (let x = rng.int(0, 12); x < SCENE.w; x += 14) c.rect(x, horizon - 12, x + 2, horizon, [110, 110, 104]);
    c.rect(0, horizon - 10, SCENE.w, horizon - 9, [120, 120, 114]);
  }
  const s = p.modelPhoto ? 1 : 0.86 + rng.next() * 0.26;
  const x = SCENE.w / 2 + (p.modelPhoto ? 0 : rng.int(-34, 34));
  const g = Math.round(SCENE.h * 0.82 + (p.modelPhoto ? 0 : rng.int(-8, 8)));
  c.darken(x, g, 124 * s, 9 * s, 0.72);
  const [px, py] = DRAW[p.kind](c, x, g, s, p.color);
  if (p.plate) {
    const text = [...p.plate.normalize("NFKC").toUpperCase()].filter((ch) => FONT[ch]).join("");
    const w = text.length * 6 + 3;
    c.rect(px - 1, py - 1, px + w + 1, py + 12, [24, 24, 24]);
    c.rect(px, py, px + w, py + 11, [246, 246, 240]);
    c.text(text, Math.round(px) + 2, Math.round(py) + 2, [16, 16, 16]);
  }
  return c;
}

/** Turn the pixels 90° counter-clockwise: stored that way, EXIF orientation 6 turns them upright again. */
function rotateCcw(px, w, h) {
  const out = new Uint8Array(px.length);
  for (let y2 = 0; y2 < w; y2++) {
    for (let x2 = 0; x2 < h; x2++) {
      const from = (x2 * w + (w - 1 - y2)) * 3;
      const to = (y2 * h + x2) * 3;
      out[to] = px[from];
      out[to + 1] = px[from + 1];
      out[to + 2] = px[from + 2];
    }
  }
  return { px: out, w: h, h: w };
}

async function photoJpeg(p, o) {
  const rng = prng(o.seed, `photo:${p.rel}`);
  const scene = paintScene(p, rng);
  const { px, w, h } = p.orientation === 6 ? rotateCcw(scene.px, scene.w, scene.h) : scene;
  const f = o.compact ? 2 : 4;
  const two = (n) => String(n).padStart(2, "0");
  const taken = `2026:${two(rng.int(1, 11))}:${two(rng.int(1, 28))} ${two(rng.int(7, 18))}:${two(rng.int(0, 59))}:${two(rng.int(0, 59))}`;
  let image = sharp(Buffer.from(px.buffer, px.byteOffset, px.byteLength), { raw: { width: w, height: h, channels: 3 } })
    .resize(w * f, h * f, { kernel: "linear" })
    .withExif({ IFD0: { Make: "Synthetic", Model: "DemoCam 1", Software: "Mulemark synthetic generator", DateTime: taken, ImageDescription: "Synthetic test photo, not a real machine" } });
  if (p.orientation === 6) image = image.withMetadata({ orientation: 6 });
  return image.jpeg({ quality: o.compact ? 60 : 80 }).toBuffer();
}

/** A wordless logo in the brand color. */
async function logoPng(hex) {
  const col = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const c = canvas(480, 160);
  c.rect(0, 0, 480, 160, [255, 255, 255]);
  c.ellipse(80, 80, 56, 56, col);
  c.ellipse(80, 80, 30, 30, [255, 255, 255]);
  c.rect(160, 52, 440, 72, col);
  c.rect(160, 88, 380, 108, tone(col, 0.7));
  return sharp(Buffer.from(c.px.buffer), { raw: { width: 480, height: 160, channels: 3 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

// ------------------------------------------------------------------------------------------------ documents

const DOC_TEXT = {
  manual: {
    title: "Operator's manual",
    sections: [
      ["Safety", ["Read this guide before you use the machine.", "Keep bystanders clear of the work area.", "Wear gloves, boots and eye protection.", "Never leave the machine running unattended.", "Stop and call the rental counter if anything looks damaged."]],
      ["Before you start", ["Walk around the machine and look for leaks or loose parts.", "Check the fluid levels on the sight gauges.", "Make sure every guard and cover is in place.", "Test the lights and the horn where fitted."]],
      ["Controls", ["Find the stop control before you start.", "Move the controls slowly until you know how the machine responds.", "Keep both hands on the controls while the machine moves."]],
      ["Daily checks", ["Tires or tracks: no cuts, correct pressure or tension.", "Fasteners: nothing missing or loose.", "Hitch and safety chains: secure, with the pin in place."]],
      ["Returning it", ["Clean off mud and debris.", "Report any damage, however small, at the counter.", "Bring back every accessory that went out with it."]],
    ],
  },
  quick: {
    title: "Quick start",
    sections: [
      ["Quick start", ["Check the tag page for this unit's own notes.", "Walk around it before you leave the yard.", "Call us if anything looks wrong."]],
      ["Returning it", ["Clean it, refuel it, and bring back every accessory.", "Use the Report button on the tag page for any damage."]],
    ],
  },
  checklist: { title: "Yard checklist", sections: [["Yard checklist", ["Lights work", "Tires inflated", "Straps rolled up and stowed", "Deck swept", "Damage noted on the ticket"]]] },
};

/** A synthetic PDF: a title page naming the make and model (and saying it isn't real), then plain numbered sections. */
async function pdfBytes(doc) {
  // --concierge's wrong manual is drawn as the other model's (its title page and footer name that model).
  const m = doc.drawnAs ?? doc.model;
  const text = DOC_TEXT[doc.type];
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(`${m.make} ${m.number} ${text.title.toLowerCase()} (synthetic test document)`);
  pdf.setSubject("Synthetic test document for Mulemark onboarding tests. Not a real manual.");
  pdf.setAuthor(doc.type === "manual" ? `${m.make} (synthetic)` : "Synthetic customer");
  pdf.setCreator("scripts/onboarding/synthetic.mjs");
  pdf.setProducer("pdf-lib");
  pdf.setCreationDate(FIXED);
  pdf.setModificationDate(FIXED);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.1);
  const grey = rgb(0.4, 0.4, 0.4);
  const footer = (page, n) => page.drawText(`Synthetic test document - ${m.make} ${m.number} - page ${n} of ${doc.pages}`, { x: 54, y: 36, size: 8, font: regular, color: grey });
  const cover = pdf.addPage([612, 792]);
  cover.drawRectangle({ x: 0, y: 742, width: 612, height: 50, color: rgb(...m.color.map((v) => v / 255)) });
  cover.drawText(m.make, { x: 54, y: 660, size: 28, font: bold, color: ink });
  cover.drawText(m.number, { x: 54, y: 610, size: 44, font: bold, color: ink });
  cover.drawText(text.title, { x: 54, y: 570, size: 20, font: regular, color: ink });
  if (m.version) cover.drawText(m.version, { x: 54, y: 546, size: 13, font: regular, color: grey });
  cover.drawRectangle({ x: 54, y: 400, width: 504, height: 96, borderColor: grey, borderWidth: 1 });
  cover.drawText("SYNTHETIC TEST DOCUMENT", { x: 72, y: 466, size: 16, font: bold, color: ink });
  cover.drawText("Generated for Mulemark onboarding tests. Not a real manual:", { x: 72, y: 440, size: 11, font: regular, color: ink });
  cover.drawText("never use it to operate, load or service equipment.", { x: 72, y: 424, size: 11, font: regular, color: ink });
  footer(cover, 1);
  for (let n = 2; n <= doc.pages; n++) {
    const [heading, lines] = text.sections[(n - 2) % text.sections.length];
    const page = pdf.addPage([612, 792]);
    page.drawText(`${n - 1}. ${heading}`, { x: 54, y: 720, size: 18, font: bold, color: ink });
    lines.forEach((line, i) => page.drawText(`- ${line}`, { x: 54, y: 684 - i * 20, size: 11, font: regular, color: ink }));
    footer(page, n);
  }
  return Buffer.from(await pdf.save());
}

// ------------------------------------------------------------------------------------------------ the workbook bomb

function dosDateTime(date) {
  const d = new Date(date);
  return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2), day: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() };
}

/** A ZIP from [{ name, crc, size, body }] (deflated bodies), with each entry's declared size taken as given. */
function zipOf(entries) {
  const { time, day } = dosDateTime(FIXED);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(e.crc, 14);
    local.writeUInt32LE(e.body.length, 18);
    local.writeUInt32LE(e.size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(e.crc, 16);
    central.writeUInt32LE(e.body.length, 20);
    central.writeUInt32LE(e.size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, e.body);
    centrals.push(central, name);
    offset += local.length + name.length + e.body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * An .xlsx-shaped ZIP whose sheet declares declaredBytes but inflates to chunks × chunkBytes of spaces. One chunk is
 * deflated once with a sync flush (byte-aligned, no final block, no reference outside itself) and repeated, so the
 * inflated bytes never exist in memory; the CRC is computed chunk by chunk and is correct for the real content.
 */
export function buildWorkbookBomb({ declaredBytes = BOMB.declaredBytes, chunkBytes = BOMB.chunkBytes, chunks = BOMB.chunks } = {}) {
  const xml = (s) => Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`, "utf8");
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
  const officeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const parts = [
    {
      name: "[Content_Types].xml",
      data: xml(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      ),
    },
    { name: "_rels/.rels", data: xml(`<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${officeRel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: "xl/workbook.xml", data: xml(`<workbook xmlns="${main}" xmlns:r="${officeRel}"><sheets><sheet name="Equipment" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: "xl/_rels/workbook.xml.rels", data: xml(`<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${officeRel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`) },
  ];
  const head = xml(`<worksheet xmlns="${main}"><sheetData>`);
  const tail = Buffer.from("</sheetData></worksheet>", "utf8");
  const filler = Buffer.alloc(chunkBytes, 0x20);
  const open = { level: 9, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  const block = zlib.deflateRawSync(filler, open);
  const body = Buffer.concat([zlib.deflateRawSync(head, open), ...Array.from({ length: chunks }, () => block), zlib.deflateRawSync(tail, { level: 9 })]);
  let crc = zlib.crc32(head);
  for (let i = 0; i < chunks; i++) crc = zlib.crc32(filler, crc);
  crc = zlib.crc32(tail, crc);
  const entries = [
    ...parts.map((p) => ({ name: p.name, crc: zlib.crc32(p.data) >>> 0, size: p.data.length, body: zlib.deflateRawSync(p.data, { level: 9 }) })),
    { name: BOMB.part, crc: crc >>> 0, size: declaredBytes, body },
  ];
  return { bytes: zipOf(entries), declaredBytes, inflatedBytes: head.length + chunks * chunkBytes + tail.length, compressedBytes: body.length };
}

// ------------------------------------------------------------------------------------------------ the batch

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

/** Where a path really is (junctions and links resolved), even when its last folders don't exist yet. */
function realLocation(p) {
  const rest = [];
  let at = path.resolve(p);
  for (;;) {
    try {
      return path.join(realpathSync.native(at), ...rest.reverse());
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(p);
      rest.push(path.basename(at));
      at = parent;
    }
  }
}

/** The output folder: absolute, and outside the repository, OneDrive and the real customer folder. */
export function assertSafeOut(out) {
  const example = path.join(os.tmpdir(), "mulemark-synthetic");
  if (typeof out !== "string" || !out.trim()) throw new Error(`Give --out=<absolute folder>, outside the repository and OneDrive, e.g. --out=${example}`);
  if (!path.isAbsolute(out)) throw new Error(`--out must be an absolute folder, e.g. ${example} (got "${out}").`);
  const resolved = path.resolve(out);
  const both = (p) => [path.resolve(p), realLocation(p)];
  const repo = both(REPO);
  const oneDrive = ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"].map((k) => process.env[k]).filter(Boolean).flatMap(both);
  const customers = both(PATHS.privateRoot);
  for (const p of [resolved, realLocation(resolved)]) {
    if (repo.some((r) => isInside(p, r))) throw new Error(`Refusing to write a synthetic package inside the repository (${p}). Use a folder outside it, e.g. ${example}`);
    if (oneDrive.some((r) => isInside(p, r)) || p.split(/[\\/]+/).some((part) => /^onedrive/i.test(part))) throw new Error(`Refusing to write inside OneDrive (${p}): it syncs every file. Use a local folder, e.g. ${example}`);
    if (customers.some((r) => isInside(p, r))) throw new Error(`Refusing to put synthetic customers in the real customer folder (${p}). Use another folder; the kit's commands take --root <folder>.`);
  }
  return resolved;
}

/** Every file under dir as { rel (forward slashes), size }, in code-point order. */
async function listFiles(dir) {
  const out = [];
  const walk = async (d) => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push({ rel: path.relative(dir, full).split(path.sep).join("/"), size: (await stat(full)).size });
    }
  };
  await walk(dir);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

async function runPool(items, size, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

/** JSON with bidi controls escaped, so a hostile name stays data and never reorders a terminal line. */
export function summaryJson(summary) {
  const json = JSON.stringify(summary, null, 2).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
  return `${json}\n`;
}

/**
 * Write one synthetic package into <out>\<company slug>\batch-1\. Returns { batchDir, summary }:
 * summary = { company, assets, models, shape, dirty, seed, list, prepared, injected, files: { total, bytes, photos, pdfs,
 * exif_orientation_6 } }. photos counts every JPEG (machines' and models'), pdfs the model documents, bytes everything
 * in the batch folder but the summary file itself.
 */
export async function generateBatch(options = {}) {
  const o = normalizeOptions(options);
  const out = assertSafeOut(o.out);
  const plan = planBatch(o);
  const target = path.join(companyDir(o.company, out), "batch-1");
  if (await exists(target)) throw new Error(`${target} already exists. Use an empty --out folder, or another --company.`);
  await mkdir(out, { recursive: true });
  const { dir } = await startBatch(o.company, { root: out });
  if (!o.toSend) await rm(path.join(dir, "to-send"), { recursive: true, force: true });
  const put = async (rel, bytes) => {
    const file = path.join(dir, ...rel.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  };

  await put(WORKBOOK, await buildIntakeWorkbook({ variant: "prefill", data: workbookData(plan), banner: prefillBanner(plan.listFile) }));
  await put(`inbox/${plan.listFile}`, o.list === "csv" ? listCsv(plan) : await listXlsx(plan));
  await put("prepared.json", `${JSON.stringify(plan.prepared, null, 2)}\n`);
  await put(`inbox/Company/${plan.company["company.logo_file"]}`, await logoPng(plan.company["company.brand_color"]));
  for (const doc of plan.docs) await put(doc.rel, await pdfBytes(doc));
  const hostile = plan.injected.find((x) => x.kind === "bidi-file-name");
  await runPool([...plan.modelPhotos, ...plan.photos], 6, async (p) => {
    const bytes = await photoJpeg(p, o);
    if (!p.hostile) return put(p.rel, bytes);
    try {
      await put(p.rel, bytes);
      hostile.created = true;
    } catch (error) {
      Object.assign(hostile, { created: false, refused: `The file system refused the name (${error.code ?? error.message}).` });
    }
  });
  const bomb = plan.injected.find((x) => x.kind === "zip-bomb" && x.created === null);
  if (bomb) {
    const b = buildWorkbookBomb();
    await put(bomb.path, b.bytes);
    Object.assign(bomb, { created: true, bytes: b.bytes.length, part: BOMB.part, declared_bytes: b.declaredBytes, inflates_to_bytes: b.inflatedBytes });
  }

  const files = await listFiles(dir);
  const kept = (p) => !p.hostile || hostile?.created;
  const summary = {
    generator: "scripts/onboarding/synthetic.mjs",
    company: o.company,
    assets: o.assets,
    models: plan.models.length,
    shape: o.shape,
    dirty: o.dirty,
    ...(o.concierge ? { concierge: true } : {}),
    seed: o.seed,
    list: { format: o.list, file: `inbox/${plan.listFile}` },
    prepared: plan.prepared.map((p) => p.model_name),
    injected: plan.injected,
    files: {
      total: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      photos: files.filter((f) => /^inbox\/(Photos|Model documents)\/.+\.jpe?g$/i.test(f.rel)).length,
      pdfs: files.filter((f) => /^inbox\/Model documents\/.+\.pdf$/i.test(f.rel)).length,
      exif_orientation_6: plan.photos.filter((p) => p.orientation === 6 && kept(p)).length,
    },
  };
  await writeFile(path.join(dir, SUMMARY_FILE), summaryJson(summary));
  return { batchDir: dir, summary };
}

/** Rewrite the committed fixtures (or write them into another folder): each is generated outside the repo, then copied. */
export async function writeFixtures({ dir = FIXTURES_DIR } = {}) {
  const written = [];
  for (const { name, ...spec } of FIXTURES) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "mulemark-synthetic-fixture-"));
    try {
      const { summary } = await generateBatch({ ...spec, ...FIXTURE_OPTIONS, out: tmp });
      const dest = path.join(dir, name);
      await rm(dest, { recursive: true, force: true });
      await cp(tmp, dest, { recursive: true });
      written.push({ name, dest, summary });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  return written;
}

// ------------------------------------------------------------------------------------------------ command line

const USAGE = [
  'Usage: node scripts/onboarding/synthetic.mjs --out=<absolute folder> [--company="Synthetic Rentals 25"] --assets=25|100|250',
  "         --shape=reuse|many [--dirty | --concierge] [--seed=<n>] [--list=csv|xlsx] [--no-bomb] [--compact]",
  "       node scripts/onboarding/synthetic.mjs --fixtures",
].join("\n");
const FLAGS = new Set(["dirty", "concierge", "no-bomb", "compact", "fixtures", "help"]);
const VALUES = new Set(["out", "company", "assets", "shape", "seed", "list"]);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    if (!m || (!FLAGS.has(m[1]) && !VALUES.has(m[1]))) throw new Error(`Unknown argument "${a}".\n${USAGE}`);
    if (FLAGS.has(m[1])) out[m[1]] = true;
    else out[m[1]] = m[2] ?? argv[++i];
  }
  return out;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.help) return console.log(USAGE);
  const started = performance.now();
  if (a.fixtures) {
    for (const f of await writeFixtures()) console.log(`${f.name}: ${f.summary.files.total} files, ${f.summary.files.bytes} bytes, ${f.summary.injected.length} injected → ${f.dest}`);
    return;
  }
  if (!a.out) throw new Error(`--out is required.\n${USAGE}`);
  const { batchDir, summary } = await generateBatch({ out: a.out, company: a.company, assets: a.assets, shape: a.shape, seed: a.seed, list: a.list, dirty: a.dirty === true, concierge: a.concierge === true, bomb: a["no-bomb"] ? false : undefined, compact: a.compact === true });
  console.log(summaryJson(summary).trimEnd());
  console.log(`Wrote ${summary.files.total} files (${(summary.files.bytes / 1e6).toFixed(1)} MB) to ${batchDir} in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
  console.log(`Check it with the kit: npm.cmd run onboard:check -- "${summary.company}" --root "${path.resolve(a.out)}"`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
