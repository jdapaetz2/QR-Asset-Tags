# Mulemark onboarding kit (kit 2.1)

Onboarding is a done-for-you service.
- **The customer:** a 30-minute call, their own equipment list, one page per model checked on a phone, and an approval in the app. About 1–2 hours.
- **Mulemark:** everything else. The target is a preview ready on the 3rd working day after everything is in.

How the service runs, day by day: [ONBOARDING_OPERATIONS_RUNBOOK.md](../../ONBOARDING_OPERATIONS_RUNBOOK.md). Nothing here changes the app or Production.

**History:**
- **Kit 2.1** replaced 2.0 on 2026-12-09 (Engineering Phase E5B), so every file matches what the batch tools actually do.
- **Kit 2.0** replaced the 1.0 intake kit on 2026-11-24, at the operator's request ([WORK_LOG](../WORK_LOG.md), "E3 rework").

## What's in it

| Folder | For | Contents |
|---|---|---|
| [`customer/`](customer/) | The only files a customer gets, each at its stage | **At the start:** "what to expect" and the equipment-list template. **When they offer photos or manuals:** "photos and files". **At go-live:** "staff scan" and "tag install". Each sheet is one picture-first page (PDF) |
| [`internal/`](internal/) | Mulemark only | [How to onboard a customer](internal/README.md) and the [batch quick guide](internal/BATCH_QUICK_GUIDE.md). Also: the setup workbook (blank and a fictional EXAMPLE), the six email templates and [their placeholders](internal/emails/PLACEHOLDERS.md), the scope reference (DRAFT), the sheets in Word, the tag order, the pilot verification sheet, the baseline sheet and its queries, the field mapping and the intake schema |
| [`example-run/`](example-run/) | Reference | What `onboard:check` writes for the EXAMPLE: the to-do list, the questions email and its versions, the readiness workbook, the import CSV and the contract manifest |
| [`QA.md`](QA.md) | Record | What was checked and how. [`WALKTHROUGH.md`](WALKTHROUGH.md) is kit 2.0's walkthrough, kept as history |
| `MANIFEST.json`, `ARCHIVES.sha256` | Integrity | Bytes and SHA-256 of every generated file, and of the two ZIPs |

## Commands

Run these from the project folder.

| Command | Does |
|---|---|
| `npm.cmd run onboard:start -- "Company Name" [--sender "Your Name"]` | Starts a customer's batch in private storage: their setup workbook, `inbox\` and its folders, the two files to send, and the welcome email |
| `npm.cmd run onboard:check -- "Company Name"` | Fills MODELS and ASSETS from their list (once), checks everything, and writes the to-do list and the plain-text email drafts |
| `npm.cmd run onboard:<local\|staging\|production> -- <command> "Company Name"` | The batch, from Day 0 to the tag files: [BATCH_QUICK_GUIDE.md](internal/BATCH_QUICK_GUIDE.md) |
| `npm.cmd run phase-e:intake:build` | Rebuilds every generated file in this folder from `scripts/phase-e/intake/` (the same input gives the same bytes) and records the archive hashes |
| `npm.cmd run phase-e:intake:build -- --check` | Rebuilds in a temporary folder and reports any file, or archive hash, that differs from the committed one |
| `npm.cmd run phase-e:intake:archives` | Writes the two ZIPs into `archives\` (ignored by Git) and checks them against `ARCHIVES.sha256` |

**Customer data never goes in Git.** Everything for a customer lives in `%USERPROFILE%\Mulemark-Customer-Intake\<company>\batch-<n>\`. The onboard commands refuse to write inside this repository or OneDrive.

**The ZIPs are archives, never email attachments.** Mail filters block ZIP files, and the customer gets each sheet as a PDF at its stage.
- **`mulemark-customer-kit-v2.1.zip`:** the customer's files.
- **`mulemark-internal-kit-v2.1.zip`:** the internal files, the example run, the manifest, and this kit's guides.

## Changing the kit

1. Edit the sources in `scripts/phase-e/intake/`: the field mapping, the documents' text, the example.
2. Rebuild, and commit the regenerated files with `ARCHIVES.sha256`. The internal ZIP carries this README, the internal README, the quick guide and the operations runbook, so editing one of them changes its hash too.

**Versioning:** a label change keeps its stable key; a new or retired field bumps the field mapping's version. Retired keys are listed with their reason, and older workbooks still read.

**DRAFT marks:** the marks on commercial and legal wording come off after those reviews. Set `REVIEWED` in `documents.mjs`, then rebuild.
