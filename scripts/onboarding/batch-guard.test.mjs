import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ONBOARDING_TEST_ORGS, onboardingRefusal, reviewBaseUrl, storageOrigin, tagBaseUrl } from "../lib/onboarding-target.mjs";
import { PROTECTED } from "../lib/qa-targets.mjs";

// Engineering Phase E4B structural checks for the onboarding batch: the runner guards the target before any TypeScript
// is loaded; the batch's import graph never reaches Next.js, the session/admin Supabase clients or a server action;
// and no app code imports the batch (it never ships in the web bundle).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(REPO, rel), "utf8");

function resolveImport(fromFile, spec) {
  let base;
  if (spec.startsWith("@/")) base = path.join(REPO, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return { external: spec };
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, path.join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return { file: candidate };
  }
  return { missing: spec };
}

/** Static and dynamic imports, skipping `import type` / `export type` (erased at runtime). */
function importsOf(source) {
  const specs = [];
  for (const m of source.matchAll(/^\s*(import|export)\s+(?!type\b)[^;'"]*?from\s+["']([^"']+)["']/gm)) specs.push(m[2]);
  for (const m of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) specs.push(m[1]);
  for (const m of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1]);
  return specs;
}

function graph(entry) {
  const seen = new Set();
  const external = new Set();
  const missing = [];
  const queue = [path.join(REPO, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of importsOf(readFileSync(file, "utf8"))) {
      const r = resolveImport(file, spec);
      if (r.file) queue.push(r.file);
      else if (r.external) external.add(r.external);
      else missing.push(`${path.relative(REPO, file)} → ${r.missing}`);
    }
  }
  return { files: [...seen].map((f) => path.relative(REPO, f).replace(/\\/g, "/")), external: [...external], missing };
}

describe("onboarding batch runner", () => {
  it("guards the target and the organization before loading any TypeScript", () => {
    const src = read("scripts/onboarding/batch.mjs");
    expect(src).toMatch(/from "\.\.\/lib\/onboarding-target\.mjs"/);
    const guard = src.indexOf("onboardingRefusal(");
    const load = src.indexOf("createJiti(");
    expect(guard).toBeGreaterThan(0);
    expect(load).toBeGreaterThan(guard);
    // E5B: `status` without an organization connects to nothing and reads only the batch folder.
    expect(src.indexOf("connectTarget(")).toBeGreaterThan(src.indexOf("if (organizationId) {"));
    expect(src.indexOf("connectTarget(")).toBeLessThan(guard);
    // E5B cold read: `time` too (it writes only the batch folder's time log); every other command needs the organization.
    expect(src).toContain('if (command !== "status" && command !== "time") throw err;');
  });

  it("the batch's import graph never reaches Next.js, the session or admin clients, or a server action", () => {
    const g = graph("lib/onboarding/batch/cli.ts");
    expect(g.missing).toEqual([]);
    for (const ext of g.external) expect(ext, ext).not.toMatch(/^next(\/|$)|^server-only$|^react(-dom)?(\/|$)/);
    for (const file of g.files) {
      expect(file, file).not.toMatch(/^lib\/supabase\/(server|admin)\.ts$/);
      const head = readFileSync(path.join(REPO, file), "utf8").slice(0, 200);
      expect(head, `${file} is a server-action module`).not.toMatch(/^\s*["']use server["']/);
    }
    // It does reuse the app's own importer modules.
    expect(g.files).toEqual(expect.arrayContaining(["lib/onboarding/import.ts", "lib/onboarding/import-plan.ts", "lib/onboarding/code-key.ts"]));
  });

  it("no app code imports the batch, so it never ships in the web bundle", () => {
    const offenders = [];
    const walk = (dir) => {
      for (const e of readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) {
          if (rel !== "lib/onboarding/batch") walk(rel);
        } else if (/\.(ts|tsx)$/.test(e.name) && /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'][^"']*onboarding\/batch\b/.test(read(rel))) {
          offenders.push(rel); // an import of the batch code, not a mention of it in a comment
        }
      }
    };
    for (const dir of ["app", "components", "lib"]) walk(dir);
    expect(offenders).toEqual([]);
  });
});

describe("onboardingRefusal", () => {
  const ORG = "e4b00000-0000-4000-8000-0000000e4b10";
  const org = (id, plan_key = "standard") => ({ id, plan_key });
  const northridge = [...PROTECTED.organizationIds][0];

  it("refuses the Northridge showcase and demo organizations on every target", () => {
    for (const target of ["local", "staging", "production"]) {
      expect(onboardingRefusal({ target, organizationId: northridge, organization: org(northridge) })).toMatch(/Northridge/);
      expect(onboardingRefusal({ target: "local", organizationId: ORG, organization: org(ORG, "demo") })).toMatch(/Demo plan/);
    }
  });

  it("hosted runs go only into the tracked onboarding test organizations during E4B", () => {
    expect(onboardingRefusal({ target: "staging", organizationId: ORG, organization: org(ORG) })).toBeNull();
    const other = "5ac00000-0000-4000-8000-00000057a620";
    expect(onboardingRefusal({ target: "staging", organizationId: other, organization: org(other) })).toMatch(/tracked onboarding test organizations/);
    expect(ONBOARDING_TEST_ORGS.production.size).toBe(0);
    expect(onboardingRefusal({ target: "production", organizationId: ORG, organization: org(ORG) })).toMatch(/tracked onboarding test organizations/);
    expect(onboardingRefusal({ target: "local", organizationId: other, organization: org(other) })).toBeNull();
  });

  it("refuses a missing organization or id", () => {
    expect(onboardingRefusal({ target: "local", organizationId: "nope", organization: null })).toMatch(/--org/);
    expect(onboardingRefusal({ target: "local", organizationId: ORG, organization: null })).toMatch(/no such organization/);
  });
});

describe("reviewBaseUrl: where the report's draft-preview links point", () => {
  // Fictional hosts only.
  const STAGING_PREVIEW = "https://example-git-phase-e.vercel.app";
  const OLD_PREVIEW = "https://example-git-older-branch.vercel.app";
  const SITE = "https://site.example.com";

  it("staging: the Preview the staging smoke verifies, not an older one named by NEXT_PUBLIC_SITE_URL", () => {
    expect(reviewBaseUrl("staging", { QA_BASE_URL: STAGING_PREVIEW, NEXT_PUBLIC_SITE_URL: OLD_PREVIEW })).toBe(STAGING_PREVIEW);
    expect(reviewBaseUrl("staging", { QA_BASE_URL: " ", NEXT_PUBLIC_SITE_URL: OLD_PREVIEW })).toBe(OLD_PREVIEW);
    expect(reviewBaseUrl("staging", {})).toBeNull();
  });

  it("production: the site itself; locally: the dev server", () => {
    expect(reviewBaseUrl("production", { QA_BASE_URL: STAGING_PREVIEW, NEXT_PUBLIC_SITE_URL: SITE })).toBe(SITE);
    expect(reviewBaseUrl("production", {})).toBeNull();
    expect(reviewBaseUrl("local", {})).toBe("http://localhost:3000");
    expect(reviewBaseUrl("local", { ONBOARDING_SITE_URL: "http://127.0.0.1:3100" })).toBe("http://127.0.0.1:3100");
  });

  it("ONBOARDING_REVIEW_BASE_URL wins on every target", () => {
    for (const target of ["local", "staging", "production"]) {
      expect(reviewBaseUrl(target, { ONBOARDING_REVIEW_BASE_URL: SITE, QA_BASE_URL: STAGING_PREVIEW, NEXT_PUBLIC_SITE_URL: OLD_PREVIEW })).toBe(SITE);
    }
  });
});

describe("tagBaseUrl and storageOrigin (E5A release and tags)", () => {
  // Fictional hosts only.
  const SITE = "https://site.example.com";
  const PREVIEW = "https://example-git-phase-e.vercel.app";

  it("Production prints the site itself on tags: no override, no fallback", () => {
    expect(tagBaseUrl("production", { NEXT_PUBLIC_SITE_URL: SITE, ONBOARDING_REVIEW_BASE_URL: PREVIEW, QA_BASE_URL: PREVIEW })).toBe(SITE);
    expect(tagBaseUrl("production", { ONBOARDING_REVIEW_BASE_URL: PREVIEW })).toBeNull();
    expect(tagBaseUrl("production", { NEXT_PUBLIC_SITE_URL: "  " })).toBeNull();
  });

  it("staging and local tags (TEST files) point where the review links point", () => {
    expect(tagBaseUrl("staging", { QA_BASE_URL: PREVIEW, NEXT_PUBLIC_SITE_URL: SITE })).toBe(PREVIEW);
    expect(tagBaseUrl("local", {})).toBe("http://localhost:3000");
  });

  it("the storage origin is the API's origin, without path or trailing slash", () => {
    expect(storageOrigin("http://127.0.0.1:54321")).toBe("http://127.0.0.1:54321");
    expect(storageOrigin("https://abcdefghijklmnop.supabase.co/")).toBe("https://abcdefghijklmnop.supabase.co");
    expect(storageOrigin("https://abcdefghijklmnop.supabase.co/rest/v1")).toBe("https://abcdefghijklmnop.supabase.co");
  });
});
