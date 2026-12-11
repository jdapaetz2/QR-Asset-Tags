# Batch quick guide (from the filled workbook to live pages and tag files)

**Steps 1–8 make drafts only:** nothing is published, nobody is invited or emailed, and no tag codes are made. The database **holds** every machine the batch creates until step 11 releases it, whatever tool tries to publish it.

**Steps 9–13 are the launch:** the customer approves in the app, then `release` publishes and makes one code per machine that wants a tag.

**References:**
- the day-by-day service: `docs/ONBOARDING_OPERATIONS_RUNBOOK.md`;
- the commands: `docs/phase-e/ONBOARDING_BATCH.md` and `docs/phase-e/LAUNCH_APPROVAL.md`.

**Before you start:**
- `onboard:check` has written `check\received-email.txt` (Day 0: nothing left to ask the customer).
- The customer's organization exists in the owner console with the right plan. Copy its id from the address bar (`/owner/organizations/<id>`).

**In the commands below:**
- `<t>` is `local` for practice, `staging` while we test, `production` for a real customer.
- "Co" is the company name you used for `onboard:start`.
- "Your Name" is recorded as who did the step.

**Where things stand, at any time:** `npm.cmd run onboard:<t> -- status "Co"` prints the stage, who's next, the next step and the draft to send.

| # | Run | What you get | What you do |
|---|---|---|---|
| 1 | `npm.cmd run onboard:<t> -- preflight "Co" --org=<id>` | `check\report.html` | Read it; fix any organization blocker in the owner console. Once it's clear: enter the company phone and email (Settings), and invite the people the report lists under "People to invite" (Users), each with the role shown |
| 2 | `npm.cmd run onboard:<t> -- plan "Co"` | `check\plan-v<k>.json` and its SHA-256 | Read the counts |
| 3 | *(optional)* `npm.cmd run onboard:<t> -- enrich "Co"` | Manual suggestions per model | `enrich "Co" --accept=<id> --reviewer="Your Name"` for each one you checked, then step 2 again |
| 4 | `npm.cmd run onboard:<t> -- apply "Co" --approved-plan="<the plan file>"` | The drafts, in chunks. It normally ends "partial": the manuals wait for steps 5–6 | If it really stops, run the same line again: it resumes. `status` tells the two apart |
| 5 | `npm.cmd run onboard:<t> -- review "Co"` | The model groups, and whether each is reviewed for this plan, carried from an earlier plan, or changed since | For each group still to review, open a machine's preview link in `check\report.html` and check it. A new plan keeps the reviews of groups that didn't change (runbook, Day 2) |
| 6 | `npm.cmd run onboard:<t> -- review "Co" --model=<key> --approve --reviewer="Your Name"` | The group's review, recorded | One line per group, as it passes |
| 7 | `apply` again, with the newest plan file | The reviewed manuals linked; "applied" once every group is reviewed | — |
| 8 | `npm.cmd run onboard:<t> -- report "Co"` | Machine checks plus the review list | Each machine's template-text entry shows as accepted at its group's review. Fix anything still red |
| 9 | `npm.cmd run onboard:<t> -- launch "Co" --operator="Your Name"` | `check\launch-v<k>.html`, `check\email-03-v<k>.txt` | Read the report; send the email (nothing is sent for you) |
| 10 | *(the customer)* Opens the link, checks one page per model, then approves or asks for changes | The owner console's **Launch** tab shows it | Changes asked for: below |
| 11 | `npm.cmd run onboard:<t> -- release "Co" --operator="Your Name"` | Pages live; one code per machine that wants a tag; `check\email-04-v<k>.txt`; the staff and tag-install sheets in `to-send\` | If it stops, run the same line again: it resumes, and never makes a second code |
| 12 | `npm.cmd run onboard:<t> -- tags "Co"` | `tags\<version>\`: an SVG and a PNG per tag, each decoded back to the exact URL; `manifest.csv`; `tag-order-<version>.xlsx` with the approval and version filled in; and `check\pilot-verification.xlsx` | Fill in email 04's tag status from the tag order, attach the two sheets in `to-send\` and send it. Send the files for a proof. Type each queue date on the tag order's HANDOFF sheet as it happens |
| 13 | After delivery | The tags on the machines | Attach them (`mulemark-tag-install.pdf`), scan one, then a named person fills verification lines 9 and 10 |

**Every email is a draft.** Before sending, fill in anything still in `{{double braces}}` (`internal/emails/PLACEHOLDERS.md` says what each is).

**The customer replied "Approved" instead?** Record it in the owner console's **Launch** tab ("Record an approval on the customer's instruction"): who approved, their title, how and when.
- It shows as Mulemark's record of their instruction, never as their own approval.
- Changes asked for by email are recorded the same way.

**Changes asked for** (runbook §5):
- **A fact from their list:** correct the workbook and run `onboard:check`. Then steps 2 and 4 with the same `--update=<code>.<field>` for each machine already drafted, then steps 5–9. A batch updates only `asset_name`, `category`, `make`, `model`, `serial_number`, `year`, `support_phone_override` and `support_email_override`, and refuses any other field.
- **The page itself** (text, photo, checklist, a document and who sees it): the customer changes it, signed in to the app (Assets › the machine). If they ask Mulemark to, use the owner console › the customer › **Machines** › **Edit**, with their instruction (who, title, how, when). Then step 9 again.
- In the new `launch-v<k>.html`, "Changes since" must name each machine you changed. None named means the change didn't land.

**Leave a machine out:**
- **At the customer's request, and only with their agreement** (the emails say it was left out at their request): set ASSETS › This batch to "Leave out for now" before step 1, or add `--exclude=<code>,<code>` to step 9.
- **A machine still waiting on an answer or a review** is left out by `launch` on its own, with the reason.

**Not every model group fits Days 1–2?** `received-email.txt` proposes a first subset.
1. Review only those groups at steps 5–6. At steps 7–8, `apply` ends "partial" and `report` may exit 1 for the others: expected.
2. At step 9, `launch` leaves the rest out as "finishing".
3. After step 11, review the remaining groups, then repeat steps 7 (with **the same plan file**), 8, 9, 11 and 12. The live machines stay as they are.

**Log your time** as you go:

```powershell
npm.cmd run onboard:<t> -- time "Co" --activity=review --minutes=20
```

The activities are intake, call, correspondence, preflight, mapping, research, authoring, review, qa, launch, release, tags and install.

**If the customer sends a corrected list:** the check reads a list only the first time, so type the changes into ASSETS and MODELS. Then `onboard:check`, and steps 1, 2 and 4–8. `apply` carries the reviews of groups that didn't change and lists the ones to review again.
- Machines the batch already made keep everything you or the customer edited.
- To change one of their fields on purpose, add `--update=<code>.<field>` to `plan` and `apply` (the fields are listed above).

**To undo a batch:**
1. `abort "Co"`, if `apply` is running.
2. `rollback "Co"`: it lists what it would remove and what it keeps.
3. `rollback "Co" --apply --approved-plan="check\rollback-plan.json"`.

Undone by mistake? Run step 4 again.

**After release:**
- A machine that changed after the approval stays held ("changed since approval"); prepare a new version for it (step 9). That version follows the released one: its review page and email 03 say the live machines stay live.
- Staging and local tag files are marked TEST and are never manufactured. A local or staging verification sheet is SIMULATED and never counts.

**It refuses when:**
- the organization is Northridge, or on the Demo plan;
- on a hosted target, the organization isn't on the tracked onboarding list yet;
- the package is for another company;
- the plan has fewer tags left than the batch needs (raise the plan, or set those machines to "No tag for now");
- someone else's `apply` is running.
