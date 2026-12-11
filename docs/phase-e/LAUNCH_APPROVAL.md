# Launch approval (Engineering Phase E5A)

The onboarding batch (E4B, [ONBOARDING_BATCH.md](ONBOARDING_BATCH.md)) creates a customer's machines as drafts. The
launch approval controls when they go live:

1. Mulemark prepares a **version** of the drafts for the customer to check.
2. An Administrator of the customer checks it in the app and asks for changes, once if needed.
3. They approve exactly the version they saw, by typing their name and title.
4. Only then does Mulemark **release** it (pages go live, each machine that wants a tag gets one code) and make the
   **tag files**.

It records an approval of the content. It is not an electronic signature. Josh's one-page sequence is
[intake/internal/BATCH_QUICK_GUIDE.md](intake/internal/BATCH_QUICK_GUIDE.md) (steps 9 to 13), and the day-by-day
service is [ONBOARDING_OPERATIONS_RUNBOOK.md](../ONBOARDING_OPERATIONS_RUNBOOK.md). Migration
`0044_launch_approval.sql` holds the database side; the decisions are in [DECISIONS.md](DECISIONS.md) (2026-12-04).

**What it never does:** send an email, invite anyone, contact or pay a tag maker, release anything a customer did not
approve, or make a second code for a machine.

## 1. Who does what

