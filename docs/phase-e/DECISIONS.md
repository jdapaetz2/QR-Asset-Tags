# Phase E decisions (Engineering Phase E0)

**Status:** 2026-10-14. Section 1 is binding (operator decisions in the Phase E brief) and is **not re-asked**. Section 2 records the scope reconciliation E0 is required to make. Section 4 is the one grouped approval E0 requests.

**Approved by the operator on 2026-10-16: items 1–5, as written.** The OMM purchase inside item 1 is a spending decision. It still needs an explicit cost confirmation before anything is bought.

## 1. Already decided (binding, not re-asked)

- **Protected destinations:** keep the four published demo destinations and any destination on approved business-card artwork. No replacement QR artwork, no new domain, no rotation to tidy names.
- **Real equipment only:** real makes, models, manuals, photos and instructions. Fictional ids, people and histories only as labelled demo material.
- **Northridge's role:** it is the polished showcase, not the QA sandbox. Archive its history recoverably first. Destructive QA moves to a separate org. No cross-tenant row reassignment by default.
- **Synthetic history:** about 90–120 days, about 70–100 completed rentals over four assets, as scenario targets rather than benchmarks. One story per asset: guidance/handoff; condition evidence; accessories/returns; support on simpler equipment.
- **Pictographic guidance:** a prominent deliverable and possibly a paid service, but never autonomous invention of operating instructions.
- **Manuals:** prefer controlled hosting where permitted, reuse one verified revision, and share across orgs only expressly approved material.
- **Onboarding division of labour:** the customer supplies facts and files; Mulemark configures, maps, imports and checks. Research is bounded and returns one consolidated request. No guessed values.
- **Scale:**
  - 25–250 assets in batches;
  - no general ETL and no self-signup;
  - about 3 business days to review-ready as an internal objective;
  - elapsed time, customer wait and hands-on minutes measured separately.
- **Approval:** an affirmative approval before public release and tag production. Silence is not approval, and approval is not a waiver.
- **Physical tags:** they may be the longest lead time, so software work runs in parallel.

## 2. Non-goal reconciliation: four limited extensions

