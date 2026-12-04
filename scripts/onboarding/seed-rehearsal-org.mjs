#!/usr/bin/env node
/**
 * Engineering Phase E4B — creates the one onboarding test organization a hosted batch may write to during E4B
 * (`ONBOARDING_TEST_ORGS`, scripts/lib/onboarding-target.mjs): a fictional rental company for the staging rehearsal.
 *
 *   npm.cmd run onboard:seed-rehearsal-org -- --target=staging            (reads only: what it would do)
 *   npm.cmd run onboard:seed-rehearsal-org -- --target=staging --confirm  (creates it if it is absent)
 *
 * It only ever inserts this one organization, with a fixed id, and never updates or deletes anything: if the
 * organization exists with other values, it says so and stops. Its machines are reset with the batch's own rollback.
 * Staging and local only; Production has no onboarding test organization. The service-role key is never printed.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ONBOARDING_TEST_ORGS, connectTarget } from "../lib/onboarding-target.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Fictional throughout; the name is what a rehearsal package's CALL SHEET carries (the planner compares the two). */
export const REHEARSAL_ORG = Object.freeze({
  id: "e4b00000-0000-4000-8000-0000000e4b10",
  name: "Synthetic Rehearsal Rentals (staging test)",
  slug: "e4b-synthetic-rehearsal",
  status: "active",
  plan_key: "standard",
  plan_name: "Standard",
  asset_limit: 100,
  support_phone: "604-555-0199",
  support_email: "rehearsal@mulemark-staging.invalid",
});

const COMPARED = ["name", "slug", "status", "plan_key", "asset_limit"];

async function main(argv) {
  const target = /^--target=(.+)$/.exec(argv.find((a) => a.startsWith("--target=")) ?? "")?.[1] ?? "";
  const confirmed = argv.includes("--confirm");
  if (!["local", "staging"].includes(target)) {
    console.error('refused: --target=staging (or local). Production has no onboarding test organization.');
    return 1;
  }
  if (target === "staging" && !ONBOARDING_TEST_ORGS.staging.has(REHEARSAL_ORG.id)) {
    console.error("refused: the rehearsal organization is not in ONBOARDING_TEST_ORGS.staging");
    return 1;
  }
  const { supabase } = connectTarget(target, { repoRoot: REPO });
  const existing = await supabase.from("organizations").select(COMPARED.concat("id").join(", ")).eq("id", REHEARSAL_ORG.id).maybeSingle();
  if (existing.error) throw new Error(`reading the organization failed: ${existing.error.message}`);
  if (existing.data) {
    const drift = COMPARED.filter((k) => existing.data[k] !== REHEARSAL_ORG[k]);
    if (drift.length) {
      console.error(`${target}: ${REHEARSAL_ORG.id} exists with other values (${drift.join(", ")}); nothing was changed.`);
      return 1;
    }
    console.log(`${target}: "${REHEARSAL_ORG.name}" (${REHEARSAL_ORG.slug}) is in place; nothing to do.`);
    return 0;
  }
  if (!confirmed) {
    console.log(`${target}: would create "${REHEARSAL_ORG.name}" (${REHEARSAL_ORG.slug}, id ${REHEARSAL_ORG.id}, ${REHEARSAL_ORG.plan_name} plan: ${REHEARSAL_ORG.asset_limit} tags). Run again with --confirm.`);
    return 0;
  }
  const inserted = await supabase.from("organizations").insert(REHEARSAL_ORG);
  if (inserted.error) throw new Error(`creating the organization failed: ${inserted.error.message}`);
  console.log(`${target}: created "${REHEARSAL_ORG.name}" (${REHEARSAL_ORG.slug}, id ${REHEARSAL_ORG.id}).`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  );
}
