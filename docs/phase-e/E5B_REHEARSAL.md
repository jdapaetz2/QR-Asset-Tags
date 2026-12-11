# E5B rehearsal: the concierge service, measured

**What ran:**
- **The data:** synthetic batches only, with fictional companies, makes, people, `example.com` emails and 604-555-01xx phones. `scripts/onboarding/synthetic.mjs` generates them; its new `--concierge` option adds the messy batch's problems.
- **The runner:** `tests/phase-e-concierge/rehearsal.local.test.ts` (`npm run test:phase-e-concierge`) runs them through the real commands (`onboard:check`, then the batch's `preflight` to `tags`), on this PC's local database.
- **The approval:** a fictional local Administrator approves through the same database function the app's Approve button calls (`launch_approve`).
- **Untouched:** no email was sent, nothing was written to staging or Production, and no real customer was involved.

**Observed vs estimated:**
- §2 is **observed**: machine time, counts, bytes and correctness, from the JSON the suite writes.
- §2's last table is **estimates**, each with its formula and labelled as one.
- **No person was timed.** The assistant ran the rehearsal, so the `time` log has nothing to report until the first real batch.

The day-by-day routine it validates is [ONBOARDING_OPERATIONS_RUNBOOK.md](../ONBOARDING_OPERATIONS_RUNBOOK.md).

## 1. The runs

**Six matrix runs:** 25, 100 and 250 machines.
- **High model reuse:** 3, 6 and 10 models.
- **High variety:** 10, 40 and 100 models.

Each run, in a fresh organization with room for its tags, does the following:
1. `onboard:check`, `preflight`, `plan`.
2. **`apply`:** stopped on purpose halfway (`--fail-after`), then resumed.
3. **Review:** every model group reviewed through `review --approve`. `apply` again links the manuals, then `report`.
4. **`launch`:** the Administrator approves the version.
5. **`release`:** stopped on purpose halfway, then resumed.
6. **`tags`, twice:** the second run must give the same files, byte for byte.
7. **Where the groups don't fit Days 1–2:** the proposed first subset goes through steps 3–6 first. The other groups follow as version 2 with the same approved plan (§3, finding 1).
8. **The publication checks:**
   - one code per machine that wants a tag, and none for a held machine;
   - no code or machine twice;
   - each sampled tag file, SVG and PNG, decodes to its exact URL, and its code resolves anonymously to the right machine (every file at 25 machines; 10 per version at 100 and 250).

**One messy run:** 25 machines and 10 models, with 10 problems put in on purpose.
- **Its problems:**
  - a wrong manual (another model's file);
  - a manual link that can't open;
  - a model whose manual may change by serial;
  - a machine with no serial or year;
  - a missing photo;
  - an unclear model;
  - a duplicated unit number;
  - an invalid person's email and an invalid approver's email;
  - a unit contact that is neither a phone nor an email ("call Dave").
- **How it goes:**
  - two correction rounds before Day 0, with one machine left out for now at the customer's request;
  - the group review catches the wrong manual and the dead link, then plan v2;
  - one correction after the approval, so that machine is held back and goes in version 2;
  - a proof scan, then the verification sheet filled in SIMULATED.
- **`status` is checked after every step.**

## 2. Results

Source: `qa-artifacts/onboarding/concierge/rehearsal.json` (ignored by Git), written 2026-12-10T00:34:29.969Z by `npm run test:phase-e-concierge` at commit `436d35f` (clean tree: yes), Node v24.16.0 on win32, local Supabase in Docker.

### The runs (observed)

| Run | Machines | Model groups | Manuals hosted / linked | Package files (MB) | Launch versions | Released | Tags made | Held at the end | Tag files decoded (SVG / PNG) | Codes resolved | Duplicates |
|---|---:|---:|---|---:|---:|---:|---:|---:|---|---:|---:|
| 25 messy | 25 | 10 | — | 42 (1.3) | 2 | 24 | 23 | 0 | 23 / 23 | 23 | 0 |
| 25 reuse | 25 | 3 | 1 / 2 | 45 (1.7) | 1 | 25 | 24 | 0 | 24 / 24 | 24 | 0 |
| 25 many | 25 | 10 | 3 / 7 | 52 (1.8) | 1 | 25 | 24 | 0 | 24 / 24 | 24 | 0 |
| 100 reuse | 100 | 6 | 2 / 4 | 121 (5.1) | 1 | 100 | 99 | 0 | 10 / 10 | 10 | 0 |
| 100 many | 100 | 40 | 21 / 19 | 214 (7.2) | 1 | 100 | 99 | 0 | 10 / 10 | 10 | 0 |
| 250 reuse | 250 | 10 | 2 / 8 | 328 (14.2) | 1 | 250 | 249 | 0 | 10 / 10 | 10 | 0 |
| 250 many | 250 | 100 | 53 / 47 | 421 (13.7) | 2 | 250 | 249 | 0 | 20 / 20 | 20 | 0 |

The messy run had two plans (its manuals changed after the group review), so its manual counts are in "Files and bytes" below. "Tags made" is one fewer than released in every run: the last machine of each batch is "No tag for now" (the generator does that from 10 machines up). Tag files were decoded for every tag at 25 machines and for 10 per version at 100 and 250.

### Machine time per command (observed, seconds; runs in brackets)

From each batch's `check\run-log.jsonl`: the time each command itself recorded, start to exit.

| Run | check | preflight | plan | apply | review | report | launch | release | tags | All commands | Wall clock, first check to last tags |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 25 messy | 2.7 (4) | 4.2 (1) | 7.9 (2) | 24.6 (4) | 63.4 (18) | 3.2 (1) | 6.5 (2) | 10.6 (3) | 14.6 (4) | 138 | 2.8 min |
| 25 reuse | 0.5 (1) | 3.6 (1) | 3.6 (1) | 16.0 (3) | 9.6 (3) | 3.0 (1) | 3.4 (1) | 7.9 (2) | 10.2 (2) | 57.8 | 1.1 min |
| 25 many | 0.9 (1) | 4.5 (1) | 4.1 (1) | 20.5 (3) | 35.2 (10) | 3.2 (1) | 4.0 (1) | 8.2 (2) | 10.5 (2) | 90.9 | 1.8 min |
| 100 reuse | 0.6 (1) | 4.9 (1) | 5.4 (1) | 34.5 (3) | 21.7 (6) | 3.7 (1) | 4.1 (1) | 8.8 (2) | 15.3 (2) | 99.1 | 1.9 min |
| 100 many | 0.8 (1) | 4.5 (1) | 4.4 (1) | 37.0 (3) | 139 (40) | 3.7 (1) | 4.8 (1) | 9.7 (2) | 17.8 (2) | 222 | 4.3 min |
| 250 reuse | 1.0 (1) | 7.0 (1) | 6.0 (1) | 64.7 (3) | 33.9 (10) | 3.4 (1) | 3.9 (1) | 12.2 (2) | 31.5 (2) | 164 | 3.0 min |
| 250 many | 1.0 (1) | 7.4 (1) | 6.5 (1) | 88.4 (4) | 355 (100) | 8.0 (2) | 7.6 (2) | 18.9 (4) | 38.6 (4) | 532 | 10.3 min |

The wall clock adds what the test harness waits for between commands (Node start-up, the status reads, the fictional approver's sign-in); no person is in it.

### The group review, per call (observed)

| Run | Groups reviewed | Total | Median per call | Slowest call |
|---|---:|---:|---:|---:|
| 25 messy | 18 | 1.3 min | 4.2 s | 5.3 s |
| 25 reuse | 3 | 0.2 min | 3.6 s | 4.3 s |
| 25 many | 10 | 0.7 min | 4.4 s | 4.7 s |
| 100 reuse | 6 | 0.4 min | 4.3 s | 5.2 s |
| 100 many | 40 | 2.8 min | 4.2 s | 4.9 s |
| 250 reuse | 10 | 0.7 min | 4.1 s | 4.5 s |
| 250 many | 100 | 7.1 min | 4.2 s | 5.1 s |

### Files and bytes (observed)

| Run | Package bytes (MB): total / unique | Covers stored (MB) | Manual files stored once per group (KB) | Documents hosted / linked | Manual revisions | Left over after the retries |
|---|---|---:|---:|---|---:|---|
| 25 messy | 1.3 / 1.3 | 18 (0.9) | 4 (14) | 9 / 15 | 20 | 0 unattached covers, 10 unlinked revisions |
| 25 reuse | 1.7 / 1.7 | 25 (1.2) | 1 (3) | 7 / 18 | 3 | 0 unattached covers, 0 unlinked revisions |
| 25 many | 1.8 / 1.8 | 23 (1.1) | 3 (12) | 8 / 17 | 10 | 0 unattached covers, 0 unlinked revisions |
| 100 reuse | 5.1 / 5.1 | 91 (4.3) | 2 (6) | 21 / 79 | 6 | 0 unattached covers, 0 unlinked revisions |
| 100 many | 7.2 / 7.2 | 95 (4.4) | 21 (70) | 52 / 48 | 40 | 0 unattached covers, 0 unlinked revisions |
| 250 reuse | 14.2 / 14.2 | 230 (11.0) | 2 (7) | 32 / 218 | 10 | 0 unattached covers, 0 unlinked revisions |
| 250 many | 13.7 / 13.7 | 221 (10.3) | 53 (183) | 138 / 112 | 100 | 0 unattached covers, 0 unlinked revisions |

### Stopped on purpose, then resumed (observed)

| Run | `apply` stopped after | Release stops (version: after) | Outcome |
|---|---:|---|---|
| 25 messy | 8 (v1; exit 2, then exit 3) | v1: 5 (exit 3, then exit 1: partly released) | Resumed; no duplicate machine, code or file |
| 25 reuse | 12 of 25 | v1-dd4a6cce: 12 | Resumed; no duplicate machine, code or file |
| 25 many | 12 of 25 | v1-b69db77f: 12 | Resumed; no duplicate machine, code or file |
| 100 reuse | 50 of 100 | v1-ff7f0ade: 50 | Resumed; no duplicate machine, code or file |
| 100 many | 50 of 100 | v1-ecbbacb4: 50 | Resumed; no duplicate machine, code or file |
| 250 reuse | 125 of 250 | v1-b3682e32: 125 | Resumed; no duplicate machine, code or file |
| 250 many | 125 of 250 | v1-878db17d: 115, v2-d5e49339: 10 | Resumed; no duplicate machine, code or file |

Exit codes: `apply` 2 = stopped by an error (here a forced one, `--fail-after`), 3 = finished "partial" (the manuals wait for their group's review). `release` 3 = not finished, 1 = finished "partly released" (in the messy run, the machine changed after approval). Running the same line again resumed every one.

### Days 1–2 capacity and the first subset (planning figures, then what happened)

`onboard:check` estimates Days 1–2 as model groups × 8 min (+ 45 min per model without a manual) against 720 min. These are planning figures, not measurements.

| Run | Estimate (min) | Fits? | First subset: groups, machines | Launch versions: included / left out |
|---|---:|---|---|---|
| 25 reuse | 24 | yes | — | v1-dd4a6cce: 25 / 0 |
| 25 many | 80 | yes | — | v1-b69db77f: 25 / 0 |
| 100 reuse | 48 | yes | — | v1-ff7f0ade: 100 / 0 |
| 100 many | 320 | yes | — | v1-ecbbacb4: 100 / 0 |
| 250 reuse | 80 | yes | — | v1-b3682e32: 250 / 0 |
| 250 many | 800 | no | 90 groups, 230 machines | v1-878db17d: 230 / 20; v2-d5e49339: 20 / 0 |

### The messy batch (observed)

| What | Observed |
|---|---|
| Customer questions per check round | 6 → 2 → 0 |
| Questions email versions | 2 |
| `onboard:check` runs | 4 |
| Left out for now | E20-01 |
| Mulemark's own items at Day 0 / warnings | 11 / 14 |
| Caught at the group review | wrong manual, link can't open (2 of 10 groups) |
| Package versions / plan versions / launch versions | 2 / 2 / 2 |
| Groups reviewed again for plan v2 | 10 (0.8 min of calls). After finding 4 was built: 2, with 8 carried (0.2 min) |
| Machines with a note in version 1 | 12 |
| "No photo yet" in version 1 (approved with the rest) | 00201, 00203, C301-01, C301-03, DD10X-01, SL-013 |
| Changed after approval, held back, then version 2 | TG 5762 |

`status` after each step (checked by the test at every step):

| After | Stage | Next step owner | Draft to send |
|---|---:|---|---|
| list in inbox | 2 | mulemark | — |
| check 1 | 4 | customer | `check\questions-email.txt` |
| check 2 | 4 | customer | `check\questions-email.txt` |
| check 3 (Day 0) | 5 | mulemark | `check\received-email.txt` |
| plan v1 | 5 | mulemark | — |
| apply stopped | 5 | mulemark | — |
| apply resumed | 6 | mulemark | — |
| review v1 (two groups held) | 6 | mulemark | — |
| plan v2 | 5 | mulemark | — |
| report | 6 | mulemark | — |
| launch v1 | 7 | customer | `check\email-03-v1.txt` |
| approved v1 | 8 | mulemark | — |
| release v1 stopped | 8 | mulemark | — |
| release v1 (partly) | 9 | mulemark | `check\email-04-v1.txt` |
| tags v1 | 10 | mulemark | — |
| launch v2 | 10 | mulemark | — |
| release v2 | 9 | mulemark | `check\email-04-v2.txt` |
| tags v2 | 10 | mulemark | — |
| verification (SIMULATED) | 10 | mulemark | — |
| verification (SIMULATED, all typed) | 10 | mulemark | — |

### Estimated hands-on time (ESTIMATES, not measured)

Formulas: Mulemark's page checks = model groups × 8 min; manual research = models without a manual × up to 45 min (none in the six matrix runs: every model came with a manual file or link); the customer's page check = model groups × 2 min (an assumption). Fixed time per batch, from the kit: 15 min before the call and a 30–45 min call. No person was timed in E5B: observed hands-on minutes come only from a real batch's `time` log.

| Run | Model groups | Mulemark: page checks (h) | Mulemark: fixed (h) | Customer: page checks (h) | Days 1–2 capacity used (720 min) |
|---|---:|---:|---:|---:|---:|
| 25 messy | 10 | 1.3 | 0.75–1.0 | 0.3 | 11% |
| 25 reuse | 3 | 0.4 | 0.75–1.0 | 0.1 | 3% |
| 25 many | 10 | 1.3 | 0.75–1.0 | 0.3 | 11% |
| 100 reuse | 6 | 0.8 | 0.75–1.0 | 0.2 | 7% |
| 100 many | 40 | 5.3 | 0.75–1.0 | 1.3 | 44% |
| 250 reuse | 10 | 1.3 | 0.75–1.0 | 0.3 | 11% |
| 250 many | 100 | 13.3 | 0.75–1.0 | 3.3 | 111% |

## 3. Findings

1. **The first subset could not finish (found and fixed).**
   - **What happened:** in the 250-machine, 100-model run, version 1 (the first subset) was released. Then `apply` with the approved plan refused the remaining groups: "the approved plan differs".
   - **Why:** the released machines are no longer held, so the planner treated them as live: no page, cover or manual changes. That made the plan computed now differ from the one approved.
   - **The fix, `asOfPlan`:** `apply --approved-plan` now plans the machines that a launch of that same plan released as they were when it was approved.
     - It matches them by the launch's `plan_sha256`, in `lib/onboarding/batch/plan.ts` and `cli.ts`.
     - The executor still adds nothing renters see to a live machine.
     - `plan` and `preflight` never use it.
   - **Verified by:** a unit test, then the 250-machine run end to end.
2. **A dead manual link is caught only at the group review (by design, recorded).**
   - No tool opens a customer's links: automatic link checking is a listed non-goal, and opening customer URLs from a script is a risk of its own.
   - The `.invalid` link passed every machine check and the report. The person reviewing the group caught it, because the checklist says to open the manual.
   - Keep that step. A link check would be a later product decision.
   - **2026-12-11:** still not decided ([DECISIONS.md §8](DECISIONS.md#8-after-e5b-decided-2026-12-11), item 6).
3. **One invalid contact email stops the whole batch (reported; accepted for now, 2026-12-11).**
   - A person's invalid email is an organization blocker (`lib/onboarding/batch/plan.ts`, `person-email`), and `apply` refuses the whole batch while one exists (`apply.ts`).
   - In the rehearsal, `onboard:check` asks the customer first (one of the six questions), so it never reached `apply`.
   - Letting the machines through and leaving only that person's invite out would change what an organization blocker means.
   - **Decided (Josh, 2026-12-11):** "that is what it is for now". Unchanged ([DECISIONS.md §8](DECISIONS.md#8-after-e5b-decided-2026-12-11)).
4. **A group's review belongs to its plan version (reported; built 2026-12-11).**
   - After the two corrections, plan v2 needed all of its groups reviewed again, including the unchanged ones.
   - Carrying a review forward when a group's content is unchanged would save those calls, but it changes what a review record means.
   - **Built after E5B (`bf6c1bc`):** a review now means "this group's exact content". It stores the group's fingerprint, and `apply` of a new plan carries it forward when nothing in the group changed ([ONBOARDING_BATCH.md §7](ONBOARDING_BATCH.md#7-qa-and-review)).
   - **The messy run again, on that code:** plan v2 carried 8 reviews from plan v1. Only the 2 corrected groups were reviewed, in 2 calls (9.7 s), against 10 calls (46.3 s) in E5B. Those 2 were never reviewed on plan v1, because their review caught the problems, so `apply` listed them as not reviewed yet.
5. **One review per call (not changed).**
   - Each `review --approve` took about 4 seconds (median 4.2 s, slowest 5.3 s; §2), mostly Node's start-up and the database.
   - At 100 groups that's about 7 minutes of waiting in all, next to about 13 hours of checking (8 minutes per group).
   - A several-groups-at-once review wasn't built: the wait is small next to the work.
6. **The customer's page check grows with their models (a limit, kept in the runbook).**
   - The customer checks one page per model, and the rehearsal had 3 to 100 per batch.
   - The kit tells them "20–30 minutes" on a phone, and about 1–2 hours in all. At about 2 minutes a page (an assumption), that holds up to about 10–15 models, and the 1–2 hours up to about 30.
   - The runbook (§3) says to tell a customer with more models at the call. The wording is listed for the commercial review.
7. **`npm audit`: 10 entries, all in dev tools** (`--omit=dev`: 0).
   - The new one is `unzipper` under `exceljs` (GHSA-2756-j7rr-9464). The kit's code reads workbooks through `exceljs`' JSZip path, never `unzipper`.
   - No dependency changed in E5B ([DEPENDENCY_ADVISORIES.md](../DEPENDENCY_ADVISORIES.md)).
8. **Mulemark can't change a drafted page (reported; built 2026-12-11).**
   - The cold read's change request showed it (§5). A batch adds what's missing, but never replaces page text, a photo or a document already drafted, and the owner console had no page editor.
   - Only the customer could change those, signed in to the app.
   - A concierge service may want Mulemark to make such changes itself, with an owner-console page editor or a batch that can replace content.
   - **Built after E5B (`fc2f618`):** the owner console's **Machines** tab edits one machine's page text, photo, return checklist and documents, on the customer's instruction. Every save records who asked, their title, how and when. It never publishes, and the launch rules still apply (runbook §5).
9. **After a partly released version, the app's review page lists the live machines as removed (found; the email and report fixed; the page fixed 2026-12-11).**
   - The database links each new version to the one before it, whatever that version's status. The app's "What changed since version N" compares the two, so v2, which held only the machine kept back from v1, listed v1's 23 live machines as "Removed".
   - The messy run on `35d03f9` showed email 03 doing the same, under "This version replaces v1". `829ac8a` fixed the email and the launch report: a version after a release "follows" it, and both say the live machines stay live.
   - The app's page was unchanged, since E5B changes no app screen.
   - **Fixed after E5B (`b5d6523`):** the review page shows the machines a released version put live as staying live ("23 machines that version 1 put live stay live"), not as "Removed". It's the same for the customer and the owner, and a browser test covers it.

## 4. The service target and its limits

**The target:** the preview is ready for the customer to approve on the 3rd working day after Day 0 (Monday to Friday, Pacific Time). It's provisional, and a target, not a guarantee. The runbook states it with its conditions, what it doesn't cover, the customer's time and the bottlenecks: [ONBOARDING_OPERATIONS_RUNBOOK.md §3](../ONBOARDING_OPERATIONS_RUNBOOK.md#the-service-target-and-its-limits).

**What the measurements support:**
- **Machine time is minutes, not days.** Every command of the largest run (250 machines, 100 models) took 532 seconds in all, about 10 minutes start to finish. The smallest (25 machines, 3 models) took 58 seconds.
- **People's work sets the date, and it's per model group.** At 8 minutes a group (an estimate), 6 of the 7 runs fit Days 1–2. The 250-machine, 100-model run (800 minutes against 720) got a first subset of 90 groups and 230 machines; its other 20 machines followed as version 2 with the same approved plan.
- **Every forced stop resumed cleanly,** with no duplicate machine, code or file in any run.
- **The customer's check is one page per model:** from about 6 minutes to about 3.3 hours across these runs, at 2 minutes a page (an estimate). The kit's "20–30 minutes" fits about 10–15 models.

**Not measured:** anyone's hands-on time, staging, real links and real email (§6).

## 5. The cold read

**What ran:** on 2026-12-09 a fresh agent, given only the runbook, the quick guide and the kit with its two READMEs, ran a messy batch end to end on this PC's local database. A stand-in tool played the customer and the owner console: it answered the questions, created the organization, invited the Administrator, asked for a change and approved.
- **The batch:** "Coldread Rentals", 25 synthetic machines in 10 models, with the messy run's problems.
- **Where it got to:** stage 10 with `v4-b8b016ff`: 23 machines live and their tag files made. GN-020 and GN-021 were left out. It took about 22 minutes of the agent's own time, which says nothing about a person's.
- **On the way:** one round of 6 questions before Day 0, 4 plans, 4 launch versions and 38 group reviews (the same 10 groups, reviewed up to four times).

**Where it got stuck (2):**
1. **Red items it couldn't clear.** After every group was reviewed, `report.html` still showed a red blocker on all 25 machines ("the page text is a category template"), and no document said how to clear it. It went on by reading other documents and deciding for itself.
2. **A change request it couldn't make.** After v1, the customer asked for one model's manual to be for staff only.
   - The workbook route gave a new version with no change in it.
   - `--update=GN-020.manual_share` was accepted without a word, and `launch` then left the machine out.
   - It ended by leaving both machines of that model out with `--exclude`. The version records that as "at the customer's request", which isn't what happened.

**What it found (26 notes, F-a to F-z), and what was done:**

| Found | Done | Where |
|---|---|---|
| The template-text blocker stays red after the group review (F-i, F-p) | Shown as accepted at the group review, with the reviewer; the runbook's Day 2 explains it | `fdbeee6`; runbook |
| A change request can't be made (F-u) | A field a batch doesn't update is refused at `plan`, `preflight` and `apply`, naming the fields that are. §5 says what can change and who changes it | `35d03f9`; runbook §5 |
| Dates in UTC: `status` and the report disagreed on Day 0 (F-f) | Pacific Time everywhere | `fdbeee6` |
| `time` refused before the organization existed (F-g) | Works from the first day | `fdbeee6` |
| Preflight pointed at a deleted questions email (F-h); stage 5 didn't move on after a clear preflight (F-k) | Fixed | `fdbeee6` |
| Stage 9 said to send email 04, then run `tags`, but the tag status comes from `tags` (F-y) | `tags` first | `fdbeee6`; runbook §2, §5 |
| The launch report didn't show "No photo yet" (F-w) | It lists the notes the customer sees in the app | `fdbeee6` |
| `review` didn't show which groups were reviewed; one fix cost 8 reviews (F-n, F-s) | `review` shows each group's review for this plan and how many are done. Day 2: check every group before recording any review. *Since 2026-12-11, a new plan keeps the reviews of unchanged groups (finding 4), so a review is recorded as each group passes* | `35d03f9`; runbook Day 2; `bf6c1bc` |
| Email 03 for v2 to v4 didn't say what changed, and asked again for notifications already set (F-x) | It says what's different, and the ask fits a repeat | `35d03f9` |
| `status` kept the change request's step through the work (F-v) | It follows the work, and notes a newer plan behind an open version | `fdbeee6`, `35d03f9` |
| "package v0", "(E5A)", and the waiting hours not shown (F-q, F-l, F-t) | Fixed | `35d03f9` |
| `{{sender_name}}` left in the drafts (F-b) | §1: fill what's in double braces (PLACEHOLDERS.md); `--sender` and `--operator` fill the name | runbook §1 |
| `status` said to save the customer's reply in `inbox\`, where the check flags it (F-c) | Answers go into the workbook, files into `inbox\`'s folders | `a4f64b6`; runbook §3 |
| "Your work" and `prepared.json` not explained (F-d) | Explained | internal README |
| Whom to invite (F-j) | The people `report.html` lists, with their roles | runbook Day 1 |
| A failed group check had no next step; "the same line as Day 1" after a new plan (F-m, F-o) | The paths for each failure; `apply` the newest plan file | runbook Day 2 |
| Three counters: questions email, plan and batch versions (F-q) | A short glossary | runbook §2 |
| Whether names may be tidied | Keep them as the customer wrote them; ask before more than an obvious typo | runbook Day 0 |

**Checked again on the same batch after the fixes:** `review` printed "10 of 10 groups reviewed for this plan"; `plan --update=GN-020.manual_share` was refused (exit code 1); `report.html` named "package v4" and the hour waiting on the customer; `status` gave stage 10, with the reminder to send email 04.

**Not changed:**
- **F-a:** the workbook was already filled because the cold read's setup filled it, not `onboard:check`.
- **F-e:** the warning names one category with its own return checklist, not all of them.
- **F-r:** `apply`'s log says "file row claimed". It's an internal word, and harmless.
- **F-z:** the tag-install sheet is the kit's general one, because who attaches the tags is still open (decision D5). *Closed 2026-12-11:* the customer attaches them unless their agreement says Mulemark does, and the sheet now speaks to the customer's team (`6f37fd9`).
- **The approver's title:** the stand-in approved as "Operations Manager" while the CALL SHEET said "Rental manager". The approval records what the approver types, so nothing compares the two.

**The messy run, re-run after each fix (verification only; the tables in §2 stay those of `436d35f`):**

| Commit | Tests | Time | What it showed |
|---|---|---:|---|
| `fdbeee6` | 5 passed | 211 s | Nothing new |
| `35d03f9` | 5 passed | 219 s | Email 03 for v2, after v1 was partly released, said "replaces v1" and listed the 23 live machines as "no longer in it" (finding 9) |
| `829ac8a` | 5 passed | 215 s | Email 03 for v2 follows v1, and the live machines stay live. The test now checks that line |
| `bf6c1bc` (2026-12-11, after E5B) | 5 passed | 298 s | Plan v2 carried 8 group reviews from plan v1, and only the 2 corrected groups were reviewed (finding 4) |

`a4f64b6` changes one sentence of `status`. Its unit test covers it, so the batch wasn't run again.

## 6. Limits of this rehearsal

- **Machine time only, on one PC:** Windows 11, Node 24, the local Supabase stack in Docker. Staging ran at about twice the local time in E4B ([E4B_REHEARSAL.md §4](E4B_REHEARSAL.md#4-staging-2026-12-04)); E5B didn't run on staging (decision D7).
- **No person was timed:** the estimates are formulas over observed counts.
- **The customer's screens weren't used:** the approval came from the database function they call. E5A's browser tests cover the screens (`tests/e2e/launch/`).
- **Physical steps were stand-ins:**
  - the printed proof's scan was simulated, recorded as one scan;
  - no tag was attached;
  - verification lines 9 and 10 stayed "Not yet — needs a person". A SIMULATED sheet with them typed as passed still didn't move the batch past stage 10.
- **No link or email was really tried:**
  - customer links were never opened (the dead link was a `.invalid` address);
  - no email was sent: the emails are drafts, checked for their content.
