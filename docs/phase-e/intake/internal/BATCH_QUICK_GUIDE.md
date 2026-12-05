# Batch quick guide (from the filled workbook to live pages and tag files)

Steps 1–7 make drafts only: nothing is published, nobody is invited or emailed, no tag codes are made. Every machine the
batch creates is **held** by the database until step 10 releases it, whatever tool tries to publish it. Steps 8–11 are
the launch: the customer approves in the app, then `release` publishes and makes one code per machine that wants a tag.
The full references are `docs/phase-e/ONBOARDING_BATCH.md` and `docs/phase-e/LAUNCH_APPROVAL.md`.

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
| 8 | `npm.cmd run onboard:<t> -- launch "Co" --operator="Josh Paetz"` | `check\launch-v<k>.html`, `check\email-03-v<k>.txt` | Read the report; send the email (nothing is sent for you) |
| 9 | *(the customer)* Opens `/dashboard/launch`, then approves or asks for changes | The owner console's **Launch** tab shows it | Changes asked for: fix the drafts, then step 8 again (a new version, with what changed) |
| 10 | `npm.cmd run onboard:<t> -- release "Co" --operator="Josh Paetz"` | Pages live; one code per machine that wants a tag | If it stops, run the same line again: it resumes, and never makes a second code |
| 11 | `npm.cmd run onboard:<t> -- tags "Co"` | `tags\<version>\`: an SVG and a PNG per tag, decoded back to the exact URL, plus `manifest.csv` | Fill the tag order (`check\tag-order.xlsx`) and send it to the tag maker |

**The customer replied "Approved" instead?** Record it in the owner console's **Launch** tab ("Record an approval on the
customer's instruction"): who approved, their title, how and when. It shows as Mulemark's record of their instruction,
never as their own approval. Changes by email are recorded the same way.

**Leave a machine out at the customer's request:** add `--exclude=<code>,<code>` to step 8.

**Log your time** as you go: `npm.cmd run onboard:<t> -- time "Co" --activity=review --minutes=20`.

**If the customer sends a corrected list:** save it in `inbox\`, run `onboard:check`, then steps 1, 3, 4. Machines the
batch already made keep everything you or the customer edited; to change one of their fields on purpose, add
`--update=<code>.<field>` to `plan` and `apply`.

**To undo a batch:** `abort "Co"` if `apply` is running, then `rollback "Co"` (it lists what it would remove and what it
keeps), then `rollback "Co" --apply --approved-plan="check\rollback-plan.json"`. Undone by mistake? Run step 4 again.

**After release:** a machine that changed after the approval stays held ("held back"); prepare a new version for it
(step 8). Staging and local tag files are marked TEST and are never manufactured.

**It refuses when:** the organization is Northridge or on the Demo plan; on a hosted target, the organization is not on
the tracked test list yet; the package is for another company; the plan has fewer tags left than the batch needs (raise
the plan, or set those machines to "No tag for now"); someone else's `apply` is running.