| Who | Can | Can't |
|---|---|---|
| An **active Administrator** of the customer | See the launch review (`/dashboard/launch`), ask for changes, approve, withdraw an approval before the release starts | Prepare or release a version |
| **Staff** of the customer, invited-but-not-active users, disabled users, a suspended organization, any other organization | Nothing: the page is admin-only and every launch function refuses | |
| The **platform owner**, in the app (`/owner/organizations/<org>/launch`) | See everything. Record changes, an approval or a withdrawal **on the customer's instruction**. Since 2026-12-11, also change a machine's page text, photo, return checklist or documents on their instruction (`/owner/organizations/<org>/machines`) | Prepare or release (the CLI's job); publish a held machine |
| The **operator** (the batch CLI on Mulemark's machine, service role) | Prepare versions, release, write tag files | Approve |
| **Anonymous** visitors | Nothing. A held machine is invisible, even to direct reads | |

An approval the owner records names the owner, the person who approved at the customer and their title, how they
said so (email, phone, in person or another way), the date and an optional reference. It always reads "Recorded by …
at Mulemark on their instruction", never like the customer's own approval in the app.

## 2. Held machines (the gate)

A machine an onboarding batch plans and creates is **held** from its first row until its release:

- **The hold is placed by the database** (`assets_launch_gate`): when a machine row is inserted and its id is a planned
  machine in the E4B ledger, a `launch_holds` row is created. It does not depend on which version of the CLI runs, and
  it comes back if the draft is deleted and created again.
- **While held, nothing can publish it or make its tag code:** not the dashboard, the importer, the owner console, the
  direct API or the service role. Three triggers bind every role:
  - `assets_launch_gate`: the machine can't be made public, change its id or organization, or be deleted by a signed-in
    member (the owner and the batch rollback still can; deleting a whole organization still works). Since 0046 only an
    Administrator meets this refusal: staff can't delete any machine (`docs/SECURITY_MODEL.md`, "Machine deletion and
    history");
  - `equipment_pages_launch_gate`: its page can't be published;
  - `qr_links_launch_gate`: no QR row can be inserted for it, moved onto it or re-activated.

  The page and QR triggers lock the machine row first, then check the hold, so a hold can't be raced.
- **The refusal** has its own code (`MH001`). The app shows "This machine goes live when its launch approval is
  released." A held machine shows "Waiting for launch approval", with the publish and QR controls hidden.
- **The read backstop:** anonymous reads never return a held machine, even if its flags were somehow set (for example
  by a restore that skips triggers): `asset_publicly_eligible()` and the assets anon read rule check the hold.
- **Machines that are not held** (adopted, released by an earlier launch, or older than the gate) are live. For them
  the E4B planner makes no field updates, adds no cover and no tag, and adds the manual staff-only; the report lists
  them with the warning `machine-live`.

## 3. Commands (`npm.cmd run onboard:<local|staging|production> -- <command> "Company"`)

The same guard as E4B runs first (target check, test organizations first, the organization printed; hosted commands
need a clean git tree).

| Command | What it does | Writes |
|---|---|---|
| `launch --operator="Name"` | Prepares the next version from the newest applied plan. A machine is included when its machine checks pass and its model's human review is recorded; the rest are left out with a reason. `--exclude=<code>,<code>` leaves more out at the customer's request. A new version replaces an open one (or one with changes asked for) and shows what changed. After a released or partly released version, the new one follows it: the machines already live stay live, and its review page, report and email 03 say so (the review page since 2026-12-11; E5B finding 9). Refused while an approved version awaits release | The version (database); `check\launch-v<k>.html` and the filled-in email `check\email-03-v<k>.txt` (nothing is sent) |
| `release --operator="Name"` | Releases the approved version, one machine at a time (§5). Run it again to resume | Pages and machines go live; one QR row per machine that wants a tag. Once it finishes (E5B): the go-live email `check\email-04-v<k>.txt`, written from what was actually released and the notification settings the app stores, and the staff-scan and tag-install sheets copied into `to-send\` |
| `tags` | The tag manifest and artwork for the released machines (§6). Creates nothing in the database and never makes a code | `tags\<label>\` (staging and local: `tags\TEST-<label>\`). Once every file decodes (E5B): the version's tag order (§7) and the batch's `check\pilot-verification.xlsx`, each written once |
| `status` | E5B: where the batch stands, as one of twelve stages, who owns the next step and which draft to send ([ONBOARDING_OPERATIONS_RUNBOOK.md §2](../ONBOARDING_OPERATIONS_RUNBOOK.md#2-the-twelve-stages)). Read-only | Nothing |

Exit codes: 0 done; 1 refused, or some machines were held back or stopped; 2 error; 3 the release is not finished
(run `release` again). `--fail-after=<n>` stops a release on purpose (tests).

## 4. Versions and the approval

- **A version** (`launch_reviews`) is numbered per organization and labelled `v<k>-<8 hex>`. It records the included
  machines, the left-out ones with reasons, warnings, model groups, the tag order (size, material, mounting, ship-to,
  from the frozen intake package), who prepared it and the previous version. One version per organization is active
  (open, changes asked for, approved or releasing).
- **A snapshot per machine** (`launch_review_items`) is built in SQL (`launch_asset_snapshot`) from explicit field
  lists: what renters see, the same fields the scan page and the preview read (a unit test keeps the lists equal). It
  binds the page text, public documents in the Manual button's order (library revisions with their review status and
  file SHA-256; stored files by bucket, name, object id and version) and the cover photo. A photo hosted outside
  Mulemark's storage can't be bound, so the version shows a warning. A file the snapshot can't read is an error.
- **The version hash** covers the version, the ordered machine hashes, the left-out list, warnings, the tag order and
  the company snapshot (name, logo, colour, support contacts, category defaults). A later change to the company details
  doesn't block anything; the review and the release report show it.
- **Stale:** a change to an included machine after the version was prepared makes it stale. Before approval, the
  approval is refused (`ML001`) and the page says so; Mulemark prepares a new version. After approval, that machine is
  held back at release.
- **Changes:** "Ask for changes" records the text, and optionally the model groups it concerns, in the version's
  history (`launch_review_events`, append-only). Mulemark corrects the drafts (the owner console's Machines tab, on
  the customer's instruction, or a new batch version), then `launch` prepares the next version with a per-machine diff
  (added, removed, changed fields). Old versions are kept as replaced, never deleted.
- **The approval** (`launch_approvals`, one per version, append-only) records who (the customer's Administrator, or
  the owner on instruction with the instruction's details), the typed name and title, the wording version, its exact
  text (rendered on the server by `launch_render_ack`) and its SHA-256, the version hash and the time.
  `launch_approve` locks the version, recomputes every machine's hash and refuses if anything changed, if the version
  isn't the latest open one, if it was already approved (`ML003`) or if the caller isn't allowed.
- **The wording** is version `pilot-1` (Josh, 2026-12-04: sufficient for a pilot deployment; to be updated before going
  fully to market, as a new version). A unit test keeps it identical to the kit's `APPROVAL_LINES`.
- **Withdraw:** before the release starts, the Administrator (or the owner, on instruction) can withdraw the approval.
  A new version is then needed.

## 5. Release

`launch_start_release` checks, before anything changes: the version is approved and the latest; its hash, recomputed
from the stored items, equals the approved hash; the organization is active; the plan covers the new tags (covered
machines plus new tags within the limit, or `ML005` with the numbers); and it takes a lease on the database clock (one
release per organization; `ML006` while another runs).

Then `launch_release_asset`, one transaction per machine:
1. locks the organization, the hold, the machine, its page and documents;
2. skips a machine already released (returning its code) and stops one that unexpectedly has a QR row;
3. recomputes the machine's hash: if it changed since approval, the machine stays held ("held back: changed after
   approval") and the skip is logged;
4. releases the hold, then, if the machine wants a tag, inserts one QR row through the normal triggers (coverage,
   governance, first link primary), with a code from `lib/qr/short-code.ts`;
5. publishes the page and the machine, and records the code on the hold and in the history.

`launch_finish_release` closes the version as released, or partly released when machines were held back or stopped.
Machines marked "No tag for now" are published without a code (not covered, not billed; a tag can be added later).
Left-out machines keep their hold. After release, normal permissions apply.

## 6. Tag production files

`tags` reads the newest released version and re-checks every row (code, machine, status, organization). For each
released machine with a code it writes an SVG (`lib/qr/svg.ts`) and a PNG (rasterized with sharp), decodes both (the
SVG from its vectors, the PNG from its pixels) and requires the exact URL and the same matrix. Re-runs produce
identical files.

The manifest (`manifest.csv` and `manifest.json`) has one row per machine: organization, version, code, approved
name, make and model, the decoded URL, the QR row id, the artwork generator, each file's SHA-256 and the matrix's
SHA-256, size, material, mounting and ship-to from the approved version, quantity 1, replacement no, and two flags:
- `artwork_ready`: the files are made and both decode to the exact URL;
- `manufacture_authorized`: Production, approved and released, and the tag choices are complete.

Staging and local files are named `TEST-…` and are never authorized. The Production URL is checked with
`productionBaseUrlIssue`; there is no override.

## 7. Manufacture and shipping queue

Tracked per version in the tag order that `tags` writes beside the files (E5B): `tags\<label>\tag-order-<label>.xlsx`
(`TEST-` on staging and local). Its HANDOFF sheet carries the version's facts already filled in: the approval record,
the approved and released dates, the ship-to, the tag choices and who attaches the tags. It also holds the queue
dates, which a person types as they happen; `status` reads them. Its TAGS sheet holds the manifest's rows, so there is
no paste step. `tags` writes it once and never overwrites it. The queue:

1. **Artwork ready**: the `tags` command ran and every row is `artwork_ready`.
2. **Proof approved**: the maker's proof matches the files.
3. **Printed proof scanned with a phone**: an independent check that the printed code opens the right page (it records
   one scan).
4. **Ordered**, 5. **Shipped**, 6. **Delivered**.

Nothing in this queue is automated: no order, payment or message is sent by Mulemark's tools.

## 8. Recovery

| Situation | What to do |
|---|---|
| The release stopped (crash, network, `--fail-after`) | Run `release` again. Released machines are skipped, and a lost response never makes a second code |
| A machine changed after approval | It stays held. After the release finishes, run `launch` for a new version of the held-back machines; the customer approves it; release it |
| The customer wants something changed after approving | They (or the owner, on their instruction) withdraw the approval before the release starts; correct the drafts; `launch` again |
| The approval was recorded on the wrong instruction | Withdraw it (owner console, on instruction, with the reason); prepare and get a new approval |
| A version can't be approved ("changed after it was prepared") | Run `launch` again; the new version replaces it |
| The invite link expired | Owner console › Users › the same email: a fresh link replaces the old one |
| A wrong batch, before release | E4B `rollback` (held drafts the batch created and nobody touched are removed; the version history stays) |
| A machine released by mistake | Make it private or archive it in the app (archiving keeps its codes and scan history). It can't be deleted in the app: a released machine has a code, and since 0046 only the owner deletes a machine with history |
| Archives | 0044 changed the tenant graph; packages from before it restore only into a copy reset to their own migrations ([DEMO_RECOVERY_RUNBOOK.md](DEMO_RECOVERY_RUNBOOK.md)). 0045, 0046 and 0047 change only its migration list, so packages taken from 0044 on restore directly |

## 9. Error codes

| Code | Meaning | The app says (`lib/launch/errors.ts`) |
|---|---|---|
| `MH001` | The gate: the machine is held | "This machine goes live when its launch approval is released." |
| `ML001` | Stale: something changed after the version was prepared or approved | "Something changed after this version was prepared, so it can't be approved. Mulemark will prepare a new version." |
| `ML002` | Not open (replaced, withdrawn, already releasing, organization suspended, an approved version awaits release) | "This version is no longer open. Reload the page to see the current one." |
| `ML003` | Replay: already approved | "This version is already approved." |
| `ML004` | Mismatch: the version on screen is not the one in the database | "The version on your screen is not the current one. Reload the page and check it again." |
| `ML005` | Capacity: the plan doesn't cover the new tags | The CLI prints the numbers |
| `ML006` | Lease: another release of this version is running | The CLI prints until when |
| `42501` | Not allowed | "Only an active Administrator of this company can do that." |
| `22023` | Invalid input (`launch_invalid: …`) | The text after the prefix, as a sentence |

## 10. Tests

- `tests/security/rls/launch.test.ts`: who reads and calls what; nobody writes the launch tables directly; the gate
  for every role; the anonymous backstop; same-organization keys; fixed codes; the last-slot race.
- `tests/phase-e-local/launch.local.test.ts`: the whole lifecycle on a synthetic batch, with concurrency, replays, a
  partial release and its resume, tag files and the old paths.
- `tests/e2e/launch/`: staff refusal; the Administrator's review on a phone; held machines; the owner's approval on
  instruction; the invite → set password → changes → approve path.
