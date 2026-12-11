/**
 * Engineering Phase E5B — the kit's two archives (kit 2.1): reproducible ZIPs of one kit version, for Mulemark's own
 * records. Never emailed: mail filters often block ZIP files, and the customer gets each one-page sheet as a PDF, at its
 * stage (docs/ONBOARDING_OPERATIONS_RUNBOOK.md).
 *
 *   npm.cmd run phase-e:intake:archives   write both ZIPs into docs/phase-e/intake/archives\ (ignored by Git) from the
 *                                         kit as it is, and check them against the committed ARCHIVES.sha256
 *
 * The kit build (build.mjs) writes ARCHIVES.sha256 and `--check` compares it, so the committed hashes always describe
 * the committed kit. Same files, same bytes: fixed timestamps, sorted names, no extra fields (zip.mjs writeZip).
 */
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { KIT, PATHS, REPO } from "./kit-config.mjs";
import { writeZip } from "./zip.mjs";

export const ARCHIVE_DIR = "archives";
export const ARCHIVE_HASHES = "ARCHIVES.sha256";
export const ARCHIVES = {
  customer: `mulemark-customer-kit-v${KIT.workbookVersion}.zip`,
  internal: `mulemark-internal-kit-v${KIT.workbookVersion}.zip`,
};

/**
 * Hand-written files the internal archive carries, read from the repository: [name in the ZIP, repo path]. Their line
 * endings are made LF in the ZIP, so a checkout that turned them into CRLF (core.autocrlf) gives the same hash.
 */
export const HANDWRITTEN = [
  ["README.md", "docs/phase-e/intake/README.md"],
  ["internal/README.md", "docs/phase-e/intake/internal/README.md"],
  ["internal/BATCH_QUICK_GUIDE.md", "docs/phase-e/intake/internal/BATCH_QUICK_GUIDE.md"],
  ["ONBOARDING_OPERATIONS_RUNBOOK.md", "docs/ONBOARDING_OPERATIONS_RUNBOOK.md"],
];

/** When each customer file is sent (the runbook's stage table says the same). */
const CUSTOMER_USE = {
  "mulemark-what-to-expect.pdf": "With the welcome email (onboard:start copies it into to-send\\).",
  "equipment-list-template.xlsx": "With the welcome email, only for a customer without rental software.",
  "mulemark-photos-and-files.pdf": "Only when the customer offers photos or manuals.",
  "mulemark-staff-scan.pdf": "With the go-live email (release copies it into to-send\\).",
  "mulemark-tag-install.pdf": "With the go-live email, and printed for the customer's person who puts the tags on.",
};

function contentsText(kind, names) {
  const lines = [
    `Mulemark onboarding kit ${KIT.workbookVersion}: ${kind === "customer" ? "the customer's files" : "Mulemark's internal files"}.`,
    "",
    "Archive only. Don't email this ZIP: mail filters often block ZIP files.",
    kind === "customer" ? "Send each file on its own, at its stage:" : "Never send these to a customer. Files:",
    "",
  ];
  // Names as they are in the ZIP (the customer's files sit at its top level).
  for (const name of names) {
    const shown = name.replace(/^customer\//, "");
    lines.push(kind === "customer" ? `  ${shown}: ${CUSTOMER_USE[shown] ?? "See the runbook."}` : `  ${shown}`);
  }
  lines.push(
    "",
    "Made by: npm.cmd run phase-e:intake:build, then npm.cmd run phase-e:intake:archives (in the Mulemark repository).",
    `The same kit gives the same bytes; this ZIP's SHA-256 is in docs/phase-e/intake/${ARCHIVE_HASHES}.`,
  );
  return `${lines.join("\r\n")}\r\n`;
}

/** Both archives from a built kit folder (root), as [{ name, data, sha256 }]. MANIFEST.json must already be written. */
export async function kitArchives(root, { repo = REPO } = {}) {
  const manifest = JSON.parse(await readFile(path.join(root, "MANIFEST.json"), "utf8"));
  const generated = manifest.files.map((f) => f.file);
  const customer = generated.filter((f) => f.startsWith("customer/")).sort();
  const internal = [...generated.filter((f) => !f.startsWith("customer/")), "MANIFEST.json"];
  const handwritten = HANDWRITTEN.filter(([, repoPath]) => existsSync(path.join(repo, repoPath)));
  const internalNames = [...internal, ...handwritten.map(([name]) => name)].sort();

  const customerEntries = [{ name: "CONTENTS.txt", data: Buffer.from(contentsText("customer", customer)) }];
  for (const rel of customer) customerEntries.push({ name: rel.replace(/^customer\//, ""), data: await readFile(path.join(root, rel)) });

  const fromRepo = new Map(handwritten);
  const internalEntries = [{ name: "CONTENTS.txt", data: Buffer.from(contentsText("internal", internalNames)) }];
  for (const name of internalNames) {
    if (fromRepo.has(name)) internalEntries.push({ name, data: Buffer.from((await readFile(path.join(repo, fromRepo.get(name)), "utf8")).replace(/\r\n/g, "\n")) });
    else internalEntries.push({ name, data: await readFile(path.join(root, name)) });
  }

  return [
    [ARCHIVES.customer, customerEntries],
    [ARCHIVES.internal, internalEntries],
  ].map(([name, entries]) => {
    const data = writeZip(entries, { date: KIT.fixedDate });
    return { name, data, sha256: hash("sha256", data) };
  });
}

/** The committed hash file, in sha256sum format. */
export const archiveHashesText = (archives) => archives.map((a) => `${a.sha256}  ${a.name}\n`).join("");

async function main() {
  const archives = await kitArchives(PATHS.kit);
  const dir = path.join(PATHS.kit, ARCHIVE_DIR);
  await mkdir(dir, { recursive: true });
  for (const a of archives) await writeFile(path.join(dir, a.name), a.data);
  const committedPath = path.join(PATHS.kit, ARCHIVE_HASHES);
  const committed = existsSync(committedPath) ? await readFile(committedPath, "utf8") : "";
  for (const a of archives) console.log(`${path.relative(REPO, path.join(dir, a.name))}  ${a.data.length} bytes  sha256 ${a.sha256}`);
  if (committed !== archiveHashesText(archives)) {
    console.error(`These don't match ${ARCHIVE_HASHES}: the kit changed since it was built. Run npm.cmd run phase-e:intake:build first.`);
    process.exitCode = 1;
  } else console.log(`Both match ${ARCHIVE_HASHES}. Archive only: don't email these ZIPs.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
