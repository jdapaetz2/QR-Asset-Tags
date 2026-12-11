# Onboarding operations runbook (the concierge service)

How Mulemark onboards a rental company as a done-for-you service, from the welcome email to an active pilot.

**Status (2026-12-09, Engineering Phase E5B):** provisional.
- It was rehearsed end to end on this PC's local database with synthetic companies of 25, 100 and 250 machines, plus a messy batch. The measurements are in [E5B_REHEARSAL.md](phase-e/E5B_REHEARSAL.md).
- No real customer has been onboarded with it yet.
- Customer-facing wording marked DRAFT waits for the commercial and legal review.

**The kit:** [`docs/phase-e/intake/`](phase-e/intake/README.md) (kit 2.1).
- **Command reference:** [BATCH_QUICK_GUIDE.md](phase-e/intake/internal/BATCH_QUICK_GUIDE.md) is the one-page sequence. [ONBOARDING_BATCH.md](phase-e/ONBOARDING_BATCH.md) and [LAUNCH_APPROVAL.md](phase-e/LAUNCH_APPROVAL.md) are the references.

**In the commands below:**
- `<t>` is the target: `local` for practice, `staging` while testing, `production` for a real customer.
- `"Co"` is the company name you gave `onboard:start`.
- Run everything from the project folder.

## 1. The service in brief

**The customer does four things,** about 1–2 hours in all for a fleet of up to about 15 models (more models take longer: §3, the service target):
1. a 30-minute call;
2. send their equipment list, as their rental software exports it;
3. check one page per model on a phone;
4. approve in the app.

Putting the tags on is extra: the customer does it, with a one-page guide, unless their agreement says Mulemark does (§6).

**Mulemark does everything else:**
- fill the setup workbook from the call and the list;
- find the manuals;
- prepare one page per model;
- import the machines as private drafts;
- prepare the version the customer approves;
- publish it;
- make the tag files and hand them to the tag maker;
- check the go-live;
- check in at day 7 and day 30.

**The target:** the preview is ready to approve on the 3rd working day after Day 0 (Monday to Friday, Pacific Time). It's a target, not a guarantee (§3).

