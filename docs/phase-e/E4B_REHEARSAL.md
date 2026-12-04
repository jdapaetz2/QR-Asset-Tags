# E4B rehearsal: measured results

Synthetic packages only: fictional companies, makes, people, `example.com` emails and 604-555-01xx phones, with four
showcase models mixed in (Big Tex 35SA and 14LP, Bobcat E20, Cat 301.5). `scripts/onboarding/synthetic.mjs` generates
them; `tests/phase-e-local/onboarding.local.test.ts` runs them through the real CLI (`npm run test:phase-e-local`).

- **Machine time only.** Measured on the operator's PC (Windows 11, Node 24, the local Supabase stack in Docker) on
  2026-12-04. Every command includes about 3–4 s of start-up (the guard, then loading the app's TypeScript importer).
- **Customer time is never inferred** from these numbers.
- **No operator minutes were logged.** The assistant ran this rehearsal, so `time` has nothing to report until the
  first real batch.

## 1. Scenarios (all pass: 14 of 14; the whole local suite 60 of 60)

| Scenario | Result |
|---|---|
| A photo whose name hides its extension (U+202E) | Preflight refuses to freeze the package (exit 1) and names the entry; nothing is frozen until the operator removes it |
| Preflight | The report and the one customer email are written; nothing is written to the database; counts, never a percentage |
| Plan | The same inputs give the same plan hash twice |
| Apply stopped partway (`--fail-after=8`), then resumed | Exit 2 partway; the next `apply` resumes; every planned machine exists once, private, page unpublished, no QR rows |
| Review, then apply | 2 model groups reviewed; the next `apply` links their manuals to 12 machines; `report`: 111 machine checks pass, 0 fail |
| Retry | Creates nothing: machines, pages, documents, covers and library files unchanged |
| Wrong organization | `plan --org=<another>` is refused: the batch folder belongs to its own organization |
| Forged plan | A plan edited to name another organization is refused: it differs from the plan computed now |
| Rollback | The dry run lists what it would remove and keeps the 1 machine a person edited; the approved rollback removes the rest |
| Rollback by mistake | Applying the same plan again runs as version 2: the removed drafts come back, the edited machine keeps its edit, version 1 stays rolled back; 0 checks fail |
| Tag shortfall | 25 machines against a plan with 2 tags left: preflight shows "STOPS THE BATCH" with the numbers; `apply` refuses (exit 1) and writes nothing |
| Two applies at once | One holds the lease; nothing is created twice; a final `apply` completes |
| Two tenants | The same package into two organizations: no ledger item or document crosses organizations; identical bytes are stored once per organization |
| 100 and 250 machines | §2 |

## 2. Machine time

| Package | Machines | Models | Package | Preflight | Plan | Apply | Uploaded | Covers | Manuals stored |
|---|---|---|---|---|---|---|---|---|---|
| 25 messy, model reuse | 25 listed, 18 drafted | 3 | 33 files, 1.3 MB | 5.5 s | 4.6 s | 11.2 s (stopped, then resumed) | not measured | 11 | 0 hosted, 2 links |
| 100 clean, model reuse | 100 | 6 | 107 files, 4.3 MB | 5.3 s | 4.8 s | 17.4 s | 3.9 MB | 89 | 1 file |
| 250 clean, many models | 250 | 100 | 447 files, 14.1 MB | 8.4 s | 7.3 s | 67.5 s | 10.6 MB | 225 | 62 files |

- **Messy batch, after apply:**
  - `review` of its 2 manual groups took 7.8 s in all;
  - the `apply` that linked the manuals took 4.7 s;
  - `report` took 3.5 s.
- **Reuse:**
  - A manual is stored once per model group and linked to each machine. At 250 machines that is 62 stored files, not one copy per machine.
  - Covers are re-encoded to the dashboard's cover profile, so the upload is smaller than the package.
- **Documents wait for review.** The scale runs stop before `review`, so their 100 and 250 manual links wait, as designed.
- **Not every machine has a cover.** Machines without photos get no cover: 89 of 100, 225 of 250.

## 3. What the messy package's check caught

The generator injects 15 problems:
- a missing manual file;
- a unit number that lost its zeros;
- a duplicate;
- `EX-1` / `ex-1` and a full-width `EX-１`;
- a formula in a name;
- an "Unknown" model and a make without a model;
- machines with no photos;
- a photo whose name hides its extension;
- an invalid support email and a phone with words around it;
- `javascript:` and `file:` rows;
- a compressed-workbook bomb.

Each was settled once, by the right person:

| Who | What | Count |
|---|---|---|
| The customer | **One email, 7 questions**, grouped by model: the support email; the duplicate and `EX-1`/`ex-1` pair (asked once, for 4 machines); the number that lost its zeros; the name held back as a formula; the look-alike `EX-１`; two models to name | 7 questions; 7 machines held back until answered, 18 drafted |
| Mulemark (internal) | The missing manual file, the maker's link to find, pages to prepare, photo folders to check, the `javascript:` and `file:` rows (listed as files not received; a link must be `https`), the bomb (an unusable file type, never opened) | 13 to-do items |
| Warnings only | The phone with words around it (no Call button), manuals by link only, no photo yet | 12 |
| The operator, before anything else | The photo whose name hides its extension: the package is not frozen until it is removed | 1 |

**Decisions the operator made, counted:**
- removed 1 refused file;
- approved 1 plan;
- reviewed 2 model groups;
- approved 1 rollback.

**The work that remains is authoring:** 16 of the 18 drafted pages come from a category template and wait to be prepared from the manual and the customer's rules. Every templated page is counted this way, and the measurements count it apart from exceptions: the clean 100 and 250 runs had 0 exceptions, and 100 and 250 pages to prepare.

## 4. Staging

Runs after migration 0043 is applied to staging: the same 25-machine messy package, in the fictional "Synthetic
Rehearsal Rentals (staging test)". The results are recorded here then.

## 5. Limits of this rehearsal

- The packages are synthetic. Real lists will be messy in other ways; the checks are only as good as the cases they
  were tested with.
- **Local stack:** there is no network between the tool and the database or Storage. Staging adds round trips (§4).
- **HEIC:** only the unit tests' generated samples were used. The real-photo HEIC test runs only when a local sample
  folder (`MEDIA_FIXTURES_DIR`) is present, and it was not.
- **The 100- and 250-machine runs** are clean packages that stop before review. The messy run covers the review, link,
  report and rollback paths.
