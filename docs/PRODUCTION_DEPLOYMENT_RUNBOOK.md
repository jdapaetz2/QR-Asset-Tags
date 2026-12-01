# Production Deployment Runbook — Mulemark

Repeatable, memory-free deploy for the Vercel + Supabase + Resend stack. Companions:
`docs/PRODUCTION_SMOKE_TEST.md`, `docs/MIGRATION_LEDGER.md`, `docs/CURRENT_ARCHITECTURE.md`. **The operator owns every
external step** (Supabase project, Vercel env, DNS, Resend domain). This runbook never applies migrations, rotates
secrets, or changes DNS automatically.

## 0. Canonical toolchain
- **Node 22 LTS** (`.nvmrc` = `22`, `package.json` `engines.node` = `22.x`, CI on Node 22). Local Node 24 is outside
  the tested baseline — use `nvm use` before release verification.
- Package manager: npm (committed `package-lock.json`); install with `npm ci`.

## 1. Pre-deploy verification (local, read-only)
1. `git fetch && git status` — confirm the intended **branch + commit** and a clean tree.
2. `nvm use` (Node 22).
3. `npm ci`.
4. `npm run verify:production-config` — static config check (var names, migrations 0001–0042 contiguous, Node version,
   server-only boundaries). Must be green.
5. `npm run lint && npm run typecheck && npm test && npm run build` — all must pass.

## 2. Environment checklist (Vercel → Project → Settings → Environment Variables)
Set for **Production** (and Preview where noted). Names only — never commit values.

