# Onboarding batch (Engineering Phase E4B)

The onboarding batch turns a customer's equipment list and files (25–250 machines) into a review-ready **draft**
organization, without hand-entering machines. It is owner-led: Mulemark's operator runs it from their own machine
against an organization created in the owner console. Josh's one-page sequence is
[intake/internal/BATCH_QUICK_GUIDE.md](intake/internal/BATCH_QUICK_GUIDE.md). Measured results are in
[E4B_REHEARSAL.md](E4B_REHEARSAL.md). The day-by-day service around it (the twelve stages, the three-day target,
scope, verification) is [ONBOARDING_OPERATIONS_RUNBOOK.md](../ONBOARDING_OPERATIONS_RUNBOOK.md), rehearsed at 25, 100
and 250 machines in [E5B_REHEARSAL.md](E5B_REHEARSAL.md).

**What it never does:** publish anything, invite or email anyone, create tag codes, contact a customer or a maker, buy
anything, or follow instructions found in a file or a web page. Everything it writes is a draft: machines private,
pages unpublished, documents unreachable while the page is a draft, no QR rows.

**Since E5A** the database holds every machine the batch creates until its launch release, and the batch's `launch`,
`release` and `tags` commands take it live: a customer Administrator approves a version in the app, then `release`
publishes exactly that version and makes one code per machine that wants a tag. That is the only path from a batch
draft to a live page ([LAUNCH_APPROVAL.md](LAUNCH_APPROVAL.md)).

## 1. Commands (`npm.cmd run onboard:<local|staging|production> -- <command> "Company" [--org=<uuid>]`)

The first command for a batch folder names the organization with `--org`; the folder remembers it per target
(`batch-<n>\onboarding.json`). Every command prints the organization's name and slug.

