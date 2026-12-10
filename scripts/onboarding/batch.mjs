#!/usr/bin/env node
/**
 * Engineering Phase E4B — the onboarding batch (docs/phase-e/ONBOARDING_BATCH.md).
 *
 *   npm.cmd run onboard:<local|staging|production> -- <command> "Company" [--batch N] [--org=<uuid>] [flags]
 *
 * Commands: preflight · enrich · plan · apply · review · report · time · abort · rollback, and the launch (E5A):
 * launch · release · tags (lib/onboarding/batch/cli.ts, lib/onboarding/batch/launch.ts), and `status` (E5B): where
 * the batch stands, who owns the next step and which draft to send (lib/onboarding/batch/status.ts; read-only, and it
 * works on the batch folder alone before an organization is recorded). Every command appends one line to the batch's
 * check\run-log.jsonl (scripts/lib/run-log.mjs): machine time and exit code, never secrets.
 *
 * This entry runs the target guard FIRST (scripts/lib/onboarding-target.mjs): the target, the organization (never the
 * Northridge showcase, never a demo organization, and during E4B only the tracked onboarding test organizations on a
 * hosted target), and a clean git tree for hosted writes. Only then does it load the app's own TypeScript importer
 * and batch modules with jiti, so the batch reuses them instead of a copy. The service-role key stays in this process
 * and is never printed. Exit codes: 0 done, 1 refused or checks failed, 2 error, 3 applied partly (run again).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { connectTarget, gitState, onboardingRefusal } from "../lib/onboarding-target.mjs";
import { appendRun } from "../lib/run-log.mjs";
import { companyDir } from "../phase-e/intake/onboard.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TAG = "[onboard]";
const log = (line) => console.log(`${TAG} ${line}`);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(argv[i]);
    if (!m) positional.push(argv[i]);
    else if (m[2] !== undefined) flags[m[1]] = m[2];
    else if (["batch", "org", "root", "list"].includes(m[1]) && argv[i + 1] && !argv[i + 1].startsWith("--")) flags[m[1]] = argv[++i];
    else flags[m[1]] = true;
  }
  return { command: positional[0], company: positional.slice(1).join(" ").trim(), flags };
}

function batchDirFor(company, flags) {
  const base = companyDir(company, flags.root ? path.resolve(String(flags.root)) : undefined);
  if (!existsSync(base)) throw new Error(`no intake folder for "${company}" yet: start with npm.cmd run onboard:start -- "${company}"`);
  const batches = readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^batch-\d+$/.test(e.name))
    .map((e) => Number(e.name.slice(6)))
    .sort((a, b) => a - b);
  const n = flags.batch ? Number(flags.batch) : batches.at(-1);
  if (!n || !batches.includes(n)) throw new Error(`no batch-${flags.batch ?? "?"} for "${company}"`);
  return path.join(base, `batch-${n}`);
}

/** The organization a batch folder belongs to, per target: given once with --org, then remembered. */
function organizationFor(batchDir, target, flags) {
  const file = path.join(batchDir, "onboarding.json");
  const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { organizations: {} };
  const given = typeof flags.org === "string" ? flags.org.trim().toLowerCase() : null;
  const known = state.organizations?.[target] ?? null;
  if (given && known && given !== known) throw new Error(`this batch is for organization ${known} on ${target}; --org=${given} is a different one`);
  const org = given ?? known;
  if (!org) throw new Error("--org=<organization uuid> is required the first time (create the organization in the owner console)");
  if (!known) {
    mkdirSync(batchDir, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...state, organizations: { ...(state.organizations ?? {}), [target]: org } }, null, 2)}\n`);
  }
  return org;
}

async function main() {
  const argv = process.argv.slice(2);
  const targetArg = argv.find((a) => a.startsWith("--target="));
  const target = targetArg ? targetArg.slice(9) : null;
  const { command, company, flags } = parseArgs(argv.filter((a) => a !== targetArg));
  if (!target) throw new Error("--target=<local|staging|production> comes from the npm script");
  if (!command || !company) {
    log('usage: npm.cmd run onboard:<target> -- <status|preflight|enrich|plan|apply|review|report|time|abort|rollback|launch|release|tags> "Company" [--org=<uuid>]');
    return 1;
  }
  const batchDir = batchDirFor(company, flags);
  // E5B: every command leaves one line in check\run-log.jsonl (machine time, exit code, a few counts), refusals and
  // errors included, so a batch's automated runtime is measured apart from hands-on minutes and customer wait.
  const started = new Date();
  const git = gitState(REPO);
  const facts = {};
  let exit = 2;
  try {
    exit = await runBatch({ target, command, company, flags, batchDir, git, facts });
    return exit;
  } finally {
    appendRun(batchDir, { tool: "batch", command, target, flags, started_at: started, ended_at: new Date(), exit, commit: git.commit, clean: git.clean, facts });
  }
}

async function runBatch({ target, command, company, flags, batchDir, git, facts }) {
  // `status` reads the batch folder alone until an organization is recorded (the first four stages need none), and `time`
  // only writes the batch folder's time log: the intake, the call and the correspondence come before the organization.
  let organizationId = null;
  try {
    organizationId = organizationFor(batchDir, target, flags);
  } catch (err) {
    if (command !== "status" && command !== "time") throw err;
  }

  // With an organization, the target and the organization are guarded before any TypeScript is loaded.
  let connection = { supabase: null, reviewBaseUrl: null, tagBaseUrl: null, storageOrigin: "" };
  if (organizationId) {
    connection = connectTarget(target, { repoRoot: REPO });
    const { data: organization, error } = await connection.supabase
      .from("organizations")
      .select("id, name, slug, status, plan_key")
      .eq("id", organizationId)
      .maybeSingle();
    if (error) throw new Error(`reading the organization failed (${error.message})`);
    const refusal = onboardingRefusal({ target, organizationId, organization });
    if (refusal) {
      log(`REFUSED: ${refusal}`);
      return 1;
    }
    log(`${target}: ${organization.name} (${organization.slug}) · ${path.basename(path.dirname(batchDir))}/${path.basename(batchDir)}`);
  }

  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, { alias: { "@": REPO }, interopDefault: true });
  const cli = await jiti.import(pathToFileURL(path.join(REPO, "lib/onboarding/batch/cli.ts")).href);
  try {
    return await cli.runCommand({
      repoRoot: REPO,
      target,
      command,
      company,
      batchDir,
      organizationId,
      supabase: connection.supabase,
      git,
      flags,
      reviewBaseUrl: connection.reviewBaseUrl,
      tagBaseUrl: connection.tagBaseUrl,
      storageOrigin: connection.storageOrigin,
      log,
      facts,
    });
  } catch (err) {
    if (err?.name === "BatchRefusal" || err?.constructor?.name === "BatchRefusal") {
      log(`REFUSED: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

main().then(
  (code) => {
    process.exitCode = code ?? 0;
  },
  (err) => {
    console.error(`${TAG} ERROR: ${err?.message ?? err}`);
    process.exitCode = 2;
  }
);
