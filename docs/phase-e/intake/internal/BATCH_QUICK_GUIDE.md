# Batch quick guide (from the filled workbook to review-ready drafts)

Everything here is a draft: nothing is published, nobody is invited or emailed, no tag codes are made. The full
reference is `docs/phase-e/ONBOARDING_BATCH.md`.

**Before you start:** `onboard:check` is clean enough to go on (the to-do list's own items are yours), and the
customer's organization exists in the owner console with the right plan. Copy its id from the address bar
(`/owner/organizations/<id>`).

Below, `<t>` is `staging` while we test, later `production`. "Co" is the company name you used for `onboard:start`.

| # | Run | What you get | What you do |
|---|---|---|---|
| 1 | `npm.cmd run onboard:<t> -- preflight "Co" --org=<id>` | `check\report.html`, `check\questions-email.txt` | Read the report. Send the email if it has questions (it is the only one) |
| 2 | *(optional)* `npm.cmd run onboard:<t> -- enrich "Co"` | Manual suggestions per model | `enrich "Co" --accept=<id> --reviewer="Josh Paetz"` for each one you checked |
| 3 | `npm.cmd run onboard:<t> -- plan "Co"` | `check\plan-v<k>.json` and its SHA-256 | Read the counts; approve it |
| 4 | `npm.cmd run onboard:<t> -- apply "Co" --approved-plan="<that file>"` | The drafts, in chunks | If it stops, run the same line again: it resumes |
| 5 | `npm.cmd run onboard:<t> -- review "Co" --model=<key>` | The group's checklist | Open the preview link, check it, then add `--approve --reviewer="Josh Paetz"` |
| 6 | `apply` again (same line as 4) | The approved manuals linked | — |
| 7 | `npm.cmd run onboard:<t> -- report "Co"` | Machine checks plus the review list | Fix anything red; invite the people listed (owner console → Users) |

**Log your time** as you go: `npm.cmd run onboard:<t> -- time "Co" --activity=review --minutes=20`.

**If the customer sends a corrected list:** save it in `inbox\`, run `onboard:check`, then steps 1, 3, 4. Machines the
batch already made keep everything you or the customer edited; to change one of their fields on purpose, add
`--update=<code>.<field>` to `plan` and `apply`.

**To undo a batch:** `abort "Co"` if `apply` is running, then `rollback "Co"` (it lists what it would remove and what it
keeps), then `rollback "Co" --apply --approved-plan="check\rollback-plan.json"`. Undone by mistake? Run step 4 again.

**It refuses when:** the organization is Northridge or on the Demo plan; on a hosted target, the organization is not on
the tracked test list yet; the package is for another company; the plan has fewer tags left than the batch needs (raise
the plan, or set those machines to "No tag for now"); someone else's `apply` is running.
