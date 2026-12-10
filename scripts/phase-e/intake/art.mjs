/**
 * Engineering Phase E3 — original drawings for the customer's one-page sheets (kit 2.0's "what to expect"; kit 2.1
 * adds photos and files, staff scanning and putting the tags on).
 *
 * Drawn from the E2A drawing kit (scripts/phase-e/packs/pictogram-kit.mjs), so they share its look and its text rule:
 * numbers and symbols only, never words (the kit refuses anything else at draw time). The words that go with each
 * drawing live in the documents, next to it. Every drawing has a title and a description for screen readers.
 */
import sharp from "sharp";

import { C, arrow, book, camera, circle, cross, excavator, eye, keyGlyph, label, line, padlock, path, rect, svgDocument, tick } from "../packs/pictogram-kit.mjs";

/** A spreadsheet page with a dark header band and grid lines. */
function sheet(x, y, w, h) {
  const parts = [rect(x, y, w, h, { fill: C.paper, sw: 4, rx: 4 }), rect(x, y, w, h * 0.16, { fill: C.dark, sw: 4, rx: 4 })];
  for (let i = 1; i <= 4; i++) parts.push(line(x + 4, y + h * 0.16 + (i * h * 0.84) / 5, x + w - 4, y + h * 0.16 + (i * h * 0.84) / 5, { stroke: C.steel, sw: 2.5 }));
  parts.push(line(x + w * 0.38, y + h * 0.16, x + w * 0.38, y + h - 3, { stroke: C.steel, sw: 2.5 }));
  return parts.join("");
}

/** A metal asset tag: rounded plate, a ring hole and QR-like modules. */
function assetTag(cx, cy, s = 1) {
  const w = 150 * s;
  const h = 92 * s;
  const x = cx - w / 2;
  const y = cy - h / 2;
  const parts = [rect(x, y, w, h, { fill: C.steel, sw: 4 * s, rx: 14 * s }), circle(x + 24 * s, cy, 10 * s, { fill: C.paper, sw: 4 * s })];
  const qx = x + 58 * s;
  const qy = y + 14 * s;
  const m = 8 * s;
  const finder = (fx, fy) => rect(fx, fy, 3 * m, 3 * m, { fill: C.ink, stroke: "none" }) + rect(fx + m * 0.6, fy + m * 0.6, m * 1.8, m * 1.8, { fill: C.steel, stroke: "none" }) + rect(fx + m, fy + m, m, m, { fill: C.ink, stroke: "none" });
  parts.push(rect(qx - 3 * s, qy - 3 * s, 8 * m + 6 * s, 8 * m + 6 * s, { fill: C.paper, stroke: "none", rx: 3 * s }));
  parts.push(finder(qx, qy), finder(qx + 5 * m, qy), finder(qx, qy + 5 * m));
  for (const [i, j] of [[4, 0], [4, 2], [3, 4], [5, 4], [6, 5], [4, 6], [7, 7], [5, 7], [7, 3], [6, 6]]) parts.push(rect(qx + i * m, qy + j * m, m, m, { fill: C.ink, stroke: "none" }));
  return parts.join("");
}

/** A phone body with its screen; returns the screen box too, for whatever is drawn on it. */
function phone(cx, cy, s = 1) {
  const w = 76 * s;
  const h = 136 * s;
  const x = cx - w / 2;
  const y = cy - h / 2;
  const screen = { x: x + 7 * s, y: y + 14 * s, w: w - 14 * s, h: h - 28 * s };
  return { svg: rect(x, y, w, h, { fill: C.dark, sw: 4 * s, rx: 12 * s }) + rect(screen.x, screen.y, screen.w, screen.h, { fill: C.paper, sw: 2.5 * s, rx: 4 * s }), screen };
}