| Var | Scope | Production | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Public | required | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public | required | anon key (RLS-gated) |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret (server) | required | never client; bypasses RLS |
| `NEXT_PUBLIC_SITE_URL` | Public | required | **canonical https production origin**, no trailing slash, no `*.vercel.app`, no localhost. Baked into permanent QR tags. |
| `SCAN_IP_HASH_SALT` | Secret (server) | required (≥ 32 random chars) | fails closed in production/preview |
| `CRON_SECRET` | Secret (server) | required for the daily return summary (≥ 32 random chars, no line breaks) | **Production only** (Engineering Phase D3B). Vercel sends it as `Authorization: Bearer …` to `/api/cron/return-digest`; unset or short → the route refuses every request (summaries simply don't run). Set in the dashboard, then **redeploy**. Never in Git, a command, a log or a ticket. |
| `RESEND_API_KEY` | Secret (server) | set to send email; unset = intentional dry-run | **Production only.** Sending-only key restricted to `notify.mulemark.io` |
| `NOTIFICATION_FROM_EMAIL` | Server | set with a Resend-verified sender | **Production only.** `Mulemark <notifications@notify.mulemark.io>` |
| `NOTIFICATION_REPLY_TO_EMAIL` | Server | optional but recommended | **Production only.** `support@mulemark.io` — replies reach a human |

⚠️ **Never add the three email variables to Preview.** Preview points at the staging Supabase project and
would mail real addresses from test data. Since B4 the code refuses to send from preview regardless
(`lib/notifications/send.ts` returns `dry_run` with `reason="preview_environment"` before reading any
credential) — that is a backstop, not a licence to add them.

`VERCEL_ENV` is set by Vercel automatically (production/preview/development) and drives fail-closed validation — do not
set it manually.

## 3. Supabase project link + migration verification (read-only; approval-gated)
1. Confirm the Supabase CLI is linked to the **target** project (`npx supabase projects list` / `supabase link`).
2. `npx supabase migration list` — Local and Remote must both list 0001–0042 with no unmatched versions.
3. `npx supabase db push --dry-run` — expect **"Remote database is up to date."**
4. **If anything is pending:** stop. Show the dry-run output, identify the affected workflows (see the ledger), and get
   **explicit operator approval before** running `npx supabase db push`. Never edit an applied migration — fix forward
   with a new migration.
5. **Backup — there is no automatic one today.** Production is on the Supabase **Free** plan: the dashboard shows
   **no backups**, and Free has no PITR (operator-verified 2026-09-10). Before any schema change, take a manual dump of
   the linked project (`npx supabase db dump` for schema, plus `--data-only` for rows) and store it **outside the
   repository** — it contains customer data. A database dump does **not** include Storage objects (photos, documents).
   - **Since E2C the CLI stays linked to staging.** Production migrations and dumps pass the session-pooler URL with
     `--db-url`, read from the gitignored `.env.production-db.local` by a wrapper that keeps it off the command line and
     out of the output. The database guard also needs `PHASE_E_PRODUCTION_DB_CA_FILE` set to Supabase's root CA file
     (`prod-ca-2021.crt`, gitignored). E4A's run is in `docs/phase-e/WORK_LOG.md` ("E4A").

Current state (2026-12-01): 0001–0042 are **operator-verified applied** on staging and Production
(`docs/MIGRATION_LEDGER.md`; 0040–0041 on 2026-11-21; 0042, Engineering Phase E4A, on staging 2026-11-30 and on
Production 2026-12-01 at 00:18 UTC, each after the read-only preflight in `docs/phase-e/CONTENT_LIBRARY.md` §8, and on
Production after a manual dump). The E4A code was promoted only after that.

## 4. Deploy (Vercel)
- **A push does not deploy Production.** The Vercel Production branch is `main`; pushing a working branch such as
  `pilot-credibility` builds a **Preview** only (branch domain, "Assigning Custom Domains: Skipped"). Verified
  2026-09-11 when D3B's push produced Preview `7fXhuKf4w` while `mulemark.io` kept serving the previous build.
- **Deploy = promote the verified Preview:** Vercel → the Preview deployment → ⋯ → **Promote to Production**. Vercel
  builds a *new* deployment with the Production environment and assigns `mulemark.io` (it rebuilds rather than aliasing,
  so the Preview's inlined staging `NEXT_PUBLIC_*` values never reach production — `PHASE_C_BASELINE.md`). `vercel
  --prod` from the verified commit is the CLI equivalent.
- Check what is live without the dashboard: the public GitHub API
  `repos/jdapaetz2/QR-Asset-Tags/deployments?sha=<sha>` reports `environment` Preview/Production, and a route added by
  the release answers on `mulemark.io` (404 → old build).
- Vercel uses Node 22 (from `engines`/`.nvmrc`). Build must succeed with the production env set.
- **CI does not deploy and does not apply migrations** — deployment is the Vercel build/promotion; migrations are the
  manual, approval-gated step above.

### 4.1 Daily return-exceptions summary cron (Engineering Phase D3B)
- `vercel.json` declares two once-daily crons on `/api/cron/return-digest`: `0 13 * * *` and `0 14 * * *` (UTC). On
  Hobby each fires anywhere within its hour; the route only works in the 6 AM `America/Vancouver` hour, so exactly one
  of them sends per day, year-round. Crons are registered by **Production** deployments only — a Preview build lists
  nothing under Settings → Cron Jobs.
- **Before the promotion that first ships it:** migration 0036 applied (see the ledger), and `CRON_SECRET` created in
  Vercel → Settings → Environment Variables with **Production** scope only (≥ 32 random characters).
- **After promotion:** confirm both entries under Vercel → Project → Settings → Cron Jobs. Then run
  `npm run cron:verify-production` with `CRON_SECRET` in the git-ignored `.env.production-cron.local` (add
  `-- --wait-for-secret` to have it re-read the file every 10 s for up to 30 min, so the operator only pastes the
  value): it refuses to run in the 6 AM Pacific hour, and expects unauthenticated → 401, wrong secret → 401, correct
  secret → 200 `outside_window`. It prints status codes only, never the value.
- The first real run is verified the next morning from the Vercel runtime log (`return_digest_run` line; see the
  operations runbook). Delivery is best effort with no retries; a missed morning is caught up by the next.

## 5. Post-deploy smoke

**Run first, always:**

```bash
npm run smoke:production
```

Read-only, credential-free, ~15 s. It fails closed if pointed anywhere but `https://mulemark.io`, and it
refuses **before making any request**. It verifies serving, the `www` → apex path-preserving redirect,
the unavailable-notice non-disclosure, every anonymous auth/durable-output guard, and that the
staging-only short code does **not** resolve here. Failure artifacts land in `smoke-artifacts/`.

It performs **no writes** — unless `PRODUCTION_SMOKE_SHORT_CODE` names a test-only asset, in which case
loading that one scan page records a `scan_events` row. Without that variable the scan check is
**SKIPPED**, never quietly passed.

Then work `docs/PRODUCTION_SMOKE_TEST.md` for the rows that still need a human: login per role, live
email, `?unsafe=1` tag safety, private media, suspended-org redirect.

### When to run which

| Trigger | Run |
|---|---|
| After a **staging/Preview deploy** | `npm run smoke:staging` |
| **Before promoting** to production | `npm run smoke:staging` (green) → deploy → `npm run smoke:production` |
| After a **production deploy** | `npm run smoke:production` |
| After a **migration** (applied manually, per §3) | both — staging first |
| After a **domain change** | `npm run smoke:production` — it checks the apex, `www`, and canonical-host leakage |
| After a **notification change** | `npm run smoke:staging`, then confirm `dry_run` / `preview_environment` in the Vercel log — within the hour (Hobby keeps runtime logs one hour) and **before promoting**, because a promotion re-points the branch alias the staging smoke uses at Production (`OPERATIONS_RUNBOOK.md`, Deployment smoke); live email needs `docs/EMAIL_DELIVERABILITY_RUNBOOK.md` and approval |

**The smoke runners never apply migrations and never relink the Supabase CLI.** Schema remains an
explicit, approval-gated operator step (§3).

## 6. QR domain verification (durability)
- **Canonical host (Phase B3): `https://mulemark.io`.** Production `NEXT_PUBLIC_SITE_URL` must be exactly
  this — no trailing slash, no `www`, never `getmulemark.com` or `mulemark.ca`. Preview keeps the staging
  URL so a preview build can never advertise or encode the production host.
- Setup steps and the DNS/mail-preservation warning: `docs/PRODUCTION_DOMAIN_CHECKLIST.md`.
- Confirm `NEXT_PUBLIC_SITE_URL` is the final production host and resolves over https.
- Owner → Production shows **no** "not production-safe" warning; the durable-output routes (`qr.svg`, `qr-sheet.svg`,
  `export.csv`) return files without `?unsafe=1`.
- **Domain-change / redirect obligation:** printed tags encode this origin permanently. If the domain ever changes,
  the old origin must keep 301-redirecting `/t/*` to the new host indefinitely, or previously printed tags die. Record
  any domain move here with the redirect owner.

## 7. Resend verification
- Sending domain `notify.mulemark.io` is **Verified** in Resend, with DKIM, SPF (at
  `send.notify.mulemark.io`) and the return-path MX. Root DMARC is `v=DMARC1; p=none;`.
- **Google Workspace owns the apex** (`MX smtp.google.com`, `SPF include:_spf.google.com`) and must not be
  touched. The two SPF records live on different hostnames — never merge them or publish a second SPF at
  the same host.
- `NOTIFICATION_FROM_EMAIL` must be a verified sender on that subdomain; a malformed value yields
  `failed_configuration` and no send is attempted. With the key unset, email runs in dry-run (logged,
  never sent) — an intentional, documented state, not a failure.
- Confirm in the Resend dashboard: the API key is **Sending access** and **domain-restricted**, and
  **open/click tracking is off** (a provider setting the app cannot control).
- **Environment variables are read at build time — redeploy after changing them**, or the app keeps
  running dry-run with `reason="unconfigured"`.
- Full procedure and the live test matrix: `docs/EMAIL_CONFIGURATION_CHECKLIST.md` and
  `docs/EMAIL_DELIVERABILITY_RUNBOOK.md` (Phase B4).

## 8. Speed Insights + logs
- `@vercel/speed-insights` renders from `app/layout.tsx` (no env var); confirm data appears in the Vercel dashboard.
- **Log locations:** Vercel → Deployment → Runtime/Function logs (server actions, route handlers, notifier `[…]`
  lines); Supabase → Logs (Postgres/Auth/Storage). Structured, redacted notification logging is Phase A5.

## 9. Rollback decision tree
1. **Build/config bad, no migration applied** → redeploy the previous good commit in Vercel (instant). No DB action.
2. **App regression, schema unchanged** → redeploy previous commit; migrations stay (they are forward-only and
   backward-compatible with the previous app).
3. **A newly applied migration is implicated** → **do not** delete/edit it. Roll the app back to the previous commit
   first (schema is additive/forward-compatible), then author a **forward-fix migration** and re-verify with
   `migration list` + `db push --dry-run` before pushing (approval-gated).
4. **Data incident** → restore from the pre-change manual dump (§3 step 5); treat as an incident (Phase A5 runbook).
   **Without a manual dump there is nothing to restore from** — the Free plan provides no Supabase backup or PITR.
   Supabase Pro adds automated daily backups.

## 10. Sign-off
Record commit, deployer, env-checklist done, migration `dry-run` result, smoke result, and any manual Supabase/Vercel/
Resend/DNS actions taken.