`docs/NON_GOALS.md` stays in force. Each extension below is narrow, and every ban it touches is restated. A pointer is added to `NON_GOALS.md` and `OPEN_QUESTIONS.md` (#19).

| Non-goal (NON_GOALS.md) | Limited extension for Phase E | What stays banned |
|---|---|---|
| "AI-generated safety instructions — the platform never generates or guarantees safety content" (L26); "does not author … equipment-specific safety or operating instructions" (L33-35) | **Supervised, source-traceable demo quick guides and original pictographic artwork** for the four showcase models, and later as a reviewed service. Every step cites the OEM manual or a customer policy; a qualified reviewer checks it; nothing generic is assumed correct for a model | The platform never generates or publishes guidance on its own. No unsourced step, no category-derived control instruction, no flipped or stylized safety-critical control |
| "Automated customer self-signup — onboarding is manual by the platform owner" (L24) | **Owner-led batch preparation**: an owner-run, dry-run-first, resumable import for an explicit org, plus customer review and preview | Self-signup, public account creation, self-serve billing |
| (No approval feature exists; contracts are out of scope) | **An authenticated operational content-approval record**: who approved which content version for which assets, when | E-signature services, rental contracts or agreements, any claim that approval waives liability |
| "Automated link checking — link status is manual in MVP" (L27) | **Bounded onboarding source validation**: a header and format check of the sources named in a batch manifest, at onboarding time | General crawling, scheduled fleet-wide link monitoring, login or paywall bypass |

Any material conflict beyond these limits comes back for approval. Nothing is deleted from `NON_GOALS.md`.

**Extended by the operator on 2026-12-01 (E4B plan, under the rule above):** the bounded onboarding source validation
may also look up a model's manual on its own, in this order and nowhere else: **(1)** Mulemark's content library
(approved revisions with the exact make and model; no network), then **(2)** a tracked, operator-reviewed list of
makers' official manuals index pages on an allowlist (`docs/phase-e/library/oem-sources.json`; new makers are reviewed
data changes). Links are matched on the exact supplied model token; page text and scripts are ignored; at most 3
candidates per model are header-checked; budgets of 4 requests and 30 seconds per model and 40 requests and 5 minutes
per batch; it stops on ambiguity, a login page, a paywall or an exhausted budget. Every suggestion needs a person's
review before use, and "no source found" becomes one customer question. **Still banned:** general web search,
crawling, guessing a model from a description or a photo, login or paywall bypass, buying, contacting anyone, and
publishing automatically. Implemented in `lib/onboarding/batch/enrich.ts` ([ONBOARDING_BATCH.md §5](ONBOARDING_BATCH.md#5-bounded-enrichment-the-manual-finder)).

## 3. Draft operational approval language (for legal review — not final)

> **Content approval — [organization], content version [vN], assets [included list]; excluded [list].**
> I confirm, as [approver role], that I have reviewed the content in this preview. To the best of my knowledge, the equipment facts and files our company supplied are accurate. The content may be published on the public equipment pages for the listed assets, and tags may be produced for them.
> Mulemark does not author operating or safety instructions. Guidance shown here cites its sources, and our company remains responsible for its equipment, rental terms and safety obligations.
> This approval records a division of responsibility for this content version. It does not waive Mulemark's responsibility for defects in its service, or our company's remedies. It is not a rental agreement, a contract amendment or an electronic signature. Commercial and legal terms are agreed separately.

The record stores: approver profile and role, timestamp, content version hash, included and excluded asset codes, and preview reference. Silence, a timeout or a closed preview is never approval. Legal review of this wording is a separate, operator-owned step.

**Adopted for the pilot on 2026-12-04 (E5A):** the operator reviewed this wording, as the kit's `APPROVAL_LINES` word
it for the customer ("machines" for "assets", the title the approver types), and found it "sufficient for a pilot
level deployment. It may need to be updated once we fully go to market." That text is used verbatim as approval
wording version **`pilot-1`** (migration 0044 seeds it in `launch_ack_texts` with its SHA-256 and that review note;
email 03 carries the same text, and a unit test keeps the kit and the database equal). A go-to-market text becomes a new
version; approvals keep the exact text they approved. The scope document's commercial and legal DRAFT mark stays.

## 4. The grouped approval E0 requests

| # | Approve | Where | Unblocks |
|---|---|---|---|
| 1 | **Four identities and source approach.** Bobcat E20 · Caterpillar 301.5 · Big Tex 35SA · Big Tex 14LP. Manuals by **official link** (no hosting without OEM permission). **Cost decision:** buy one Bobcat E20 OMM (P/N 7255004) and one Cat 301.5 OMM for private source preparation only. Photos: the existing CC BY-SA Bobcat photo with on-page credit; the CC0 Cat photo if its generation checks out; **owned or permitted photos for both Big Tex trailers**; replace the marketing site's Twister trailer photo | [CANONICAL_SHOWCASE_FLEET.md §3](CANONICAL_SHOWCASE_FLEET.md#3-recommended-identities-one-per-code) | E2A |
| 2 | **Archive and reset boundary.** Keep the org, all 11 asset rows, all 12 QR rows, the summary ledger and the demo login in place. Archive all activity with Storage bytes and hashes outside Git. Rebuild only the 4 showcase pages and history. Other assets archived in-app only if never printed. Destructive QA moves to the staging QA orgs | [§8](CANONICAL_SHOWCASE_FLEET.md#8-archive-and-reset-boundary) + [manifest](manifests/northridge-archive-boundary.json) | E1 |
| 3 | **Synthetic history strategy.** 105 days, 90 completed rentals, 2 on rent at the anchor; manifest-pinned ids as the only marker; a chronological service-role loader with post-insert `UPDATE`; every timestamp below the digest watermark; no emails | [§5–6](CANONICAL_SHOWCASE_FLEET.md#5-history-design-e2b-builds-it-deterministic-in-isolation-first) | E2B |
| 4 | **Bounded authoring and research scope.** The four extensions in §2; about 45 minutes and about 2 authoritative sources per model group; no purchases beyond item 1 without a new cost decision | §2 above, [contract §4](ONBOARDING_DATA_CONTRACT.md#4-reuse-correction-and-research-limits) | E2A, E4B |
| 5 | **Initial onboarding and approval design.** The four-layer contract and schema; Draft / Review-ready / Publishable tiers; the four review statuses; blocker and warning rules; partial release only with explicit lists; the provisional 3-business-day objective with measurement; the draft approval language for legal review | [ONBOARDING_DATA_CONTRACT.md](ONBOARDING_DATA_CONTRACT.md), §3 above | E3, E4A/B, E5A |

### Operator actions (independent of the approval, but they gate the E2C cutover)

1. **Business cards.** Each ordered variant's final proof or a phone scan; read the URL without opening it.
2. **Printed sheets and tags.** Was the 2026-07-20 QR sheet (host `qr-asset-tags.vercel.app`) or any tag from the Northridge tag requests ever printed?
3. **Photos.** Owned photos of a Big Tex 35SA and 14LP, or written permission from Big Tex. Confirm the Cat photo's generation in E2A.
4. **Northridge logo.** Approve replacing the hotlinked real dealer logo with owned fictional artwork, and choose a support number: fictional 555-01XX or a real demo line.
5. **Marketing site.** Replace the TRAILER-014 Twister photo (marketing repo, operator's tool) once the 35SA photo exists.

## 5. Launch approval (E5A, decided 2026-12-04)

1. **The wording:** `pilot-1`, as in §3 above. E5A reaches Production like E4B: a manual dump, the operator's approval
   of migration 0044 by its SHA-256, a fresh Northridge archive, and no promotion of the app.
2. **Who approves for the customer:** any **active Administrator** of the customer's organization. Staff, invited users
   who haven't set a password, disabled users and suspended organizations can't.
3. **The platform owner can approve in the app too**, but only as Mulemark acting **on the customer's instruction**: the
   record names the owner, the person who approved at the customer and their title, how they said so (email, phone, in
   person or another way), the date and an optional reference. It never reads as the customer's own approval. The
   owner can record changes asked for and a withdrawal the same way.

Design and commands: [LAUNCH_APPROVAL.md](LAUNCH_APPROVAL.md).

## 6. Deleting a machine (decided 2026-12-07)

1. **Who deletes:** only an **Administrator** of the customer's organization, and the platform owner. Staff keep
   archive and restore, but can't delete.
2. **What an Administrator can delete:** only a machine added by mistake, before it has any history: no QR link of any
   status, scan, submission, renter acknowledgement, rental session or tag-request line. A machine with history is
   archived instead. The app also asks for archive when the machine has a page or documents. Migration 0046 enforces
   both rules in the database, so a direct API call can't get round the app.
3. **Unchanged:** the owner can still delete any machine. The onboarding batch rollback and the Phase E archive,
   restore and reset tools run as the service role or `postgres`, and deleting a whole organization still removes
   everything in it.
4. **Single history rows:** only the owner deletes a single scan, submission, renter acknowledgement or rental session,
   as 0044 did for QR links.
5. **Restrictive policies, not a trigger:** a 28th trigger would make the reset, bootstrap and staging-check tools
   refuse staging and Production until it was applied, and would change the tenant graph, so a fresh Production
   archive would be needed. The policies change neither: archives from before 0046 still restore, the Production
   rollback point `northridge-production-20261207T170255Z` included.
6. **Rollout:** like 0045, and after it: the operator's approval of 0046 by its SHA-256, staging, then Production after
   a manual dump. The dashboard's admin-only delete and its wording reach `mulemark.io` with the next promotion; until
   then, Production's dashboard shows "Could not delete the asset." when the database refuses.

Design: [SECURITY_MODEL.md](../SECURITY_MODEL.md), "Machine deletion and history (migration 0046)".

## 7. A machine's history (decided 2026-12-07)

1. **Scans and renter acknowledgements:** the platform owner keeps editing them through the API; members can't edit
   them, and only the public pages add them.
2. **Submissions and rentals:** members still triage a submission's status, start a rental in their own name, fill its
   label and reference, and close it in their own name. Nobody, the owner included, rewrites a submission's details or
   a rental's machine, creator or times through the API; such a correction goes through the service role, because a
   column rule can't single out the owner without a new trigger.
3. **Made-up history stops:** a member can't add a scan, an acknowledgement or a "renter" report, or start a rental
   that is already returned, backdated or in someone else's name. A member's own submissions are recorded as staff
   ones, in their name, as the outbound and return flows already were.
4. **Unchanged:** reads, the public pages, deletes (§6), and the service role and `postgres` tools (the seeders, the
   onboarding batch, the Phase E archive, restore and reset tools).
5. **Restrictive policies and column privileges, not a trigger**, for the reasons in §6.5: the tools' trigger check and
   the tenant graph stay as they are, and archives from before 0047 still restore.
6. **Rollout:** after 0046: the operator's approval of 0047 by its SHA-256, staging, then Production after a manual
   dump. No promotion is needed: the code Production serves already makes only the writes 0047 allows.

Design: [SECURITY_MODEL.md](../SECURITY_MODEL.md), "History rows (migration 0047)".

## 8. After E5B (decided 2026-12-11)

Josh's answers to the E5B report, and the plan he approved the same day. No migration; no promotion (Production stays
on `ef9808b` until Phase E is done).

1. **Mulemark can edit a customer's page once it's drafted** (E5B finding 8): "While I don't want to have to do it for a
   customer normally, I do need to have the ability." The owner console's Machines tab edits one machine's page text,
   photo, return checklist and documents:
   - **P1:** every save needs the customer's instruction (who, their title, how, when, a reference) and is recorded
     with it in the activity log;
   - **P2:** the editor never publishes or unpublishes;
   - **P3:** a live page changes at once, as the customer's own edit would;
   - **P4:** the showcase organization (plan `demo`) can't be edited: its pages come from the reviewed showcase data;
   - **P5:** the facts from the customer's list (name, unit number, category, make, model, serial number, year, the
     machine's own support contact) aren't in the editor; they change through the workbook and the batch's `--update`.
2. **The review page's live machines** (finding 9) are fixed now rather than later: "Why would we leave this to a
   later stage if we know there is a problem now?" A version that follows a partly released one shows the machines
   already live as staying live.
3. **One invalid contact email stopping the whole import** (finding 3) is accepted for now: "that is what it is for
   now."
4. **Who attaches the tags** (D5, closed): the customer, about 95% of the time; Mulemark only when the agreement says
   so. The setup workbook defaults to the customer, and the kit's tag-install sheet speaks to the customer's team.
5. **A group's review means "this group's exact content"** (finding 4, added to the plan by Josh: "Carry a group's
   review forward when nothing in that group changed"). A new plan keeps the reviews of groups that didn't change, with
   the original reviewer and date; a changed group is reviewed again; a rolled-back version is never a source.
6. **Not decided:** a link check run by Mulemark (finding 2). Automatic link checking stays a non-goal until Josh says
   otherwise.

Design: [ONBOARDING_BATCH.md §7](ONBOARDING_BATCH.md#7-qa-and-review) (carried reviews),
[SECURITY_MODEL.md](../SECURITY_MODEL.md), "The owner's page edits", and the runbook's §5
([ONBOARDING_OPERATIONS_RUNBOOK.md](../ONBOARDING_OPERATIONS_RUNBOOK.md)).