/** A phone showing an equipment page: photo block, text lines and a button. */
function phonePage(cx, cy, s = 1) {
  const { svg } = phone(cx, cy, s);
  const x = cx - 38 * s;
  const y = cy - 68 * s;
  const w = 76 * s;
  return [
    svg,
    rect(x + 13 * s, y + 21 * s, w - 26 * s, 30 * s, { fill: C.body2, stroke: "none", rx: 3 * s }),
    line(x + 14 * s, y + 63 * s, x + w - 14 * s, y + 63 * s, { stroke: C.steel, sw: 4 * s }),
    line(x + 14 * s, y + 75 * s, x + w - 24 * s, y + 75 * s, { stroke: C.steel, sw: 4 * s }),
    line(x + 14 * s, y + 87 * s, x + w - 18 * s, y + 87 * s, { stroke: C.steel, sw: 4 * s }),
    rect(x + 14 * s, y + 97 * s, w - 28 * s, 12 * s, { fill: C.action, stroke: "none", rx: 4 * s }),
  ].join("");
}

/** Sound waves: two arcs opening to the upper right of (cx, cy), for "a call". */
function waves(cx, cy, s = 1) {
  return [16, 28].map((r) => path(`M${cx + r * s * 0.2} ${cy - r * s} A${r * s} ${r * s} 0 0 1 ${cx + r * s} ${cy - r * s * 0.2}`, { stroke: C.action, sw: 5 * s })).join("");
}

/** An envelope: body and flap. */
function envelope(cx, cy, s = 1) {
  const w = 96 * s;
  const h = 64 * s;
  const x = cx - w / 2;
  const y = cy - h / 2;
  return rect(x, y, w, h, { fill: C.paper, sw: 4 * s, rx: 5 * s }) + path(`M${x + 4 * s} ${y + 6 * s} L${cx} ${cy + 6 * s} L${x + w - 4 * s} ${y + 6 * s}`, { stroke: C.ink, sw: 4 * s });
}

/** A document page with text lines. */
function page(x, y, w, h, lines = 4) {
  const parts = [rect(x, y, w, h, { fill: C.paper, sw: 4, rx: 4 })];
  for (let i = 0; i < lines; i++) parts.push(line(x + 12, y + 20 + i * 16, x + w - 12 - (i % 2) * 14, y + 20 + i * 16, { stroke: C.steel, sw: 4 }));
  return parts.join("");
}

/** Head and shoulders, for "no renter details". */
function headAndShoulders(cx, cy) {
  return circle(cx, cy - 26, 24, { fill: C.body2, sw: 4 }) + path(`M${cx - 52} ${cy + 46} Q${cx - 48} ${cy + 4} ${cx} ${cy + 4} Q${cx + 48} ${cy + 4} ${cx + 52} ${cy + 46} Z`, { fill: C.body2, sw: 4 });
}

/** An ID-style card: photo box and lines, for "no ID documents". */
function idCard(cx, cy) {
  return [
    rect(cx - 70, cy - 44, 140, 88, { fill: C.paper, sw: 4, rx: 8 }),
    rect(cx - 58, cy - 30, 40, 50, { fill: C.body2, sw: 3, rx: 3 }),
    circle(cx - 38, cy - 12, 9, { fill: C.steel, stroke: "none" }),
    line(cx - 8, cy - 22, cx + 56, cy - 22, { stroke: C.steel, sw: 4 }),
    line(cx - 8, cy - 6, cx + 46, cy - 6, { stroke: C.steel, sw: 4 }),
    line(cx - 8, cy + 10, cx + 52, cy + 10, { stroke: C.steel, sw: 4 }),
  ].join("");
}

/** Camera viewfinder corners around a box. */
function viewfinder(x, y, w, h, len = 18) {
  const c = (d) => path(d, { stroke: C.ink, sw: 5 });
  return [
    c(`M${x} ${y + len} L${x} ${y} L${x + len} ${y}`),
    c(`M${x + w - len} ${y} L${x + w} ${y} L${x + w} ${y + len}`),
    c(`M${x} ${y + h - len} L${x} ${y + h} L${x + len} ${y + h}`),
    c(`M${x + w - len} ${y + h} L${x + w} ${y + h} L${x + w} ${y + h - len}`),
  ].join("");
}

