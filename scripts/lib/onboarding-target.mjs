/**
 * Engineering Phase E4B — the onboarding batch's target guard (scripts/onboarding/batch.mjs). E5A adds where tags
 * point (tagBaseUrl) and the storage origin the launch snapshot binds photos to.
 *
 * Runs BEFORE any TypeScript is loaded or any request is made:
 *   - the target must be what the npm script says, and a hosted Supabase URL must be that target's project
 *     (`assertTarget`, the same check every operator tool uses);
 *   - the Northridge showcase organization and any organization on the Demo plan are refused on every target;
 *   - during E4B ("test orgs first", docs/phase-e/PHASE_E_PLAN.md), hosted runs go only into the onboarding test
 *     organizations tracked here. A real customer's organization is added to this list deliberately, as a reviewed
 *     change, when its onboarding is approved;
 *   - hosted runs need a clean git tree, and the commit is recorded in the plan.
 * The service-role key never leaves this process and is never printed.
 */
import { execFileSync } from "node:child_process";

import { createClient } from "@supabase/supabase-js";

import { assertTarget } from "./env-target.mjs";
import { readLocalStackStatus } from "./local-stack.mjs";
import { PROTECTED } from "./qa-targets.mjs";
import { STAGING_REF } from "./showcase-target.mjs";

export const ONBOARDING_TARGETS = Object.freeze(["local", "staging", "production"]);

/** Organizations a hosted batch may write to. Staging: the seeded E4B test organization. Production: none yet. */
export const ONBOARDING_TEST_ORGS = Object.freeze({
  staging: new Set(["e4b00000-0000-4000-8000-0000000e4b10"]),
  production: new Set(),
});

/**
 * Why a batch may not run against this organization, or null. `organization` is the row read from the target
 * ({ id, plan_key, status }) or null when it does not exist.
 * @param {{ target: string, organizationId: string, organization: { id: string, plan_key?: string | null } | null }} input
 */
export function onboardingRefusal({ target, organizationId, organization }) {
  if (!ONBOARDING_TARGETS.includes(target)) return `unknown target "${String(target).slice(0, 20)}"`;
  const org = String(organizationId ?? "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(org)) return "--org=<organization uuid> is required";
  if (PROTECTED.organizationIds.has(org)) return "the organization is the Northridge showcase; onboarding batches never write to it";
  if (!organization) return "no such organization on this target";
  if (organization.plan_key === "demo") return "the organization is on the Demo plan; onboarding batches never write to demo organizations";
  if (target !== "local" && !ONBOARDING_TEST_ORGS[target].has(org)) {
    return `during E4B, ${target} batches go only into the tracked onboarding test organizations (scripts/lib/onboarding-target.mjs); add a customer's organization there deliberately once its onboarding is approved`;
  }
  return null;
}

/**
 * Where the report's draft-preview links point: the app that runs against the target's database.
 * ONBOARDING_REVIEW_BASE_URL wins on every target. Then: locally, the dev server; on staging, QA_BASE_URL, the
 * Preview the staging smoke proves is backed by the staging database (NEXT_PUBLIC_SITE_URL in the staging env file
 * can name an older Preview that lacks the route); on Production, the site itself.
 */
export function reviewBaseUrl(target, env = process.env) {
  const pick = (...values) => values.map((v) => String(v ?? "").trim()).find(Boolean) ?? null;
  if (target === "local") return pick(env.ONBOARDING_REVIEW_BASE_URL, env.ONBOARDING_SITE_URL, "http://localhost:3000");
  if (target === "staging") return pick(env.ONBOARDING_REVIEW_BASE_URL, env.QA_BASE_URL, env.NEXT_PUBLIC_SITE_URL);
  return pick(env.ONBOARDING_REVIEW_BASE_URL, env.NEXT_PUBLIC_SITE_URL);
}

/**
 * The site URL printed on tags for this target (E5A, the launch's `release` and `tags`). Production: the site itself
 * (NEXT_PUBLIC_SITE_URL) and nothing else: no override, and the release checks it with productionBaseUrlIssue.
 * Staging and local: where the review links point (the tags made there are TEST files, never manufactured).
 */
export function tagBaseUrl(target, env = process.env) {
  if (target === "production") return String(env.NEXT_PUBLIC_SITE_URL ?? "").trim() || null;
  return reviewBaseUrl(target, env);
}

/** The origin of the target's Supabase API: stored photos are bound by object only when their URL starts with it. */
export function storageOrigin(apiUrl) {
  return new URL(String(apiUrl)).origin;
}

/** A service-role client for the target, after the target check, where its review links point, and its tag URL. */
export function connectTarget(target, { repoRoot, env = process.env } = {}) {
  if (target === "local") {
    const status = readLocalStackStatus(repoRoot);
    return {
      supabase: client(status.apiUrl, status.serviceRoleKey),
      reviewBaseUrl: reviewBaseUrl(target, env),
      tagBaseUrl: tagBaseUrl(target, env),
      storageOrigin: storageOrigin(status.apiUrl),
    };
  }
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!supabaseUrl || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (never printed)");
  assertTarget(target, { supabaseUrl, expectedStagingRef: STAGING_REF });
  return {
    supabase: client(supabaseUrl, key),
    reviewBaseUrl: reviewBaseUrl(target, env),
    tagBaseUrl: tagBaseUrl(target, env),
    storageOrigin: storageOrigin(supabaseUrl),
  };
}

function client(url, key) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The commit and whether the tree is clean (hosted runs require it, so the approved plan names exact code). */
export function gitState(repoRoot) {
  const run = (args) => execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" }).trim();
  try {
    return { commit: run(["rev-parse", "HEAD"]), clean: run(["status", "--porcelain"]) === "" };
  } catch {
    return { commit: null, clean: false };
  }
}
