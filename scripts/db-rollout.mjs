#!/usr/bin/env node
/**
 * Database rollout without relinking the Supabase CLI (docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md §3):
 *
 *   npm run db:<staging|production> -- list | dry-run | push | dump <absolute folder>
 *
 * What it checks, runs and masks is described in scripts/lib/db-rollout.mjs.
 */
import { main } from "./lib/db-rollout.mjs";

// Set, never forced: process.exit() while a handle is still closing trips a libuv assertion on Windows.
process.exitCode = await main();