**Rules that always apply:**
- **Approval:** nothing goes public before the customer approves that exact version in the app, or replies "Approved", which you then record. Silence is never approval.
- **No guessing:** safety-critical facts are never guessed. A machine waits instead (§4).
- **Ask only what only they know:** one questions email at a time, and each new version says what changed.
- **Every email is a draft.** The tools write it; nothing is sent for you. Before sending, fill in anything still in `{{double braces}}`: [PLACEHOLDERS.md](phase-e/intake/internal/emails/PLACEHOLDERS.md) says what each one is. Your name fills itself in once you've given `--sender` (`onboard:start`) or `--operator` (`launch`, `release`).
- **Customer files** stay in `%USERPROFILE%\Mulemark-Customer-Intake\`. Never in Git, OneDrive or a shared folder.
- **No emergency promise.** Email can be delayed, so the app's Submissions page is the record.
- **Out of scope:** no self-service, CRM, billing or task system. This runbook, `status` and the batch folder are the system.

## 2. The twelve stages

Run `status` at any time:

```powershell
npm.cmd run onboard:<t> -- status "Co"
```

It prints:
- the stage and since when;
- who owns the next step;
- the next step itself;
- which draft to send, if any;
- side notes (machines held back, left out or waiting).

It only reads. Stages 1–4 work from the batch folder alone, before an organization exists.

| # | Stage | Who's next | `status` knows it from | The next step |
|---|---|---|---|---|
| 1 | Intake requested | Customer | Only the batch folder exists | Send `email-1-welcome.txt` with `to-send\mulemark-what-to-expect.pdf` (and `equipment-list-template.xlsx` if they have no rental software); wait for their list and the call |
| 2 | Received | Mulemark | A list in `inbox\` | Fill the setup workbook from the call; run `onboard:check`. If they offer photos or manuals, send `mulemark-photos-and-files.pdf` (the kit's `customer\` folder) |
| 3 | Preflight incomplete | Mulemark | `preflight` found an organization blocker | Fix it in the owner console; run `preflight` again |
| 4 | Customer correction | Customer | Questions are open: `check\questions-email.txt` (version n) | Send the newest questions email. Type their answers into the workbook (files they send go in `inbox\`'s folders), then run `onboard:check` again |
| 5 | Preparing drafts | Mulemark | Day 0 reached, a plan written, or an `apply` running, stopped or failed. A change request lands here too, with their words | Send `check\received-email.txt` (Day 0); `preflight`; once it's clear, the owner console (Day 1, step 2); `plan`, `apply`. Run `apply` again to resume. A change request: §5 |
| 6 | Internal QA | Mulemark | Applied; model groups not all reviewed. A withdrawn version lands here too | Check every model group, then record the reviews (Day 2); `apply` again, `report`, then `launch` |
| 7 | Customer review | Customer | A version is open | Send `check\email-03-v<k>.txt` |
| 8 | Approved | Mulemark | The version is approved, or its release is unfinished | Run `release` (again) |
| 9 | Software published | Mulemark | Released, or partly released | Run `tags`. Then fill in the tag status in `check\email-04-v<k>.txt` (from the tag order `tags` writes), attach the two sheets `release` put in `to-send\` (`mulemark-staff-scan.pdf`, `mulemark-tag-install.pdf`) and send it |
| 10 | Tags in production | Mulemark, then the customer (Mulemark if the agreement says so) | Tag files for the newest released version; the dates typed on its tag order | Proof → printed proof scanned → ordered → shipped → delivered; then attach and scan one, with `mulemark-tag-install.pdf` printed (§6) |
| 11 | Installed and verified | Mulemark | A REAL verification sheet with lines 9 and 10 passed by a named person | Finish the other lines (§8) |
| 12 | Pilot active | Mulemark | Every line of the REAL sheet passed or not applicable | Check in at day 7 and day 30 (§9) |

A screenshot never moves a batch to 11 or 12: only a named person at the machine closes lines 9 and 10.

**Once a version is released, the stage follows it.** A later version, for machines held back or left out, shows as a side note with its draft (for example "v2 (1 machine): waiting for the customer's review, send `check\email-03-v2.txt`").

**Four counters, each counting something different:**
- **questions email v<n>:** the nth round of questions to the customer (`onboard:check`);
- **plan v<k>** (`check\plan-v<k>.json`): the plan made from the kit's kth package. `report.html` calls it "package v<k>";
- **batch v<n>** (`apply`, `report`): the database's record of applying a plan. Each new plan applied is the next batch;
- **version v<k>-<id>** (`launch`): what the customer approves. Each `launch` makes the next.

## 3. The three-day runbook

### Before Day 0: welcome, call, list

1. **Start the batch:**
   ```powershell
   npm.cmd run onboard:start -- "Co" --sender "Your Name"
   ```
   It writes the setup workbook, `inbox\` and its folders, `to-send\` and `email-1-welcome.txt`. Your name is remembered after the first time.
   - Fill in the welcome email's first name and call times.
   - Attach `to-send\mulemark-what-to-expect.pdf`, plus the list template for a customer without rental software.
   - Send it.
2. **Before the call** (about 15 minutes): fill in "Before the call" on the CALL SHEET from their website. The logo goes in `inbox\Company\`.
3. **Their list arrives:**
   - Save it in `inbox\` as it came.
   - Save the workbook, then run `npm.cmd run onboard:check -- "Co"`.
   - It fills MODELS and ASSETS once and keeps a backup.
   - Check the names, model spellings and categories it filled in. Names are what renters see: keep them as the customer wrote them, and ask before changing more than an obvious typo.
4. **The call** (30–45 minutes): go down the CALL SHEET in order. Ask the to-do's "Ask the customer" items too. Confirm:
   - who approves: an Administrator, in the app;
   - where the tags go, and that their team puts them on (unless the agreement says Mulemark does);
   - who needs a sign-in.
5. **After the call:**
   - If they offered photos or manuals, send `mulemark-photos-and-files.pdf` (the kit's `customer\` folder). It shows what helps and what not to send.
   - Save what they send: photos in `inbox\Photos\<unit number>\`, manuals in `inbox\Model documents\<model>\`.
   - Run `onboard:check` again.
   - If `check\questions-email.txt` exists, send it. It's the one consolidated request, and each question lists its choices (§4).
   - **Their reply:** type the answers into the workbook, save any files they send in `inbox\`'s folders (above), and run `onboard:check` again. The email itself stays in your mailbox: the check flags any other file at the top of `inbox\`.
   - Each time their answers change the questions, the check numbers a new version and marks what's new.

**Send `check\questions-email.txt` only while it exists.** The check deletes it once nothing is left to ask.

### Day 0

**Day 0 is the day the complete batch is in:**
- the list;
- the call's answers;
- an answer or a choice for every open question.

`onboard:check` then writes `check\received-email.txt` instead of the questions email. It gives the target date and any first subset (§4).
- Type Day 0's date on the CALL SHEET ("Everything in").
- Check for public holidays: the target counts Monday to Friday only.
- Send it. `status` shows stage 5.

### Day 1: import as drafts

1. **Preflight:**
   ```powershell
   npm.cmd run onboard:<t> -- preflight "Co" --org=<organization id>
   ```
   - The first time, create the organization in the owner console with the right plan, and pass its id with `--org` (it's remembered).
   - Read `check\report.html` and fix any organization blocker.
2. **Owner console** (once preflight is clear; `status` says so):
   - Enter the company phone and email renters see (Owner › Organizations › the customer › Settings, from the CALL SHEET).
   - Invite the people `report.html` lists under "People to invite" (› Users), each with the role shown. The approver is an Administrator and needs the sign-in for the preview; staff use theirs after go-live.
3. **Plan:**
   ```powershell
   npm.cmd run onboard:<t> -- plan "Co"
   ```
   It writes `check\plan-v<k>.json` and prints its SHA-256. Read the counts.
4. **Manuals not found yet** *(optional)*:
   - Run `enrich "Co"` (it needs the plan).
   - Accept each suggestion you checked: `enrich "Co" --accept=<id> --reviewer="Your Name"`.
   - Run `plan` again: those manuals become links.
   - **Research cap:** about 45 minutes per model, official sources only. No purchases, no sign-ins.
5. **Apply:**
   ```powershell
   npm.cmd run onboard:<t> -- apply "Co" --approved-plan="<the plan file>"
   ```
   - It normally ends "partial" (exit code 3) on Day 1. Each model's manual waits for its group's review on Day 2, so that's expected. `status` tells this apart from a stop.
   - If it really stops, run the same line again: it resumes.
   - Every machine it creates is a private draft, held by the database until a release.

### Day 2: one check per model group

**What the check is.** Every page starts as its category's template: draft text, the same for every model in that category. `report.html` marks it red on each machine ("the page text is a category template") until that group's review is recorded. Mulemark changes a drafted page only on the customer's instruction (§5), so the review checks each group's page as drafted:
- the photo is this model;
- the manual matches the model and its configuration;
- the template text doesn't contradict the manual or their rules;
- the return checklist fits;
- the support contact is right.

**A new plan keeps the reviews of groups that didn't change.** When a fix needs a new plan, its `apply` carries each unchanged group's review forward, with the original reviewer and date, and lists the groups that changed or aren't reviewed yet. Only those need checking. So record each group's review as soon as it passes.
- A group's review covers its exact content: its machines, their names and other details renters see, the page template and text, the photos and the manual. A serial number, year or tag choice doesn't count.
- A review is never carried from a version that was rolled back.

1. `npm.cmd run onboard:<t> -- review "Co"` lists the groups, and whether each is reviewed for this plan, carried from an earlier plan, or changed since its review.
2. **For each group, open a machine's preview link in `check\report.html`** and check the list above.
3. **If a check fails:**
   - **Wrong or dead manual:** correct the MODELS row, or the file in `inbox\Model documents\<model>\`. If there's no right copy, research one (`enrich`, up to 45 minutes), or ask the customer in a short email (the clock pauses while you wait).
   - **A fact from their list** (a name, model or serial number): correct the workbook. For a machine already drafted, add the same `--update=<code>.<field>` to `plan` and `apply` (§5).
   - **Template text that doesn't fit the model:** add a line to email 03 asking them to change it in the app before approving, or to tell you what it should say. Then you make it in the owner console, on their instruction (§5).
   - **Can't be fixed in time:** leave that group's machines out for now, with their agreement (§4).

   After any change to the workbook or `inbox\`: `onboard:check`, `plan`, then `apply` the new plan file. `apply` prints which reviews it carried ("Carried 8 group reviews from plan v1"), and which groups to review again or haven't been reviewed.
4. **Record each group's review** as it passes:
   ```powershell
   npm.cmd run onboard:<t> -- review "Co" --model=<key> --approve --reviewer="Your Name"
   ```
5. **Run `apply` again with the newest plan file.** It links the reviewed manuals and ends "applied" once every group is reviewed.
6. **Run `report "Co"`.** Each machine's template-text entry now shows as accepted at its group's review, and a carried review says "carried from plan v1". Fix anything still red.

### Day 3: the version the customer approves

```powershell
npm.cmd run onboard:<t> -- launch "Co" --operator="Your Name"
```

It writes:
- `check\launch-v<k>.html`: what's in, what's left out and why, and what changed since the last version;
- `check\email-03-v<k>.txt`: the version, the machines and the review link, filled in.

Read the report, then send the email. Nothing is sent for you. `status` shows stage 7: the customer's turn.

### When the target slips

- **On your side:** tell the customer the same day, with a new date.
- **Waiting on the customer:** if a correction is needed after Day 0, the clock pauses. Type the hours on the CALL SHEET ("Hours waiting on the customer"); the clock restarts when their answer is complete.

### What is measured, separately

| What | Where |
|---|---|
| Elapsed working days, Day 0 to preview | `report`'s "Time and dates": Day 0 from the CALL SHEET, then each version's prepared, approved and live dates from the app, with the working days since Day 0 |
| Customer wait | The CALL SHEET's hours waiting on the customer (`report`'s "Time and dates" shows them) |
| Your hands-on minutes | `npm.cmd run onboard:<t> -- time "Co" --activity=<activity> --minutes=<n>` after each block of work, from the welcome email on (it works before the organization exists). `report` totals them |
| Machine time | `check\run-log.jsonl`: one line per command (start, end, milliseconds, exit code, commit, counts) |

**Activities for `time`:** intake, call, correspondence, preflight, mapping, research, authoring, review, qa, launch, release, tags, install.

### The service target and its limits

**The target:** the preview is ready to approve on the 3rd working day after Day 0. It's provisional, set from the E5B rehearsal ([E5B_REHEARSAL.md](phase-e/E5B_REHEARSAL.md)). It's a target, not a guarantee, and `received-email.txt` says so.

**Why it can hold:** the commands aren't the bottleneck.
- For 250 machines in 100 models, every command together took about 9 minutes of machine time (532 seconds, 10 minutes start to finish) on this PC. Staging ran at about twice the local time in E4B.
- The three days are for people: the page checks, the research and the corrections.

**It holds when:**
- **The model groups fit Days 1–2.**
  - Each group's page check is estimated at 8 minutes, so about 90 groups fit in two 6-hour days.
  - Above that, `received-email.txt` proposes a first subset (§4), and the date covers that subset.
- **Every model has a manual by Day 1,** or its research fits: up to 45 minutes per model without one. Four or five such models take most of a day.
- **One operator works on it, on working days** (Monday to Friday, Pacific Time). The date doesn't skip public holidays: move it by hand.
- **The customer answers the same day** if a correction comes up after Day 0. Their wait is measured separately and pauses the clock.

**It doesn't cover:**
- the customer's own check and approval, after Day 3;
- release, tag manufacture, shipping and attaching the tags, after the approval.

**The customer's time.** The kit tells customers "about 1–2 hours", including "20–30 minutes" on a phone to check their pages.
- The check is one page per model, so that wording fits about 10–15 models, at about 2 minutes a page (an estimate, not measured).
- **With more models, say so at the call:** about 2 minutes per model, so about 1.3 hours of checking for 40 models and about 3.3 hours for 100.
- **Offer the first subset,** so they check one part at a time.
- The wording itself waits for the commercial review.

**The bottlenecks, largest first:**
1. **Model variety.** The page check is per model group, not per machine. 250 machines in 10 models is 10 checks (about 1.3 hours); in 100 models it's 100 checks (about 13 hours, more than Days 1–2 hold).
2. **Manuals not found:** up to 45 minutes each.
3. **Corrections after Day 0:** each round waits for the customer's answer.
4. **Machine time** grows with machines (one cover photo per machine), but stays in minutes: `apply` took 65–88 seconds in all for 250 machines, over three or four runs including the forced stop.

## 4. Launch scope

**Every open fact has three choices.** The questions email offers them for each question:
1. **Supply it.**
2. **Leave out an optional part, with their approval.** The version shows it as a note beside the machine (for example "No photo yet.") and they approve it with the rest. `launch-v<k>.html` lists the same notes the customer sees.
3. **Leave the machine out for now.** Either set ASSETS › This batch to "Leave out for now", or use `launch --exclude=<code>,<code>`. The version records it as left out at the customer's request, and the emails say so: use it only with their agreement. It waits for a later batch or version.

**Safety facts are never guessed.** They can only be supplied, or the machine waits:
- the manual and operating instructions;
- fuel or power;
- fitted equipment;
- differences by year or serial.

The field mapping marks them `safety`. A machine whose identity is unclear (model unknown, unit number duplicated) waits the same way.

**Near 250 machines, plan by model group.**
- Days 1–2 hold the hands-on work, and the work is per model group, not per machine.
- When the groups don't fit, `received-email.txt` proposes a **first subset**: the groups that cover the most machines while they fit. The rest follow as a second version.
- Every version records its included and excluded unit numbers, and the customer approves exactly those.

**Running a first subset:**
1. **Day 2:** review only the subset's groups. Run `apply` again, then `report`.
   - While the other groups aren't reviewed, `apply` ends "partial" and `report` may exit 1: expected.
   - `launch` leaves their machines out as "finishing", with a reason.
2. **Approval and release** of that version, as usual (§5).
3. **Afterwards, review the remaining groups.** Then run `apply` with **the same approved plan file**, then `report` and `launch`.
   - The machines the first version made live stay as approved.
   - `apply` adds nothing renters see to them and says how many there are.
   - The second version holds the rest.

## 5. Approval, release and go-live

1. **The customer approves.** Their Administrator opens the review link, checks one page per model on a phone, and approves in the app by typing their name and title.
   - **Replied "Approved" instead?** Record it in the owner console's **Launch** tab ("on the customer's instruction"). It shows as your record of their instruction, never as their approval.
   - **Asked for changes?** `status` quotes their words. What can change, and how:
     - **A fact from their list** (a machine's name, category, make, model, serial number or year, or its own support phone or email): correct it in the workbook and run `onboard:check`. Then run `plan`, and `apply` the new plan file, both with the same `--update=<code>.<field>` for each machine already drafted: a batch updates only those fields, and only when asked. Review the groups `apply` lists as changed (the others keep their review), `apply` again, then `report`. A unit number isn't one of those fields: the plan treats a changed unit number as a new machine, and the old draft stays held, so talk it through with the customer first.
     - **A photo or manual for a machine that has none yet:** save it in `inbox\`'s folders, then the same steps. A batch adds what's missing. It never replaces a photo, page text or document already there.
     - **The page itself** (its text, photo or checklist, or a document and who sees it): the customer changes these, signed in to the app (Assets › the machine: Page, Documents). Tell them where, and once they've made the change, `launch` again.
       - **If they ask Mulemark to make the change:** owner console › Organizations › the customer › **Machines** › the machine › **Edit**. Choose page text, photo and return checklist, or documents.
       - **Every save asks how the customer gave the instruction:** who, their title, how, when, and a reference. The save is recorded with it, and the machine's edit page lists Mulemark's earlier changes.
       - **The editor never publishes or unpublishes.** A held machine stays held. In an open version, the customer's review page then says the machine changed, so `launch` again. If they already approved, the release holds it back ("changed since approval") for the next version. A live machine's page changes for renters at once, as their own edit would.
       - The editor doesn't change the facts from their list: name, unit number, category, make, model, serial number, year or the machine's own support contact. Those go through the workbook (above).
     - **Can't be done yet:** leave the machine out for now (§4), only if they agree: the emails say it was left out at their request.

     Then `launch` again. In the new `launch-v<k>.html`, "Changes since" must name each machine you changed. If it names none, the change didn't land (§11). Email 03 for the new version says what's different, and the app's review page shows each change.
2. **Release:**
   ```powershell
   npm.cmd run onboard:<t> -- release "Co" --operator="Your Name"
   ```
   It publishes the approved pages and makes one tag code per machine that wants a tag.
   - **Stopped?** Run it again: it resumes, and never makes a second code.
   - **A machine changed after the approval** stays held ("changed since approval"). The version ends partly released; prepare a new version for that machine with `launch`. The new version follows the released one: its review page, report and email 03 say that the machines already live stay live.
3. **The go-live email.** `release` writes `check\email-04-v<k>.txt` from what was actually released, and copies the staff and tag-install sheets into `to-send\`. The email:
   - names the live machines, and any that aren't live, with the reason;
   - says where renter reports go, as stored in the app, or "not set yet";
   - says email can be delayed or filtered, so Submissions in the app is the record;
   - says we answer on business days (Pacific Time) and are not an emergency service.

   Run `tags` first (§6): the tag status comes from the tag order it writes. Then fill in the tag status, attach the two sheets, and send it. Each person signs in with their own link.

**Renter reports go to the address their Administrator sets** (Settings › Notifications; only they can). Email 03 asks them to set it, and the go-live email shows what's stored.

## 6. Tag handoff

```powershell
npm.cmd run onboard:<t> -- tags "Co"
```

**What it writes,** in `tags\<version>\`:
- an SVG and a PNG per tag, each decoded back to its exact URL;
- the manifest (`manifest.csv`, `manifest.json`);
- the tag order `tag-order-<version>.xlsx`. The approval record, version, dates, ship-to and tag choices are already filled in.

It also writes the batch's verification sheet (§8) once.

**Rules:**
- **Running it again** gives identical files. It never overwrites a tag order: it holds your dates.
- **TEST files:** staging and local files are named `TEST-…` and are never manufactured.

**The queue.** Type each date on the tag order's HANDOFF sheet as it happens; `status` reads them:
1. **Proof approved:** the maker's proof matches the files.
2. **Printed proof scanned with a phone:** an independent check that the printed code opens the right page. It records one scan.
3. **Ordered**, then **shipped**, then **delivered**.

Mulemark's tools send no order, payment or message. Each step is yours.

**Who attaches the tags:** the customer, unless their agreement says Mulemark does (decided 2026-12-11; most batches are the customer's). The CALL SHEET records it (blank means the customer) and the tag order prints it. When Mulemark attaches them by agreement, change the "Putting the tags on" line in `check\email-04-v<k>.txt` before you send it.

**Attaching them.** The person who puts them on follows `mulemark-tag-install.pdf`:
1. Clean the spot.
2. Place the tag where it was approved.
3. Press it on.
4. Scan it, and check it opens that machine.

## 7. First-customer checklist

Before the first real batch:
- [ ] **The commercial and legal review is done.** It covers the DRAFT wording (the scope sheet, the received and go-live emails, the sheets' DRAFT marks) and the approval wording. Then set `REVIEWED` and rebuild the kit.
- [ ] **The agreement says the customer attaches the tags,** or names Mulemark when you've agreed to do it.
- [ ] **The tag maker and the tag specification are chosen:** size, material, mounting.
- [ ] **The customer's organization exists in Production** with the right plan and tag limit. It's added deliberately to the batch tool's onboarding list.
- [ ] **You expressly authorize a real batch.** Until then, every batch is synthetic.
- [ ] **Practice the whole routine once on `local`** with a synthetic batch (`node scripts/onboarding/synthetic.mjs --out=<folder> --company="…" --assets=25 --shape=many --concierge`, then `--root=<folder>` on each command).
- [ ] **The support mailbox** answers on business days, as the go-live email says.

## 8. Pilot verification checklist

`tags` writes `check\pilot-verification.xlsx` once per batch, with line 8 already filled from the decode.
- **Each line** needs its evidence, who checked it, and when.
- **The Mode cell:** on staging and local it reads SIMULATED, and a SIMULATED sheet never counts. On Production, type REAL.

| # | Check | Evidence |
|---|---|---|
| 1 | The invited Administrator signed in | Owner console › Users shows them active |
| 2 | Roles are right | The user list against the CALL SHEET |
| 3 | Company contact is right | Settings against the CALL SHEET |
| 4 | Notifications reach the mailbox | The customer confirms the test report's email arrived |
| 5 | One labelled test event | A damage report titled "TEST – Mulemark go-live check, no action needed". Its id is recorded and left out of the baseline |
| 6 | Nothing sent from staging | Staging's dry-run log line, or Not applicable |
| 7 | Pages and manuals match the equipment | The version released as approved; 3 pages checked on a phone |
| 8 | The exact QR files decode | Filled in by `tags` |
| 9 | Where the tags go is approved | **Needs a person:** a named person at the customer, with the date |
| 10 | A sample physical tag scanned | **Needs a person:** who scanned it, the unit number and the time, and the app's scan record |
| 11 | Remaining unknowns disclosed | The sent go-live email names what isn't live, and why |

**Stages 11 and 12:**
- Lines 9 and 10 passed by a named person → stage 11.
- Every line passed or not applicable → stage 12, pilot active.

## 9. Follow-up cadence

| When | What |
|---|---|
| Go-live day | Email 04 sent; the tag queue started |
| Tags delivered | Attach, scan one, then verification lines 9 and 10 |
| Day 7 | Check-in email (`internal/emails/05-check-in.md`), with numbers from the baseline queries |
| Day 30 | The same check-in, and the baseline sheet filled in |
| Any time | `status "Co"` for where the batch stands |

The check-in carries observed counts only (scans, machines scanned, renter reports, return checklists), never an estimate.

## 10. The baseline sheet

`internal/pilot-baseline-v2.1.xlsx` holds what the app and the batch records show at day 7 and day 30. The numbers come from `internal/baseline-queries.sql`.
- **The queries** only read, one organization at a time, and leave the test event out.
- **What it covers:**
  - Day 0, preview, approval and live dates;
  - working days to preview;
  - questions email versions and launch versions;
  - hands-on minutes, and machine time per command;
  - machines live, scans, and machines scanned at least once;
  - damage reports, support requests, return checklists and staff inspections;
  - reports still new after 2 days.
- **Observed numbers only:** no estimates, no money, no ROI.

## 11. Recovery

| Situation | Do |
|---|---|
| `apply` stopped with an error (exit code 2, for example a lost connection) | Run the same line again: it resumes |
| `apply` ended "partial" (exit code 3) | Expected while manuals wait for their group's review (`status` says so): review, then `apply` again. Otherwise run it again: it resumes |
| `apply` ended "aborted" (exit code 3, after `abort`) | Run the same line again to resume, or undo the drafts (below) |
| `apply` refused (exit code 1): "the approved plan differs from the plan computed now" | Something changed since the plan. Run `plan` again, read it, then `apply` the new file |
| `release` not finished (exit code 3) | Run it again: it resumes and never makes a second code |
| A machine changed after approval (`release` ends "partly released", exit code 1) | It stays held. Send the go-live email for the rest, then `launch` a new version for it |
| `plan` refuses an `--update` (exit code 1) | It names the fields a batch updates. Anything else on a page is changed by the customer in the app, or by Mulemark in the owner console on their instruction (§5) |
| The customer sends a corrected list | The check reads a list only the first time, so type the changes into ASSETS and MODELS. Then `onboard:check`, then `plan` and `apply` with the same `--update=<code>.<field>` for machines already drafted (§5), and review the groups `apply` lists as changed. Edits already made are kept |
| A change the customer asked for doesn't show in the new version ("0 machines changed") | It didn't land. A drafted machine keeps its old value without `--update`, and a batch never changes page text, photos or documents already there: those change in the app, or in the owner console on the customer's instruction (§5) |
| Undo a batch's drafts | `abort "Co"` if `apply` is running, then `rollback "Co"` (it lists what it would remove and what it keeps), then `rollback "Co" --apply --approved-plan="check\rollback-plan.json"` |
| Not sure where things stand | `status "Co"` |

## 12. Not part of the service

- A real customer batch before you authorize it.
- Sending any email for you, ordering tags, or contacting a tag maker.
- Self-service sign-up, a CRM, billing, or a task system.
- Automatic link checking. A dead manual link is caught at the model group's review.
- Emergency or round-the-clock support.
