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
4. `npm run verify:production-config` — static config check (var names, migrations 0001–0047 contiguous, Node version,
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

## 3. Database migrations and the pre-change dump (no relink; approval-gated)

**The Supabase CLI stays linked to staging and is never relinked** (since Engineering Phase E2C). Every remote step
runs the project's own CLI through `npm run db:staging` or `npm run db:production` (`scripts/db-rollout.mjs`), which
passes the target's database URL as `--db-url`. The URL never goes on your command line, is removed from the CLI's
environment, and prints as `***` in everything shown, the CLI's own output included. Work staging first, then
Production; the examples use `db:production`.

1. **The address.** Staging reads `PHASE_E_STAGING_DB_URL` from `.env.staging.local`. Production's address is kept
   **encrypted, not in a file** (since E5A, at the operator's request: no file is created and deleted for each rollout):
   - **Once**, and again only if the database password changes, the operator stores it with one line in their own
     PowerShell window. It asks for the Production database password without showing it and encrypts it to their
     Windows account (DPAPI):
     `New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\Mulemark" | Out-Null; Read-Host -AsSecureString "Paste the Production database password (it will not show), then press Enter" | ConvertFrom-SecureString | Set-Content "$env:LOCALAPPDATA\Mulemark\production-db-url.dpapi"`.
     The password alone is enough: the tool adds the Production session-pooler address (port 5432, user
     `postgres.<ref>`) and percent-encodes it. The whole session-pooler connection string also works (then
     percent-encode `@ / ? #` in its password).
   - Each Production step runs through the operator tool `%USERPROFILE%\Mulemark-Ops-Archive\operator-scripts\production-db.ps1`
     (outside Git; it prints nothing of the address). `status` checks the address with the guard below, without
     connecting. `run <command>` unlocks it into that one process's environment as `PHASE_E_PRODUCTION_DB_URL`, with
     `PHASE_E_PRODUCTION_DB_CA_FILE` set to the project's `prod-ca-2021.crt` (Supabase's root CA, gitignored), runs the
     command and clears both, for example `production-db.ps1 run npm.cmd run db:production -- list`. Everything after
     `run` is passed on as typed, npm's `--` and flags included; called with `&` inside PowerShell, quote it as `'--'`,
     or PowerShell's own parser swallows it. `db:production`
     reads `.env.production-db.local` only if it exists, so nothing is written to disk. `forget` deletes the stored
     copy when the Production database work is finished.
   - **Without the tool**, the old way still works: `.env.production-db.local` in the project folder, created for the
     rollout and deleted afterwards, with the lines `PHASE_E_PRODUCTION_DB_URL=<the address>` and
     `PHASE_E_PRODUCTION_DB_CA_FILE=prod-ca-2021.crt`. In Notepad, set **Save as type** to **All files**, or it is saved
     as `.env.production-db.local.txt`, which the tool does not read (E4B).

   Before anything runs, the tool checks the URL with the reset tools' guard (`scripts/lib/showcase-target.mjs`). It
   refuses the other project's URL, the transaction pooler (6543), any other host or user, TLS turned off, and a URL
   without a password, and it prints only the host and project ref it checked. A refusal exits with code 2.
2. `npm run db:production -- list` — Local and Remote must both list every migration (0001–0047 since 2026-12-07)
   with no unmatched versions.
3. `npm run db:production -- dry-run` — expect **"Remote database is up to date."** Then there is nothing to apply:
   stop here.
4. **If anything is pending: stop, and back up first.** Show the dry-run output and identify the affected workflows
   (see the ledger). **There is no automatic backup today:** Production is on the Supabase **Free** plan, whose
   dashboard shows **no backups**, and Free has no PITR (operator-verified 2026-09-10). Take the manual dump:
   `npm run db:production -- dump "<absolute folder>"` writes `production-schema-<UTC>.sql` and
   `production-data-<UTC>.sql` (data only), then prints each file's size and SHA-256. The data dump holds customer
   data, so the folder must be outside the repository and outside OneDrive (E4A used
   `%USERPROFILE%\Mulemark-Ops-Archive\db-dumps\`); the tool refuses any other, and stops if either file contains the
   address or the password. The CLI runs `pg_dump` in Docker, so Docker Desktop must be running. A database dump does
   **not** include Storage objects (photos, documents).
5. **Apply only with explicit operator approval:** `npm run db:production -- push` (`supabase db push --yes`), staging
   first. Then repeat steps 2–3. Never edit an applied migration — fix forward with a new migration.

The tool exits with the CLI's own code, or 1 when a dump fails its checks. E4A's run, done with scratch versions of
these steps, is in `docs/phase-e/WORK_LOG.md` ("E4A"); E4B's, the tool's first real use, is under "E4B"; E5A's, the
first through the encrypted store, is under "E5A".

Current state (2026-12-07): 0001–0047 are **operator-verified applied** on staging and Production
(`docs/MIGRATION_LEDGER.md`; 0040–0041 on 2026-11-21; 0042, Engineering Phase E4A, on staging 2026-11-30 and on
Production 2026-12-01 at 00:18 UTC, each after the read-only preflight in `docs/phase-e/CONTENT_LIBRARY.md` §8, and on
Production after a manual dump). The E4A code was promoted only after that. **0043** (Engineering Phase E4B, the
onboarding batch ledger) followed on staging 2026-12-04 at 19:56 UTC and on Production at 21:15 UTC, each after its
own read-only preflight and the operator's approval; on Production after a manual dump, with a fresh archive right
after (the tenant graph changed). Production still serves the E4A code; the E4B code does not need 0043 to serve the
app, but the owner's draft preview and the operator's batch tool do.

**0044** (Engineering Phase E5A, launch approval and the gate; `docs/phase-e/LAUNCH_APPROVAL.md`) goes the same way:
the read-only preflight (same-organization key mismatches 0, the trigger catalog, the batch drafts the backfill would
hold, the stored-file reads the snapshot needs), the operator's approval of its SHA-256, the manual dump (Production),
`push`, then the post-check: 27 triggers (`docs/phase-e/DEMO_RECOVERY_RUNBOOK.md` query), 0 holds on Production, the
launch tables select-only, the new keys valid, the `public-assets` bucket not listable anonymously while a public photo
link still loads. The tenant graph changes, so a fresh Northridge archive follows. The code Production serves
(`ef9808b`) is compatible: with no holds, the gate changes nothing for it. On staging since 2026-12-07 (16:25 UTC):
preflight CLEAN, post-check PASS, then the launch rehearsal (`docs/phase-e/WORK_LOG.md`, "E5A"). On Production since
2026-12-07 (17:00 UTC): preflight CLEAN, a verified manual dump, post-check PASS, the bucket check PASS (nothing
listable anonymously, the public photo still loads), smoke and health as before, and the rollback archive
`northridge-production-20261207T170255Z`. Production still serves `ef9808b`; the E5A screens need a promotion.

**0045** (`activity_log` append-only; `docs/SECURITY_MODEL.md`, "Activity log (migration 0045)") is applied on staging
and Production since 2026-12-07, with 0046 and 0047 in the same push ("How 0045–0047 went", below). It went the same way
as 0044 but had no data preflight, since it changes no table, key, trigger or row:
- `list` and `dry-run`, which showed it pending with 0046 and 0047;
- the manual dump (Production only);
- `push`;
- the ledger row's verify queries: four policies, no table-level INSERT for `authenticated` and none on `created_at`,
  nothing for `anon`;
- the trigger check, which stays at 27.

No code needs 0045: neither `ef9808b` nor phase-e reads or writes the table as a signed-in user, so no promotion is
tied to it. The tenant graph changes only in its migration list, so the rollback archive after 0044 stays valid
(`docs/phase-e/DEMO_RECOVERY_RUNBOOK.md` §4).

**0046** (deleting a machine keeps its history; `docs/SECURITY_MODEL.md`, "Machine deletion and history (migration
0046)") is applied on staging and Production since 2026-12-07, after 0045 in the same push, on the operator's approval
of its own SHA-256 (the ledger's 0046 row). Like 0045 it had no data preflight, since it changes no table, key, trigger
or row:
- `list` and `dry-run`, which showed 0045, 0046 and 0047 pending;
- the manual dump (Production only);
- `push`; scan writes wait for the new index while it builds, a moment at today's volume;
- the ledger row's verify queries: six restrictive delete rules, the history check not executable by `anon`, the scan
  index;
- the trigger check, which stays at 27.

The code Production serves (`ef9808b`) is compatible: it offers delete only for a machine with no QR links, scans,
submissions, documents or page, and shows "Could not delete the asset." when the database refuses (a staff member, or
a machine with a renter acknowledgement, rental session or tag request). The phase-e asset page (delete for
Administrators only, with the reason when an asset must be archived) needs a promotion. The tenant graph changes only
in its migration list, so the rollback archive after 0044 stays valid.

**0047** (a machine's history stays as written; `docs/SECURITY_MODEL.md`, "History rows (migration 0047)") is applied
on staging and Production since 2026-12-07, after 0046 in the same push, on the operator's approval of its own SHA-256
(the ledger's 0047 row). Like 0045 and 0046 it had no data preflight, since it changes no table, key, trigger or row:
- `list` and `dry-run`, which showed all three pending;
- the manual dump (Production only);
- `push`;
- the ledger row's verify queries: seven restrictive rules, `status` the only submission column signed-in users
  update, no `started_at` on a signed-in rental insert, the returner still settable;
- the trigger check, which stays at 27.

No code needs a promotion for it: the code Production serves (`ef9808b`) and phase-e write the same columns as a
signed-in user (status triage, **Mark rented**, **Mark returned**, the outbound and return functions), all of which fit.
The tenant graph changes only in its migration list, so the rollback archive after 0044 stays valid.

**How 0045–0047 went (2026-12-07; `docs/phase-e/WORK_LOG.md`, "0045, 0046 and 0047 on staging and Production"):**
one push per target from the main checkout at `2db3bd7`, on the operator's approval of the three SHA-256s
(`1e6ca04b…`, `91a98577…`, `df57028a…`), with a read-only pre-check and post-check kept outside Git.
- **Staging:** preflight CLEAN (23:37 UTC); the operator ran the push; post-check PASS (23:53); `list` 0001–0047 on
  both sides and "Remote database is up to date."; `smoke:staging` 28 pass, 0 fail, 1 skipped against the Preview at
  `2db3bd7`.
- **Production:** preflight CLEAN (23:54 UTC); a manual dump, checked (23:55); `push` (23:57); post-check PASS; `list`
  0001–0047 on both sides and "Remote database is up to date."; `smoke:production` 13 pass, 0 fail, 1 skipped;
  `phase-e:health:production` 5/5 on both hosts; both hosts still serve `ef9808b`. Row counts were unchanged throughout.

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

### 6.1 Tag production after a launch release (Engineering Phase E5A)
Tags are made only for machines a customer approved and the operator released (`docs/phase-e/LAUNCH_APPROVAL.md`):
1. `npm.cmd run onboard:production -- tags "Company"` writes the manifest and the SVG and PNG artwork into the batch's
   `tags\<version>\` folder. Every file is decoded back to its exact URL on this canonical host; a row is
   `manufacture_authorized` only on Production, for an approved and released version with complete tag choices.
   Staging and local files are `TEST-…` and are never sent to a maker.
2. The manufacture and shipping queue, tracked in the version's tag order, which `tags` writes beside the files with
   the approval and the tag choices filled in (`tags\<version>\tag-order-<version>.xlsx`, E5B; type each date on its
   HANDOFF sheet): **artwork ready**
   → **proof approved** → **printed proof scanned with a phone** (an independent check that the printed code opens the
   right page; it records one scan) → **ordered** → **shipped** → **delivered**. Mulemark's tools send no order,
   payment or message; each step is the operator's own.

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
4. **Data incident** → restore from the pre-change manual dump (§3 step 4); treat as an incident (Phase A5 runbook).
   **Without a manual dump there is nothing to restore from** — the Free plan provides no Supabase backup or PITR.
   Supabase Pro adds automated daily backups.

## 10. Sign-off
Record commit, deployer, env-checklist done, migration `dry-run` result, smoke result, and any manual Supabase/Vercel/
Resend/DNS actions taken.