/** A sun, for "daylight". */
function sun(cx, cy, r = 13) {
  const rays = [];
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI * i) / 4;
    rays.push(line(cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5), cx + Math.cos(a) * (r + 12), cy + Math.sin(a) * (r + 12), { stroke: C.amber, sw: 4 }));
  }
  return circle(cx, cy, r, { fill: C.caution, stroke: C.amber, sw: 3 }) + rays.join("");
}

/** A clipboard with a ticked checklist. */
function clipboard(cx, cy, s = 1) {
  const w = 84 * s;
  const h = 108 * s;
  const x = cx - w / 2;
  const y = cy - h / 2;
  const parts = [rect(x, y, w, h, { fill: C.body2, sw: 4 * s, rx: 6 * s }), rect(x + 8 * s, y + 12 * s, w - 16 * s, h - 20 * s, { fill: C.paper, sw: 3 * s, rx: 3 * s }), rect(cx - 18 * s, y - 6 * s, 36 * s, 16 * s, { fill: C.dark, sw: 3 * s, rx: 4 * s })];
  for (let i = 0; i < 3; i++) {
    const ly = y + 32 * s + i * 24 * s;
    parts.push(path(`M${x + 16 * s} ${ly} l${5 * s} ${6 * s} l${10 * s} ${-12 * s}`, { stroke: C.go, sw: 4 * s }));
    parts.push(line(x + 38 * s, ly, x + w - 16 * s, ly, { stroke: C.steel, sw: 4 * s }));
  }
  return parts.join("");
}

/** A chain link, for "a share link". */
function chainLink(cx, cy, s = 1) {
  return (
    `<g transform="rotate(-35 ${cx} ${cy})">` +
    rect(cx - 34 * s, cy - 11 * s, 40 * s, 22 * s, { fill: "none", stroke: C.action, sw: 6 * s, rx: 11 * s }) +
    rect(cx - 6 * s, cy - 11 * s, 40 * s, 22 * s, { fill: "none", stroke: C.action, sw: 6 * s, rx: 11 * s }) +
    `</g>`
  );
}

/** A photo print: frame, a sky, ground and a small machine. */
function photoPrint(x, y, w, h) {
  return [
    rect(x, y, w, h, { fill: C.paper, sw: 4, rx: 4 }),
    rect(x + 8, y + 8, w - 16, h - 16, { fill: C.sky, stroke: "none" }),
    rect(x + 8, y + h - 30, w - 16, 22, { fill: C.soil, stroke: "none" }),
    `<g transform="translate(${x + w / 2 - 12} ${y + h - 30}) scale(0.32)">${excavator(0, 0, { scale: 1 })}</g>`,
  ].join("");
}

/** Scan lines from a phone towards a tag. */
function scanBeam(x1, y1, x2, y2) {
  return [-14, 0, 14].map((d) => line(x1, y1 + d, x2, y2 + d * 1.6, { stroke: C.action, sw: 3, dash: "6 6" })).join("");
}

/** A machine's side panel with a tag fixed on it. */
function panelWithTag(x, y, w, h, tagScale = 0.6) {
  const parts = [rect(x, y, w, h, { fill: C.caution, sw: 4, rx: 8 })];
  for (const [rx, ry] of [[x + 12, y + 12], [x + w - 12, y + 12], [x + 12, y + h - 12], [x + w - 12, y + h - 12]]) parts.push(circle(rx, ry, 4, { fill: C.dark, stroke: "none" }));
  parts.push(assetTag(x + w / 2, y + h / 2, tagScale));
  return parts.join("");
}