| Command | What it does | Writes |
|---|---|---|
| `preflight` | Runs the kit's check, freezes the inputs into a numbered package, checks everything (including the organization's existing machines and plan), writes `check\report.html`, `check\preflight.json` and the one customer email `check\questions-email.txt` | Local files only |
| `enrich` | Suggests manuals for model groups without one (§5). `--accept=<id> --reviewer="Name"` / `--reject=<id>` | Local files only |
| `plan` | The plan for approval: `check\plan-v<k>.json` and its SHA-256 | Local files only |
| `apply` | Creates the drafts from the approved plan (`--approved-plan=<file>`; local also `--apply`), in chunks of 25. Stop it at any time; run it again to resume | Database and Storage (drafts) |
| `review` | Lists model groups, each with its review for this plan (who and when, carried from an earlier plan, changed since its review, or not yet) and how many are done (E5B); `--model=<key>` shows the checklist; `--approve --reviewer="Name"` records the human review, with the group's fingerprint, and approves that group's manual. Then `apply` again links it. A new plan's `apply` carries a review forward when nothing in the group changed (§7) | One revision's status, the ledger |
| `report` | The QA report: machine checks for every row plus the human review per model group | Local files only |
| `time` | `--activity=<intake\|call\|correspondence\|preflight\|mapping\|research\|authoring\|review\|qa\|launch\|release\|tags\|install> --minutes=<n>` logs hands-on minutes; `report` totals them, research included, beside the dates the app records ("Time and dates") | `check\time-log.jsonl` |
| `status` | E5B: the batch's stage (1–12), since when, who owns the next step, and which draft to send; `--json` for tools. Reads the batch folder and, once an organization is recorded, the batch's database records; stages 1–4 need no organization | Nothing |
| `abort` | Stops a running `apply` at its next chunk; everything written so far stays | The batch's status |
| `rollback` | Dry run lists which drafts it would remove and which it keeps (and why); `--apply --approved-plan=<rollback plan>` removes them | Database (only untouched drafts) |
| `launch` | E5A: prepares the next launch version for the customer's review (`--operator="Name"`, `--exclude=<code>,<code>`); writes `check\launch-v<k>.html` and `check\email-03-v<k>.txt` | The version (database) |
| `release` | E5A: releases the approved version (`--operator="Name"`); run it again to resume | Pages and machines go live; one code per machine that wants a tag; then `check\email-04-v<k>.txt` and the go-live sheets in `to-send\` (E5B) |
| `tags` | E5A: the tag manifest and artwork, each file decoded to the exact URL; since E5B also the version's tag order and the batch's pilot verification sheet | `tags\[TEST-]<label>\`, `check\pilot-verification.xlsx` (local files only) |

Options: `--adopt=<code>` (an existing machine is the same one), `--distinct=<code>` (a near-match is a different
machine), `--update=<code>.<field>` (change a field of a machine an earlier version created: `asset_name`,
`category`, `make`, `model`, `serial_number`, `year`, `support_phone_override` or `support_email_override`; since E5B
any other field is refused before planning), `--chunk=<n>`,
`--plan=<file>` (`review`, `report`, `abort`, `rollback` and `enrich` work on the newest `check\plan-v<k>.json`
otherwise), `--fail-after=<n>` (tests: stop on purpose). Exit codes: 0 done, 1 refused or a check failed, 2 error,
3 applied partly (run `apply` again).

## 2. The guard (before anything is loaded)

`scripts/onboarding/batch.mjs` runs `scripts/lib/onboarding-target.mjs` first:
- the target must be the npm script's, and a hosted Supabase URL must be that target's project (`assertTarget`);
- the Northridge showcase organization and any organization on the Demo plan are refused on every target;
- during E4B ("test orgs first"), hosted runs go only into the tracked onboarding test organizations
  (`ONBOARDING_TEST_ORGS`: staging's fictional "Synthetic Rehearsal Rentals (staging test)", created once by
  `npm.cmd run onboard:seed-rehearsal-org -- --confirm`, which only ever inserts it; none on Production). A real
  customer's organization is added there deliberately, as a reviewed change, when its onboarding is approved;
- hosted `plan`, `apply` and `rollback` need a clean git tree; the plan records the commit.

Only then is the TypeScript loaded (jiti), so the batch calls the app's own importer modules rather than a copy. The
service-role key never leaves the operator's process and is never printed. `scripts/onboarding/batch-guard.test.mjs`
proves the order, that the batch's import graph never reaches Next.js, the session or admin clients or a server action,
and that no app code imports the batch.

## 3. One engine, two executors

| | Dashboard import (`/dashboard/assets/import`) | Onboarding batch |
|---|---|---|
| Who | A customer admin, their own organization | The operator, an explicit organization |
| Validation and normalization | `parseImportRows` (`lib/onboarding/import.ts`) | The same, on the kit's `current-import.csv` |
| Code sameness | `lib/onboarding/code-key.ts` | The same |
| Row → values | `lib/onboarding/import-plan.ts` | The same, with `forceDraft` |
| Writes | One request, the customer's RLS client | Chunks, the service role, the ledger |
| Publish / QR | The customer's own choices | Never; tag intent only |

Since E4B the dashboard import also reports a page or QR link it could not add (it used to swallow them), inserts a
page instead of upserting it, refuses codes with hidden characters, and follows the organization's custom return
templates, as `createAsset` does.

**Codes** are stored exactly as given (leading zeros, punctuation, case). Sameness is NFC, trimmed, spaces collapsed,
lower case. A code that differs only in compatibility forms (full-width digits) is a near match. An exact existing code
that the batch did not create is a conflict (`--adopt` if it is the same machine); a near match is Mulemark review and
is never corrected automatically. Inside one list, a code typed with a look-alike character (`EX-１` beside `EX-1`) is
a customer question: the kit asks about that one (`code-lookalike`) and holds it back, and the planner holds it too
(`--distinct` once the customer says it is a different machine). The kit's keys and the app's are kept equal by a
parity test (`lib/onboarding/code-key.test.ts`).

## 4. Package, checks and states

- **Package freeze** (`scripts/phase-e/intake/package.mjs`): the customer's list, the setup workbook, `prepared.json`
  and every inbox file are copied read-only into `batch-<n>\package\v<k>\` with `package.json` (path, bytes, SHA-256,
  package hash). Unchanged inputs keep the version; any change is a new version. `apply` reads files only from the
  package and re-checks each hash.
- **Reader hardening:** workbook entries are inflated through real byte caps before Excel parsing; CSV size cap;
  hidden sheets flagged; inbox names with path, `:`, control or bidi characters or Windows reserved names refused;
  links and reparse points refused; formula cells held back; external links ignored; macros refused.
- **Files by content:** photos are sniffed, decided with the dashboard's own photo policy and re-encoded to its cover
  profile with metadata stripped (HEIC through the pinned `libheif-js`; `lib/onboarding/batch/photos.ts`). Like the
  dashboard, it shrinks large phone photos rather than refusing them: up to 100 MP and 32,768 px a side, HEIC up to
  52 MP, each size read from the header before any pixel is decoded. Manuals must pass both PDF parsers (pdf-lib and
  pdf.js) and are refused when the two disagree (`scripts/lib/content-inspect.mjs`).
- **Blocker levels:** a **row** blocker keeps that machine out of the drafts; a **model group** blocker drafts its
  machines and shows the gap in their state; an **organization** blocker stops the whole batch (a package for another
  company, a tag shortfall against the plan). One missing manual never stops the other machines; a partial launch needs
  its own approval (E5A).
- **States** (the contract's four): READY, READY_WITH_WARNINGS, CUSTOMER_INPUT_REQUIRED, MULEMARK_REVIEW, per machine,
  per model group and for the batch (worst wins). Counts, never a percentage. A machine without a photo or with an
  unknown model is never READY; a page seeded from a category template stays MULEMARK_REVIEW (draft text only).
- **Plan limits:** tags requested versus the plan's coverage, with the numbers and the two fixes (raise the plan, or
  "No tag for now"). Never a silent skip.
- **People:** listed in the report for the manual owner invite (links, no shared passwords). Nothing is sent.

## 5. Bounded enrichment (the manual finder)

Approved scope (operator, 2026-12-01; DECISIONS.md): **(1)** Mulemark's library (approved revisions, exact make and
model; no network), then **(2)** the tracked, reviewed source map `docs/phase-e/library/oem-sources.json`: each maker's
official manuals index pages on an allowlist, fetched with E4A's guarded fetcher. Links are matched on the exact model
token; page text and scripts are ignored; at most 3 candidates are header-checked (status, type, size, `%PDF`).
Budgets: 4 requests and 30 s per model, 40 requests and 5 minutes per batch (flags). It stops on ambiguity, a login
page, a paywall or an exhausted budget. Every suggestion is REVIEW_REQUIRED; an accepted one becomes an approved
**tenant link revision** for that model group (linking an official URL needs no hosting rights). "No source found"
becomes one specific customer question. Attempts, seconds and logged minutes are reported as research time.

## 6. The ledger and apply (migration 0043)

- `onboarding_batches`: one applied version of an intake batch (organization, intake reference, version, package and
  plan hashes, commit, status, lease, counts). Only one open batch per organization, and one live batch per plan
  (applying, stopped partway, applied or aborted). `onboarding_batch_items`: one row
  per planned item with desired values, the **last-written** values, the source reference, review state and reasons,
  status, attempts, last error and result. Service role only (RLS on, no policies).
- **Reproducible plan:** ids are UUIDv5 from the organization and the code key; the plan is the desired end state, so
  a resume after a partial apply matches the approved plan. `apply` reads by id first; a duplicate-key error is never
  taken as "done".
- **Writes:** insert-if-absent; any change is compare-and-set against what the batch last wrote and `updated_at`. A
  page is never overwritten. A customer's edit becomes a conflict with a field diff, never overwritten.
- **Covers:** a new object name per attempt; verified with the dashboard's `verifyClaimedObject` and cover rules,
  read back and re-hashed in the same run, then attached with compare-and-set. An interrupted upload stays unattached;
  the orphan process removes it after 48 hours (`docs/ORPHAN_MEDIA_CLEANUP.md`).
- **Manuals:** one file per model group through E4A's store (`scripts/lib/content-store.mjs`, shared with the content
  tool): claim → upload → re-hash → activate → tenant revision `review_required`. Documents are linked to the group's
  machines only after `review` approves it. A customer's copy of a maker's manual stays staff-only without a rights
  basis; "link to the maker's copy" becomes a link revision.
- **Tags:** no QR rows. Each machine's tag intent is in the ledger and checked against coverage; codes are created once,
  at release (E5A), by the normal path.
- **Holds (E5A, migration 0044):** when a machine row is inserted and its id is a planned machine in this ledger, the
  database holds it (`launch_holds`) until its launch release; nothing can make it public, publish its page or give it
  a QR row meanwhile, the service role included. A draft deleted and created again is held again.
- **Live machines (E5A):** for a machine that is not held (adopted, released by an earlier launch, or older than the
  gate), the planner makes no field updates, adds no cover and no tag, and adds its manual staff-only; the report
  lists it with the warning `machine-live` ("this batch does not change what renters see on it"). Only held drafts
  receive renter-visible content from a batch.
- **A first subset (E5B):** when a batch launches its first model groups before the rest, the machines that launch
  released are no longer held, so the plan computed afterwards would differ from the approved one. `apply
  --approved-plan` of that same plan therefore plans the machines released by a launch built from it as approved
  (`asOfPlan`, from each release's `launch_reviews.batch_ref.plan_sha256`): the hash stays the approved one, and the
  rest of the batch applies. It logs how many machines are live since the plan's launch. The executor still adds no
  page, cover or renter-visible manual to a released machine, and `report` passes it as "released by a launch version
  (live)". `plan` and `preflight` never pass `asOfPlan`: for a new plan those machines are live (`machine-live`).
- **Concurrency:** one live lease per batch (database clock); a second `apply` refuses. Deterministic ids and the
  database keys stop duplicates.
- **Run log:** one `activity_log` line per apply and rollback (counts only). Since E5B, every batch and intake command
  also appends one line to the batch folder's `check\run-log.jsonl` (`scripts/lib/run-log.mjs`): command, start,
  end, milliseconds, exit code, commit and counts, never secrets.

## 7. QA and review

`report` lists machine checks for every row (draft flags, paths inside the organization, hashes, approved revisions,
private staff documents, the support fallback, no QR rows) separately from the human review per model group (photo,
manual, page text, return checklist, support contact). Each group and machine links to the owner's draft preview
(`/owner/organizations/<org>/assets/<asset>/preview`): the scan page's own view, inert. Automation cannot certify
operating or safety information.

**Carried reviews (decided 2026-12-11, after E5B).** A review stores the group's fingerprint
(`lib/onboarding/batch/carry.ts`): the model; its manual (the file's hash or the link, title, who sees it, its rights
basis); and for each machine the fields renters see (`LAUNCH_MACHINE_FIELDS`), its page template and text, and its
photo's hash. Serial number, year, tag choice, notes, package paths and dates are left out. After the model steps,
`apply` of a new plan gives each group without a review the group's newest earlier review from the same intake batch
when the fingerprint matches: the original reviewer, date and plan are kept, and the review records where it was
carried from. A rolled-back version is never a source, and a review stored without a fingerprint (before this change)
is never carried. A machine that went live since counts as unchanged, because a batch writes nothing renters see to
it. The same manual in a new package is a new revision row for the same file: `apply` approves it in the original
reviewer's name, with a "Carried from plan vN" note, so it links on the same apply. A group that changed records what
changed (`changed_since`) and is reviewed again. A review covers the plan's content: a change made in the app
afterwards, by the customer or by Mulemark on their instruction, is not part of it, and the customer sees it in the
launch version.

The links open the app that runs against the target's database: the site itself on Production; on staging, the
Preview in `QA_BASE_URL` (the one the staging smoke verifies; `NEXT_PUBLIC_SITE_URL` in the staging env file can name
an older Preview without the route); locally, the dev server. `ONBOARDING_REVIEW_BASE_URL` overrides this on any target
(`reviewBaseUrl`, scripts/lib/onboarding-target.mjs). Re-run `report` to rewrite the links.

## 8. Recovery

- **Interrupted or aborted:** run `apply` again; the same version resumes from the ledger. Unattached uploads go to
  the orphan process.
- **Changed list:** `onboard:check`, `preflight`, `plan` (a new version with a diff), approve, `apply`. The groups
  that didn't change keep their review (§7); review the ones `apply` lists.
- **Wrong batch:** `abort`, then `rollback` (dry run first). Rollback removes only machines the batch created that are
  still private and untouched; library rows stay (E4A has no purge).
- **Rollback was a mistake:** `apply` the same approved plan again. It runs as a new version beside the rolled-back
  one: removed drafts are created again, and machines the rollback kept are left as the customer changed them.
- **Archives:** 0043 and 0044 changed the tenant graph; older packages restore only into a copy reset to their own
  migrations (DEMO_RECOVERY_RUNBOOK.md). The Production package taken right after 0044
  (`northridge-production-20261207T170255Z`, 2026-12-07) is the rollback point; the one taken after 0043
  (`northridge-production-20261204T211734Z`) now restores only into such a copy.
- **Launch recovery** (a stopped release, a machine changed after approval, a withdrawn approval):
  [LAUNCH_APPROVAL.md §8](LAUNCH_APPROVAL.md#8-recovery).
