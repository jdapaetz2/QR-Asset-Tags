# Onboarding a customer (internal, kit 2.1)

**The customer's part** (about 1–2 hours):
- one 30-minute call;
- their equipment list, exactly as their rental software exports it;
- checking one page per model on a phone;
- approving in the app (or an "Approved" reply, which you record for them).

Putting the tags on isn't in that time: the customer does it, unless their agreement says Mulemark does.

**Your part** is everything else. The day-by-day routine, the twelve stages, the scope rules, the tag handoff, the verification checklist and the follow-up are in **[ONBOARDING_OPERATIONS_RUNBOOK.md](../../../ONBOARDING_OPERATIONS_RUNBOOK.md)**. The commands, in order, are in **[BATCH_QUICK_GUIDE.md](BATCH_QUICK_GUIDE.md)**.

Customer files live in `%USERPROFILE%\Mulemark-Customer-Intake\<company>\batch-<n>\`, never in Git or OneDrive. The commands refuse to write inside this repository. Run them from the project folder.

## The two intake commands

| Command | Does |
|---|---|
| `npm.cmd run onboard:start -- "Company" [--sender "Your Name"]` | Starts a batch: the setup workbook, `inbox\` and its folders, `to-send\` (the what-to-expect sheet and the list template) and `email-1-welcome.txt`. Your name is remembered after the first time |
| `npm.cmd run onboard:check -- "Company"` | Fills MODELS and ASSETS from their list (once, after a backup), checks everything, and writes `check\`: the to-do list, then the questions email while anything is open, or the received email (Day 0) once nothing is |

After Day 0, the batch commands take over: `npm.cmd run onboard:<local|staging|production> -- <command> "Company"`.

## What `check\` holds

**Written by `onboard:check`:**

| File | What it is |
|---|---|
| `to-do.md` | Your list: what to ask the customer, your own work, and one line per kind of warning |
| `questions-email.txt` | The one consolidated request, while anything is open. Each question lists its choices. Each time the questions change, a numbered copy (`questions-email-v<n>.txt`) marks what's new, still open or answered |
| `received-email.txt` | Day 0: everything is in, the target date and any first subset |
| `readiness.xlsx` | The same items, sortable |
| `current-import.csv`, `manifest.json`, `run.json`, `fleet-mapping.json` | The import CSV, the batch for the import, the record of the run, and what the fill did with their columns |

**Written by the batch commands:**

| File | Written by | What it is |
|---|---|---|
| `report.html` | `preflight`, `plan`, `apply`, `report` | The plan's report, with each machine's preview link |
| `plan-v<k>.json` | `plan` | The plan to approve |
| `launch-v<k>.html`, `email-03-v<k>.txt` | `launch` | The version for the customer, and the preview email |
| `email-04-v<k>.txt` | `release` | The go-live email, from what was actually released |
| `pilot-verification.xlsx` | `tags` | The go-live checklist |
| `time-log.jsonl` | `time` | Your hands-on minutes |
| `run-log.jsonl` | Every command | Machine time and exit codes |

The tag files and the tag order go in `tags\<version>\`.

## Your work in `to-do.md`

"Your work" is Mulemark's part, done on Days 1–2. It never holds the batch before Day 0.
- **Manuals:** find the maker's official manual, up to 45 minutes a model, official sources only (or `enrich` after `plan`).
- **"Prepare the equipment page from the manual and their rules, then review it":** every page starts as its category's template, and Mulemark changes a drafted page only on the customer's instruction. So this item is done at the Day 2 group check (runbook, Day 2): the review records that the group's page, as drafted, fits the manual and their rules. Text that doesn't fit goes back to the customer, who changes it in the app or tells Mulemark what it should say (runbook §5).
- **A model with an approved reusable pack** (from the content library):
  - put a `prepared.json` in the batch folder (the format is in `../example-run/inputs/prepared.json`);
  - rename the model on MODELS to the pack's `model_name`, and copy its manual link;
  - add `"manual_cleared": true` only when that pack's manual and its rights were reviewed.

  Its page item then drops off this list, and so does its manual question when cleared. Its page is still checked at the group review, like the others.

## What's here

| File | For |
|---|---|
| `../customer/` | The only files a customer gets. **At the start:** the what-to-expect sheet and the list template. **When they offer photos or manuals:** the photos-and-files sheet. **At go-live:** the staff-scan sheet and the tag-install sheet, which `release` copies into `to-send\` |
| `emails/` | The six email templates, one per moment of the service, and [what's left for you to fill in](emails/PLACEHOLDERS.md). The commands write each one filled in |
| `mulemark-setup-workbook-v2.1.xlsx` | The blank setup workbook (`onboard:start` makes each customer's copy) |
| `EXAMPLE-setup-workbook-v2.1.xlsx` | A finished one for a fictional company. `../example-run/` is what `onboard:check` writes for it |
| `scope-and-assumptions-DRAFT.pdf` / `.docx` | The reference for the commercial review and the pilot agreement, with who does what. Not sent as it is |
| `mulemark-what-to-expect.docx`, `mulemark-photos-and-files.docx`, `mulemark-staff-scan.docx`, `mulemark-tag-install.docx` | The sheets in Word, for reviewers' markup |
| `tag-order-v2.1.xlsx`, `tag-order.csv` | The blank tag order. `tags` writes each version's own, already filled in |
| `pilot-verification-v2.1.xlsx`, `pilot-verification.csv` | The blank verification checklist (runbook §8) |
| `pilot-baseline-v2.1.xlsx`, `baseline-queries.sql` | The day 7 and day 30 baseline (observed only), and the read-only queries that fill it |
| `field-mapping-1.2.0.json` / `.csv`, `intake.schema.json` | The workbook's fields, including the retired ones and the safety facts, and the reader's output |

**The two ZIPs** are archives of one kit version, for Mulemark's records only:
- `npm.cmd run phase-e:intake:archives` writes them into `../archives/` (ignored by Git).
- `../ARCHIVES.sha256` holds their committed hashes.
- Never email them: mail filters block ZIPs, and the customer gets each sheet as a PDF, at its stage.

## QA tools (Windows with Microsoft Office)

Each script starts its own hidden Office copy and works on copies of the files (`qa/office-session.ps1`). Word and Excel windows you have open are never touched.

| Script | Does |
|---|---|
| `scripts/phase-e/intake/qa/excel-checks.ps1` | Opens the setup workbooks and the list template in Excel. Checks for repair, dropdowns, Check formulas, the CALL SHEET's Day 0 cells, typed edge cases and the paste test, and exports PDF pages |
| `scripts/phase-e/intake/qa/excel-open.ps1` | Opens any workbook, reports repairs, and exports its PDF |
| `scripts/phase-e/intake/qa/word-checks.ps1` | Opens documents in Word: page and word counts, US English spelling |
| `scripts/phase-e/intake/qa/word-render.ps1` | Renders each Word page to PNG with Word's own layout |
| `scripts/phase-e/intake/qa/spell-corpus.mjs` | Collects a workbook's text for the spelling check |