export const ART = {
  "step-call": {
    title: "Call and list",
    desc: "A phone with sound waves next to a spreadsheet: a short call, and your equipment list as your software exports it.",
    width: 240,
    height: 200,
    body: () => sheet(18, 50, 96, 118) + phone(168, 110, 0.95).svg + waves(206, 46, 1),
  },
  "step-prepare": {
    title: "We build",
    desc: "A manual, an arrow and a phone page: Mulemark turns your rules and the maker's manual into your equipment pages.",
    width: 240,
    height: 200,
    body: () => book(52, 104, 1.5) + arrow(84, 104, 128, 104, { sw: 7, head: 16 }) + phonePage(178, 104, 1),
  },
  "step-preview": {
    title: "Check",
    desc: "A phone showing an equipment page, and an eye: you check every page on your phone.",
    width: 240,
    height: 200,
    body: () => phonePage(98, 104, 1.15) + eye(184, 70, 1.4),
  },
  "step-approve": {
    title: "Approve",
    desc: "A page with a large green tick: you approve the exact version you saw.",
    width: 240,
    height: 200,
    body: () => page(46, 34, 118, 140, 5) + tick(166, 146, 34),
  },
  "step-tags": {
    title: "Tags",
    desc: "A metal tag with a punched hole and a QR code: tags are made for the approved equipment.",
    width: 240,
    height: 200,
    body: () => assetTag(120, 100, 1.2),
  },
  "photo-phone": {
    title: "Photos from a phone",
    desc: "A phone with a camera on its screen: add photos of your machines from your phone, any time.",
    width: 160,
    height: 130,
    body: () => {
      const p = phone(80, 66, 0.82);
      return p.svg + camera(80, 68, 0.95);
    },
  },
  "manual-email": {
    title: "Manuals by email",
    desc: "A manual and an envelope with an arrow between them: email us any manuals or instructions of your own.",
    width: 160,
    height: 130,
    body: () => book(38, 66, 1.2) + arrow(62, 66, 84, 66, { sw: 5, head: 11 }) + envelope(120, 66, 0.62),
  },
  "no-password": {
    title: "No passwords",
    desc: "A padlock and a key with a red cross: don't send passwords or sign-in details.",
    width: 160,
    height: 130,
    body: () => padlock(64, 72, 1.8) + keyGlyph(112, 66, 1.1) + cross(136, 108, 16),
  },
  "no-card": {
    title: "No card or bank details",
    desc: "A payment card with a red cross: don't send card or bank details.",
    width: 160,
    height: 130,
    body: () => rect(26, 32, 104, 66, { fill: C.body2, sw: 4, rx: 8 }) + rect(26, 46, 104, 12, { fill: C.dark, stroke: "none" }) + rect(38, 70, 26, 16, { fill: "#F3D98B", sw: 2.5, rx: 3 }) + cross(136, 108, 16),
  },
  "no-id": {
    title: "No ID documents",
    desc: "An ID card with a red cross: don't send ID documents.",
    width: 160,
    height: 130,
    body: () => `<g transform="translate(-36 -20) scale(0.95)">${idCard(116, 96)}</g>` + cross(136, 108, 16),
  },
  "no-renter": {
    title: "No renter details",
    desc: "A person with a red cross: don't send renter names or contact details.",
    width: 160,
    height: 130,
    body: () => `<g transform="translate(-42 -14) scale(0.9)">${headAndShoulders(116, 90)}</g>` + cross(136, 108, 16),
  },
  "no-contract": {
    title: "No rental contracts",
    desc: "A page with a signature line and a red cross: don't send rental contracts.",
    width: 160,
    height: 130,
    body: () => page(40, 14, 76, 98, 3) + path("M54 92 q8 -10 14 0 t14 0 t14 -2", { stroke: C.action, sw: 3 }) + cross(136, 108, 16),
  },

  // ---------------------------------------------------------------------------------------- photos and files (2.1)
  "photo-whole-machine": {
    title: "The whole machine, in daylight",
    desc: "A camera viewfinder framing a whole machine, with the sun above and a green tick: one machine per photo, all of it in view, in daylight.",
    width: 240,
    height: 200,
    body: () => viewfinder(30, 44, 180, 124) + `<g transform="translate(94 152) scale(0.55)">${excavator(0, 0, { scale: 1 })}</g>` + sun(206, 26, 10) + tick(212, 174, 18),
  },
  "photo-name-code": {
    title: "Name the photo with its unit number",
    desc: "A photo of a machine above a file name tag that reads 00412: name each photo with the machine's unit number.",
    width: 240,
    height: 200,
    body: () => photoPrint(56, 18, 128, 104) + rect(54, 138, 132, 40, { fill: C.paper, sw: 4, rx: 8 }) + label(120, 167, "00412", { size: 24, halo: false }),
  },
  "manual-pages-phone": {
    title: "Manuals as a file or photos of the pages",
    desc: "An open manual's pages and a phone with a camera: send the manual as a PDF, or phone photos of its pages.",
    width: 240,
    height: 200,
    body: () => page(18, 40, 68, 96, 5) + page(84, 40, 68, 96, 5) + (() => {
      const p = phone(190, 100, 0.8);
      return p.svg + camera(190, 100, 0.8);
    })(),
  },
  "share-link": {
    title: "Email it, or a share link",
    desc: "An envelope and a chain link: email the files, or send a share link for big files.",
    width: 240,
    height: 200,
    body: () => envelope(78, 100, 1.1) + chainLink(178, 100, 1.1),
  },

  // ---------------------------------------------------------------------------------------- staff scanning (2.1)
  "scan-tag": {
    title: "Scan the tag",
    desc: "A phone pointed at a metal QR tag, with dashed lines between them: point the phone's camera at the tag.",
    width: 240,
    height: 200,
    body: () => {
      const p = phone(190, 100, 0.95);
      const { x, y, w, h } = p.screen;
      return assetTag(64, 100, 0.72) + scanBeam(118, 100, 158, 100) + p.svg + viewfinder(x + 10, y + 26, w - 20, h - 52, 9);
    },
  },
  "page-opens": {
    title: "The machine's page opens",
    desc: "A small tag with an arrow to a phone showing an equipment page: the machine's page opens.",
    width: 240,
    height: 200,
    body: () => assetTag(52, 100, 0.48) + arrow(94, 100, 128, 100, { sw: 6, head: 13 }) + phonePage(178, 100, 1.1),
  },
  "staff-link": {
    title: "Open the staff workflow",
    desc: "A phone showing an equipment page with a dashed button at the top, and an arrow pointing to it: signed-in staff tap the staff workflow button.",
    width: 240,
    height: 200,
    body: () => {
      const { svg, screen } = phone(130, 100, 1.15);
      return (
        svg +
        rect(screen.x + 5, screen.y + 6, screen.w - 10, 20, { fill: C.sky, stroke: C.action, sw: 2.5, rx: 3, dash: "5 4" }) +
        rect(screen.x + 9, screen.y + 34, screen.w - 18, 30, { fill: C.body2, stroke: "none", rx: 3 }) +
        line(screen.x + 9, screen.y + 78, screen.x + screen.w - 9, screen.y + 78, { stroke: C.steel, sw: 4 }) +
        line(screen.x + 9, screen.y + 92, screen.x + screen.w - 20, screen.y + 92, { stroke: C.steel, sw: 4 }) +
        arrow(212, 46, 166, 46, { sw: 6, head: 13 }) +
        circle(214, 82, 9, { fill: C.dark, stroke: "none" }) +
        path("M200 112 Q200 94 214 94 Q228 94 228 112 Z", { fill: C.dark, stroke: "none" })
      );
    },
  },
  "outbound-check": {
    title: "Outbound inspection",
    desc: "A ticked checklist next to a machine with an arrow pointing away: inspect the machine before it goes out.",
    width: 240,
    height: 200,
    body: () => clipboard(58, 100, 0.95) + `<g transform="translate(150 132) scale(0.42)">${excavator(0, 0, { scale: 1 })}</g>` + arrow(126, 166, 226, 166, { sw: 6, head: 13 }),
  },
  "return-check": {
    title: "Return checklist",
    desc: "A ticked checklist next to a machine with an arrow pointing back: complete the return checklist when it comes back.",
    width: 240,
    height: 200,
    body: () => clipboard(58, 100, 0.95) + `<g transform="translate(192 132) scale(0.42)">${excavator(0, 0, { scale: 1, facing: -1 })}</g>` + arrow(226, 166, 126, 166, { sw: 6, head: 13 }),
  },

  // ---------------------------------------------------------------------------------------- putting the tags on (2.1)
  "tag-match": {
    title: "Match the tag to the machine",
    desc: "A list next to a tag, with a green tick: find the machine for each tag on the tag list before attaching it.",
    width: 240,
    height: 200,
    body: () => sheet(20, 40, 96, 120) + assetTag(176, 92, 0.62) + tick(176, 156, 22),
  },
  "clean-spot": {
    title: "Clean, dry spot",
    desc: "A cloth wiping a flat panel, with wipe marks: clean and dry the spot where the tag goes.",
    width: 240,
    height: 200,
    body: () =>
      rect(30, 40, 180, 130, { fill: C.caution, sw: 4, rx: 8 }) +
      path("M60 118 q30 -26 60 0 t60 0", { stroke: C.paper, sw: 6 }) +
      path("M60 138 q30 -26 60 0 t60 0", { stroke: C.paper, sw: 6 }) +
      rect(116, 66, 70, 44, { fill: C.action, sw: 4, rx: 10 }) +
      path("M128 76 q12 8 0 16 q12 8 0 16", { stroke: C.paper, sw: 3 }),
  },
  "place-tag": {
    title: "Attach the tag",
    desc: "A tag fixed on a machine's panel with an arrow pointing to it: attach it at the agreed place, as the tag's own instructions say.",
    width: 240,
    height: 200,
    body: () => panelWithTag(30, 40, 160, 120, 0.62) + arrow(226, 30, 168, 74, { sw: 6, head: 13 }),
  },
  "scan-check": {
    title: "Scan it and check the page",
    desc: "A phone scanning a tag on a machine's panel, and a green tick: scan the tag and check the page shows this machine.",
    width: 240,
    height: 200,
    body: () => panelWithTag(8, 50, 112, 100, 0.48) + scanBeam(124, 100, 150, 100) + phone(178, 96, 0.88).svg + tick(220, 170, 17),
  },
  "tell-us": {
    title: "Tell us",
    desc: "An envelope with a green tick: tell us when the tags are on, and who attached them.",
    width: 240,
    height: 200,
    body: () => envelope(112, 100, 1.4) + tick(182, 146, 26),
  },
};

export function artSvg(id) {
  const a = ART[id];
  if (!a) throw new Error(`Unknown drawing ${id}`);
  return svgDocument({ id, title: a.title, desc: a.desc, body: a.body(), width: a.width, height: a.height });
}

/** PNG render for Office files (2x by default), deterministic for the same SVG and sharp version. */
export async function artPng(id, scale = 2) {
  const svg = Buffer.from(artSvg(id), "utf8");
  return sharp(svg, { density: 72 * scale }).png({ compressionLevel: 9, palette: true }).toBuffer();
}

/** The brand lockup (docs/brand/mulemark-lockup.svg) as PNG at a given pixel width; never re-typed. */
export async function lockupPng(svgText, width) {
  return sharp(Buffer.from(svgText, "utf8"), { density: 300 }).resize({ width }).png({ compressionLevel: 9 }).toBuffer();
}
