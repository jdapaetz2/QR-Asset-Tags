# Phase E work log

Durable record for resumed sessions:
- approvals;
- environment state;
- what ran and what it touched;
- artifact and manifest hashes;
- open decisions;
- the next command.

Per the brief, **do not repeat a successful audit just because a session resumed.** Re-run only the drift checks named here.

## E0 — audit, canonical fleet lock and delivery contract (2026-10-14)

### Approvals

| When | What | How |
|---|---|---|
| 2026-10-14 | E0 plan approved, including two deviations: (1) commit two read-only tools with tests and `package.json` scripts; (2) zero `/t/` requests, using `/nojs/t/` for page reads | Plan mode, ExitPlanMode |
| 2026-10-16 | Grouped approval items 1–5 ([DECISIONS.md §4](DECISIONS.md#4-the-grouped-approval-e0-requests)) **approved as written**. The OMM purchase listed inside item 1 is treated as still needing an explicit cost confirmation, because the chat summary asked for it separately | Operator chat reply "Approve 1-5" |

### Starting state

**Repositories**
- **App repo** `jdapaetz2/QR-Asset-Tags`.
  - Branch `phase-e/showcase-onboarding`, created from `pilot-credibility` at `096e7bb4ec9d5ecca37f1444fa8a8f10ad790506` (2026-09-15, docs-only closeout of D5.1).
  - The tree was clean and equal to `origin` at branch time.
- **Production deployment:** `mulemark.io` serves `93fe39bb4c5836b74d757ea5bfafe03184573052` (deployment `4cu3ewBh`, promoted 2026-09-14 22:45Z). `096e7bb` adds docs only.
- **Marketing repo** `jdapaetz2/Getmulemark.com` (private).
  - `main` = `57747c3` (2026-09-17). `copy/about-rental-lifecycle` is identical to `main`; `launch/consent-and-events` (PR #2) adds consent and analytics only and changes no QR asset.
  - Live `getmulemark.com/assets/qr-*.svg` are byte-identical to the `57747c3` blobs. The live tag SVGs are the committed source plus the build's style block.

**Environments**

| Environment | Supabase ref | Notes |
|---|---|---|
| Production | `apeiswnkheiwrpvumder` | — |
| Staging | `kwserenxwjxozztyigmw` | The Supabase CLI stays linked here |

- **Schema:** 0001–0039 on both. *Ledger evidence* (`docs/MIGRATION_LEDGER.md:63-64`: matched on 2026-09-12/13, none added since). Not re-queried in E0.

**Tools**
- Available:
  - Node 24.16;
  - npm via `npm.cmd`;
  - repo packages `qrcode` 1.5.4, `sharp`, `pngjs`, Playwright, `@supabase/supabase-js`;
  - ajv 6.15.0 (transitive);
  - Python 3.14 (numpy and reedsolo only).
- Absent: `gh`, zbar, ImageMagick, OpenCV.

### What ran (all read-only)

| Action | Target | Effect |
|---|---|---|
| Partial clone (`--filter=blob:none --depth 1`) of the marketing repo into the session scratchpad; branch diffs | GitHub | Local copy only, never run, never committed |
| Download of 12 live SVGs (`/assets/qr-*.svg`, `/assets/tag-*.svg`) to the scratchpad | getmulemark.com | Static files; no `/t/` |
| `npm.cmd run phase-e:decode-qr` on the 12 live files and the 8 `Downloads/qr-sheet*.svg` files | Local files | — |
| `HEAD /` on `qr-asset-tags.vercel.app` and `mulemark.io` | Root pages | No scan; both returned HTTP 200 |
| `npm.cmd run phase-e:audit:production -- --org=…` for Northridge (×2) and the Production QA org | Production | SELECT, head counts, Storage list. **No writes** |
| `npm.cmd run phase-e:audit:staging -- --org=…` for Northridge, QA A and QA B | Staging | Same, no writes |
| OEM pages (Big Tex 35SA, 14LP, owner's manuals), Commons API; `HEAD` only on 5 Big Tex PDFs | Web | No PDF downloaded |
| Guard checks: missing `--org`, non-fixture `--org`, a staging org on Production, the Production QA org on staging, `--target=staging` with Production credentials | — | All refused before any query |

**Not done in E0:** data writes, Storage changes, email, migrations, deployments, DNS changes or QR changes. **`/t/` requests made: 0.** Production effects: reads only.

### Artifacts (gitignored `qa-artifacts/phase-e/`, never committed)

| File | SHA-256 |
|---|---|
| `showcase-audit-production-northridge-20261014T203400Z.json` (first run, superseded) | `c0b5b66aaf354278567dfd091adf6d7d718ea053ba805cf9bc8bd04acb48dbb2` |
| `showcase-audit-production-northridge-20261014T203533Z.json` (**reference**) | `62e19f56068a1c4f0d07823d1cbe876f8e834104e1f2aed5fa89155739960f7d` |
| `showcase-audit-production-production-qa-20261014T203539Z.json` | `94664f76451f5650c98c3b5f8f4b2b274fa25f2cd0286ca78560a34384a70bfa` |
| `showcase-audit-staging-northridge-20261014T203553Z.json` | `c511d5d755ea3c8308b2dd3330d9908d53c46820272651cb877a14d33b0a3864` |
| `showcase-audit-staging-staging-qa-a-20261014T203600Z.json` | `1bf3a53363ee976e4e98b448e8ee9075ae48dc54b935ec4b1489715a813188a4` |
| `showcase-audit-staging-staging-qa-b-20261014T203604Z.json` | `e3d6bdbd7035a4c9940f69421c1d8706c11dc0e8bea654351796085f698c7a4b` |

### Tracked manifests and schema

SHA-256 of the committed (LF) bytes. A Windows checkout with `core.autocrlf=true` rewrites line endings, so hash the git blob (`git show HEAD:<path>`), not the working copy.

| File | SHA-256 |
|---|---|
| `docs/phase-e/manifests/protected-demo-routes.json` | `2a407389b1bcbd733d576d4c36d6e5a579ee8c4b28108de6b638dcd9e9d22e02` |
| `docs/phase-e/manifests/northridge-archive-boundary.json` | `907eb94e0c8be1d50ee05c93b3ce1c0db068f4e0d93acecb0695792e1f5ca782` (approval status recorded 2026-10-16; E0 commit `c71eeb0` carried `0eeb0b4c…7ad9`) |
| `docs/phase-e/schema/equipment-content.schema.json` | `35af37e4281474330146b3e40cc78ed9d394990e51034bfe91d7315f30ec05e2` |
| `docs/phase-e/schema/equipment-content.example.json` | `a68be0d7bf865ea6d0e8f7ad21db764857b341d6d0f2ec64d8786a85cffbd719` |

The example validates against the schema with ajv 6.15.0, and the 8 negative cases are rejected.

### Findings handed to later slices

| Finding | Owner |
|---|---|
| **Westerra (real dealer) logo hotlinked** as the Northridge brand | E2A/E2C |
| Third-party hotlinked covers on all showcase assets (rights unknown) | E2A/E2C |
| 5 hosted documents with unknown provenance and rights, public | E2C (non-public at cutover) |
| 7 submission media references pointing at missing Storage objects | E1 archive notes |
| Northridge support phone not dialable; "Powered by AssetTag QR" label | E2C |
| TEST-001 published with test copy; 5 open rental sessions | E2C |
| Any org user can disable a printed code; `CURRENT_ARCHITECTURE.md:73-74` was wrong (note added) | Guard before E2C |
| `supabase/seed.sql` must never run on a hosted DB (banner added to `DEMO_SCRIPT.md`) | — |
| Stored `qr_links.public_url` hosts are stale (`app.example.com`, `localhost`); the app never reads them | Leave as-is |
| Production QA org holds 129 MB of submission photos (Free-plan Storage budget) | Operator awareness |

### Open, operator-pending

1. Business-card proofs or scans: 01_black, 02_bone, 03_stainless.
2. Was the 2026-07-20 sheet (`qr-asset-tags.vercel.app`) or any tag from requests `da5fc3db` / `104b4d37` printed?
3. Big Tex 35SA and 14LP photos (owned, or Big Tex permission).
4. Explicit cost confirmation for the two OMMs (Bobcat 7255004; Cat 301.5). The operator makes the purchase.
5. Northridge logo replacement and support-number choice.

### Next command (at E0 close)

Prompt E1 — done; see below.

## E1 — recoverable archive, QA isolation and reset rehearsal (2026-10-16/17)

### Approvals and operator decisions

| When | What | How |
|---|---|---|
| 2026-10-16 | E1 plan approved (bounded implementation; no Production reset, deletion, migration or email) | Plan mode, ExitPlanMode |
| 2026-10-16 | Archive location: a local folder outside the repository and OneDrive (`%USERPROFILE%\Mulemark-Ops-Archive\`) | AskUserQuestion: "Local folder" |
| 2026-10-16 | Docker loopback: operator set the Engine `"ip": "127.0.0.1"` and default bridge `host_binding_ipv4`; then approved starting the stack and pre-creating the network with loopback binding | AskUserQuestion: "I'll fix it", "Go ahead" ×2 |
| 2026-10-16 | **Split by data:** the all-interfaces local stack gets synthetic and staging-QA data only; a real archive restores only into a temporary container bound explicitly to `127.0.0.1:55432` with data on tmpfs | AskUserQuestion: "Split by data" |
| 2026-10-17 | `7gzt4aqc` (WSHR-001, conditional sheet) may stay unavailable even if the 2026-07-20 sheet was printed; it is not protected. The other sheet codes are unaffected | Operator chat: "The code, if there was one, can die" |
| 2026-10-17 | **E2A input, the Bobcat E20 manual:** the operator will buy OMM P/N 7255004. This confirms the cost for that manual. Cheapest official option: Bobcat's Canadian store, digital PDF `7255004ENUSPDF`, CA$85.99 (paper `7255004ENUS` is CA$91.49 plus shipping). The Cat 301.5 manual still needs its part number, price and a separate yes | Operator chat: "Sure, I'll buy the bobcat manual" |
| 2026-10-17 | **E2A input, photos:** the showcase pages may not go without photos. Wikimedia Commons, Openverse and Flickr (commercial-use licences only) have no usable photo of the Big Tex 35SA or 14LP, so the operator will ask Big Tex for permission to use its official product photos | Operator chat |

### Environment findings

- **Docker Desktop ignores loopback defaults for CLI-created containers.** Even with the Engine's `ip` set, a default bridge `host_binding_ipv4`, and a network pre-created with `com.docker.network.bridge.host_binding_ipv4=127.0.0.1`, the Supabase stack published on `0.0.0.0` and `::`. This was checked with `docker port` and `Get-NetTCPConnection`, and the stack was stopped with volumes kept each time. An explicit `-p 127.0.0.1:…` **is** honoured, hence the standalone container.
- **Windows reserved TCP 54229–54328** (WinNAT) once blocked `supabase start`. The operator cleared it.
- **The Kong route to auth goes stale after `supabase db reset`.** The reset restarts the auth container, and Kong can keep routing to the old address, so `/auth/v1/health` through `127.0.0.1:54321` returns 502 while the container reports healthy. Fixture user creation then fails with an empty error. Fix: `docker restart supabase_kong_QR_Asset_Tags` until `/auth/v1/health` returns 200. This is local only and touches no volume.
- **Time-zone data:** this machine's ICU puts 6 AM `America/Vancouver` on 2026-11-02 at 13:00 UTC, with no return to PST. The planner mirrors the app's own computation (parity-tested), so they agree. If the Vercel runtime's data still has PST, the planner's watermark is at most one hour *earlier*, which is the safe direction.

### What ran

| When (UTC) | Action | Target | Effect |
|---|---|---|---|
| 10-16 | Local stack runs: graph generation, synthetic rehearsal (`npm.cmd run test:phase-e-local`) | Local | Local data only |
| 10-17 00:28 | `npm.cmd run phase-e:audit:staging -- --org=11111111-…` | Staging | Reads |
| 00:28–00:30 | `npm.cmd run phase-e:archive:staging` for QA org A and staging Northridge; verified; restored into the local stack (both VERIFIED) | Staging → local | Staging reads; local writes |
| 00:30–00:31 | `npm.cmd run phase-e:reset:staging` no-op and draft-e2c manifests and dry runs (both ACCEPTED) | Staging | Reads |
| 00:31–00:33 | `npm.cmd run smoke:staging` (probe-gated): 28 pass, 0 fail, 1 skip; probe verified at start and end | Staging | **QA writes** (below) |
| Before 00:28, and 00:37 | `npm.cmd run phase-e:health:production` on `mulemark.io` and `qr-asset-tags.vercel.app` (two runs) | Production | `/nojs/t/` GETs only (no scan rows) |
| 00:33 | `npm.cmd run phase-e:audit:production -- --org=11111111-…` | Production | Reads |
| 00:34 | `npm.cmd run phase-e:archive:production -- --org=11111111-…`, then offline verify | Production → archive folder | Reads; package outside Git |
| 00:35–00:37 | Standalone: up (loopback verified by the tool and independently), restore, reset rehearsal (no-op; draft-e2c applied and re-applied; rollback to the archive applied; no-op), down | Loopback container | Local tmpfs only; container removed, 0 listeners left |
| 00:37 | `npm.cmd run phase-e:reset:production` no-op, draft-e2c and archive-equality (restore-kind) manifests and dry runs (all ACCEPTED) | Production | Reads |

**Live QA writes (recorded):** `smoke:staging` on 2026-10-17 at about 00:31 UTC made only these writes:
- in staging QA org A: one support request and one damage report on `stg-qa-public`, named "B5 smoke 2026-10-17T00:3x" and from `smoke@mulemark-staging.invalid`;
- scan rows from its `/t/` visits to the QA codes `stg-qa-public`, `stg-qa-disabled` and `stg-qa-rented` (QA org A), plus a staff scan and a denied org-B code.

It submitted no acknowledgement, and nothing was written outside the staging QA organizations.

**Not done in E1:**
- **Production:** writes, deletes, email, migrations, deployments, DNS or QR changes. The effects were reads and scan-free `/nojs/t/` GETs. `/t/` requests made to Production: **0**.
- **Staging:** writes other than the smoke's recorded QA rows.

### Drift check (E0 boundary → 2026-10-17 00:33Z)

All rows unchanged except the append-only tables:
- assets 11, QR rows 12, pages 11, documents 6, sessions 18, submissions 49, acknowledgements 10, profiles 1, tag requests 4 (assets 6), activity 0;
- Storage 47 / 5 / 1 objects with the same bytes.
- Scans 3,182 → **3,190**: visitors since 2026-10-14.
- Digest runs 33 → **35**: the daily cron on 10-15 and 10-16.

Both are expected; scans and the ledger are append-only and never written by a reset.

### Packages (outside Git; summaries in `docs/phase-e/archives/`)

| Package | Manifest SHA-256 | Contents |
|---|---|---|
| `northridge-production-20261017T003411Z` | `b1c781684c7364656b460cfa2eb1f54416067327737a31b913f05d3a5a30cff5` | 17 tables (3,190 scans, 49 submissions, 35 ledger rows); 53 objects, 23,107,566 bytes; 104 references, 7 missing (the E0 seven); 1 external identity (platform owner) |
| `northridge-staging-20261017T003019Z` | `892af4bc21a489c7cdddecd88a695a4fbb32ffdaa396d4d3854b1f14aed007df` | 4 assets, 4 QR rows, 1 submission, 2 scans; no objects |
| `staging-qa-a-staging-20261017T002858Z` | `45dcb1d440abc6fde22ad58fa4845bead65473a311eb8bd9bd7ae27793b3acba` | 89 submissions, 213 scans; 35 objects, 91,474,044 bytes; 2 missing references |

**Copies of the Production package:**
- The original, in the archive folder.
- A local copy at `C:\Mulemark-Archive-Copy\`, made 2026-10-17 at the operator's request: 37 files re-verified OK with the same manifest `b1c78168…`. It sits outside OneDrive; the Desktop holds only a shortcut to it, because the Desktop syncs to the employer's OneDrive.

The local copy is on the same disk, so it does not count as separate media. A verified copy on a USB drive or external disk is still required before any E2C approval ([runbook §1.1](DEMO_RECOVERY_RUNBOOK.md#11-making-and-checking-the-second-copy)).

### Rehearsal results

**Production package → standalone:** VERIFIED.
- 80 integrity checks pass; 17 tables hash-identical.
- Active pointers are consistent.
- 12 routes were checked under anonymous RLS (12 protected), with 0 mismatches.
- All 53 objects are hash-verified.

**Reset on the restored real data (standalone):**
- **No-op:** ACCEPTED, all KEEP.
- **Draft E2C:** assets UPDATE 5 (pointers), sessions UPDATE 5 (open → cancelled), documents UPDATE 5 (hosted → private), acknowledgements DELETE 10, submissions DELETE 49; everything else KEEP. This is exactly the approved boundary. It applied as 13 guarded statements in one transaction and converged; the rerun was 0 statements.
- **Rollback to the archive:** the exact inverse. It applied as 45 statements and converged, and a fresh no-op afterwards is all KEEP.

**Production dry runs** (tracked summaries):
- `noop-production-20261017T003703Z`: ACCEPTED, all KEEP.
- `draft-e2c-production-20261017T003707Z`: ACCEPTED, the same counts as the standalone rehearsal.
- `restore-production-20261017T003711Z`: ACCEPTED with **zero changes**. Live Production equals the archive.
- Watermark: last success 2026-10-16 13:00Z. Seeded returns must be dated at or before 2026-10-16 13:00Z for the 10-17 cutoff.

**QR rows:** all 12 are byte-equal between the archive and a live snapshot at 00:37:11Z, and match the E0 registry for code, status and primary.

**Health:** `mulemark.io` 5/5 (4 protected routes resolve to their assets; `demo-comp003` stays unavailable). The alias is also 5/5, plus the conditional sheet codes; see the finding below.

**Staging:** both packages restore VERIFIED into the local stack. QA org A's 35 objects were re-uploaded and re-hashed, and its 2 dangling references are still missing. Staging dry runs: the no-op is ACCEPTED, all KEEP; the draft is ACCEPTED, with 1 submission deleted.

### Gates

| Gate | Result |
|---|---|
| `npm.cmd test` | 202 files, 2,341 tests pass |
| `npm.cmd run lint` / `typecheck` / `build` | Clean / clean / pass |
| `npm.cmd run test:phase-e-local` | 34/34 |
| `npm.cmd run test:security` | 125/125 (10 files). Run as `db:reset`, then the Kong restart above, then the suite, because the first two attempts hit the stale Kong route in global setup |
| `npm.cmd run test:e2e` (after `test:e2e:reset`, then the Kong restart) | 105 passed, 0 failed, 8 skipped. The skips are all of `public/photo-formats.spec.ts`, which skips itself when `MEDIA_FIXTURES_DIR` is not set (its licensed sample photos live outside the repository); they predate E1. `[e2e-env] verified` printed before the build |

### Tracked manifests and schema (E1)

SHA-256 of the committed (LF) bytes.

| File | SHA-256 |
|---|---|
| `docs/phase-e/manifests/northridge-archive-boundary.json` | `5fca488fa59c7434b75f4065b3cd08e1d48b23709109b9d19efddf0bf3052324` (adds the `retention` hold; was `907eb94e…`) |
| `docs/phase-e/manifests/tenant-dependency-graph.json` | `05ff946b1d08ae2c96c0e1ed798b31549b6c65b0470aca2d86974fe663bbea2d` (`graph_sha256` `f90f1d97894199a1dbc3535a231c6a35f25ba87736a3d2cf0f6763c98500e065`; 18 tables, 39 migrations) |
| `docs/phase-e/manifests/protected-demo-routes.json` | `2a407389…2e02` (unchanged) |
| `docs/phase-e/archives/northridge-production-20261017T003411Z.json` | `f4c1caafe30e5f0f1d5e19b34e47ad9f37f0b343b9f27cbdbc00d1ee065ac874` (redacted summary, including the standalone rehearsal) |

**Untracked audit artifacts** (`qa-artifacts/phase-e/`):

| File | SHA-256 |
|---|---|
| `showcase-audit-production-northridge-20261017T003343Z.json` | `7e246de6bffe3a82ffea27729fd1da68374896423ead69327bafa0fadce08ef7` |
| `showcase-audit-staging-northridge-20261017T002840Z.json` | `3f1a5d830a27384f46af42100ebb08226cd7c8e7bfa3d8ba01f54c1d4bc9d7d2` |

### Findings

| Finding | Owner |
|---|---|
| `7gzt4aqc` (WSHR-001, on the conditional 2026-07-20 sheet) shows "This page isn't available": its equipment page has been unpublished since 2026-07-13. [PROTECTED_DEMO_ROUTES.md](PROTECTED_DEMO_ROUTES.md) said all eight sheet codes resolve; corrected. Nothing changed | **Closed** 2026-10-17: the operator lets the code stay unavailable |
| E1 `apply` refuses hosted targets by design. E2C must add the approved hosted execution path (SQL editor or database URL); `plan` already emits the reviewable transaction. Informational: nothing to decide until E2C, which brings the options | E2C |
| A rollback re-inserting a return checklist created after the last digest watermark is refused (conservative). Wait for the next daily run or decide explicitly | E2C runbook |

### Open, operator-pending

The E0 list still applies, plus two items. Neither is needed now:
1. **Before any E2C approval:** a second verified archive copy on a USB drive or external disk ([runbook §1.1](DEMO_RECOVERY_RUNBOOK.md#11-making-and-checking-the-second-copy)). The agent can copy and check it once the drive is plugged in and its letter given.
2. **Before E2B:** paste one read-only query into the Production SQL editor and send back the single row it returns ([runbook §6](DEMO_RECOVERY_RUNBOOK.md#6-seed-notification-suppression)). Expected: `21 | none | pg_cron not installed`. The Vercel crons, Edge Functions and Auth hooks were covered from the repository.

### Next command

**Prompt E2A** (content packs and pictograms), started in plan mode **only when the operator runs it**. It is never started automatically. Resume from this log. Do not re-export: the Production package above is the E1 recovery copy. Drift check first:

```
npm.cmd run phase-e:audit:production -- --org=11111111-1111-4111-8111-111111111111
```

## E2A — sourced showcase packs and pictographic guides (2026-10-17)

E2A ran in two stages with one grouped approval between them:
- **Stage 1:** sources, identities, photos, pack drafts, storyboards and the review gallery.
- **Operator approval.**
- **Stage 2:** artwork, guide PDFs, page text, import manifests, index, extensions, marketing candidates, tests and the commit.

Nothing is published, and Northridge is unchanged.

The drift check above was **not** run: the approved E2A plan touches no Supabase project. E2B starts with it.

### Approvals and operator decisions

| When | What | How |
|---|---|---|
| 2026-10-17 | E2A plan approved: two stages, the grouped approval of storyboards and photos before any artwork, the 12 listed downloads, one Cat Publications price search | Plan mode, ExitPlanMode |
| 2026-10-17 | Bobcat manual purchase and the Big Tex photo request (both recorded under E1 above) | Operator chat |
| 2026-10-17 | Only official sources are used. Bobcat's manual is not reproduced; the E20 Start-Up Guide is original, cites its sources and links to Bobcat's official manual | Operator chat ("rebuild the E20 manual"), answered with this approach |

### What ran

| When | Action | Target | Effect |
|---|---|---|---|
| 10-17 | The 12 approved downloads (Big Tex ×5, Bobcat ×2, Cat ×2, Commons photos ×3), each hashed | OEM sites, Wikimedia Commons | Reads; files in the vault |
| 10-17 | Cat Publications search for M0088895: price only, no account, no purchase | catpublications.com | Read |
| 10-17 | Saved the Big Tex 35SA, 14LP and owners-manuals pages for spec provenance; HEAD checks of every OEM file (sizes match the vault) | bigtextrailers.com, Bobcat and Cat hosts | Reads |
| 10-17 | `npm.cmd run phase-e:packs:photos` (recipes `e20-a`, `e20-b`, `cat-301-5`; `e20-b` dropped in Stage 2) | Local | Photo derivatives under `docs/phase-e/packs/*/media/` |
| 10-17 | `npm.cmd run phase-e:packs:review` | Local | Packs synced; review copies, storyboards, `SOURCES.md`, both galleries |
| 10-17 (Stage 2) | `npm.cmd run phase-e:packs:build` (guides, review, import manifests); `phase-e:packs:photos` again (full-frame E20 copy) | Local | Panels, guide PDFs, index, import manifests |
| 10-17 (Stage 2) | Cat Publications pages (no account): looked for a stable product link for M0088895 and found none | catpublications.com | Reads |
| 10-17 (Stage 2) | Shallow clone of the marketing repository (`57747c3`) into the session scratchpad; candidate edits there, `git apply --check` of both patches. Nothing committed or pushed there; its own scripts were not run | GitHub | Read; local scratch copy only |

No Supabase project was touched, no `/t/` URL was requested, nothing was published or emailed, and Northridge is unchanged.

### Source vault (outside Git)

`%USERPROFILE%\Mulemark-Sources\e2a\`. `SHA256SUMS` lists all 15 originals: 9 OEM PDFs, 3 OEM web pages and 3 Commons photos. Also there:
- `renders\`: cited manual pages as images (made with `scripts\phase-e\packs\render-pdf-pages.ps1`);
- `inspect\retouch\`: before-and-after crops of every photo edit;
- `review\REVIEW_GALLERY_PRIVATE.html`: the review gallery with manual pages and unretouched crops. **Private: never commit, share or publish it.**

The register is [packs/SOURCES_REGISTER.json](packs/SOURCES_REGISTER.json), rendered as [packs/SOURCES.md](packs/SOURCES.md).

### Findings

| Finding | Effect |
|---|---|
| Both Big Tex owner's manuals are unfinished: the lug-nut torque table is a placeholder (Owners Manual p. 70, Dump Trailers p. 80) | Torque is BLOCKED. Guides say "tight before each tow" and show no number |
| The Hoist Manual (February 2013) lists the 14LX/GX, 10LP-12 and 70LP, not the 14LP | Its troubleshooting answers are BLOCKED until Big Tex confirms; question added to the operator's Big Tex email |
| Big Tex's two connector sheets disagree about the 7-way black and blue wires | No pin-level guidance; staff check the connection only |
| The 35SA page calls the ramp gate both standard and optional; the 14LP page does not mark the solar charger or remote | The showcase units have them fitted; recorded as warnings |
| The licensed E20 photos and OMM 7255004 are the E20 with serial prefix B3BL. Bobcat's current site and brochure B-3038 describe the newer E20 (November 2025) | E20 specs come only from 7255004; B-3038 is never used |
| Bobcat's B-1699 rental safety sheet covers all its compact excavators and gives the US utility-locate number (811) | Rules from it are REVIEW_REQUIRED until cross-checked in the E20 OMM; the regional number is a Northridge input |
| Cat OMM M0088895-24 (June 2026) covers the 301.5 prefixes MNH and ZHL; price US$97 download, US$97 CD, US$114 printed | All 301.5 steps and panels are BLOCKED until the operator decides |
| The Cat brochure's text layer interleaves its columns | Specs were read from page images (p. 2: maximum operating weight with canopy 1,775 kg / 3,913 lb) |
| E20 photo A shows a rental company's decals, phone number and fleet number; the Cat photo has a political sticker and a dealer decal; photo B has a dealer sticker | Removed by recorded, repeatable recipes; wear and background left as photographed |
| The equipment-content schema needed somewhere for specs, panels, item status and credits | Schema 1.1.0, additive: every 1.0.0 manifest still validates |

### Status at the Stage 1 stop

| Asset | Model key | READY | REVIEW_REQUIRED | BLOCKED | What holds it |
|---|---|---|---|---|---|
| EXCAVATOR-017 | `bobcat.e20.b3bl-canopy` | 0 | 19 | 9 | E20 OMM purchase; photo choice; reviewer |
| EXCAVATOR-3015 | `cat.301-5.canopy` | 10 | 1 | 16 | Cat OMM decision; reviewer |
| TRAILER-014 | `bigtex.35sa.12` | 13 | 23 | 2 | Big Tex photo permission; reviewer; torque |
| TRAILER-2041 | `bigtex.14lp.14` | 12 | 31 | 5 | Big Tex photo permission; reviewer; hoist manual; torque; hoist capacity |

### Grouped approval (Stage 1 → Stage 2)

| When | What | How |
|---|---|---|
| 2026-10-17 | Storyboards and source mapping approved "for the initial pass" | Operator chat, item 1 |
| 2026-10-17 | E20 photo **A** (the US canopy unit, retouched); candidate B dropped and its derivatives deleted | Operator chat, item 2 |
| 2026-10-17 | Cat photo edit approved | Operator chat, item 3 |
| 2026-10-17 | Bobcat E20 manual: being bought, not yet in hand | Operator chat, item 4 |
| 2026-10-17 | Cat manual: **no for now**. The Cat page links Cat's official channel; every Cat operating step and panel stays BLOCKED | Operator chat, item 5 |
| 2026-10-17 | Big Tex request sent (photos, manual hosting, hoist-manual applicability; the draft also asked for the torque values); waiting on the reply | Operator chat, item 6 |
| 2026-10-17 | **Reviewer: the operator**, with final approval authority. Items stay REVIEW_REQUIRED until the operator reviews the finished guides and page text | Operator chat, item 7 |
| 2026-10-17 | Defaults for the fictional Northridge: show 811; the yard does the daily service checks and renters walk around for leaks and damage | Operator chat, item 8 |

### Stage 2 outputs

| Output | Where | Notes |
|---|---|---|
| 20 original pictogram panels (35SA 8, 14LP 8, E20 4) | `packs/<model>/guide/*.svg`, `guide/web/*.{png,webp}` | Drawn in code from primitives (`pictogram-kit.mjs`, `pictogram-panels.mjs`); nothing traced from photos, OEM figures or standard symbols. E20 panels 3, 4, 7 and 8 need the OMM; all 8 Cat panels need the declined OMM |
| Start-Up Guide PDFs (2 pages each, "Review draft" banner) | `packs/<model>/guide/<model>-start-up-guide.pdf` | 35SA 413 KB, 14LP 418 KB (compact layout), E20 194 KB with labelled gaps for the four blocked panels. No Cat guide |
| Public page text: the 7 fields per asset, each with a status and the ids it condenses | `asset.page` in each `pack.json` | E20 quick start BLOCKED (needs the OMM's start-up and control steps). Cat page uses the fictional handover policy and the brochure's fuel-tank figure only |
| Documents per asset: the guide (hosted) and official manual links | `asset.documents` | Bobcat and Cat manuals are sold; links go to the official stores. Cat Publications has no stable product link, so the title says to search M0088895 |
| Showcase story, narrative and limitation per asset | `asset.showcase` | From the E0 stories |
| Field-level E2C import manifests | `packs/<model>/import-manifest.json` | From and to per field, the app's storage paths, pinned v4 ids, existing unknown-rights documents set private, QR rows untouched. `apply.allowed` is false for all four |
| Model-pack index | `packs/MODEL_PACK_INDEX.{json,md}` | Cat listed as standard tier until its panels can be drawn |
| Extension proposals (not built) | `packs/EXTENSIONS.md` | Credit line, pictograms in the page, a dump-trailer return checklist, store-link labelling |
| Marketing candidates (not pushed) | `packs/marketing/` | A: the live site's E20 scene hotlinks the **unedited** photo with the rental company's decals; the patch swaps in the full-frame retouched copy. B: demo-card labels, after E2C only. The trailer scene waits on Big Tex |
| Schema 1.1.0 additions | `schema/equipment-content.schema.json` | `asset.page`, `asset.documents`, `asset.showcase`; policy citations (`pol-…`) |

Every generated file is deterministic: a second `phase-e:packs:build` left all 63 guide files byte-identical.

### Status at E2A close

| Asset | Model key | Items (ready / review / blocked) | Page fields | Panels drawn | Guide | Photo | Import |
|---|---|---|---|---|---|---|---|
| EXCAVATOR-017 | `bobcat.e20.b3bl-canopy` | 1 / 18 / 9 | 2 / 3 / 2 | 4 of 8 | PDF (draft) | READY | not yet |
| EXCAVATOR-3015 | `cat.301-5.canopy` | 11 / 0 / 16 | 6 / 0 / 1 | 0 of 8 | none | READY | not yet |
| TRAILER-014 | `bigtex.35sa.12` | 13 / 23 / 2 | 3 / 4 / 0 | 8 of 8 | PDF (draft) | BLOCKED | not yet |
| TRAILER-2041 | `bigtex.14lp.14` | 12 / 31 / 5 | 2 / 5 / 0 | 8 of 8 | PDF (draft) | BLOCKED | not yet |

### Tracked files (E2A)

- `docs/phase-e/schema/equipment-content.schema.json` (1.1.0); `docs/phase-e/packs/` (see its [README](packs/README.md))
- `scripts/lib/photo-retouch.mjs`, `scripts/lib/content-pack.mjs`, each with tests
- `scripts/phase-e/packs/`: `photo-derivatives.mjs`, `pictogram-kit.mjs`, `pictogram-panels.mjs`, `guide-build.mjs`, `pack-review.mjs`, `import-manifests.mjs`, `render-pdf-pages.ps1`, `packs.test.mjs`
- `package.json`: `phase-e:packs:photos`, `:review`, `:guides`, `:import`, `:build`
- `.gitattributes` (new): pack SVGs and patches are stored byte-for-byte (`-text`). This machine has `core.autocrlf=true`, which would otherwise rewrite their line endings on checkout and break the recorded SHA-256 values
- Doc updates: this log, `PHASE_E_PLAN.md`, `ONBOARDING_DATA_CONTRACT.md`, `CANONICAL_SHOWCASE_FLEET.md`

### Gates (2026-10-17)

| Gate | Result |
|---|---|
| `npm.cmd run lint` | 0 errors. The one warning (an unused parameter in `guide-build.mjs`) was fixed and the pack scripts re-linted clean |
| `npm.cmd run typecheck` | Pass |
| `npm.cmd test` | 205 files, 2,375 tests passed, including the 38 E2A tests (schema, sources, status rules, hashes, PDF structure, image sizes, budgets, SVG safety, contrast and legibility, import manifests, vault hashes) |
| `npm.cmd run build` | Compiled successfully |

Also checked by eye: all 20 panels on contact sheets, every page of the three guide PDFs (rendered with `render-pdf-pages.ps1`), and both galleries (headless Chromium, every image loads).

### Open, operator-pending

1. **Review** the three draft guides and the page text (the operator is the reviewer). Approved items become READY and the review-draft banner drops on the next build.
2. **Bobcat E20 manual** (`7255004ENUSPDF`): save the PDF in the vault. Then panels 3, 4, 7 and 8, the E20 specs, fuel notes and the start-up and control steps get written and drawn.
3. **Big Tex's reply**: photos (both trailers' heroes and the marketing trailer scene), manual hosting, the 14LP hoist manual and the torque values.
4. **Cat manual**: declined for now. If that changes, the Cat panels and safety notes follow.
5. **Marketing**: patch A (E20 photo) can go live any time; patch B only after E2C. Both are applied in the marketing repository by the operator.

## E2A rework — picture-first guides and gallery (2026-10-17)

The operator reviewed the gallery and asked for a redo: far too little picture information, and as few words as possible, with any words supporting the pictures rather than explaining them. The rework covers the panels, the guides, the gallery and the public page text. The sourcing rules are unchanged: every picture comes from a cited manual page or a Northridge policy, blocked items stay blocked, and everything stays REVIEW_REQUIRED.

### Approval

| When | What | How |
|---|---|---|
| 2026-10-17 | Picture-first plan approved: the text rule, all 20 panels redrawn as frame sequences, 24 sign tiles, accessory icons, schema 1.2.0, two-page picture guides, the gallery rewrite and shorter page text | Plan mode, ExitPlanMode |

### What changed

| Output | Change |
|---|---|
| Text rule | Drawings carry numbers, units and symbols only; panel titles at most 4 words, sign labels at most 3; the rest moves to alt text and collapsed records. Enforced at draw time (`text-policy.mjs`) and by the tests |
| Panels (20) | Redrawn as up to 4 frames each: do, don't (red outline and cross), check (green tick), close-up. Each frame names the ids it comes from; alt text is built from the frames |
| Errors fixed in the art | "kg" on a trailer rated in pounds (now a weight symbol); an unsourced "40%" (the manual says about 60% in the front half, so the rear is unlabelled); trailers drawn unhitched where the manual loads and dumps them hitched (35SA panel 7; 14LP panels 4, 6, 7); trucks floating above the ground; turn-signal arrows pointing the wrong way; the E20 "backing up" a slope now faces downhill, as B-1699 words it; alt texts that did not match the drawings |
| Safety signs (24) | Original ISO 3864-style tiles, one per sourced warning or Northridge policy: 35SA 5, 14LP 10, E20 6, Cat 3 |
| Accessory icons | Straps, chain pins and spare (trailers), hoist remote (14LP), keys, attachments and manual (excavators, from the return template). "Tarp" removed from the 14LP list: no policy issues it |
| Start-Up Guides | Two tagged Letter pages: panels 1-4 and the signs, then panels 5-8, the accessories to bring back and a one-line source note. Titles only. E20 slots 3, 4, 7 and 8 show "manual needed" cards. Still no Cat guide (no drawable panel) |
| Gallery | Per machine: photo or "photo pending" card with number chips, large panels with titles, signs, accessories and document icons, one status mark each and one legend. Records, sources, page text (as a phone preview), manual pages and retouch crops are collapsed. Visible words: 6,369 before, 266 after |
| Page text | Quick start: one line per panel, 10 words or fewer. Safety: one line per sign, plus the 35SA weight limit and the E20 swing and slope rules (its quick start stays BLOCKED, so they must stay publishable). At most 4 lines of fuel, troubleshooting and return text. The 14LP keeps its tire and loading checks as two unnumbered lines, since no panel covers them. Changed fields are REVIEW_REQUIRED; headlines and emergency text unchanged |
| Records | The e20-p2 caption no longer says "Report anything" (not in its source). The 35SA speed limit moved from panel 8 to its own sign |
| Schema 1.2.0 | Additive: panel `frames`, model `signs` and `accessory_icons` ([contract note](ONBOARDING_DATA_CONTRACT.md)) |

### Status after the rework

| Asset | Model key | Items (ready / review / blocked) | Page fields | Panels drawn | Signs | Guide |
|---|---|---|---|---|---|---|
| EXCAVATOR-017 | `bobcat.e20.b3bl-canopy` | 1 / 24 / 9 | 2 / 3 / 2 | 4 of 8 | 6 | PDF (draft), 204 KB |
| EXCAVATOR-3015 | `cat.301-5.canopy` | 11 / 3 / 16 | 6 / 0 / 1 | 0 of 8 | 3 | none |
| TRAILER-014 | `bigtex.35sa.12` | 13 / 28 / 2 | 3 / 4 / 0 | 8 of 8 | 5 | PDF (draft), 356 KB |
| TRAILER-2041 | `bigtex.14lp.14` | 12 / 41 / 5 | 2 / 5 / 0 | 8 of 8 | 10 | PDF (draft), 418 KB |

Signs count as items, so the review counts went up. Import manifests: `apply.allowed` is still false for all four.

### Checks

| Check | Result |
|---|---|
| New tests (`text-policy.test.mjs`; `packs.test.mjs`, `content-pack.test.mjs` extended) | No words in any drawing; every drawn number found in its source; title and sign-label limits; alt text equals the frames; nothing drawn from a BLOCKED item; signs match the drawing registry; accessories traced; visible-word caps (gallery at most 90 per machine and 320 in all, each guide at most 100); SVG safety, labelling and contrast extended to the signs; tagged PDFs |
| `npm.cmd run lint`, `npm.cmd run typecheck` | Pass |
| `npm.cmd test` | 206 files, 2,393 tests passed |
| `npm.cmd run build` | Compiled successfully |
| Repeatability | A second `phase-e:packs:build` left all 168 pack files byte-identical |
| By eye | Contact sheets of all panels and signs at 360 px; every page of the three guides; the gallery at 390 px and 1280 px wide (no sideways scroll) |

Two more dump-manual pages (PDF pages 6 and 63) were rendered into the vault for the private gallery's sign records. Local work only: no Supabase project, no `/t/` URL, nothing published, Northridge unchanged.

### Tracked files (rework)

- New: `scripts/phase-e/packs/text-policy.mjs` (with tests), `pictogram-signs.mjs`, `guide-layout.mjs`
- Changed: `pictogram-kit.mjs`, `pictogram-panels.mjs`, `guide-build.mjs`, `pack-review.mjs`, `packs.test.mjs`, `scripts/lib/content-pack.mjs` (with tests), the schema, the four packs and everything generated from them
- Docs: this log, `PHASE_E_PLAN.md`, `ONBOARDING_DATA_CONTRACT.md`, `packs/README.md`

### Open, operator-pending

Everything in the E2A list above still applies, plus: **review the redrawn panels, the 24 signs and the shortened page text** in the gallery and the three guides.

### Next command

**Prompt E2B** (the 105-day synthetic dataset), started in plan mode **only when the operator runs it**; never automatically. It starts with the drift check above, which E2A did not need. After any change to a pack, the register or the drawings, run this from the project folder:

```
npm.cmd run phase-e:packs:build
```

## E2B — coherent showcase history and repeatable sales scenarios (2026-10-20/21)

A coherent, synthetic 105-day rental history for the four showcase assets: built, rehearsed on the local stack and staging, and dry-run against Production (reads only). The stories are in [SHOWCASE_STORIES.md](SHOWCASE_STORIES.md), the results in [E2B_REHEARSAL_REPORT.md](E2B_REHEARSAL_REPORT.md), and the cutover in [E2C_CUTOVER_PACKAGE.md](E2C_CUTOVER_PACKAGE.md).

### Approvals and operator decisions

| When | What | How |
|---|---|---|
| 2026-10-19 | Read-only Production catalog check before E2B (runbook §6): `21 \| none \| pg_cron not installed`, as expected | Operator, SQL editor |
| 2026-10-20 | E2B plan approved | Plan mode, ExitPlanMode |
| 2026-10-20 | Staging is written through a database URL the operator adds (`PHASE_E_STAGING_DB_URL`) | Answer |
| 2026-10-20 | Staff are fictional names only, with no accounts | Answer |
| 2026-10-20 | Evidence images: the licensed E20 and Cat photos tagged "Illustrative photo" for routine excavator photos; original drawings tagged "Illustration" for the trailer photos and the key incidents; other incidents without a photo; minimal labels, only where required | Answer |
| 2026-10-20 | The analytics "repeated reports" quirk goes in the presenter notes now and gets a separate fix | Answer |

### Drift check (E1 → 2026-10-20 15:50Z, read-only audit)

All rows unchanged except the append-only tables:
- scans 3,190 → **3,202** (visitors);
- digest runs 35 → **39** (the daily runs, last window ending 2026-10-20 13:00 UTC).

Scans on the four showcase assets: 017 948, 3015 792, 014 60, 2041 828 (mostly June and July testing; an E2C decision).

### What was built

| Part | Files |
|---|---|
| Scenario (authored) | `docs/phase-e/showcase/scenario.json`: seed, anchor, fictional renters and staff, per-model use patterns and rates, curated incidents |
| Evidence media (written once, hashed) | `docs/phase-e/showcase/media/` (11 WebP), `media.json`, `MEDIA_NOTICE.md`; `scripts/phase-e/showcase/make-media.mjs`, `evidence-drawings.mjs` |
| Builder | `scripts/phase-e/showcase/build-dataset.ts` (the app's own inspection, triage, acknowledgement and scan code), `build.showcase.ts`, `build.mjs`, `vitest.showcase-build.config.ts`; `npm run phase-e:showcase:build` |
| Dataset (generated, tracked) | `docs/phase-e/showcase/dataset.json`: every row, frozen template snapshots, the evidence objects, pinned ids |
| Planner | `scripts/lib/showcase-reset.mjs`: the dataset kinds `showcase`, `presenter` and `refresh`, with bounded changes, exact removals, appended scans and the new refusals. `scripts/lib/showcase-compose.mjs`, `showcase-dataset.mjs`. `tenant-snapshot.mjs` gains an exact-count check |
| Staging guard | `scripts/lib/showcase-target.mjs`, recognised by `qa-guard-coverage` |
| CLI | `scripts/phase-e/showcase-reset.mjs`: the new kinds, `--remove`, `--approved-plan`, `--dataset`, `--scans`, and the staging apply. Production applies are refused before any connection |
| Bootstrap and check | `scripts/phase-e/showcase-bootstrap.mjs` (local and staging only), `showcase-staging-check.mjs` (read-only) |
| Owner report | `lib/owner/org-activity.ts`; `app/(platform)/owner/analytics/page.tsx` labels demo organizations and uses exact counts (it undercounted past 1,000 rows) |
| Rehearsals | `tests/phase-e-showcase-local/` (`npm run test:phase-e-showcase-local`); `tests/phase-e-showcase-walkthrough/` and `playwright.phase-e-showcase.config.ts` (`npm run test:phase-e-showcase-walkthrough`) |

### Dataset

- Anchor **2026-10-20 06:00 America/Vancouver** (the rehearsal anchor; E2C rebuilds it for the cutover date).
- 92 rentals (90 completed, 017 and 2041 on rent): 64 outbound inspections, 77 staff returns, 18 renter returns, 55 acknowledgements, 12 damage reports, 8 support requests, 700 scans, 226 evidence files.
- At the anchor: 3 items `new`, 2 `reviewed`.
- SHA-256 hashes:
  - `scenario.json` `3a17569de110b983b0ec15486d29d20984c9d471aecab843c2f8d2ef3c92c49d`;
  - `dataset.json` `92f58bce59d7cc09d08db900339d99881ba894aea3c232ca93fce4ec4155aea9`;
  - `media.json` `cb73df94dfa95fda2fa8386b9423a3f19189c350886fabab1d179bdb2e0021f7`.

### What ran

| Step | Target | Result |
|---|---|---|
| `phase-e:showcase:media`, `phase-e:showcase:build` | Repository files | 11 images, the dataset |
| `test:phase-e-showcase-local` | Local stack | **13/13** |
| `test:phase-e-local` (E1) | Local stack | **34/34** |
| `test:phase-e-showcase-walkthrough` | Local stack, the real app | **6/6** |
| Production dry run (`showcase-production-e2b-dryrun-20261020`) | Production, reads only | **ACCEPTED**; summary in `docs/phase-e/archives/` |
| Staging rehearsal (bootstrap, plan, `--fail-at`, apply, converge, no-op, presenter dry run, read-only checks) | Staging, guarded database URL | **Applied and converged**: 183 statements, all 15 checks passed, including the scan-free `/nojs/t/` view of the four codes on the branch Preview |

### Findings

- **Fixed in E2B:**
  - The planner could not converge after it removed append-only rows (the re-plan counted them as missing). Intended removals are now exempt, with a regression test.
  - The owner report undercounted organizations past one PostgREST page (1,000 rows). It now uses exact counts.
  - Hosted snapshots could be truncated by a server row cap without notice. Exact counts are now checked.
  - The rental evidence page printed a meter difference as a raw float ("+10.700000000000045 hours"). It is now shown at the readings' own precision, with a unit test (`lib/inspections/session-comparison.ts`).
- **Known app behaviour, for presenters** ([PRESENTER_RUNBOOK.md](PRESENTER_RUNBOOK.md)): "repeated reports" on every showcase machine, "came with photos" counting every record, "Difference recorded" for hours and fuel, and recommended photos reported missing.
- **Production test scans:** about 2,628 pre-cutover test scans on the four assets would swamp the 90-day analytics. That is an E2C decision.

### Gates (2026-10-20)

| Check | Result |
|---|---|
| `npm.cmd run lint`, `npm.cmd run typecheck` | Pass |
| `npm.cmd test` | 211 files, 2,430 tests passed |
| `npm.cmd run build` | Compiled successfully |

### Operator decisions after the E2B close

| When | What | How |
|---|---|---|
| 2026-11-02 | The pre-cutover test scans on the four assets are removed at the cutover | Operator chat |
| 2026-11-02 | The redrawn imagery (panels, signs, Start-Up Guides) is parked as an open item to come back to later. It stays off Production | Operator chat |
| 2026-11-02 | Big Tex gave permission to use any of its images. The reply is not yet in the source vault | Operator chat |
| 2026-11-03 | Big Tex's reply: photos and materials from its website may be used, credited to "Big Tex Trailer Manufacturing, LLC" where practical; higher-resolution versions on request. It does not answer the hoist-manual or torque questions. Text saved in the source vault | Operator chat (email pasted) |
| 2026-11-03 | Bobcat's E20 manual not bought. Proceed without it and come back to it later | Operator chat |
| 2026-11-03 | Page text in [E2C_PAGE_TEXT_REVIEW.md](E2C_PAGE_TEXT_REVIEW.md) approved as worded; tweaks may come later | Operator chat |
| 2026-11-03 | Anchor date D = 2026-11-03 | Operator chat |
| 2026-11-03 | Production apply mode: a database URL with a Production guard | Operator chat |
| 2026-11-03 | Northridge's logo is cleared at the cutover until owned artwork exists | Operator chat |

Findings the same day, recorded in [E2C_CUTOVER_PACKAGE.md](E2C_CUTOVER_PACKAGE.md):
- **Organization settings:** the package left out the real dealer's logo, the undialable support phone and the old "Powered by" label (decision 7).
- **Time zone:** in data 2026b, `America/Vancouver` stays on UTC-7 all year. A test build for 2026-11-10 passed the time rules; its output stayed outside the repository and the tracked dataset was not touched.
- **Scan removal:** `--scans=remove-showcase` has only a unit test, so E2C rehearses it on staging first.

On 2026-11-03 a test build for the chosen anchor passed the same time rules. Its output again stayed outside the repository.

### Open, operator-pending

- The support phone and the "Powered by" label (decision 7 in [E2C_CUTOVER_PACKAGE.md](E2C_CUTOVER_PACKAGE.md)). The E2C plan carries the recommendations for approval.
- Before any E2C approval: the business-card evidence, the printed-sheet answer and a second verified archive copy on a USB drive or external disk.
- **Later, not blocking E2C:**
  - the parked imagery (panels, signs, Start-Up Guides);
  - Bobcat's E20 manual;
  - Big Tex's answers on the hoist manual and torque;
  - a new Northridge logo;
  - page-text tweaks.
- A look at the evidence drawings, which are replaceable ([showcase/MEDIA_NOTICE.md](showcase/MEDIA_NOTICE.md)).

### Next command

**Prompt E2C**, only when the operator runs it; never automatically. Before the cutover, rebuild the dataset for the chosen anchor date:

```
npm run phase-e:showcase:build -- --anchor=2026-11-03
```

## E2C — release the curated Northridge showcase (2026-11-03 to 2026-11-23, done)

The operator pasted Prompt E2C on 2026-11-03. Plan approved the same day in plan mode: four stages with one hard stop, the approval packet.

### Approvals and operator decisions

| When | What | How |
|---|---|---|
| 2026-11-03 | E2C plan approved. It includes the Big Tex downloads, the staging push of migrations 0040 and 0041, and the Production DB-URL guard | Plan mode, ExitPlanMode |
| 2026-11-03 | TRAILER-2041's page is "Dump Trailer 2041" (the card's title line says "UTILITY TRAILER 204"; its code line matches) | Operator answer |
| 2026-11-03 | Present with the existing private Northridge demo login | Operator answer |
| 2026-11-03 | Keep the support phone as it is | Operator answer |

### Evidence (before any Production write)

| What | Result |
|---|---|
| Business cards | Printer's proof #000115318 (four backs) decoded locally: the four protected routes, V4-H, matrices identical to the website register ([PROTECTED_DEMO_ROUTES.md](PROTECTED_DEMO_ROUTES.md)) |
| Printed sheets | The 2026-07-20 sheet was used only by the operator for testing; nothing else was printed |
| Second archive copy | The E1 package `northridge-production-20261017T003411Z` copied to `D:\Mulemark-Ops-Archive\` and verified: `OK (manifest b1c781684c736465…)`, matching the recorded hash |
| Time zone | `America/Vancouver` stays on UTC-7 in tz data 2026b, so the anchor is 13:00 UTC |

### Built (stage 1)

**Content:**
- **Packs** (schema 1.3.0):
  - the operator's page-text approval;
  - parked Start-Up Guides (`release: parked`, never imported);
  - the E20 handover wording (`pol-e20-handover`);
  - approved blanks for E20 fuel and Cat safety;
  - an `approval` record whose content version the import manifests check.
  All four import manifests are `apply.allowed`.
- **Big Tex photos:** 10 downloaded into the vault, hashed, with the reply text saved.
  - **Covers:** both trailers, on a white 16:9 canvas with the credit baked in (`photo-derivatives.mjs`, recipes `35sa-bigtex` and `14lp-bigtex`).
  - **Evidence:** four photos replace the trailer hitch and deck drawings (`make-media.mjs`), tagged "Illustrative photo · Photo: Big Tex Trailer Manufacturing, LLC".
- **History:** rebuilt for the 2026-11-03 anchor; the scenario's anchor moved with it.

**Reset tool:**
- **Production apply path** (`showcase-target.mjs` `productionDbConfig`, `assertProductionDatabase`): the hosted apply kinds are showcase, presenter, refresh and restore, always with `--approved-plan`.
  - The cutover and a rollback need Northridge suspended.
  - The cutover needs approved E2A content.
  - `--fail-at` is refused on Production.
- **Organization settings at the cutover:** logo cleared; the stored "Powered by" label corrected.
- **Rollback reinstatement:** a rollback now puts back the old scans a cutover removed (`reinstate`). The first local rehearsal of scan removal found that the rollback did not.

**App:**
- **Demo notice:** on the scan page and the forms, decided by the Demo plan (`plan_key = 'demo'`, owner-only) through `is_demo_organization` (0041). No organization id appears in any component; `DEMO_ORGANIZATION_IDS` is retired.
- **QR guard:** owner-only disable of a production-primary QR link (0040), with the action's message and the button hidden.
- **Release check:** `/api/version` returns the deployment's commit and environment.
- **Pre-call tool:** `phase-e:precall:{production,staging}`.
- **Housekeeping:** `*.crt` is now gitignored.

### Gates (local)

| Gate | Result |
|---|---|
| Lint, typecheck | Pass |
| `npm test` | 213 files, 2,448 tests passed |
| `test:security` (local stack, 0001–0041) | 11 files, 132 tests passed. The new persona tests: admin and staff refused 42501, owner and server allowed; `is_demo_organization` for anon follows the Demo plan of an active organization only; only the owner can set the plan |
| `test:phase-e-showcase-local` | 13/13: stand-in old scans removed by exact id, the organization's 2 settings, guides not imported, the rollback restores the scans and the settings |
| `test:phase-e-local` (E1) | 34/34 |
| Walkthrough | 7/7. The owner sets the Demo plan in the owner UI; the four scan pages and three forms show the demo notice and no guide; axe (WCAG 2.1 A/AA) found **no violations** on those seven pages |

Stage 1 commit: `af8a34a` (pushed; Preview only).

### Staging rehearsal (2026-11-03/04, guarded staging URL)

| Step | Result |
|---|---|
| Rollback with the E1 staging package (`northridge-staging-20261017T003019Z`) | **REFUSED**, correctly: the package predates the E2B bootstrap, so restoring it would change protected QR rows and leave TRAILER-2041 pointing at a deleted rental |
| Fix 1: archives across function-only migrations | `tenant-graph.mjs` `compatibleGraphShas`: archives taken before 0040/0041 (graph `f90f1d97…`) stay restorable. A test proves the old hash is reproduced exactly; any table change breaks it |
| Fix 2: rollback removes the cutover's rows | `restoreDesired` also removes the cutover's inserted rows when the archive already holds them (an archive taken after the cutover). A pre-cutover archive, as on Production, never holds them |
| New rollback point | The two showcase rental pointers cleared (rehearsal setup), then a fresh staging archive `northridge-staging-20261104T005255Z` (verified, manifest `2b21ebd1…`) |
| Rollback on a hosted target (first time) | Plan ACCEPTED (removes 92 rentals, 179 submissions, 55 acknowledgements, 700 scans and the 8 E2B documents; keeps machines, pages and QR rows); applied in one transaction, CONVERGED |
| Bootstrap | 0 changes |
| Stand-in old scans | 4 labelled rows, one per showcase machine (`phase-e-e2c-staging-rehearsal (stand-in old test scan)`) |
| E2C cutover plan | ACCEPTED. History in (92 / 179 / 55 / 700); the 4 stand-in scans removed by exact id; 5 documents (no guides); 3 assets and 3 pages updated; the organization's 2 settings; 230 files to stage |
| `--fail-at=writes` | Stopped and rolled back. The files were staged first (230 present afterwards; nothing overwritten) |
| Apply | One transaction, 181 guarded statements, CONVERGED |
| Demo plan | Set as the staging platform owner (plan fields are owner-only) |
| No-op plan | ACCEPTED, all KEEP |
| `phase-e:precall:staging` before the staging migrations | Data, covers, documents, history, curated items and the four routes PASS. The demo notice failed, as expected until 0041 is on staging. The Bobcat store link did not answer an automated request (note; opens by hand) |

### Production reads (2026-11-04, read-only)

| Read | Result |
|---|---|
| Drift audit | Unchanged since E2B except visitor scans (3,202 → 3,248) and digest runs (39 → 53). Scans on the four machines: 974 / 797 / 66 / 837 = **2,674** |
| Fresh archive | `northridge-production-20261104T010914Z`, verified (manifest `46c68b3a67bafb3ece4a9525346632a1f8c8fed143876be91fcb8d7019670b72`). 17 tables (3,248 scans, 49 submissions, 53 ledger rows); 53 objects, 23,107,566 bytes; 7 missing references (the E0 seven) |
| Restore proof | Standalone loopback container: **VERIFIED**. 80 integrity checks passed, 17 tables hash-identical, 12 routes checked under anon RLS with 0 mismatches, 53 objects hash-verified. The container was removed afterwards |
| USB copy | `D:\Mulemark-Ops-Archive\northridge-production-20261104T010914Z` verified, same manifest |
| Cutover dry run | **ACCEPTED** (`showcase-production-20261104T011054Z`). The counts are in the approval packet. Digest watermark: last success 2026-11-03 13:00 UTC = the anchor (so the server's time zone agrees: UTC-7) |

### Marketing (prepared, not pushed)

`docs/phase-e/packs/marketing/e2c-showcase-marketing.patch` (A + B + C; SHA-256 `1145a511…`). It applies cleanly to `57747c3`; the site's `check` and `build` pass; the QR and tag files are unchanged ([MARKETING_CONSISTENCY_REPORT.md](MARKETING_CONSISTENCY_REPORT.md)).

### Follow-up commit (stage 1b)

- **What's in it:** the two rollback fixes found on staging (`compatibleGraphShas`; `restoreDesired`), the restore tool's use of them, the marketing patch and report, and the six counts-only archive and plan summaries above.
- **QA-guard exemption:** `lib/tenant-graph.mjs` is now exempt in `qa-guard-coverage`. Its only `.update(` call feeds a SHA-256 hash; it makes no write and no request.
- **Gates:** lint and typecheck pass; `npm test` 213 files, 2,450 tests passed; `test:phase-e-showcase-local` 13/13 and `test:phase-e-local` 34/34, both re-run after the restore change.

### Keyboard and touch targets (Gate A)

The walkthrough now measures what axe can't see on the four scan pages and three forms: `keyboardAndTargets` in `tests/phase-e-showcase-walkthrough/stories.spec.ts`, with results in `qa-artifacts/phase-e-showcase/keyboard-targets.json`.
- **Keyboard (asserted): all 7 pages pass.** Tab reaches every control in page order, counting a radio group once, and each focused control visibly changes on screen (pixel comparison with the unfocused page).
- **Touch targets (44 px design rule; recorded, not asserted):** shortfalls on every tenant's public pages, all from before Phase E.
  - **Scan pages:** the documents' "Open" links 35 × 20; "Call" and "Email" 24 px tall; "Staff member? Sign in" 16 px tall.
  - **Support and damage forms:** the name, email and phone fields 38 px; the contact select 39 px; the submit button 36 px.
  - **Return form:** the engine-hours field 38 px.

  Not fixed in E2C, because the fix changes every customer's pages. A CSS-only follow-up is offered as a separate task; it is listed in the approval packet's known limitations.
- **Run:** walkthrough 7/7 (2.1 min); axe found no violations on the 7 pages.

### Staging migrations and verification (2026-11-04)

The operator pushed 0040 and 0041 to staging with the CLI:
- the link check passed (`kwserenxwjxozztyigmw`, non-production);
- the dry run listed only those two;
- `migration list` shows 0001–0041 on both sides.

| Check (against `8f6c514`) | Result |
|---|---|
| Preview `/api/version` | `8f6c5147704c8fbd7bfb6a157821faaedd8d54a0`, environment `preview` |
| Demo flag (0041), anon RPC | `is_demo_organization(Northridge)` = `true` |
| `phase-e:precall:staging` | **Ready:** 42 PASS, 0 FAIL, 2 notes. The demo notice now shows on all four `/nojs/t/` pages. Note 1: Bobcat's store link refused the scripted HEAD request, but opens in a browser (checked by hand: the E20 manual's product page, 7255004ENUSPDF). Note 2: 0 visitor rows since the anchor |
| `smoke:staging` | 29 checks: 28 pass, 0 fail, 1 skipped (the email dry-run log can't be seen from a browser) |

- **Commits pushed:** `1a622b8` (stage 1b) and `8f6c514` (the walkthrough measurement). **`8f6c514` is the commit to promote.** Nothing is pushed after it until the promotion.
- **Tap-target follow-up:** a separate session is working on it in this same checkout. Its edits to six public components and the walkthrough stay uncommitted until after the promotion. They are not part of this release.
- **Stop:** the approval packet ([E2C_APPROVAL_PACKET.md](E2C_APPROVAL_PACKET.md)) went to the operator for item-by-item approval. Nothing has run on Production.

### Status check (2026-11-18, read-only, before approval)

Two weeks after the packet. Nothing has run on Production.
- **Production app:**
  - `mulemark.io/api/version` and `qr-asset-tags.vercel.app/api/version` both return 404. That route exists only from `8f6c514` on, so Production still serves the old app (`93fe39b`).
  - A note from 2026-11-17 says `8f6c514` had been promoted. That promotion didn't take effect, so it is still item 2.
- **Production health:** `phase-e:health:production` 5/5 (scan-free).
- **Drift** (`phase-e:audit:production`, read-only): unchanged since 2026-11-04 except scans and digest runs.
  - Scans on the four machines: 988 / 804 / 72 / 842 = **2,706**, 32 more than at the dry run.
  - All scans: 3,280. Digest runs: 68.
- **Staging Preview:** still serves `8f6c5147…`; the branch hasn't moved.
- **Marketing:** `main` is still `57747c3`, so the patch applies as prepared.
- **USB:** `D:\Mulemark-Ops-Archive` present.
- **History anchor:** 2026-11-03 is now 15 days old, and the pre-call check flags anchors over 7 days old (DEMO_REFRESH_POLICY.md).
  - Proposed to the operator with the packet refresher: rebuild the dataset on the cutover day, anchored at that day's 13:00 UTC, following the operator's "apply from today's date".
  - Same records and counts; the dates and hashes change.

### Approval (2026-11-20)

The operator approved the packet item by item on 2026-11-20 (22:28 UTC): **"Approve 1–6 as revised, include later scans, caption OK"**. The revisions follow the operator's wish not to run pushes or deletions themselves unless necessary.

| Item | Who | As revised |
|---|---|---|
| 1. Production migrations | Me | The project's CLI with `--db-url` from `.env.production-db.local`. No relink: the CLI stays linked to staging |
| 2. Promotion | Operator | Vercel → Promote to Production, on the Preview of `8f6c514` |
| 3. Deletions | Me | In the one transaction. **Include later scans:** scans on the four machines after the dry run, up to the suspension, are removed too. Any other difference stops the run |
| 4. Publication | Me | The same transaction, after staging the files. The operator does the owner switches: suspend first; at the end, the Demo plan and reactivate |
| 5. Marketing | Me | Apply the patch, commit as the operator, push `main`. The caption "On the tongue rail" is approved |
| 6. Live-review email | Operator | The two test forms notify `support@mulemark.io`. Afterwards a presenter reset removes the two submissions by exact id |

- **History anchor moved to 2026-11-20** 06:00 Vancouver (13:00 UTC), the planned cutover day, following "apply from today's date".
  - The rebuilt dataset: SHA-256 `b8c7c60b…`, 983,866 bytes, with the same 92 / 179 / 55 / 700 rows.
  - The curated straps case moved to `SUB-2026-66A6B7` ([SHOWCASE_STORIES.md](SHOWCASE_STORIES.md)).
  - `npm test`: 213 files, 2,450 tests passed.
- **Local suites not re-run:** the local database could not start.
  - Windows reserves the port range 54318–54417, which includes the local Supabase database port 54322. Restarting the `winnat` service as administrator frees it.
  - The local suites last passed on 2026-11-04 with the same tools. This change is data only, and its tests pass.

### Production database URL (2026-11-20)

- **The file:** `.env.production-db.local` in the project folder, gitignored by `.env*`. The operator pasted the session-pooler string into it.
- **First string:** it did not parse.
  - Special characters in the password broke the address, and the guard's error named the parsed "host", which was a few password characters.
  - My check scripts now redact that echo. The operator percent-encoded the characters; the password itself was not changed.
- **Follow-up:** redact the host in `productionDbConfig`'s error (`scripts/lib/showcase-target.mjs`).
- **Read-only identity check:** session pooler on port 5432, TLS verified against `prod-ca-2021.crt`; the staging probe absent; the four protected QR rows exactly as tracked; the 21-trigger catalog.

### Dry run (2026-11-20 22:36 UTC)

`showcase-production-20261120T223626Z`: **ACCEPTED**. The same changes as on 2026-11-04 (packet §4), with three differences:
- **Scans removed:** 2,710, because of visitor scans since 11-04.
- **Files to stage:** 228, not 230. The re-anchored history has 224 evidence images.
- **Digest ledger:** 70 rows, all kept.

Watermark: the last digest success was 2026-11-20 13:00 UTC, equal to the new anchor.

### Production migrations (item 1, 2026-11-21 06:34 UTC)

- **How:** the project's own CLI, with the guarded URL passed as `--db-url` and redacted from all output. No relink.
  - The dry run listed only `0040_qr_primary_disable_guard.sql` and `0041_demo_organization_flag.sql`, with the packet's hashes.
  - Pushed. `migration list` shows 0001–0041 on both sides.
- **Checks:**
  - `is_demo_organization` is present; for Northridge, anon gets `false` (not on the Demo plan yet);
  - still 21 triggers;
  - the identity checks pass.

### Promotion (item 2, 2026-11-21)

The operator promoted the Preview of `8f6c514` (about 07:07 UTC).
- **Version:** `mulemark.io/api/version` and `qr-asset-tags.vercel.app/api/version` both return `{"commit":"8f6c5147704c8fbd7bfb6a157821faaedd8d54a0","environment":"production"}`.
- **`smoke:production`:** 14 checks, 13 pass, 0 fail, 1 skipped (the check that writes a scan, deliberately not run).
- **`phase-e:health:production`:** 5/5.

### Cutover (2026-11-23)

| UTC | Step | Result |
|---|---|---|
| 16:26 | Operator suspends Northridge | |
| 16:28 | **Fresh archive** (the rollback point) | `northridge-production-20261123T162851Z`, verified, manifest `4a11e57ad54a51af742ad95f3fa9582beb2572e8685cce14776d1cd88ca816ed`. 17 tables (3,289 scans, 49 submissions, 73 digest-ledger rows); 53 objects, 23,107,566 bytes; 7 missing references (the E0 seven) |
| 16:30 | **Final delta** from the suspended snapshot | `showcase-production-20261123T163011Z`: **ACCEPTED**. Identical to the 11-20 dry run except **5 more scans** on the four machines (2,715 removed), which "include later scans" covers, and 73 digest-ledger rows kept. The SQL has the same shape as on 11-20: one transaction, triggers on, the organization row locked, 315 guards and post-checks, and no DDL except the 3 temporary snapshot tables |
| 16:35 | Dataset committed | `eec17a3`. Its blob hashes to the approved `b8c7c60b…` |
| 16:35 | **Finding, fixed:** the Production apply would not have staged the files | See below. Fixed in `1b394fb` |
| 16:44 | **USB copy** | `D:\Mulemark Backup\`, on a different USB drive from the one holding `D:\Mulemark-Ops-Archive`. The package verified OK (same manifest). This run's manifest, plan and SQL were copied too, with equal hashes |
| 16:45–16:48 | **Apply** | One transaction, 196 guarded statements, counts as planned. Storage: 228 files uploaded, 0 already present. Re-plan after commit: **CONVERGED** |
| 16:53 | Operator: Demo plan, then reactivate | Northridge active, on `plan_key = demo`. **Offline 27 minutes** (16:26–16:53) |

**The staging finding:**
- **What was wrong:** the apply staged Storage objects only on the local stack and staging. That `canStage` check dates from E2B, when Production applies were refused.
- **Effect if run as it was:** none of the 228 files were on Production, so the rows would have pointed at missing covers and evidence.
- **Fix (`1b394fb`):** Production stages the files too, the same way as staging: only missing files are uploaded, nothing is overwritten, and each one is read back and checked by hash.
- **Checks:** lint and the scripts' tests (325) pass.

**Applied counts:**
- **Updated:** the organization 1, assets 7, equipment pages 4, documents 5, rentals 3.
- **Inserted:** documents 5, rentals 92, acknowledgements 55, submissions 179, scans 700.
- **Deleted:** rentals 14, acknowledgements 10, submissions 49, scans 2,715.
- **Untouched:** QR rows, profiles, tag requests, the page template and the digest ledger.

| File (outside Git, `%USERPROFILE%\Mulemark-Ops-Archive\e2c\`) | SHA-256 |
|---|---|
| Manifest `showcase-production-e2c-20261123-final.json` | `ac21edfccead62b38f643399791891287740b5ed225a74726e3c481769adb166` |
| Plan (the `--approved-plan`) | `3db652152cc8ed00281c06a61f01ddb8bf8f71506d6addedbb14436ee92d524e` |
| SQL (2,258,948 bytes) | `d53699ce3299da42ef4786ec256b9c0cdccdea9447cf191f68974c5e537a241b` |

### Verification (2026-11-23, after reactivation)

| Check | Result |
|---|---|
| No-op plan | `noop-production-20261123T165444Z`: ACCEPTED, all KEEP. 1,274 scans: 574 kept and the 700 of the history |
| QR rows | All 12 identical, column for column, to the pre-cutover archive, before and after the reactivation |
| Demo flag | Anon `is_demo_organization(Northridge)` returns `true`. Northridge is `active` on the `demo` plan |
| Identity | Staging probe absent; the 4 protected QR rows exactly as tracked; 21 triggers |
| `phase-e:health:production` | 5/5 on `mulemark.io` and on `qr-asset-tags.vercel.app`. On the alias host, the conditional `7gzt4aqc` (WSHR-001) still shows the unavailable notice: unchanged since 2026-07-13, and closed on 2026-10-17 |
| `phase-e:precall:production` | **Ready**, with 2 notes. The four pages resolve and show the demo notice; the covers answer 200; the manual links answer, except that Bobcat's store refuses the scripted request (known). All 92 / 55 / 179 / 700 history rows are present; the curated rentals are on rent; 3 new and 2 reviewed items; anchor 3 days old; 0 visitor rows since the anchor |
| Audit | Matches the showcase: logo none; support phone not dialable. Scans on the four machines 225 / 195 / 160 / 120; rentals 25 / 20 / 30 / 17. Artifact `qa-artifacts/phase-e/showcase-audit-production-northridge-20261123T165513Z.json` (not committed) |

### Marketing (item 5, 2026-11-23)

| UTC | Step | Result |
|---|---|---|
| 16:56 | Pushed the approved patch to `jdapaetz2/Getmulemark.com` `main` as `5e9e068` | Vercel **blocked** the deployment. The commit's author email (the app repository's identity) isn't the email of the GitHub account the Vercel project is linked to ("GitHub user not found"). The operator found it in Vercel |
| 19:07 | Re-authored the same commit with the account's email (`--amend --reset-author`, the same tree) and pushed with a lease on `5e9e068` | `main` = **`0a4fcae`** |
| 19:08 | Vercel deployed it | Live on getmulemark.com about 40 s after the push |
| 19:13 | Live check, scan-free (no `/t/` request) | **24 of 24 pass** |
| 20:59 | On the operator's "replace it", replaced `0a4fcae` with the same commit in LF line endings (Line endings, below), pushed with a lease on `0a4fcae` | `main` = **`2c54323`** |
| 21:00 | Vercel deployed it | Live about 30 s after the push. The five served files that had carried CR bytes now carry none, each smaller by exactly its CR count |
| 21:00 | Live check, scan-free | **24 of 24 pass** |

- **What the live check covers:**
  - `/demo` names the four models;
  - `/equipment-tags` card 02 shows the Big Tex 35SA photo with "On the tongue rail", and no Twister photo or landing-leg caption;
  - `/credits` credits Big Tex Trailer Manufacturing, LLC and no longer credits the replaced photos;
  - the home page's E20 scene renders `assets/photos/bobcat-e20.jpg`. The build publishes the retouched source under that stable name: the live file is byte-identical to `artwork/photos/bobcat-e20-modified.jpg` (SHA-256 `3aa71945…`). The home page has no Wikimedia link left.
- **Unchanged:**
  - the QR and tag artwork (empty diff);
  - every link and `/t/` target on `/` and `/demo`.

  On `/equipment-tags` the only link change is the trailer photo's source: Twister on Wikimedia became Big Tex's own image.
- **Timing:** the site trailed the app by 2 h 15 min (16:53 → 19:08 UTC) instead of minutes, because of the blocked deployment.
- **Line endings (fixed at 20:59):** `0a4fcae` was the approved patch `1145a511…`, except that 13 of its text files were committed with CRLF line endings, while the repository uses LF. The commit showed 1,130 changed lines; the patch adds 100 and removes 89.
  - The operator approved replacing it ("replace it").
  - **`2c54323`:** the tree `3b7233c5…`, re-checked by applying the patch file to `57747c3` again. It has the same parent, message, author and author date, and no CR bytes. Against `0a4fcae`, only those 13 files differ, and only by CR bytes.
- **Identity:** commits in the marketing repository use the email of the GitHub account linked to Vercel. The app repository keeps its own identity; its deployments build.

### Live review (2026-11-23)

The operator, on a phone with the printed cards, after the reactivation:
- **Cards:** all four scanned, and each scan resolved to its machine.
  - 10 scans, all through the QR codes on a mobile device, 17:02–18:41 UTC: EXCAVATOR-017 ×3, EXCAVATOR-3015 ×2, TRAILER-014 ×3, TRAILER-2041 ×2.
  - They are kept, as checks rather than adoption:

  | UTC | Machine | Scan id |
  |---|---|---|
  | 17:02:29 | EXCAVATOR-017 | `9a44f2bd-b18e-47b6-8de5-7144fd82a928` |
  | 17:15:00 | TRAILER-2041 | `31d86d61-97ef-4ab7-abf0-d37031fedf82` |
  | 17:24:05 | EXCAVATOR-3015 | `72773b28-dda4-4470-9e3d-5ca64fc05446` |
  | 17:32:01 | TRAILER-014 | `20292ac3-22a5-4aba-b2f6-c4f403e1de2a` |
  | 18:38:03 | TRAILER-2041 | `f3ff50b9-1b83-4672-bd3b-cd09f77741ca` |
  | 18:38:27 | TRAILER-014 | `2a6a0c4d-c243-4a43-9142-4b8550504e6c` |
  | 18:38:41 | EXCAVATOR-3015 | `d4578403-e948-4be7-9897-4b5b798e753e` |
  | 18:38:55 | EXCAVATOR-017 | `15cddd84-72fa-4e7e-9ab2-1732f777b08e` |
  | 18:39:37 | EXCAVATOR-017 | `315b1a67-c2d5-449a-9361-bea135543ebd` |
  | 18:41:52 | TRAILER-014 | `8a8b92c4-927d-4695-9af8-4b5f518b7167` |
- **Support request** on TRAILER-014: `SUB-2026-502416`, 18:42:35 UTC, no photo.
  - Its notification went to `support@mulemark.io` (item 6).
  - By the reset it was marked resolved, so it had been handled in the dashboard with the presenter login.
- **Not done: the damage report with a photo.** The operator skipped it, judging that it runs on the same systems as the support request. So one of the two approved emails was sent.
- **Acknowledgements and rentals:** none created.
- **Desktop entry:** not clicked here, because each button opens `/t/`, which records a scan. The `/demo` link targets and QR images are unchanged since E0 (Marketing, above), and the page is in the review gallery.
- **Review gallery:** [E2C_REVIEW_GALLERY.md](E2C_REVIEW_GALLERY.md), six phone-width screenshots taken scan-free at 19:15 UTC.

### Presenter reset (2026-11-23 19:10 UTC)

Removes the review's support request, so the curated views stay as authored (item 6 as revised).
- **Manifest** `presenter-production-review-20261123` (kind `presenter`). `--remove` names one row: `form_submissions` `502416be-a69a-481b-b894-941c6c5ef56e`.
- **Dry run (19:09 UTC): ACCEPTED,** with one change, that submission's DELETE. Everything else is KEEP, including:
  - all 1,284 scans: 574 older ones, the 700 of the history and the review's 10;
  - the 73 digest-ledger rows.
- **Apply (19:09:55–19:11:15 UTC):**
  - one transaction, 1 guarded statement;
  - Storage: 224 objects present, 0 uploaded;
  - re-plan after commit **CONVERGED**;
  - outside the 13:00–15:00 UTC digest window.
- **After:**
  - `phase-e:precall:production` **ready**: 0 reports, 0 acknowledgements and 10 scans since the anchor; curated items 3 new and 2 reviewed; the usual Bobcat HEAD note;
  - `phase-e:health:production` 5/5 on both hosts.

| File (outside Git, `%USERPROFILE%\Mulemark-Ops-Archive\e2c\`) | SHA-256 |
|---|---|
| Removal list `presenter-review-20261123.remove.json` | `b6f06581b026c4cec648234da64ddcc20a712f67fe65d23ca99b18d0de918ac1` |
| Manifest `presenter-review-20261123.json` | `7a69f50ab3a50b60325c949dd44aeb3fed64e9c17f68e9cab1750cd0d5bbb7a7` |
| Plan (the `--approved-plan`) | `baf57f3a4a4fb614092f784a11ce75295018099ba134a3aee853d4141bfbe1b1` |
| SQL (101,561 bytes) | `b54e68965aafa98f989e3a84c2bb676bdcd530cf10f24e619e28e4404f4ccb84` |
| Composed in the lock (2,421,446 bytes) | `247081fbf012ac4b014eb77d96bc030e9c7f96285cb52f096b2c2debe82b4eeb` |
| Apply report | `e4a4b875023797a0f904252488000711c81bcdfebf34ad7e708771bcd28d0d65` |

The counts-only summary is `docs/phase-e/archives/presenter-production-review-20261123.plan.json`.

### Close-out (2026-11-23)

- **`.env.production-db.local` deleted** at 19:13 UTC, after the presenter reset, which needed it. No other env file was touched.
- **Production database password:** the operator resets it in Supabase → Project Settings → Database. The app doesn't use it, and the URL passed through files and tools during E2C.
- **Records:**
  - approval packet §13 (as run);
  - this log;
  - [E2C_REVIEW_GALLERY.md](E2C_REVIEW_GALLERY.md) and [PRESENTER_CHEAT_SHEET.md](PRESENTER_CHEAT_SHEET.md);
  - the marketing report's release note;
  - the counts-only summaries in `archives/`.
- **Marketing line endings:** fixed after close-out, at 20:59 UTC: `2c54323` replaced `0a4fcae` (Marketing, above).
- **Open items** (none blocks the showcase):
  1. Reset the Production database password (above).
  2. Optional: try a damage report with a photo on one card, then run a presenter reset.
  3. Separate follow-ups, unchanged:
     - the `winnat` port fix for the local suites;
     - redacting the host echo in `productionDbConfig`;
     - releasing the tap-target (`fix/public-touch-targets`) and focus (`fix/public-focus-not-obscured`) branches on their own.
- **Stop:** E2C is complete. E3 has not started.

## E3 — customer intake package and operator templates (2026-11-23, done)

> **Superseded on 2026-11-24 by kit 2.0** (see "E3 rework" below). This section records kit 1.0 as built and committed at `cf38abc`. Its files were removed from the working tree; Git history keeps them.

The files to send right after a customer agrees to a pilot, and the procedure behind them. Index: [intake/README.md](intake/README.md). No app code, migrations, Production data or tags were touched.

### Approvals and operator decisions

- **2026-11-23:** the operator pasted Prompt E3 after the marketing line-ending fix ("move to the next series once your work is complete").
- **The plan (plan mode) was approved through the approval card.** It covered:
  - public templates and generators in `docs/phase-e/intake/` and `scripts/phase-e/intake/`;
  - filled customer workbooks only in `%USERPROFILE%\Mulemark-Customer-Intake\<company>\<batch>\`, outside Git;
  - two pinned dev dependencies, `exceljs` 4.4.0 and `docx` 9.15.2;
  - US spelling, to match the app.

### What was built

- **Customer packet** (`intake/customer/`, ZIP-ready, 13 files):
  - the onboarding guide (DOCX and PDF, 4 picture-first pages);
  - the blank intake workbook and a completed fictional EXAMPLE;
  - the scope and assumptions sheet (DRAFT, DOCX and PDF);
  - six CSV templates with a short note.
- **Internal packet** (`intake/internal/`, ZIP-ready, 34 files):
  - the operator README and the onboarding procedure (checklist and responsibility matrix);
  - the tracker workbook (CHECKLIST, RESPONSIBILITIES, EXCEPTIONS, TOUCH TIME);
  - five email templates (MD and DOCX) with `PLACEHOLDERS.md`;
  - the content-approval wording (DRAFT, MD and DOCX);
  - the tag-production handoff (XLSX and CSV);
  - the field mapping 1.0.0 and the intake schema.
- **Tools** (`npm.cmd run phase-e:intake:*`):
  - `build`, with `--check`, rebuilds byte for byte;
  - `check` writes the readiness report, the one missing-information email, the current-import CSV and the contract manifest (schema 1.3.0);
  - `prefill` fills a workbook from a customer's own fleet export;
  - `zip` builds the two packets.
  - `check` and `prefill` refuse to write inside the repository.
- **Example run** (`intake/example-run/`, fictional Northridge Rentals): 47 assets give 42 READY_WITH_WARNINGS, 2 CUSTOMER_INPUT_REQUIRED and 3 MULEMARK_REVIEW. The email holds 2 customer items, and the manifest is valid.
- **Records:**
  - [intake/QA.md](intake/QA.md): every check and its result;
  - [intake/WALKTHROUGH.md](intake/WALKTHROUGH.md): the second-person walkthrough and the independent run.

### Walkthrough

- **The run:** a separate agent played a rental administrator with 60 machines and a messy fleet export, reading only the customer packet.
- **Findings:** 1 blocker, 7 confusing points and 4 minor ones.
- **Fixes:**
  - the fleet-export path is now "skip MODELS and ASSETS";
  - MODELS comes before ASSETS;
  - the three unknown answers are defined, and blank is fine;
  - file permission is split into "Where is it from?" and "Who may see it?", with stated folder defaults that a FILES row can only narrow;
  - each alert hint says what triggers it, and the email links a demo page;
  - one photo per model for identical machines, and shoot from the side;
  - the example leads with the varied machines;
  - the scope sheet answers the batch, billing, template and privacy questions.
- **Left open:** who attaches tags, for the commercial review.
- **Its estimate:** 4–6 hands-on hours for 60 machines with the export sent as is.

### Gates (2026-11-23, final state)

- **Code gates:**
  - `npm run lint` and `npm run typecheck`: clean;
  - `npm test`: 219 files, 2,553 tests (the kit's own: 6 files, 103);
  - `npm run build`: passes.
- **Kit:**
  - `phase-e:intake:build -- --check`: 46 of 46 files match;
  - `phase-e:intake:zip`: 13 and 34 files, extracted with Windows and byte-identical.
- **Real Excel and Word:**
  - no repairs; dropdowns and protection as designed;
  - the EXAMPLE Check results calculate to the stored values;
  - leading-zero, duplicate and paste tests pass;
  - all 8 Word documents open, with no spelling errors beyond placeholders.
- **Sweep:** no local paths, usernames or secrets in any file going into Git, binaries included.

### Key hashes (SHA-256; all 46 in `intake/MANIFEST.json`)

| File | Bytes | SHA-256 |
|---|---|---|
| `customer/mulemark-intake-workbook-v1.0.xlsx` | 80,947 | `5c0b19d01b227c3691e782c52718f5e8c871f912aa646d23e0d10936e2aa41b0` |
| `customer/EXAMPLE-mulemark-intake-workbook-v1.0.xlsx` | 84,352 | `d3b81c411847b98492075d0b6d198aecb05f86b3dd9f709fb03dc041081a8552` |
| `customer/mulemark-onboarding-guide.pdf` | 141,456 | `86c97fa0099eb97824313e28fe1e6a0933ede7807a40a0578769f9cbed2879b3` |
| `customer/mulemark-scope-and-assumptions-DRAFT.pdf` | 53,010 | `d1b3a2126fdfef13a4de92f6b5de6709264a8f7fe6ba0e42de37aa1e53e8b92e` |
| `internal/field-mapping-1.0.0.json` | 33,669 | `5d27187cb00d21993c3f4c8b598a8b8c1b98526de1973ace8b4332f51eb3f959` |
| `example-run/manifest.json` | 43,731 | `8b6e988faebe4519b3f169202da18b1414adbb68fc4a3034e3405d9118b7332c` |

### Environment notes

- **Word's PDF/XPS export hangs in hidden sessions here.** The Acrobat add-in is loaded and the default printer is a network printer. Page images come from Word's own page metafiles (`qa/word-render.ps1`). The kit's PDFs are printed by Chromium.
- **The operator's own Word and Excel windows were never touched.** Nor were their printers, add-ins or settings. Only Word and Excel processes started by the QA scripts were ended.
- **Not available here:** LibreOffice, pandoc and Poppler. Google Sheets and Apple Numbers were not tested.

### Open, operator-pending

1. **Upload channel (setup step, before the first customer):** one upload-only link per customer that accepts whole folders. Never a public folder ([intake/internal/README.md](intake/internal/README.md), step 2).
2. **Commercial and legal reviews of the DRAFT wording:** the scope sheet, the approval wording, and the guide's timing and "who does what" lines. Settle who attaches tags in the same review. Then set `REVIEWED` in `scripts/phase-e/intake/documents.mjs` and rebuild.
3. **Carried from E2C:**
   - reset the Production database password;
   - the `winnat` port fix;
   - redacting the host echo;
   - releasing the tap-target and focus branches on their own.

### Next command

- **Stop:** E3 is complete. E4A starts only when the operator runs it, never automatically.

## E3 rework — onboarding kit 2.0 (2026-11-24, done)

Kit 1.0 asked too much of both sides. Kit 2.0 makes onboarding a 30-minute call plus the customer's own equipment list and a phone check of one page per model; Mulemark does the rest with two commands. Index: [intake/README.md](intake/README.md). No app code, migrations, Production data or tags were touched.

### Decision and approval

- **2026-11-24:** the operator reviewed kit 1.0. The scripts and procedure "seem to be more time consuming for both the customer and I than I would like… the user experience needs to be as painless as possible, as does the onboarding process." He also couldn't tell what the upload-channel step asked for.
- **I recommended a lighter flow:**
  - a call instead of a customer workbook;
  - the customer's export as it is;
  - photos optional;
  - no upload link.
- **The operator replied "yes, rework it in plan mode".** The plan was approved through the approval card.

### What changed

- **The customer gets two files** (`intake/customer/`):
  - the one-page "what to expect" sheet (PDF; picture-first; at most 220 words, tested);
  - an equipment-list template, only for customers without rental software.
- **Removed for the customer:** the 4-page guide, the customer workbook, the folder conventions, the CSV templates and the upload link.
- **Mulemark's setup workbook (2.0):**
  - **CALL SHEET** replaces START HERE and COMPANY & PEOPLE. Its four sections are: from their website, ask on the call, defaults (blank keeps the app's setting), and dates and time (feeding `batch.measurements`).
  - **Unchanged:** MODELS, ASSETS, FILES & NOTES and LISTS. Labels are reworded for Mulemark, and no key changed.
- **Field mapping 1.1.0:**
  - all 67 keys of 1.0.0 are kept, and six `batch.*` keys added;
  - the defaults are documented: blank tag = New tag, photos optional, the manual states, ship-to before tags.
- **Two commands replace check, prefill and zip:**
  - **`onboard:start`:** the batch folder, its inbox folders, the files to send and the welcome email. Your name is remembered.
  - **`onboard:check`:**
    - fills MODELS and ASSETS from the list once, after a backup;
    - writes `to-do.md` (ask the customer, your work, warnings);
    - writes plain-text drafts: the questions email (only while something is left to ask), the preview email with the approval wording, and the go-live email;
    - writes the tag order (once), the import CSV and the manifest.
- **Emails:** four instead of five, and the tools fill nearly everything.
- **The rules ask the customer less:**
  - **Manuals:** Mulemark searches first. Not found means one customer question; Not available means no manual button.
  - **Photos:** never block, and saved ones count automatically.
  - **Your bookkeeping:** the inbox and the workbook are yours.
- **Removed outright:** the tracker workbook, the exception log, the separate approval form, the procedure document and the ZIP packets. The scope sheet is now internal, as the commercial-review reference.

### Walkthrough

- **The run:** a separate agent played the customer, with only the welcome email and the one-pager, and the operator, with only `internal/README.md`. It ran the real commands on a messy 60-row export.
- **It found 34 points:** 5 blockers, 19 confusing points and 10 minor ones.
- **The blockers:**
  - a stale questions email could be sent;
  - a list re-saved in Excel lost its zeros silently;
  - the manual search came after the one email and had no "not found" end state;
  - "about an hour" was too low for 60 machines, and putting the tags on wasn't mentioned;
  - the pre-E4B screen share wasn't in the routine.
- **All were fixed** ([intake/WALKTHROUGH.md](intake/WALKTHROUGH.md)) except two left for the commercial review: who puts the tags on, and the approval wording's length.
- **The customer's stated time is now "about 1–2 hours at your desk"**, with one page per model to check.

### Gates (2026-11-24, final state)

- **Code gates:**
  - `npm run lint` and `npm run typecheck`: clean;
  - `npm test`: 220 files, 2,594 tests (the kit's own: 7 files, 144);
  - `npm run build`: passes.
- **Kit:** `phase-e:intake:build -- --check` reports all 31 files matching.
- **Real Excel** (on copies):
  - no repairs; dropdowns, protection and the CALL SHEET's date cells as designed;
  - the EXAMPLE Check results match the stored ones;
  - the leading-zero, duplicate and paste tests pass;
  - the list template keeps `00412`;
  - a workbook open in Excel stops `onboard:check` with "close it in Excel".
- **Real Word:** the one-pager is one page; no spelling errors beyond placeholders.
- **Commands, end to end in a temporary folder:**
  - the fixture list and a messy 40-machine list (title lines, plain-number codes, spelling variants, class codes, a make-only machine);
  - refusals for an existing batch and for the repository.
- **Sweep:** no local paths, usernames or secrets in any file going into Git, Office files included.

### Key hashes (SHA-256; all 31 in `intake/MANIFEST.json`)

| File | Bytes | SHA-256 |
|---|---|---|
| `customer/mulemark-what-to-expect.pdf` | 83,702 | `95e5b18b6ae9e236927f2d5d179ab0ab56afd57fa66ecd743e234760e583a743` |
| `customer/equipment-list-template.xlsx` | 6,620 | `894921542042982cb8088aa01ed5121b87b7290ac6c1b23b027d7653f909d7de` |
| `internal/mulemark-setup-workbook-v2.0.xlsx` | 67,823 | `c5116fd423408583048b5850b8143b22ffe496dc92c63671484801129f9e9095` |
| `internal/EXAMPLE-setup-workbook-v2.0.xlsx` | 70,983 | `f329a3bc8bcb14475fc190cb76985a46b735b1e89eeeb32442a39cced23faffe` |
| `internal/field-mapping-1.1.0.json` | 37,183 | `b4974ba819657e2e4bc4462463bbfaf0f4ed9afa132990756b6f3772bc87103f` |
| `example-run/manifest.json` | 44,184 | `9ff30cdbcd88c84ddc0c09f319ceb81fcfb3cd9d4f864e92aa6d05ba34f8519b` |

### Open, operator-pending

1. **Commercial and legal review of three short texts:**
   - the one-pager's "good to know" lines, including who puts the tags on;
   - the approval wording in the preview email;
   - the internal scope sheet.

   Then set `REVIEWED` in `scripts/phase-e/intake/documents.mjs` and rebuild. Until then, `onboard:start` warns before the DRAFT one-pager is sent.
2. **No upload channel is needed any more.** Item 1 of kit 1.0's open list is withdrawn.
3. **The first real customer comes after E4B.** Until then, the import and the page review are a screen share with their Administrator.
4. **Carried from E2C:**
   - reset the Production database password;
   - the `winnat` port fix (done 2026-11-26, see "Housekeeping");
   - redacting the host echo (done 2026-11-26, see "Housekeeping");
   - releasing the tap-target and focus branches (done 2026-11-27, together with sharp; see "Release (2026-11-26)").

### Next command

- **Stop:** E3 (kit 2.0) is complete. E4A starts only when the operator runs it, never automatically.

## Housekeeping (2026-11-26, done)

Two follow-ups carried since E2C. The operator approved them on 2026-11-25 ("the two small housekeeping fixes").

### Local Supabase ports (the `winnat` fix)

- **Cause:** Windows' NAT service (`winnat`, used by WSL, Hyper-V and Docker Desktop) reserves random 100-port blocks from the dynamic range (49152 and up) at startup.
  - On 2026-11-20 it held 54318–54417, which covers every local Supabase port.
  - The `db reset` then left the database container stopped.
- **Machine fix (operator, 2026-11-26):** four administered exclusions, so Windows can no longer reserve these ports:
  - 54320–54324, 54327 and 54329;
  - 55432, the standalone restore database.

  `persistent` is netsh's default. To undo, run the same `netsh` lines with `delete`.
  - **The first attempt** (one block, 54320–54329) was refused: another program's outbound connection held 54325 at that moment.
  - The stack doesn't use 54325 or 54326 (SMTP and POP3 are commented out in `supabase/config.toml`), so the exclusions skip them.
- **Repo:**
  - **The check:** `scripts/verify-local-ports.mjs` (`npm run verify:local-ports`) compares the ports in `supabase/config.toml`, plus 55432, with `netsh interface ipv4 show excludedportrange protocol=tcp`:
    - a stack port inside one of Windows' reservations fails and prints the fix;
    - 55432 alone only warns;
    - other platforms skip;
    - a netsh failure only warns.
  - **When it runs:** before every reset (`predb:reset`, `pretest:e2e:reset`), so a reset stops before it can leave the database half-started.
  - **Helpers and tests:** in `scripts/lib/local-stack.mjs` and `.test.mjs`. One test fails if `config.toml` changes and the lines in `docs/E2E_TESTING.md` no longer match.
  - **Docs:** `docs/E2E_TESTING.md` (Troubleshooting) and `docs/SECURITY_TESTING.md`.
- **Proof:**
  - netsh lists the four ranges with `*`, and the check passes.
  - The local stack had been half-started since 2026-11-20: the database container only "Created", the other containers without host ports. `supabase stop` (volumes kept), then `supabase start`, published every port inside the exclusions.
  - `phase-e:restore -- standalone-up`, then `standalone-down`: 55432 listened on 127.0.0.1 only, then nothing listened.

### Database-address guard (the host echo)

- **The fix:** `databaseConfig` in `scripts/lib/showcase-target.mjs`, behind both the staging and Production guards, no longer prints the parsed host, which a malformed password filled on 2026-11-20. The message names the variable and gives the fix: percent-encode @ / ? #.
- **The test:** a fake password with an unencoded "@" then "/" makes the parser read `pw-fragment` as the host, and neither guard prints it. The test fails against the old message.
- **Commit:** `29068f2`.

### Gates and local suites (2026-11-26)

| Check | Result |
|---|---|
| Lint, typecheck | Pass |
| `npm test` | 220 files, 2,600 tests (2,594 + 6 new) |
| Build (CI's placeholder env), `check:scan-bundle` | Pass; ok |
| `test:security` (local stack, 0001–0041) | 11 files, 132 tests |
| `test:phase-e-local` | 34/34 |
| `test:phase-e-showcase-local` | 13/13 |
| `test:phase-e-showcase-walkthrough` | 7/7 (1.9 min), as in E2C; the operator's Demo-plan step was added on 2026-11-03 |

- **First local runs since 2026-11-04.** Each suite ran after `npm run db:reset` (the new check printed PASS) and the Kong health check. `/auth/v1/health` returned 200 every time, so no restart was needed.
- **Afterwards:** the local stack was stopped (`supabase stop`, volumes kept).

### Open, operator-pending

1. **Reset the Production database password** (from E2C).
2. **Release the tap-target, focus and sharp branches as one release** (recommended, 2026-11-25; done 2026-11-27, see "Release (2026-11-26)").
   - Each promotion replaces all of Production, so promoting one branch alone drops the others' changes.
   - The plan: merge `fix/deps-sharp-audit-triage` into `fix/public-focus-not-obscured` (which contains the tap fix), run every gate, test the one Preview (including the photo damage report for sharp), promote once, then merge it into phase-e.
   - The focus fix's known gap: screens under about 780 px of visible height need a design decision.
3. **The commercial and legal review of the kit 2.0 texts:** unchanged; see "E3 rework" above.

### Next command

- **Stop:** E4A starts only when the operator runs it, never automatically.

## Release (2026-11-26, done)

One combined release of the three finished branches: sharp 0.35.5 with the `npm audit` triage, the 44 px tap targets, and the WCAG 2.2 SC 2.4.11 focus fix. The operator said "go" on 2026-11-26 and approved the plan in plan mode.

### Why one release

- Each promotion replaces all of Production, so promoting one fix branch alone would have dropped the others' changes.
- Every branch already contained Production's `e4e7e01`, and phase-e adds no app code over Production.

### Branch and gates

- **Branch:** `release/2026-11-26`, cut from the focus branch (`0877538`, which contains the tap fix `28a1212` and Next 16.4.5), in the worktree `mulemark-worktrees\release-2026-11-26`.
- **Merge:** `fix/deps-sharp-audit-triage` (`4bc7b8f`), as `09496a5`, pushed. The tree equals the `git merge-tree` prediction (`bb7e4107`), and the package files are the sharp branch's, byte for byte.

| Check | Result |
|---|---|
| `npm ci`, then `npm install` | Both package files byte-identical; `npm ls --all` clean; next 16.4.5, sharp 0.35.5 |
| Lint, typecheck | Pass |
| `npm test` | 213 files, 2,454 tests, the focus branch's count |
| Build (CI's placeholder env), `check:scan-bundle` | Pass; ok |
| Route table and static media | Identical to the focus branch: 76 route lines, 17 files |
| `npm audit` | 7 moderate, as on the sharp branch |
| `test:phase-e-showcase-walkthrough` | 7/7 (2.6 min), with the focus and 44 px checks on every view |

### Preview (2026-11-26)

- **Deployment:** GitHub deployment `8091823788` (Preview, success, 17:19 UTC), host `qr-asset-tags-3fx56hc3s-jdapaetz2-s-projects.vercel.app`, Vercel deployment `dpl_5SDDN2e53VcZoUSTRZsjb75thW5K`.
- **Staging smoke** against that host, with the release's own `scripts/smoke/staging.mjs` and `QA_BASE_URL` set to the deployment rather than the branch alias: 29 checks, 28 pass, 0 fail, 1 skipped. The skip is the `dry_run` log line, read by hand below.
- **The sharp runtime check:** at 21:25 UTC the operator sent one damage report with a 1.79 MB photo on `/t/stg-qa-public` (SUB-2026-B0CF57, in staging). Its notification line, read in the built-in browser (read only), came from that deployment:
  - `previewRequestedCount` 1, `previewAttachedCount` 1, `previewFailureClass` null, `previewTransformMs` 1371, `previewBytesBucket` `lt_250kb`;
  - outcome `dry_run`, reason `preview_environment`: no email.

  So sharp 0.35.5 loads and transforms on Vercel's Linux.
- **Expected in the same log:** two red `[storage]` lines on `/t/stg-qa-public` (`public-documents`, 1 requested, 1 failed). The staging QA seed creates the public manual's row but uploads no file (`scripts/staging/seed-staging-qa.mjs`), so signing fails and the page leaves that manual out, as designed.
- **The optional operator checks** (button size on a phone, Tab focus with the acknowledgement prompt open) were not reported.

### Promotion and Production (2026-11-27)

- **Promotion (operator):** Vercel built **Production rebuild of 5SDDN2e53** (Ready in 51 s) and reported it to GitHub as deployment `8098905539`: Production, success, 00:44:07 UTC, host `qr-asset-tags-qd0bt41ns-jdapaetz2-s-projects.vercel.app`.
- **`/api/version`** on `mulemark.io` and `qr-asset-tags.vercel.app`: `09496a5`, environment `production` (00:45 UTC).
- **`npm run smoke:production`** (00:45 UTC): 14 checks, 13 pass, 0 fail, 1 skipped (the scan-page render). It ran from the release worktree, which holds no `.env.production-smoke.local`, as on 2026-11-24.
- **`phase-e:health:production`:** 5/5 on both hosts (scan-free `/nojs/t/`). On the alias host, the conditional `7gzt4aqc` still shows the unavailable notice, unchanged.
- **Rollback, if ever needed:** promote the previous Production deployment again (`e4e7e01`, **Production rebuild of FTkvSamdB**), then rerun `smoke:production`.

### Carried into phase-e

- **Merge:** `release/2026-11-26` into `phase-e/showcase-onboarding` in the main checkout (`--no-ff`, `core.autocrlf=false`), as `2cbcd47` (parents `707047a`, `09496a5`), pushed at 01:10 UTC. The tree equals the prediction (`4ce50b31`); the 14 changed files are LF and no CR was staged. The phase-e Preview built as GitHub deployment `8099250258` (Preview, success, 01:11 UTC).

| Check | Result |
|---|---|
| `npm ci`, then `npm install` | Both package files byte-identical; `npm ls --all` clean; next 16.4.5, sharp 0.35.5, docx 9.15.2, exceljs 4.4.0 |
| `verify:production-config` | 0 fail, 3 warn (shell env unset), 5 pass |
| Lint, typecheck | Pass |
| `npm test` | 220 files, 2,604 tests (2,600 plus the release's 4) |
| Build (CI's placeholder env), `check:scan-bundle` | Pass; ok. Route manifest and static media identical to the release build |
| `phase-e:intake:build -- --check` | 31 files match |
| `test:security` | 11 files, 132 tests |
| `test:phase-e-local` | 34/34, on the second run (below) |
| `test:phase-e-showcase-local` | 13/13 |
| `test:phase-e-showcase-walkthrough` | 7/7 (1.7 min) |

- **Kong also goes stale on Storage.** The first `test:phase-e-local` run failed 24 of 34. Its first test's fixture upload got Kong's "An invalid response was received from the upstream server", and the other 23 depend on that export.
  - **Cause:** the reset restarted Storage on a new container address, and Kong kept the old one (`connect() failed (113: Host is unreachable)`), while `/auth/v1/health` returned 200. It is the same quirk as E1's stale auth route.
  - **Fix:** `docker restart supabase_kong_QR_Asset_Tags`; the suite then passed on a fresh reset.
  - Kong needed the restart after two of the four resets. The check after each reset now probes `/storage/v1/status` as well as `/auth/v1/health`.
- **Line endings:** the main checkout holds 237 older `i/lf w/crlf` working copies. Git treats them as unchanged, and every gate passed with them.
- **Afterwards:** the local stack was stopped (`supabase stop`, volumes kept).

### Branches

- **Retired:** `fix/deps-sharp-audit-triage`, `fix/public-touch-targets` and `fix/public-focus-not-obscured`. Never promote them: each lacks the others' changes. Deleting them, their worktrees and `release/2026-11-26` waits for the operator's OK. **The three fix branches were deleted on 2026-11-27** (see "Ack card fits the screen"); `release/2026-11-26` is kept.
- **Production** runs `release/2026-11-26` (`09496a5`), and `phase-e/showcase-onboarding` contains it. Until 2026-11-27 20:47 UTC; then the ack card fix (`d05b143`).

### Open, operator-pending

1. **Reset the Production database password** (from E2C).
2. **The focus fix's known gap:** on screens under about 780 px of visible height, focus can still land behind the open acknowledgement card. It needs a design decision. **Done 2026-11-27:** measured properly, and fixed by fitting the card to the screen; see "Ack card fits the screen".
3. **The commercial and legal review of the kit 2.0 texts:** unchanged; see "E3 rework" above.
4. **`typescript-eslint` 8.73.0 from 2026-11-30:** the in-range, lockfile-only update that clears the last 7 `npm audit` entries (`docs/DEPENDENCY_ADVISORIES.md`). **Done 2026-11-27**, as a one-time exception; see "Ack card fits the screen".

### Next command

- **Stop:** E4A starts only when the operator runs it, never automatically.

## Ack card fits the screen (2026-11-27, done)

The open acknowledgement card now fits any screen, and its ✕ is always in view. The operator decided this on 2026-11-27 after seeing pictures of the focus gap: "The card needs to fit to the screen if the screen is smaller than its normal size. It doesn't need to grow for screens which are larger though. The user should always be able to see the X." A slim bar on phones was the fallback, if fitting proved infeasible; it didn't. The plan was approved in plan mode, together with typescript-eslint 8.73.0 and the branch deletions (both below).

### What was wrong (measured 2026-11-27)

A scratch capture (`qa-artifacts/focus-gap/`, gitignored) opened EXCAVATOR-017's scan page at 14 sizes. At each size it waited for the card, then tabbed through every control as the walkthrough's keyboard check does.

| Screen (CSS px) | Card | Before the fix |
|---|---|---|
| Phones 390–430 wide | 608 px tall | Fits when the page gets more than about 625 px of height. A typical iPhone in Safari (390 × 664) keeps a 40 px strip of page above it |
| Phones 360–375 wide | 644 px | Fits when the page gets more than about 660 px |
| iPhone SE in Safari (375 × 548) | 644 px; its top 112 px above the screen | Title, ✕ and name label cut off, for everyone. 15 of 21 focused controls entirely hidden |
| A phone turned sideways (844 × 340) | 512 px; its top 204 px above the screen | The same: 16 of 21 hidden |
| Laptops, 1280 × 800 down to 1280 × 585 | 512 px | Fine |

- **"Under about 780 px of visible height" was too rough** (the Release section's open item 2). The real limit is the card's own height: when the page gets less height than that, the card's top leaves the screen. That affects touch users as much as keyboard users.

### The change

- **`components/public/ack-prompt.tsx`:** the card is now a column of two parts:
  - a title row (the title and the ✕) that never scrolls;
  - a body (the form, "Dismiss for now" and the note) that scrolls inside the card when the card is capped.
  - The spacing is unchanged.
- **`app/globals.css`:** `[data-ack-prompt] > [role="dialog"]` gets `max-height: calc(100svh - 3.5rem)`, and `calc(100svh - 4.5rem)` from 40rem.
  - Each subtraction is a 2.5rem strip of page above the card plus the overlay's own space under it: `pb-4`, plus `sm:bottom-4` from 40rem.
  - Where the card fits, the cap never applies.
  - The strip keeps a focused page control in view through the existing `--ack-prompt-cover` scroll-padding, so the focus gap is closed at every size.
  - The plan's `vh` fallback line was dropped: Lightning CSS removed it from the build anyway, because every browser the build targets has `svh`.
- **Unchanged:**
  - the card stays non-blocking: it never takes focus and never makes the page inert;
  - the wording, the 4 s delay, the 44 px targets and the sticky-bar handling;
  - no new scan-page scripts, and nothing animates.
- **Tests:**
  - `components/public/ack-prompt.test.ts` asserts the cap, and that the ✕ sits outside the scrolling part.
  - The walkthrough's story 1 (`expectPromptFits`) checks the open card. At 390 × 844 it keeps its full height. At 375 × 548 and 844 × 340 the whole card is on screen, its ✕ is on top, and the full keyboard check passes.

### Branch and gates

- **Branch:** `fix/ack-card-fits-screen`, cut from the Production commit `09496a5`, in the worktree `mulemark-worktrees\ack-card-fits-screen` (LF).
- **Commit:** one, `d05b143`, pushed.

| Check | Result |
|---|---|
| Lint, typecheck | Pass |
| `npm test` | 213 files, 2,456 tests (2,454 + 2 new) |
| Build (CI's placeholder env), `check:scan-bundle` | Pass; ok |
| Route table and static media | Identical to a fresh build of `09496a5`: 75 route lines, 17 files |
| Built CSS | Adds the two cap rules, `.min-h-0`, `.overscroll-contain` and `.pb-2`; nothing removed |
| `test:phase-e-showcase-walkthrough` | 7/7 (3.0 min), including the two new short-screen views |
| The 14-size capture, re-run | No focused control hidden at any size. The card is 492 px tall below a 40 px strip at 375 × 548, and 268 px at 844 × 340. Where it already fit, its size and position are unchanged; the pictures differ only in 2–37 anti-aliased corner pixels of the inner form box |

### Preview and the operator's check (2026-11-27)

- **Deployment:** GitHub deployment `8118624262` (Preview, success, 20:19 UTC), host `qr-asset-tags-naq8hg6p2-jdapaetz2-s-projects.vercel.app`.
- **Staging smoke** against that host, with `QA_BASE_URL` set to the deployment: 29 checks, 28 pass, 0 fail, 1 skipped (the `dry_run` log line). Its acknowledgement check filled in and sent this card.
- **The operator's phone check** on `/t/stg-qa-rented`: "checked". It covered:
  - the card at full size;
  - the phone turned sideways, with the ✕ in view and the form scrolling inside;
  - the name field staying above the keyboard;
  - closing the card with the ✕.

### Promotion and Production (2026-11-27)

- **Promotion (operator):** GitHub deployment `8119046631`: Production, success, 20:47:19 UTC, host `qr-asset-tags-fwjqkczn9-jdapaetz2-s-projects.vercel.app`.
- **`/api/version`** on `mulemark.io` and `qr-asset-tags.vercel.app`: `d05b143`, environment `production` (20:47 UTC).
- **`npm run smoke:production`:** 14 checks, 13 pass, 0 fail, 1 skipped (the scan-page render). It ran from the fix worktree, which holds no `.env.production-smoke.local`.
- **`phase-e:health:production`:** 5/5 on both hosts. On the alias host, the conditional `7gzt4aqc` still shows the unavailable notice, unchanged.
- **Rollback, if ever needed:** promote **Production rebuild of 5SDDN2e53** (`09496a5`) again, then rerun `smoke:production`.

### Carried into phase-e

- **Merge:** `fix/ack-card-fits-screen` into `phase-e/showcase-onboarding`, in the main checkout (`--no-ff`, `core.autocrlf=false`), as `36cc394` (parents `9992b2f` and `d05b143`), pushed.
  - The tree equals the prediction (`3f303c13`).
  - The 4 changed files are LF, and no CR was staged.
- The phase-e Preview built as GitHub deployment `8119317113` (Preview, success, 21:05 UTC).

| Check | Result |
|---|---|
| Package files | Unchanged by the merge; `node_modules` from `9992b2f`'s `npm ci` |
| `verify:production-config` | 0 fail, 3 warn (shell env unset), 5 pass |
| Lint, typecheck | Pass |
| `npm test` | 220 files, 2,606 tests (2,604 plus the fix's 2) |
| Build (CI's placeholder env), `check:scan-bundle` | Pass; ok. Routes and static media identical to the fix build; the CSS adds only phase-e's existing `.border-collapse` |
| `phase-e:intake:build -- --check` | 31 files match |
| `test:security` | 11 files, 132 tests |
| `test:phase-e-local` | 34/34 |
| `test:phase-e-showcase-local` | 13/13 |
| `test:phase-e-showcase-walkthrough` | 7/7 (2.6 min) |

- **Kong:** it routed Auth and Storage after every reset this time, so no restart was needed. It had needed one after 1 of that day's 4 earlier resets.
- **Afterwards:** the local stack was stopped (`supabase stop`, volumes kept).

### typescript-eslint 8.73.0 (2026-11-27)

- **What:** `9992b2f` on phase-e, lockfile only:
  - typescript-eslint and its 10 `@typescript-eslint/*` packages: 8.61.1 to 8.73.0 (2026-11-16, 11 days old);
  - `minimatch`: 10.2.5 to 11.0.1;
  - one new helper package.
- **The exception:** a one-time exception to the 14-day rule, approved by the operator. Every other version kept the rule.
- **Details and checks:** `docs/DEPENDENCY_ADVISORIES.md`, the 2026-11-27 entry. Lint was clean, and the build's routes and static media are identical to `09496a5`.
- **`npm audit` on phase-e:** 9 moderate before, 2 after. The 2 left are `uuid` 8.3.2 under `exceljs` 4.4.0, the intake kit's spreadsheet library, which isn't in Production.
  - `exceljs` only calls `uuid.v4()` without a buffer, so the advisory does not apply.
  - No in-range fix exists.
  - These 2 were never in the 2026-11-24 count of 7, which was taken before kit 2.0 added `exceljs`.
- **How it was prepared:** in a temporary detached worktree, so its build never saw the main checkout's `.env.local`. phase-e was then fast-forwarded to it. The phase-e Preview built as GitHub deployment `8118694557` (Preview, success, 20:24 UTC).

### Branches

- **Deleted on 2026-11-27, on the operator's OK:** `fix/deps-sharp-audit-triage`, `fix/public-touch-targets` and `fix/public-focus-not-obscured`, here and on GitHub, with their worktrees.
  - Every commit on them is in phase-e.
  - The tap branch's last merge commit (`d1d6d3a`) adds nothing: its tree equals a clean re-merge of its parents.
- **Kept:**
  - `release/2026-11-26` and its worktree. The operator's OK named only the fix branches.
  - `fix/ack-card-fits-screen` and its worktree. Never promote it once phase-e moves on, because it lacks phase-e's later changes.
- **Production** runs `fix/ack-card-fits-screen` (`d05b143`), and `phase-e/showcase-onboarding` contains it.

### Open, operator-pending

1. **Reset the Production database password** (from E2C).
2. **The commercial and legal review of the kit 2.0 texts:** unchanged; see "E3 rework" above.

### Next command

- **Stop:** E4A starts only when the operator runs it, never automatically.

## E4A — content library (2026-11-27 to 2026-12-01; live on Production)

A small curated library of equipment documents: one approved revision is stored once and pinned by many assets; rights decide what is hosted, shared or only linked; removing one asset's link never removes a file. The rules, the model, the procedures and the cost worksheet are in [CONTENT_LIBRARY.md](CONTENT_LIBRARY.md).

### Approvals

| When | What | How |
|---|---|---|
| 2026-11-27 | The E4A prompt ("Controlled manual hosting, versioned reuse and safe deduplication") | Pasted by the operator |
| 2026-11-27 | Host both Big Tex owner's manuals, credited "Big Tex Trailer Manufacturing, LLC", on Big Tex's reply of 2026-11-03. The Bobcat E20 and Cat 301.5 manuals stay links | "Host them, with credit" |
| 2026-11-30 | E4A plan approved: build and test locally; staging, Production and the showcase links each on their own approval | Plan mode, ExitPlanMode |
| 2026-11-30 | Apply 0042 (SHA-256 `95a688ec…`) to staging, then push and rehearse | "Yes, I approve of applying 0042 to staging." |
| 2026-11-30 | Phone check of the hosted manual on the staging Preview | "Checked, looks good." |
| 2026-12-01 | Apply 0042 to Production, provided the preflight is clean and the dump succeeds | "pasted, approve 0042 for Production" |
| 2026-12-01 | Promote the phase-e Preview of `ef9808b` | The operator promoted it: "Promoted." |
| 2026-12-01 | The showcase update: 4 library revisions and the 4 manual rows | "The showcase update is approved." |

### What was built

- **Migration `0042_content_library.sql`** (SHA-256 `95a688ecbce7634ebb9051adb92096d3c3d0cd8ba08b6ad171d8b4a364bfb976`):
  - `content_files`, `content_revisions`, `documents.content_revision_id` and the private `content-library` bucket;
  - 3 triggers, so the reviewed catalog is now **24**, and the read functions;
  - the constraints that close the three earlier gaps: anon reads now apply the scan page's checks; a document belongs to its asset's organization; a stored path sits in its own organization's folder.
  - Ledger row added.
- **App:**
  - The scan page merges an asset's own documents with its eligible library documents, signs each bucket once and orders them deterministically. Under a hosted manual it shows two short muted lines, rendered on the server: "PDF · 4.1 MB · Rev. March 2020" and "Courtesy of …".
  - The dashboard's Documents tab, edit page and page preview show library documents. A URL is refused on hosted and library documents. "Remove from this asset" deletes only the link.
  - Exports name the revision, never a shared path. The owner's production counts skip documents that can't be served.
- **Operator tool:** `npm run content:<local|staging|production> -- <command>`.
  - Commands: ingest, approve, link, unlink, withdraw, quarantine, report, archive, verify-archive, restore-archive.
  - Every write is planned first; staging and Production apply only with `--approved-plan`.
  - The guarded fetcher (`scripts/lib/content-fetch.mjs`) and the content checks (`content-inspect.mjs` and its worker) were built by a delegated agent to a written spec, then reviewed here.
- **Phase E tooling:**
  - the graph is regenerated (`a91a7c6d…`);
  - archives carry the organization's own content files and, as `library.json`, the library rows and files its documents use;
  - restores insert shared rows and files only when missing;
  - the reset planner reads library rows and never writes them;
  - the cleanup tool reports the new bucket (report only).
- **Docs:** CONTENT_LIBRARY.md (new); DATA_MODEL, SECURITY_MODEL, STORAGE_MEDIA_LIFECYCLE, ORPHAN_MEDIA_CLEANUP, MIGRATION_LEDGER, PRODUCTION_DEPLOYMENT_RUNBOOK, DEMO_RECOVERY_RUNBOOK and the packs README.
- **Library manifest:** `docs/phase-e/library/library-manifest.json` (SHA-256 `e54ad932…688f`). It holds the two hosted Big Tex manuals (the exact bytes the E2A register recorded) and the two link-only manuals.

### Differences from the plan

1. **The content checks are stricter than planned.**
   - The plan named scripts, launch, attachments, XFA, rich media and submit actions. A PDF is now also refused for:
     - import-data actions, additional actions, and an action run on opening;
     - jumps into other files (`GoToR`/`GoToE`): a network-share path makes Windows send the reader's credentials;
     - multimedia and 3D;
     - links that are not web, mail or phone (`file:`, network shares, `javascript:`, other program handlers).
   - Both Big Tex manuals pass: 75 and 85 pages, no problems, about 0.4 s each.
2. **Known limit of the PDF checks:** pdf-lib reads a file front to back, so an object that a crafted cross-reference table hides inside stream data is not seen.
   - Closing that needs a second parser (qpdf or pdf.js).
   - It matters more for customer files (E4B) than for the operator's curated manuals.
3. **Old archives:** 0042 changes tables, so older packages restore only into a copy reset to their own migrations, then migrated forward.
   - That covers packages taken under `f90f1d97…` (0001–0039) and `f4425744…` (0001–0041, including the 2026-11-23 Production package).
   - As planned, a fresh Production package taken right after 0042 becomes the rollback point.
   - `tenant-graph.test.mjs` now asserts this.
4. **The source register stays byte-identical.** The pointer to the library manifest is in `packs/README.md`, not inside the register.
5. **Fixes found by the local suites:**
   - the showcase compose step gives the four E2A document rows `content_revision_id: null` (their approved import manifests predate the column);
   - a tenant restore counts a shared file that is already present as restored;
   - the library restore uploads each file with its content type, and skips rows of organizations that are not on the stack.
6. **Local-only options** for the synthetic rehearsal: `ingest --manifest --vault` and `quarantine --older-than-hours`.
   - Staging and Production refuse them.
   - The local exporter allowlists two synthetic library tenants.
7. **Ledger:** the 0040 and 0041 rows said "Not yet applied"; they now record staging 2026-11-04 and Production 2026-11-21.
8. **The Production dump was taken by me, not the operator.** The CLI stays linked to staging, so a dump needs the database URL. A scratch wrapper passed it with `--db-url` from the gitignored URL file, kept it out of the command line and the output, and checked that neither dump contains it. It was tested on staging first.
9. **TLS on Production:** the recreated URL file holds only the URL, so the path of Supabase's root CA (`PHASE_E_PRODUCTION_DB_CA_FILE`, `prod-ca-2021.crt`) was passed on the command line. It is not a secret. The first attempt without it was refused ("self-signed certificate in certificate chain").
10. **The staging rehearsal's documents:** the QA organizations have no link documents to relink.
    - So `link --asset` created one public library document on each: QA A's STG-QA-PUB and QA B's STG-QB-PUB.
    - Both assets have no make recorded, so the links used `--accept-applicability`.
    - Each organization's admin later removed its own copy, as "Remove from this asset" does: a member delete under RLS, run in SQL with the admin's claims.
    - The withdrawal waited for the operator's phone check, which needed the manual served.
11. **A second Production archive, after the showcase links:** it backs up the library rows and files, which the pre-link rollback point cannot hold. The USB copies were made by me, because the drive was connected.

### Gates (2026-11-30)

| Check | Result |
|---|---|
| Lint, typecheck | Pass (the main checkout's only lint warning is in an untracked scratch file) |
| `npm test` | 226 files, 2,875 tests (main checkout). In the clean worktree: 2,874, plus one cold-start timeout in `packs.test.mjs` (sharp's first load after `npm ci`); that file passed on two reruns |
| Build (CI's placeholder env, clean worktree), `check:scan-bundle` | Pass; 75 route lines and 17 static media files, as before; ok |
| `phase-e:intake:build -- --check` | 31 files match |
| `npm audit` | 2 moderate, unchanged (`uuid` under `exceljs`). The lockfile adds only pdf-lib 1.17.1 and its 3 helpers, published 2020–2021 |
| `test:security` | 12 files, 160 tests |
| `test:phase-e-local` | 2 files, 46 tests: the Northridge rehearsal (34) and the new library rehearsal (12) |
| `test:phase-e-showcase-local` | 13/13 |
| `test:phase-e-showcase-walkthrough` | 7/7 (2.5 min) |
| `test:e2e` | 105 passed, 0 failed, 8 skipped (3.2 min; the skips are `public/photo-formats.spec.ts`, as before) |
| Content checks on the two vault manuals | Pass |

The library rehearsal covers:
- two concurrent identical ingests converging;
- one manual served to two tenants from one file;
- both tenants and the library archived, wiped and restored;
- one tenant's unlink leaving the other's document served;
- a stored object with no row reported, quarantined and put back.

### Staging rollout (2026-11-30)

| Step | Result |
|---|---|
| Read-only preflight (§8) | Clean: the staging probe row present; latest migrations 0041, 0040, 0039; 21 triggers, none unexpected; every violation count 0; no public document hidden from visitors |
| 0042 | The dry run listed only `0042_content_library.sql`; applied with the project's CLI (`--db-url`, redacted). `migration list`: 0001–0042 on both sides |
| Post-check (read-only) | 24 triggers, none unexpected. The bucket is private, 50 MB, PDF/PNG/JPEG/WebP. The new tables have RLS on, are closed to anon and authenticated, and are open to the service role. All 10 functions have exactly 0042's grants and a pinned search path. The 4 constraints and the unique path index are present. Visitors read exactly what the scan page allows |
| Push | `1f032c1..ef9808b`; the staging Preview served `ef9808b` |
| `smoke:staging` | 28 pass, 0 fail, 1 skipped (the email check the browser cannot observe), both before linking and with the manual linked (no horizontal overflow) |

- **The rehearsal, with the 35SA manual:**
  - **Ingest:** `bigtex-owners-2020` became revision `f5416767…` with file `55245052…`. A repeat ingest found the same revision (`already_ingested`). Then approved.
  - **Linked** as new public documents: `dad16647…` on QA A's STG-QA-PUB and `0d64019a…` on QA B's STG-QB-PUB.
  - **Checks, 37 pass:** one database transaction, always rolled back, then the no-scan pages.
    - Visitors get the one shared file on both assets, never read the new tables, and never read linked rows directly.
    - Each organization's admin:
      - sees only its own library document and content;
      - cannot link a document to the library (42501);
      - cannot attach a document to the other organization's asset (23503);
      - cannot remove the other's link (0 rows).
    - Both pages show the title and both detail lines. The signed file is the exact manual: 4,298,192 bytes, in about 1.3–1.6 s.
  - **B's admin removed B's copy.** The file row and the stored object were untouched, A was still served, and B's admin could no longer read the file.
  - **The operator's phone check** on STG-QA-PUB: "Checked, looks good."
  - **Withdrawn:** the page stopped offering the manual at once. A link signed just before kept working, which is the documented limit (at most 1 hour). A's admin could no longer read the file, and A's dashboard sees the document as withdrawn. 36 checks pass.
  - **A's admin removed A's copy.** Staging is back to its 7 seeded documents, none linked. Its library keeps the withdrawn revision and its file (CONTENT_LIBRARY.md §7).
- **Finding, staging seed:** the seed's two hosted document rows on STG-QA-PUB have no stored file on staging, so the scan page leaves them out. This predates E4A.

### Production rollout (2026-12-01)

| UTC | Step | Result |
|---|---|---|
| 2026-11-30 | The operator reset the database password (open since E2C) | `smoke:production` 13 pass, 0 fail, 1 skipped; health 5/5. The app never uses the database password: no database URL appears in the app code |
| before 00:18 | Read-only preflight (§8) | Clean: no staging probe row; latest migration 0041; 21 triggers, none unexpected; every violation count 0; no public document hidden from visitors. 11 documents, 5 hosted (the old private files) |
| 00:18 | Manual dump | `production-schema-20261201T001801Z.sql` (103,409 bytes, `69c87dcb…`) and `production-data-20261201T001801Z.sql` (1,899,048 bytes, `48694243…`), in `%USERPROFILE%\Mulemark-Ops-Archive\db-dumps\` |
| 00:18 | 0042 | The dry run listed only 0042; applied. `migration list`: 0001–0042 on both sides |
| 00:18–00:20 | Post-check (read-only) | As on staging. Visitors read exactly the 5 public documents the scan page allows |
| 00:18–00:20 | The live site, old code on the new schema | `smoke:production` 13/0/1; health 5/5 (`d05b143`) |
| 00:20 | **Rollback archive** | `northridge-production-20261201T002025Z`, verified, manifest `1bb71fc4…`. 11 assets, 11 documents, 12 tags, 1,299 scans, 179 submissions; 281 objects (39,514,942 bytes); 457 references, 0 missing |
| before 21:13 | The operator promotes the phase-e Preview | `mulemark.io` and `qr-asset-tags.vercel.app` serve `ef9808b` |
| 21:13 | `smoke:production`, health | 13/0/1; 5/5 |
| 21:14–21:15 | Showcase update | Below |
| 21:18 | Post-link archive | `northridge-production-20261201T211820Z`, verified, manifest `a30a00b8…`. 283 objects (49,534,390 bytes); `library.json` holds the 4 approved revisions and the 2 files |
| 21:20 | USB | Both packages, the dumps and the plan files are in `D:\Mulemark Backup\`. Both packages verify on the drive, and the copies' hashes match |

**The showcase update** (plan files in `%USERPROFILE%\Mulemark-Ops-Archive\e4a\showcase-library-plans\`):

| Row | Asset | Revision | Served as |
|---|---|---|---|
| `bd0de054…` "Big Tex Owners Manual" | TRAILER-014 | `f33c3ffd…` Big Tex Trailers Owners Manual, Rev. March 2020 | Hosted: file `ef869559…`, 4,298,192 bytes, 75 pages |
| `eb9be6b4…` "Big Tex Owners Manual (Dump Trailers)" | TRAILER-2041 | `3a99e9ba…` the same manual's dump-trailer edition, Rev. March 2020 | Hosted: file `0ed39ef8…`, 5,721,256 bytes, 85 pages |
| `058927ca…` "Bobcat E20 … (sold by Bobcat)" | EXCAVATOR-017 | `b40f6ac7…` E20 Operation & Maintenance Manual, 7255004 ENUS | Link: the same Bobcat URL |
| `50d86f32…` "Cat 301.5 … M0088895 …" | EXCAVATOR-3015 | `014a7d98…` M0088895-24 (en-us), June 2026 | Link: the same catpublications.com URL |

- **How it was applied:**
  - every revision was ingested `review_required`, then approved with reviewer "Josh Paetz" and the operator's decisions as notes;
  - applicability matched on all four links;
  - each link re-checked the four protected routes before and after;
  - titles and row ids are unchanged.
- **Verified** through `/nojs/t/` on both hosts (no scans written):
  - **Trailer pages:** the hosted copy, with "PDF · 4.1 MB · Rev. March 2020" or "PDF · 5.5 MB · Rev. March 2020" and "Courtesy of Big Tex Trailer Manufacturing, LLC". The old Big Tex link is gone, and the signed files are byte-exact (0.6 s and 0.7 s).
  - **Excavator pages:** they keep their exact links, with no library lines.
  - **Health:** 5/5.
  - **Post-check:** 2 files, 4 revisions, 4 linked rows. Visitors read exactly the 2 servable files.
  - **`content:production -- report`:** no superseded pins, 0 stale pending files, 0 objects with no row.
- **Undo:**
  - **One row:** `npm run content:production -- unlink --document=<row> --restore-url=<its previous link>`. The previous links are in the plan files.
  - **Takedown everywhere at once:** `withdraw --revision=<id>`.

**Finding, caching:** signed library downloads reach the browser as `private, no-cache`. Supabase's CDN caches per signed link, and every page view signs a new one. So every download is uncached egress, which is what the cost worksheet already assumed. CONTENT_LIBRARY.md §5 now says so.

### Open, operator-pending

1. **Delete `.env.production-db.local`.** It was recreated for this rollout and holds the new database password. (Done: the file is no longer in the project folder, checked 2026-12-01.)
2. **The commercial and legal review of the kit 2.0 texts:** unchanged.
3. **Before customer files are ingested (E4B):** a second, xref-driven PDF parser (difference 2 above). (Done in E4B: pdf.js, beside pdf-lib.)

### Next command

- **Stop:** E4B starts only when the operator runs it, never automatically.

## Database rollout tools (2026-12-01, done)

E4A ran its migrations and the Production dump through scratch wrappers, kept without secrets in `%USERPROFILE%\Mulemark-Ops-Archive\e4a\operator-scripts\`. The operator asked for them to become tracked, tested tools, with `PRODUCTION_DEPLOYMENT_RUNBOOK.md` §3 rewritten around them.

### What changed

- **The tool:** `npm run db:<staging|production> -- list | dry-run | push | dump <absolute folder>` (`scripts/db-rollout.mjs`; the logic is in `scripts/lib/db-rollout.mjs`).
  - It runs the project's own CLI with the guarded URL as `--db-url`. The CLI stays linked to staging.
  - The npm scripts load `.env.staging.local` or `.env.production-db.local` if present, so a missing file gets the guard's message.
- **Differences from the scratch scripts:**
  - **One module** with a target, rather than three copies.
  - **Masking works across chunks.** The CLI's output is masked one complete line at a time, so a URL split across two output chunks is still caught; the scratch scripts masked each chunk on its own.
  - **More forms are masked:** the password as written in the URL and as Go would escape it (the CLI is a Go program), as well as decoded and `encodeURIComponent`'d. Our own messages are masked too, and they never repeat what was typed.
  - **No minimum length.** The scratch scripts skipped secrets under 4 characters; nothing is skipped now. A URL without a password is refused.
  - **The dump folder goes through the archive-root rule** (`archiveRootProblems`): absolute, outside the repository, OneDrive and network shares, with junctions resolved. The scratch prefix check also refused a sibling folder whose name starts with the repository's.
  - **The order is cheapest first:** arguments, then the dump folder, then the URL guard, then the binary. A refusal exits 2 before the CLI starts.
  - **Both URL variables** are removed from the CLI's environment, not just the target's.
  - **The binary** is found per platform, the way the npm launcher finds it, rather than a hard-coded Windows path.
  - **Exit codes are set,** never forced.
- **The CA file:** these steps don't use `PHASE_E_PRODUCTION_DB_CA_FILE`. The guard only checks that the file can be read when the variable is set, and the CLI makes its own connection.
  - E4A's "self-signed certificate" refusal (difference 9 above) came from the preflight's own `pg` connection.
  - §3 still puts both lines in `.env.production-db.local`, so one file serves the reset tools too.
- **Left in the archive:** the E4A preflight and post-check. Their queries are specific to 0042 (CONTENT_LIBRARY.md §8); the next migration writes its own. The other E4A verifiers stay there as well.
- **Docs:**
  - `PRODUCTION_DEPLOYMENT_RUNBOOK.md` §3 now runs in execution order: the address, `list`, `dry-run`, the dump, then `push` with approval. §9's dump reference now points to step 4.
  - `STAGING_ENVIRONMENT_SETUP.md` (never relink to Production) and `MIGRATION_LEDGER.md` (the Production commands).
  - The Production hint printed by `scripts/check-linked-project.mjs`.

### Tests and gates (2026-12-01)

| Check | Result |
|---|---|
| `scripts/lib/db-rollout.test.mjs` | 23 tests. A stand-in CLI (node with `scripts/lib/fixtures/fake-supabase-cli.mjs`) echoes its arguments and environment and writes the URL in two halves; no database, no network |
| Do the tests catch a leak? | Masking each chunk on its own (the scratch behaviour) fails 6 of them; keeping the URL variables in the CLI's environment fails 1 |
| Lint, typecheck | Pass (the one lint warning is in the gitignored `qa-artifacts/focus-gap/` scratch config) |
| `npm test` | 227 files, 2,898 tests |
| npm wiring, refusals only | `db:production -- list` without a URL file: "not set", exit 2. `db:staging -- nope`: usage, exit 2. `db:staging -- dump <repo>\qa-artifacts\x`: refused as inside the repository before the URL guard ran, exit 2, no folder created |

**Not run against staging or Production.** The first real use is the next migration, staging first.

### Open, operator-pending

1. **The commercial and legal review of the kit 2.0 texts:** unchanged.
2. **Before customer files are ingested (E4B):** a second, xref-driven PDF parser. (Done in E4B.)

### Next command

- **Stop:** E4B starts only when the operator runs it, never automatically.

## E4B — onboarding batch (2026-12-01 to 2026-12-04, done; 0043 on staging and Production)

The operator turns a customer's equipment list and files (25–250 machines) into a review-ready **draft** organization: one consolidated question list for the customer, everything else prepared internally, nothing published, invited, emailed or tagged. The model, commands, rules and recovery are in [ONBOARDING_BATCH.md](ONBOARDING_BATCH.md); Josh's one page is [intake/internal/BATCH_QUICK_GUIDE.md](intake/internal/BATCH_QUICK_GUIDE.md); the measured rehearsal is [E4B_REHEARSAL.md](E4B_REHEARSAL.md).

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-01 | The E4B prompt ("Preflight, bounded enrichment and resumable draft onboarding") | Pasted by the operator |
| 2026-12-01 | The manual finder may search the library and a reviewed list of makers' manual pages (DECISIONS.md) | "Library + makers' pages (Recommended)" |
| 2026-12-01 | 0043 goes to Production at the end of E4B: dump, approval, fresh archive; no promotion | "Apply at the end (Recommended)" |
| 2026-12-04 | The E4B plan (the approval card never appeared) | "Proceed as planned." |
| 2026-12-04 | Migration 0043 on staging, by its SHA-256 `08198b18b29515f2c592db80f5f25643b4ca237f43b5a9ef35c9f9ce350fd55c` | "I approve applying 0043 to staging" |
| 2026-12-04 | Migration 0043 on Production, the same file; applied only after a clean preflight and the manual dump | "File created, I approve applying 0043 to Production." |

### What was built

- **Operator commands:** `npm run onboard:<local|staging|production> -- preflight | enrich | plan | apply | review | report | time | abort | rollback "Company"`.
  - `scripts/onboarding/batch.mjs` runs the guard (`scripts/lib/onboarding-target.mjs`) before any TypeScript loads. It refuses the Northridge organization and Demo-plan organizations on every target; hosted runs go only into the tracked onboarding test organizations, and hosted writes need a clean tree.
  - The app's own importer modules are then loaded with `jiti`. `batch-guard.test.mjs` proves the order and that the batch never reaches Next.js, the session or admin clients, or a server action.
- **Package and checks:**
  - `scripts/phase-e/intake/package.mjs` freezes the inputs read-only into `package\v<k>\`, hashing every file.
  - The kit's readers are hardened: real inflate caps, a CSV cap, hidden sheets flagged, and hostile inbox names refused.
  - Photos are converted by `lib/onboarding/batch/photos.ts`, with metadata stripped (HEIC through `libheif-js`).
  - Manuals must pass both PDF parsers: pdf-lib, plus a new pdf.js worker (`scripts/lib/content-inspect-pdfjs-worker.mjs`). That closes E4A's open item.
- **One engine, two executors:**
  - `lib/onboarding/code-key.ts` and `import-plan.ts` are shared by the dashboard import and the batch.
  - The dashboard import now reports a page or QR link it could not add, instead of swallowing it. Characterization tests came first.
- **Planner, executor and reports** (`lib/onboarding/batch/`):
  - a deterministic plan (UUIDv5 ids; the plan hash is stable across a resume);
  - an org-scoped snapshot loader;
  - chunked, journaled, compare-and-set apply that resumes;
  - review per model group, rollback of untouched drafts, and the HTML report with machine checks.
- **Bounded manual finder** (`enrich.ts`): the library first, then `docs/phase-e/library/oem-sources.json` (reviewed makers' index pages; Big Tex first), within request and time budgets. Every suggestion needs review.
- **Migration `0043_onboarding_batches.sql`:**
  - the `onboarding_batches` / `onboarding_batch_items` ledger: service role only, a lease on the database clock, one open batch per organization, one live batch per plan;
  - `org_document_content` also answers the platform owner, for the new owner route `/owner/organizations/<org>/assets/<asset>/preview`.
  - No triggers (the catalog stays 24) and no QR rows.
  - The graph is regenerated (`89ad4454…`).
- **Tests and samples:**
  - the synthetic package generator (`scripts/onboarding/synthetic.mjs`, by a delegated agent to a written spec, reviewed here), with the committed `clean-12` and `messy-12` fixtures;
  - unit tests;
  - the security suite's ledger file;
  - `tests/phase-e-local/onboarding.local.test.ts` (end to end through the real CLI, plus the 100- and 250-machine timed runs);
  - the owner preview e2e at phone width;
  - the staging test organization's seed script (`npm run onboard:seed-rehearsal-org`).
- **Docs:**
  - new: ONBOARDING_BATCH.md, BATCH_QUICK_GUIDE.md, E4B_REHEARSAL.md;
  - updated: ONBOARDING_DATA_CONTRACT, DECISIONS, DATA_MODEL, SECURITY_MODEL, MIGRATION_LEDGER, PRODUCTION_DEPLOYMENT_RUNBOOK, DEMO_RECOVERY_RUNBOOK, ORPHAN_MEDIA_CLEANUP, CONTENT_LIBRARY, DEPENDENCY_ADVISORIES, and the kit README and walkthrough.

### Differences from the plan

1. **A rolled-back plan can run again.** The local trial found that a plan, once rolled back, could never be applied again: the plan is deterministic, so preparing it again gives the same hash, and 0043 allowed one batch row per plan.
   - 0043 now allows one *live* batch per plan (applying, stopped partway, applied or aborted), so a rolled-back or superseded plan runs again as a new version beside the closed one. Machines the rollback kept stay as the customer changed them.
   - The security suite and the local suite both cover it.
2. **Look-alike unit numbers inside one list.** The generator's messy package showed that `EX-１` (a full-width digit) beside `EX-1` passed the kit's check.
   - The kit now asks the customer about the odd one (`code-lookalike`) and holds it back; the planner holds it too.
   - The kit's code keys and the app's are now exported and kept equal by a parity test. The plan had claimed this mirror, but no test existed.
3. **Photo limits follow the browser's shrink limits.** The pixel cap is read from the header before decoding, as planned. It is set at what the dashboard shrinks rather than refuses (100 MP and 32,768 px a side; HEIC 52 MP), so a 48 MP phone photo becomes a cover. A stricter cap would have refused ordinary phone photos.
4. **PDF links are judged as a reader parses them.** A reader drops control characters and whitespace before it reads a link's scheme, so `\x01file:` and `fi<tab>le:` are refused, as is the network-share form `/\host`. The rule lives in `scripts/lib/pdf-link-rule.mjs`, shared by both parsers.
5. **No native canvas.** `pdfjs-dist`'s optional rendering dependency (`@napi-rs/canvas`, a 38.7 MB native binary whose newest release is under the 14-day rule) is replaced by an empty local stub. pdf.js only parses here; nothing renders a PDF.
6. **Plan files:**
   - Read commands (`review`, `report`, `abort`, `rollback`, `enrich`) take `--plan=<file>` or the newest `check\plan-v<k>.json`, never `--approved-plan`, which belongs to writes.
   - Package-freeze refusals exit 1 (refused), not 2 (error).
7. **The staging test organization** is fictional, tracked in the guard's list, and created only by its own insert-only seed script ("Synthetic Rehearsal Rentals (staging test)", 100 tags).
8. **Measurements** count the page review that every templated page gets by design (`page-seeded`) separately from real exceptions. Otherwise every machine would show as an exception.
9. **Review links on staging** (found by the staging rehearsal; fixed in `f68c319`). The report's draft-preview links used `NEXT_PUBLIC_SITE_URL` from the staging env file, which names an older Preview without the route.
   - `reviewBaseUrl` (scripts/lib/onboarding-target.mjs) now points them at the Preview the staging smoke verifies (`QA_BASE_URL`); `ONBOARDING_REVIEW_BASE_URL` overrides it on any target.
   - Tests in `batch-guard.test.mjs`; ONBOARDING_BATCH.md §7.

### Gates (2026-12-04)

| Check | Result |
|---|---|
| Lint, typecheck | Pass (the only lint warning is in an untracked scratch file) |
| `npm test` | 239 files: 3,163 passed, 1 skipped |
| `phase-e:intake:build -- --check` | 33 files match |
| Tenant graph check | Matches (`89ad4454…`: 22 tables, 43 migrations) |
| `npm audit` | 4 entries, all in dev tools: `cross-spawn` (critical) and `minimatch` (high) under the linters, `uuid` and `exceljs` (moderate). The versions are the same as in the last commit; the advisories were published since. They are recorded in DEPENDENCY_ADVISORIES, and their fix is a separate triage |
| `test:security` | 13 files, 169 tests |
| `test:phase-e-local` | 3 files, 60 tests (7.7 min): the Northridge rehearsal (34), the library rehearsal (12) and the new onboarding rehearsal (14) |
| `test:phase-e-showcase-local` | 13/13 |
| `test:phase-e-showcase-walkthrough` | 7/7 (2.0 min) |
| `test:e2e` | 108 passed, 0 failed, 8 skipped (2.9 min). The new owner draft preview passes its 3 tests; the skips are `public/photo-formats.spec.ts`, as before |
| Secret patterns in the added lines | No credential. The generic-key rule's 9 hits are model keys (`bigtex.35sa.12`) and code that names an environment variable, the same shapes as in the last commit |
| Clean worktree at `6ba7a26` (`npm ci`) | `verify:production-config`: 0 fail, 5 pass, 3 warnings for values unset in a local shell. Build with CI's placeholder env: pass, with the new owner preview route. `check:scan-bundle`: ok. `npm test`: 239 files, 3,163 passed, 1 skipped |
| `f68c319` (the review-link fix) | Lint, typecheck; `npm test`: 239 files, 3,166 passed, 1 skipped |

### Staging rollout (2026-12-04)

| Step | Result |
|---|---|
| Read-only preflight | Clean: the staging probe row present; latest migrations 0042, 0041, 0040; 24 triggers, none unexpected; no 0043 object yet; `org_document_content` blind to the owner, with 0042's grants |
| 0043 | The dry run listed only `0043_onboarding_batches.sql`. Applied at 19:56 UTC with the project's CLI (`--db-url`, redacted), after checking the file still had the approved SHA-256 and the tree was clean at `6ba7a26` |
| Post-check (read-only) | PASS. Latest 0043; 24 triggers. Both tables have RLS on and no policies, are closed to anon and authenticated, and are open to the service role. Both partial unique indexes and the 4 constraints are present; the old one-row-per-plan constraint is not. The lease functions are service-role only, with a pinned search path. `org_document_content` answers the owner, with 0042's grants |
| Push | `324fc30..6ba7a26`, then the review-link fix `6ba7a26..f68c319`. The staging Preview served `6ba7a26`, then `f68c319` (`/api/version`) |
| Test organization | `npm run onboard:seed-rehearsal-org -- --confirm` created "Synthetic Rehearsal Rentals (staging test)" (Standard, 100 tags); every count zero |
| The 25-machine messy rehearsal | As locally: refusal, preflight, plan, interrupted and resumed apply, review, links, report, retry, rollback to as-seeded, and the same plan again as version 2; 111 machine checks pass, 0 fail. Measured in [E4B_REHEARSAL.md](E4B_REHEARSAL.md) §4 |
| `smoke:staging` | 29 checks: 28 pass, 0 fail, 1 skipped (the email check the browser cannot observe). Run twice; the second run against the Preview confirmed to serve `6ba7a26` before and after |

- **Reviews in the rehearsal** were recorded as `E4B staging rehearsal (assistant)`: the data is fictional, and each approval reached only the test organization's own link revision.
- **Left on staging:** version 2's drafts in the test organization (18 private machines, unpublished pages, no QR rows), for the operator's phone check and later rehearsals. `rollback` removes them.

### Production rollout (2026-12-04)

The first real use of `npm run db:production` (PRODUCTION_DEPLOYMENT_RUNBOOK.md §3). No batch ran on Production, and nothing was promoted.

| UTC | Step | Result |
|---|---|---|
| before 21:14 | The operator recreated `.env.production-db.local` (the address and the CA line) | Notepad saved it as `.env.production-db.local.txt`; renamed without being opened (both names are gitignored). The runbook now says to choose "All files" |
| 21:14 | Read-only preflight | CLEAN: no staging probe row; latest migrations 0042, 0041, 0040; 24 triggers, none unexpected; no 0043 object yet; `org_document_content` blind to the owner, with 0042's grants |
| 21:14–21:15 | `list`, `dry-run` | 0001–0042 on both sides, 0043 local only; the dry run listed only `0043_onboarding_batches.sql` |
| 21:15 | Manual dump | `production-schema-20261204T211518Z.sql` (135,719 bytes, `aa4b626a…`) and `production-data-20261204T211518Z.sql` (1,909,374 bytes, `ab4b9403…`), in `%USERPROFILE%\Mulemark-Ops-Archive\db-dumps\`. `pg_dump` gave its usual circular-key warnings for a data-only dump |
| 21:15 | 0043 | A second dry run listed only 0043; `push` applied it. The file still had the approved SHA-256, and the tree was clean at `fdd6ad1` |
| 21:16 | Post-check (read-only) | PASS, as on staging: latest 0043; 24 triggers; both tables with RLS on, no policies and no rows, closed to anon and authenticated, open to the service role; both partial unique indexes and the 4 constraints; the lease functions service-role only, with a pinned search path; `org_document_content` answers the owner, with 0042's grants |
| 21:16 | `list`, `dry-run` | 0001–0043 on both sides; "Remote database is up to date." |
| 21:16 | The live site, E4A code on the new schema | `smoke:production` 13 pass, 0 fail, 1 skipped (the scan check, never run on Production); health 5/5 on `mulemark.io` and on `qr-asset-tags.vercel.app`, whose conditional code `7gzt4aqc` still shows the unavailable notice. Both hosts serve `ef9808b` (`/api/version`) |
| 21:17–21:19 | **Rollback archive** | `northridge-production-20261204T211734Z`, verified, manifest `3a49bf72…`, under the new graph `89ad4454…`. 11 assets, 11 documents, 12 tags, 1,304 scans, 179 submissions, both ledger tables empty; 283 objects (49,534,390 bytes); 457 references, 0 missing; `library.json` holds the 4 approved revisions and the 2 files. Moved into `%USERPROFILE%\Mulemark-Ops-Archive\e4b\` and verified again there |
| 21:20 | USB | The package is in `D:\Mulemark Backup\` and verifies on the drive; both dumps are in `D:\Mulemark Backup\e4b\db-dumps\`, and their hashes match |

- **Operator scripts:** the 0043 preflight and post-check are kept, without secrets, in `%USERPROFILE%\Mulemark-Ops-Archive\e4b\operator-scripts\`; the step logs are beside them (`staging-logs\`, `production-logs\`), and the staging rehearsal's batch folder is `staging-rehearsal\`.
- **The archive summary** is `docs/phase-e/archives/northridge-production-20261204T211734Z.json`.

### Open, operator-pending

1. **Delete `.env.production-db.local`.** It was recreated for this rollout and holds the database password. (Done: the operator deleted it; neither name is in the project folder, checked 2026-12-04.)
2. **The commercial and legal review of the kit 2.0 texts:** unchanged.
3. **Optional, the phone check:** open one machine's draft preview from the staging report on a phone. Version 2's drafts are left for it.
4. **The dependency advisories** (gates above): all in dev tools; their fix is a separate triage (DEPENDENCY_ADVISORIES.md).
5. **Staging's unreferenced covers:** version 1's 11 covers, for the orphan process (`docs/ORPHAN_MEDIA_CLEANUP.md`, with its own confirmation).

### Next command

- **Stop:** E5A starts only when the operator runs it, never automatically.

## E5A — customer review, versioned approval and controlled go-live (2026-12-04 to 2026-12-07, done; 0044 on staging and Production)

A customer's Administrator checks a prepared version of their machines in the app, asks for changes once, and approves exactly what they saw by typing their name and title. Only then does the operator release it (pages go live, one code per machine that wants a tag) and make the tag files. Machines a batch creates are held by the database until that release. The model, commands and recovery are in [LAUNCH_APPROVAL.md](LAUNCH_APPROVAL.md); Josh's steps 8 to 11 are in [intake/internal/BATCH_QUICK_GUIDE.md](intake/internal/BATCH_QUICK_GUIDE.md).

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-04 | The E5A prompt ("Customer review, versioned approval and controlled go-live") | Pasted by the operator |
| 2026-12-04 | The approval wording: "has been reviewed and is sufficient for a pilot level deployment. It may need to be updated once we fully go to market." Used verbatim as version `pilot-1`; E5A goes to Production like E4B (dump, approval, fresh archive, no promotion) | The operator's answer |
| 2026-12-04 | Who approves for the customer: any active Administrator | "Any Administrator (Recommended)" |
| 2026-12-04 | "The platform owner should also be able to approve a launch in the app as well": recorded as Mulemark approving on the customer's instruction | The operator's message |
| 2026-12-04 | The E5A plan | The approval card |
| 2026-12-07 | 0044 on staging, by its SHA-256 (`25ca56f2…`) | The operator's message |
| 2026-12-07 | No more creating and deleting the Production database file for each rollout ("create a temporary file and delete it once we're not pushing to production") | The operator's message; done as an encrypted store (difference 5) |
| 2026-12-07 | The Production database password, stored once and encrypted | The operator, in their own PowerShell window |
| 2026-12-07 | 0044 on Production, by its SHA-256 (`25ca56f2…`); to be used only after a clean preflight and a verified dump | The operator's message |

### What was built

- **Migration `0044_launch_approval.sql`:**
  - six tables (`launch_ack_texts` seeded with `pilot-1`, `launch_holds`, `launch_reviews`, `launch_review_items`, `launch_review_events`, `launch_approvals`), RLS on, select-only grants, the SECURITY DEFINER launch functions as the only writers;
  - the gate: `assets_launch_gate` (places the hold for a planned batch machine; keeps a held one private, its id and organization fixed, and undeletable by a signed-in member), `equipment_pages_launch_gate`, `qr_links_launch_gate`; the catalog goes from 24 to 27; the backfill runs after the triggers exist;
  - hardening for every organization: same-organization keys for pages and QR links (G1), printed codes fixed for non-owners and owner-only QR deletes (G2), the coverage limit under concurrency (G3), the photo bucket not listable anonymously (G4), the anonymous read backstop for held machines (G5).
- **Snapshots and hashes in SQL** (`launch_asset_snapshot`, `launch_org_snapshot`, `launch_version_hash`; `TimeZone = UTC`), with `lib/launch/snapshot.ts` and its test keeping the field lists equal to the scan page's resolver and the preview.
- **Customer screens:** `/dashboard/launch` (summary, one preview per model from the stored snapshot, the machine list, what changed, approve, ask for changes, withdraw, history) and `/dashboard/launch/<version>/<machine>`; the dashboard's "Your equipment pages are ready to check" notice; held machines show "Waiting for launch approval" with no publish or QR control.
- **Owner console:** `/owner/organizations/<org>/launch` (a new Launch tab): checks, versions, machines, drift after release, and the on-instruction forms for changes, an approval and a withdrawal.
- **Server actions** (`lib/launch/actions.ts`) and reads (`lib/launch/queries.ts`); the publish, page, QR, owner and importer actions map the gate's refusal to plain words (`lib/launch/errors.ts`).
- **CLI:** `launch`, `release` and `tags` (`lib/onboarding/batch/launch.ts`); the planner's `machine-live` rule for machines that are not held; the PNG decoder `scripts/lib/qr-raster-decode.mjs` beside the SVG one.
- **Kit:** email 03 asks the customer to approve in the app; the approval wording's DRAFT mark is gone (`REVIEWED.approval = "pilot-1"`); the tag-order tracker carries the manufacture and shipping queue; kit rebuilt.
- **Tests:** the security suite's `launch.test.ts` and a G4 bucket test; `tests/phase-e-local/launch.local.test.ts`; unit tests for the snapshot lists, wording parity, diff, errors, view text, the manifest builder and the PNG decoder; `tests/e2e/launch/` (staff refusal, the Administrator's review at phone width, held machines, the owner's approval on instruction, and invite → set password → changes → approve).
- **Docs:** new LAUNCH_APPROVAL.md; updated DECISIONS (§3 adoption note, §5), ONBOARDING_BATCH, SECURITY_MODEL, DATA_MODEL, MIGRATION_LEDGER, PRODUCTION_DEPLOYMENT_RUNBOOK (0044 and §6.1 tag production), DEMO_RECOVERY_RUNBOOK (27 triggers, graph `e19c4cec…`), DEPENDENCY_ADVISORIES (the E5A audit), and the kit's README, quick guide and walkthrough.

### Differences from the plan

1. **No new ledger index.** The insert trigger's lookup of planned machine ids is served by 0043's `onboarding_batch_items_target_idx (organization_id, target_id)`, so 0044 adds none.
2. **The browser tests use their own organizations.** Each launch spec creates a disposable organization, users and an applied batch, and removes them afterwards, so the shared fixture organizations' dashboards never show a launch notice to other specs.
3. **`launch_review_items` has its own `id`.** The first design keyed it by version and machine only. The Phase E archive, restore and audit tools read and sort every tenant table by `id`, so the first `test:phase-e-local` run failed at the export (29 tests, one cause). The pair is now a unique key beside the `id`; the graph was regenerated (`e19c4cec…`).
4. **The operator's report named machines by the plan** (found in the staging rehearsal). The correction renamed E20-02 after apply. Version 2's diff and the stored version had the new name, and so did the customer's screens (they read the stored version) and email 03 (it lists codes). But the machine list in `launch-v2.html` showed the planned name. `buildLaunchVersion` now takes each draft's current name from the organization snapshot. A unit test and the local launch lifecycle (version 3's report shows the renamed machine) cover it, in the follow-up commit `c543144`, which also corrects `EXPECTED_TRIGGERS`' comment (27 triggers).
5. **The Production database address is kept encrypted, not in a file** (the operator's request, 2026-12-07). `.env.production-db.local` is no longer created and deleted for each rollout:
   - The operator stores the address once, with one PowerShell line that asks for it without showing it. It is encrypted to their Windows account (DPAPI) in `%LOCALAPPDATA%\Mulemark\`.
   - The operator tool `%USERPROFILE%\Mulemark-Ops-Archive\operator-scripts\production-db.ps1` (outside Git) unlocks it for one command at a time and writes nothing to disk. It has three commands: `status` (the guard's check, no connection), `run <command>` and `forget`.
   - It was self-tested with a dummy address in a throwaway store: the guard's pass and refusals, no echo of the password, arguments passed intact, the variables cleared, and `forget`.
   - The runbooks say so (PRODUCTION_DEPLOYMENT §3, DEMO_RECOVERY, PRESENTER). The file still works as a fallback.
   - **The operator stored the database password, not the whole address,** and `status` refused it ("not a valid connection URL"); nothing had connected. The tool now builds the address around a bare password: the Production project's session pooler (its host from the E4B logs), user `postgres.<ref>`, port 5432, the password percent-encoded. A dummy password with `@ / ? # % : ' !` in a throwaway store round-trips through the guard. The guard still checks the result, and the runbook's one line now asks for the password.
   - **npm's `--` and flags pass through.** Started with `-File` from Git Bash, the tool's first version refused a bare `--` (its PowerShell parameter block binds every argument that starts with `-`); this stopped the first `list` before anything connected. The tool now reads its arguments verbatim. It was tested with a dummy store, from Git Bash and from PowerShell, through node and through an npm script (`-- plan --manifest=…` arrives intact).

### Gates (2026-12-04)

| Check | Result |
|---|---|
| Lint, typecheck | Pass (the only lint warning is in an untracked scratch file) |
| `npm test` | 245 files: 3,227 passed, 1 skipped |
| `phase-e:intake:build -- --check` | 33 files match |
| Tenant graph check | Matches (`e19c4cec…`: 28 tables, 44 migrations) |
| `npm audit` | 9 entries, all in dev tools (`npm audit --omit=dev`: 0). No package changed in E5A; the 5 new entries come from advisories published since E4B (a third `cross-spawn` advisory, and `glob` under `exceljs`). Recorded in DEPENDENCY_ADVISORIES |
| `test:security` | 14 files, 193 tests |
| `test:phase-e-local` | 4 files, 73 tests (9.7 min): the Northridge rehearsal (34), the library rehearsal (12), the onboarding rehearsal (14) and the new launch lifecycle (13). The first run failed at the archive export (29 tests, one cause: difference 3 above) |
| `test:phase-e-showcase-local` | 13/13 |
| `test:phase-e-showcase-walkthrough` | 7/7 (2.0 min) |
| `test:e2e` | 115 passed, 0 failed, 8 skipped (3.6 min). The 7 new launch tests pass; the skips are `public/photo-formats.spec.ts`, as before. The launch specs left no organization, user or version behind |
| The 0044 preflight and post-check, on the local stack | Post-check PASS (0044; 27 triggers; the six tables with RLS, one read policy and select-only grants; `pilot-1` current; the function grants; G1 to G5). The preflight reports NOT CLEAN there, as it must once 0044 is in |
| Secret patterns in the added lines | No credential, and no Windows user path |
| A clean worktree at `7f9ee6f` (`npm ci`) | `verify:production-config`: 0 fail, 5 pass (0001–0044 contiguous), 3 warnings for values unset in a local shell. The build with the CI placeholder env passes, with `/dashboard/launch`, `/dashboard/launch/[reviewId]/[assetId]` and `/owner/organizations/[organizationId]/launch`. `check:scan-bundle` ok; `npm test` 245 files, 3,227 passed, 1 skipped. The commit adds no carriage return (5 older files, 791, unchanged since `36e51df`) |
| The follow-up commit `c543144` (difference 4; 2026-12-07) | Typecheck and lint pass; `npm test` 245 files, 3,228 passed, 1 skipped; `launch.local.test.ts` 13/13 after `db:reset` (150 s) |

### Staging rollout (2026-12-04 and 2026-12-07)

| UTC | Step | Result |
|---|---|---|
| 2026-12-04 | Read-only preflight | CLEAN: the staging probe row present; latest migrations 0043, 0042, 0041; 24 triggers, none unexpected; no 0044 object yet, and the objects it replaces present; 0 same-organization mismatches (pages, QR links); the backfill would hold 18 drafts in 1 organization and leave 0; the migration role (`postgres`) can read the stored-file records the snapshot needs. `list` and `dry-run`: only 0044 pending |
| 2026-12-07, before 16:25 | The preflight and `dry-run` again (three days later) | Unchanged: CLEAN; only `0044_launch_approval.sql` would be pushed |
| 16:25 | 0044 | Applied with the project's CLI (`--db-url`, redacted), after checking that the file still had the approved SHA-256 and the tree was clean at `7f9ee6f`. Its notice: 18 batch drafts held, 0 left as they are |
| 16:25 | Post-check (read-only) | PASS. Latest 0044; 27 triggers, none unexpected. The six tables have RLS on, one read policy each and select-only grants: no writes for authenticated or the service role, nothing for anon. `pilot-1` current (body SHA-256 `1eeda9e1…`, 951 characters); 18 active holds in 1 organization; no versions or approvals yet. The customer functions are for authenticated only, the operator functions for the service role only, and `launch_hold_active` for anon too; all SECURITY DEFINER. G1 to G5 in place: 2 same-organization keys valid, owner-only QR deletes, the governance rule, the coverage lock, the read backstop. `list`: 0001–0044 on both sides |
| 16:26 | Push | `36e51df..7f9ee6f`; the staging Preview served `7f9ee6f` (`/api/version`) |
| 16:27–16:32 | The launch rehearsal | Below |
| 16:32–16:33 | `smoke:staging` | 29 checks: 28 pass, 0 fail, 1 skipped (the email check the browser cannot observe). The Preview served `7f9ee6f` before and after |

**The launch rehearsal.** It ran on the test organization "Synthetic Rehearsal Rentals (staging test)", using E4B's version-2 drafts, through the real CLI. The customer's side used the API calls the app makes. The logs are in `%USERPROFILE%\Mulemark-Ops-Archive\e5a\staging-logs\`, and the operator scripts beside them in `operator-scripts\`.

| UTC | Step | Result |
|---|---|---|
| 16:27 | State | 18 machines, all held: private, unpublished, no QR row. Batch version 2 applied; its three model groups had no review yet (E4B's were on version 1, before the rollback) |
| 16:27 | Reviews | Big Tex 35SA (8 machines) and Bobcat E20 (4) recorded as `E5A staging rehearsal (assistant)` (fictional data); both manuals were already approved and linked. The Mockwell group (4) waits on the customer's manual |
| 16:28 | `launch --exclude=E20-06` | `v1-3a95caa0`: 11 machines, 7 left out, 11 new tags. Left out: 0401 and 0405 (no model group); 0402, 0403, 0406 and 0407 (the Mockwell manual is not in the package); E20-06 (at the customer's request). The report and email 03 were written; nothing was sent |
| 16:28 | The fictional Administrator | "Casey Example" (`e5a-admin@mulemark-staging.invalid`, customer_admin of the test organization only), invited as the Team page does it. The `/auth/action` link on the staging Preview was accepted with its own token and sent the account to `/auth/set-password`. The password was set and the profile became active; the new password signs in, and was then discarded. As Casey: `v1-3a95caa0` open, 11 machines, intact |
| 16:28 | Ask for changes | Casey asked for E20-02 to show as "Bobcat E20 excavator - Yard 2" (Bobcat group); `v1-3a95caa0` became "changes requested" |
| 16:29 | The correction | The operator renamed E20-02 from "Compact excavator E20", with the service role, as an owner-console edit lands; the machine was still held |
| 16:29 | `launch` again | `v2-4a7746d0` replaces `v1-3a95caa0` (changes requested): 11 machines, 7 left out, 11 new tags, 1 machine changed (E20-02: Name). The report's machine list still showed the planned name: difference 4 |
| 16:30 | Approve | Casey read the `pilot-1` wording as rendered for the version, then approved as "Casey Example, Operations manager": approver kind customer, with the version's hash |
| 16:30 | `release --fail-after=4` | Stopped on purpose after 00101, 00102, 00103 and 00105 (exit 3, "releasing") |
| 16:30 | `release` again | Resumed at 00108; the 4 released machines were not touched again. `v2-4a7746d0` released: 11 released, 0 changed since approval, 0 stopped |
| 16:30 | `tags` | 11 tags in `tags\TEST-v2-4a7746d0\` (an SVG and a PNG each, the manifest as CSV and JSON, a README): artwork ready 11, authorized for manufacture 0 (TEST). Each file decodes to its exact `/t/` URL on the staging Preview. A second run wrote 25 byte-identical files |
| 16:32 | The public side | `/nojs/t/` on the staging Preview for 00101 (`284uf4kw`) and E20-02 (`mx2capvz`): 200, the approved name, no unavailable notice, no scan row written. E20-06 (left out) and 0402 (waiting): held, private, unpublished, no QR row; the anonymous API returns nothing for the machine, its page or its documents |
| 16:32 | State | 11 machines are public, with published pages and exactly one active code each, the same code as on the hold; the 7 held machines have none. `v1-3a95caa0` superseded, `v2-4a7746d0` released; one approval (customer, Casey Example, `pilot-1`). Events: prepared, changes requested (customer), superseded; prepared, approved (customer), release started (twice), 11 machines released, release finished |
| 16:32 | Remove the fictional sign-in | The auth user was deleted, and its profile with it; the approval and the history are kept; a sign-in attempt is refused |

- **Left on staging:** in the test organization, the 11 released fictional machines (public pages, 11 TEST codes), the 7 held ones, both versions, the approval and the history. The fictional Administrator's sign-in is gone.

### Production rollout (2026-12-07)

The database only, as for E4B: no batch ran on Production, and nothing was promoted. Every database step ran through the encrypted store (difference 5); no `.env.production-db.local` existed.

| UTC | Step | Result |
|---|---|---|
| 16:52 | The operator stored the database password, encrypted | `status` refused it at first (the password alone, not a URL), then passed once the tool builds the address (difference 5): the Production session pooler, project `apeiswnkheiwrpvumder`, with the Supabase CA file |
| 16:58 | Read-only preflight | CLEAN: no staging probe row; latest migrations 0043, 0042, 0041; 24 triggers, none unexpected; no 0044 object yet, and the objects it replaces present; 0 same-organization mismatches (pages, QR links); the backfill would hold 0 (no batch on Production); the migration role (`postgres`) can read the stored-file records. 3 organizations, 12 machines, 13 QR links |
| 16:58 | `list`, `dry-run` | 0001–0043 on both sides, 0044 local only; the dry run listed only `0044_launch_approval.sql` |
| 16:59 | Manual dump | `production-schema-20261207T165907Z.sql` (144,575 bytes, `daa21a91…`) and `production-data-20261207T165907Z.sql` (1,912,607 bytes, `92dcd3bd…`), in `%USERPROFILE%\Mulemark-Ops-Archive\db-dumps\`. Checked separately: the hashes match; the schema is 0043's (no launch table or gate); the data holds 3 organizations, 12 machines and 13 QR links, 2,761 rows in 26 tables (2,752 on 2026-12-04; the difference is scans). `pg_dump` gave its usual circular-key warnings for a data-only dump |
| 17:00 | 0044 | A second dry run listed only 0044; the file still had the approved SHA-256, and the tree was clean at `d265727`. `push` applied it (17:00:28–17:00:31). Its notice: 0 batch drafts held, 0 left as they are |
| 17:00 | Post-check (read-only) | PASS, as on staging. Latest 0044; 27 triggers, none unexpected. The six tables have RLS on, one read policy each and select-only grants. `pilot-1` current (body SHA-256 `1eeda9e1…`, 951 characters, the same as staging); 0 holds, versions and approvals. The function grants match staging's. G1 to G5 are in place: 2 same-organization keys valid, owner-only QR deletes, the governance rule, the coverage lock, `public-assets` readable by signed-in users only, and the read backstop |
| 17:00 | The photo bucket, live (G4) | As an anonymous visitor, listing the bucket's root, Northridge's folder and a public photo's folder returns nothing (0, 0, 0; before 0044: 1, 1, 1). The service role still sees the photo. Its public link still loads: 200, `image/webp`, 28,026 bytes, as before. 9 public machines with a cover, as before |
| 17:01 | `list`, `dry-run` | 0001–0044 on both sides; "Remote database is up to date." |
| 17:01–17:02 | The live site, E4A code on the new schema | `smoke:production` 13 pass, 0 fail, 1 skipped (the scan check, never run on Production); health 5/5 on `mulemark.io` and on `qr-asset-tags.vercel.app`, whose conditional code `7gzt4aqc` still shows the unavailable notice. Both hosts serve `ef9808b` (`/api/version`, again at 17:05) |
| 17:02–17:04 | **Rollback archive** | `northridge-production-20261207T170255Z`, verified, manifest `b91aab95…`, under the new graph `e19c4cec…` (28 tables). 11 assets, 11 documents, 12 tags, 1,310 scans, 179 submissions; the five launch tables and both ledger tables empty; 283 objects (49,534,390 bytes); 457 references, 0 missing; `library.json` holds the 4 approved revisions and the 2 files. Moved into `%USERPROFILE%\Mulemark-Ops-Archive\e5a\` and verified again there |
| 17:05 | USB | The package is in `D:\Mulemark Backup\` and verifies on the drive; both dumps are in `D:\Mulemark Backup\e5a\db-dumps\`, and their hashes match |

- **Logs:** `%USERPROFILE%\Mulemark-Ops-Archive\e5a\production-logs\` (00–17); none holds the address. The operator scripts are beside them in `operator-scripts\`.
- **The archive summary** is `docs/phase-e/archives/northridge-production-20261207T170255Z.json`.

### Open, operator-pending

1. **The encrypted Production database password** stays until Phase E's Production database work is finished; then `production-db.ps1 forget` deletes it (the operator's own instruction).
2. **A Production promotion** carries the E5A screens to `mulemark.io`: the operator's call, and needed before a real customer's launch.
3. **The commercial and legal review of the kit's other texts:** unchanged (the scope document keeps its DRAFT mark).
4. **Found, since fixed (as separate tasks):** `activity_log` rows can be edited (fixed by 0045: "`activity_log` append-only" below); deleting a released machine also removes its codes and scan history (fixed by 0046: "Machine deletion guard" below). Both are on staging and Production since 2026-12-07, with 0047: "0045, 0046 and 0047 on staging and Production" below.

### Next command

- **Stop before E5B:** E5B starts only when the operator runs it, never automatically.

## Lint advisories (2026-12-04 to 2026-12-07, done)

E4B left four development-only `npm audit` entries for a separate triage. It ran on the side branch `fix/lint-advisories-2026-12` while E5A was in progress, and joined phase-e after E5A closed. The full record is the 2026-12-04 `minimatch` entry in [DEPENDENCY_ADVISORIES.md](../DEPENDENCY_ADVISORIES.md).

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-04 | The triage prompt: the 14-day rule, the smallest change, a side worktree, no push, and no merge while E5A runs | Pasted by the operator |
| 2026-12-04 | The plan | The approval card |
| 2026-12-04 | Merging into phase-e once E5A is finished | "Yes, after E5A" |

### What changed

- **`package-lock.json`, one entry:** the `minimatch` under `@typescript-eslint/typescript-estree` goes from 11.0.1 to 11.0.8 (published 2026-11-11). This clears GHSA-cf2h-pxjq-68xw (high) and GHSA-c859-jr93-m5j4 (moderate), neither of which applied here. `package.json` is unchanged. Only lint uses this copy, so the website does not change. A low advisory published after the triage, GHSA-3924-r96c-gp9w (11.0.6 to 11.0.9), covers 11.0.8; it does not apply either, and its fix 11.0.10 is eligible from 2026-12-14 19:39 UTC.
- **Not changed:**
  - `cross-spawn` 7.0.6, under `eslint`: three Windows-only advisories, none of which applies. Its fix, 7.1.2, is eligible under the 14-day rule from 2026-12-13 03:57 UTC. 7.1.1 is skipped because it breaks `npm.cmd` and `npx.cmd`, which ESLint spawns.
  - The `exceljs` entries (`uuid`, and the `glob` chain E5A recorded): no fixed `exceljs` exists.
- **Commits:** `67686d2` (the change and its ledger entry), the merge `9440fd7`, and this record.

### Gates (2026-12-07)

On the merged tree, against phase-e at `a36e25a`: lint and typecheck are clean; `npm test` passes 245 files (3,228 tests, 1 skipped); the build's route table and its 19 static media and CSS files are identical; `check:scan-bundle` passes. `npm audit` stays at 9, with `minimatch` down from high to low. The table is in the ledger entry.

### Open, operator-pending

1. **Pushed** on 2026-12-07 with the `activity_log` commits below (`a36e25a..c2153b8`); the staging Preview then served `c2153b8` (`/api/version`).
2. **`cross-spawn` 7.1.2 from 2026-12-13 03:57 UTC, and `minimatch` 11.0.10 from 2026-12-14 19:39 UTC:** one lockfile entry each, so one small change after the later date; then `npx eslint --env-info` on Windows.
3. **The side branch and its worktree** (`mulemark-worktrees\lint-advisories`) can be deleted once phase-e is pushed.

### Next command

- **Stop:** E5B starts only when the operator runs it, never automatically.

## `activity_log` append-only (2026-12-07; 0045 applied on staging and Production)

E5A found that any signed-in member of an organization, staff included, could edit and delete that organization's `activity_log` lines (E5A, "Open, operator-pending" item 4). Migration 0045 makes the table append-only for members. The rules are in [SECURITY_MODEL.md](../SECURITY_MODEL.md) ("Activity log (migration 0045)"), and the ledger's 0045 row has the verify queries.

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-07 | The prompt: a migration 0045 that keeps today's reads and inserts and makes the lines append-only for signed-in users; a survey of every reader and writer and of the Phase E tools; security tests; the docs; nothing applied to staging or Production, and no push | Pasted by the operator |
| 2026-12-07 | The platform owner keeps edit and delete; only members lose them | "Owner may edit and delete" |
| 2026-12-07 | A signed-in line must name the caller as its actor, and the database sets its id and time; service-role writes are unchanged | "Also stop forged rows (Recommended)" |
| 2026-12-07 | The plan | The approval card |

### What changed

- **Migration `0045_activity_log_append_only.sql`** (SHA-256 `1e6ca04b70a5a14860778ac388980d18742a067a570d4e0289d3f2ff9b7bd87a`):
  - 0001's `activity_log_rw` (one policy for every command) gives way to four policies for `authenticated`: `activity_log_select` (unchanged), `activity_log_insert` (own organization, the owner any; the line must name the caller's own profile), and owner-only `activity_log_update` and `activity_log_delete`;
  - privileges, in a local-parity block: all revoked from `anon` and `authenticated`, then SELECT, UPDATE, DELETE and INSERT on the six content columns only to `authenticated`, so the database sets `id` and `created_at`. A member's edit or delete changes 0 rows without an error;
  - no table, column, key, index, trigger (27) or data change; the service role, the table owner and the foreign-key actions are unchanged.
- **Survey:** nothing in the app reads or writes the table, on phase-e or in `ef9808b`. The only writer is the onboarding batch's run lines (`lib/onboarding/batch/apply.ts`, service role, no actor); the only reader is the Phase E audit's count (service role). Archive, reset and restore work as the service role or `postgres`, and the local fixture inserts as `postgres`.
- **Tooling:**
  - `LOCAL_PARITY_MIGRATIONS` lists 0045, so the local harness re-applies its grants after its blanket grant;
  - `FUNCTION_ONLY_MIGRATIONS` lists 0045, so packages under the 0044 graph `e19c4cec…`, including the Production rollback point `northridge-production-20261207T170255Z`, still restore directly;
  - the graph was regenerated: `98663b2b…`, 28 tables, 45 migrations; only its migration list changed.
- **Tests:**
  - `tests/security/rls/activity-log.test.ts`, 8 tests: the catalog and privileges; reads; allowed and refused inserts as admin_a, staff_a, admin_b, the owner and anon; members' edits and deletes change nothing; the owner and the service role keep their powers;
  - with 0001's policy put back on the local stack, 3 of them fail: the catalog, staff_a naming admin_a, and admin_a's edit;
  - `local-stack.test.mjs` and `tenant-graph.test.mjs` were updated.
- **Docs:** SECURITY_MODEL (a new section and the RLS exception), DATA_MODEL (`activity_log`), MIGRATION_LEDGER (the 0045 row: not applied), PRODUCTION_DEPLOYMENT_RUNBOOK (the §1 count; §3, how 0045 goes), DEMO_RECOVERY_RUNBOOK §4 (graph `98663b2b…`, compatible).
- **Commits:** `e023485` (the change), then this record.

### Differences from the plan

1. **PRODUCTION_DEPLOYMENT_RUNBOOK too.** Its §1 count and its §3 state named 0001–0044 only; §3 now says how 0045 goes (no data preflight, the ledger's verify queries, no promotion tied to it).
2. **Two migrations numbered 0045 for a moment.** A parallel session (stopping machine deletes from erasing tag codes and scans) created its own `0045_…` file two minutes after this one, and the local reset refused the duplicate version. The two sessions agreed that this change keeps 0045 and commits first, and that session's migration follows as 0046. Its uncommitted files were in the tree for the gates below; none is in these commits.
3. **The graph test's last check.** A changed graph's compatible list used to hold only its own hash; now that the tracked graph ends in a policy-only migration, it holds two. The test now checks that none of the changed graph's other hashes is one the tracked graph accepts.

### Gates (2026-12-07)

| Check | Result |
|---|---|
| `test:security` | 15 files, 201 tests (193 before; 8 new) |
| `test:phase-e-local` | 4 files, 73 tests (14.8 min, with lint, typecheck, the unit tests and the build running alongside): the Northridge, library, onboarding and launch rehearsals. The archive and restore round trip carries the fixture's activity line, and the onboarding CLI's applies and rollback write their run lines with the service role |
| Tenant graph check | `phase-e:graph:local -- --check`: matches (`98663b2b…`: 28 tables, 45 migrations) |
| Lint, typecheck | Pass (the only lint warning is in an untracked scratch file, as before) |
| `npm test` | 246 files: 3,243 passed, 1 skipped (the parallel session's new test file included) |
| Build | Passes |
| The mutation check | With 0001's `activity_log_rw` put back on the local stack, 3 of the 8 new tests fail; a reset restores 0045 |
| The commit `e023485` | 12 files, 0 carriage returns; the committed migration has the SHA-256 above; no credential and no Windows user path in the added lines |

### Open, operator-pending

1. **Done: 0045 is on staging and Production** since 2026-12-07 (staging by 23:53 UTC, Production 23:57 UTC), in one push with 0046 and 0047: "0045, 0046 and 0047 on staging and Production" below. No promotion was tied to it.
2. **Pushed** on 2026-12-07 on the operator's instruction: `a36e25a..c2153b8`, the lint advisories' three commits and these two. The staging Preview then served `c2153b8` (`/api/version`).
3. **The other E5A finding** (deleting a released machine removes its codes and scans) is fixed by 0046, on staging and Production since 2026-12-07: "Machine deletion guard" below.

### Next command

- **Stop:** E5B starts only when the operator runs it, never automatically.

## Machine deletion guard (2026-12-07; 0046 applied on staging and Production)

E5A found that any signed-in member of an organization, staff included, could delete a machine through the API, and the delete took its QR rows (the printed codes), scans, submissions, renter acknowledgements, rental sessions, tag-request lines, page and documents with it (E5A, "Open, operator-pending" item 4). Migration 0046 lets only an Administrator or the platform owner delete a machine, and an Administrator only one with no history yet. The dashboard offers delete to Administrators only and archive to everyone. The rules are in [SECURITY_MODEL.md](../SECURITY_MODEL.md) ("Machine deletion and history (migration 0046)"), the decision is [DECISIONS.md](DECISIONS.md) §6, and the ledger's 0046 row has the verify queries.

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-07 | The prompt: weigh the options; steer the dashboard's delete toward archiving; keep the owner's deletes, the onboarding batch rollback, organization deletion and the Phase E archive and restore tools working; security tests under `tests/security/rls/`; the docs and the ledger; nothing applied to staging or Production, and no push | Pasted by the operator |
| 2026-12-07 | The plan: only Administrators and the owner delete a machine, and Administrators only one with no history, both as restrictive policies; only the owner deletes a single scan, submission, renter acknowledgement or rental session | The approval card |

### What changed

- **Migration `0046_asset_history_guard.sql`** (SHA-256 `91a98577ac742ede0acc27028c9bd0c7779aa15ed14068c4fb98e5cd03c30f50`):
  - `asset_has_history(machine, organization)`, security definer: true when the machine has, in its own organization, a QR row of any status, a scan, a submission, a renter acknowledgement, a rental session or a tag-request line. A caller who is neither the owner nor an active member of that organization gets true (it fails closed), and anon can't run it;
  - two restrictive delete policies on `assets`: `assets_delete_admin_only` (the owner or an active Administrator) and `assets_delete_without_history` (the owner, or a machine with no history);
  - restrictive owner-only delete policies on `scan_events`, `form_submissions`, `asset_acknowledgements` and `asset_rental_sessions`, as 0044's G2 did for QR rows;
  - `scan_events_asset_id_idx`: the history check and the cascade look scans up by machine, and nothing indexed that;
  - no table, column, key, check, unique index, trigger (27) or data change. The service role, `postgres`, the foreign-key cascades and the owner are unchanged. A refused delete changes 0 rows without an error.
- **Survey:** every delete outside the dashboard runs as the service role or `postgres`: the onboarding batch rollback, the Phase E archive, restore and reset tools, the seeders and the test clean-up. Deleting an organization cascades through foreign keys, which row level security doesn't apply to. None needed a change.
- **App:**
  - `deleteAsset` moved to `lib/assets/delete-actions.ts`, behind `requireCustomerAdmin()`. It reads and deletes within the caller's organization and counts eight kinds of dependants at once, now with acknowledgements, rental sessions and tag requests. When the database refuses, it says "This asset can't be deleted. Archive it instead to keep its history." Archive and restore stay in `lib/assets/actions.ts`, open to staff;
  - `deleteEligibility` (`lib/assets/list.ts`) names the new reasons ("renter acknowledgements", "rental history", "tag requests") in an "a, b and c" list;
  - the asset page: an Administrator sees "Delete permanently" only for an eligible asset, confirmed with "Permanently delete <code>? This cannot be undone.", and the reason otherwise. Staff see Archive or Restore only. The archive wording says what is kept, and the buttons show "Archiving…", "Restoring…" and "Deleting…".
- **Tooling:** `FUNCTION_ONLY_MIGRATIONS` lists 0046, so packages under the 0044 graph `e19c4cec…` and the 0045 graph `98663b2b…` still restore directly, the Production rollback point `northridge-production-20261207T170255Z` included. The graph was regenerated: `e8935c3f…`, 28 tables, 46 migrations; only its migration list changed. `EXPECTED_TRIGGERS` stays 27.
- **Tests:**
  - `tests/security/rls/asset-delete.test.ts`, 21 tests:
    - staff, another organization's members, a suspended organization's Administrator, a disabled user and anon delete nothing;
    - an Administrator deletes a machine with no history, and its page and document go with it, but gets 0 rows for each of six kinds of history, which stays intact;
    - the owner, the service role and an organization's deletion still remove a machine with history;
    - staff and Administrators still archive and restore;
    - single scans, submissions, acknowledgements and rental sessions: members delete nothing, the owner can;
    - the function's answers, its anon refusal and its catalog entry; the six policies and the index;
  - `launch.test.ts`: an Administrator's delete of a held machine still gets MH001; staff's now changes 0 rows, because the admin-only rule refuses first;
  - unit: `lib/assets/delete-actions.test.ts` (new), `list.test.ts`, `actions.test.ts`, `role-enforcement.test.ts` (the new file is admin-only, and `actions.ts` no longer exports a delete), `nav/wiring.test.ts`, `tenant-graph.test.mjs`;
  - E2E: `tests/e2e/admin/asset-lifecycle.spec.ts`, 3 tests, with `createDraftAsset()` in the seed helpers.
- **Docs:** SECURITY_MODEL (a new section, the roles exception, "Untouched by design"), DATA_MODEL ("Retiring an asset"), MIGRATION_LEDGER (the 0046 row: not applied), PRODUCTION_DEPLOYMENT_RUNBOOK (the §1 count; §3, how 0046 goes), DEMO_RECOVERY_RUNBOOK §4, LAUNCH_APPROVAL (§2, §8), SECURITY_TESTING, NAVIGATION_UX_AUDIT and DECISIONS §6.
- **Commit:** one, the change with this record.

### Differences from the plan

1. **Numbered 0046, not 0045.** The `activity_log` session above created its 0045 two minutes earlier. The two sessions agreed that it keeps 0045 and commits first (`e023485`, `c2153b8`), and that this migration follows as 0046 and applies after it.
2. **The graph test's compatible list** now holds three hashes, not two: the tracked graph's own, 0045's `98663b2b…` and 0044's `e19c4cec…`, because 0045 and 0046 are both function-only.
3. **The app's check fails closed.** If any dependant count fails, `deleteAsset` refuses with "Could not check this asset's history. Try again." Before, a failed count was read as zero.

### Gates (2026-12-07)

| Check | Result |
|---|---|
| Lint, typecheck | Pass (the only lint warning is in an untracked scratch file, as before) |
| `npm test` | 246 files: 3,243 passed, 1 skipped |
| Build | Passes |
| `verify:production-config` | 0 failures; 3 warnings about local environment values, as before |
| `test:security` | 16 files, 222 tests (201 before; 21 new) |
| `scripts/lib` tests | 615 passed |
| Tenant graph check | `phase-e:graph:local -- --check`: matches (`e8935c3f…`: 28 tables, 46 migrations) |
| `test:phase-e-local` | 4 files, 73 tests (10.5 min): the Northridge, library, onboarding and launch rehearsals with 0046 applied. The onboarding batch rollback still removes its machines, the archive and restore round trip runs under the new graph, and an Administrator's delete of a held machine still meets MH001 |
| `test:phase-e-showcase-local` | 1 file, 13 tests (2.4 min) |
| E2E | 126 tests: 118 passed, 8 skipped (3.9 min; 115 and 8 at E5A, plus the 3 new), the new `admin/asset-lifecycle` spec, `admin/dashboard-assets`, `launch/launch-review` and `tests/e2e/staff/` included |
| The mutation check | With the six 0046 policies dropped on the local stack, 15 of the 21 new tests fail. Three of them fail because earlier tests could then delete the machines they use. With the policies put back from the migration file, `asset-delete`, `launch` and `catalog` pass (61 tests) |
| The commit | 27 files, 0 carriage returns; the committed migration has the SHA-256 above; no credential and no Windows user path in the added lines |

### Open, operator-pending

1. **Done: 0046 is on staging and Production** since 2026-12-07, after 0045 in the same push: "0045, 0046 and 0047 on staging and Production" below. No fresh archive was needed.
2. **A Production promotion** carries the admin-only delete and the new wording to `mulemark.io`. Until then, with 0046 applied, Production's dashboard says "Could not delete the asset." when the database refuses.
3. **Pushed** on 2026-12-07 on the operator's instruction ("Push both"), with 0047's commit: `c2153b8..2db3bd7`.
4. **Found here, fixed by 0047:** members could still edit scans, renter acknowledgements and the content of submissions through the API, the same kind of gap as `activity_log` was. "History rows guard", below; on staging and Production since 2026-12-07.

### Next command

- **Stop:** E5B starts only when the operator runs it, never automatically.

## History rows guard (2026-12-07; 0047 applied on staging and Production)

Building 0046 showed that any signed-in member of an organization, staff included, could still use the API to rewrite a machine's history (a scan, a renter's acknowledgement, a renter's report, a rental) or add history that never happened ("Machine deletion guard", "Open, operator-pending" item 4). Migration 0047 keeps that history as written: only the platform owner edits or adds a scan or an acknowledgement as a signed-in user; submissions change only their status, and a member adds only staff ones, in their own name; a member starts a rental only as an active one in their own name, changes only an active one and returns it in their own name. The app needed no change. The rules are in [SECURITY_MODEL.md](../SECURITY_MODEL.md) ("History rows (migration 0047)"), the decisions are [DECISIONS.md](DECISIONS.md) §7, and the ledger's 0047 row has the verify queries.

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-07 | Plan the fix for 0046's open item 4 in this session | The wrap-up button "Yes, plan it here" |
| 2026-12-07 | The owner keeps editing scans and acknowledgements through the API; submission details and rental history stay fixed for everyone | The operator's answer "Yes, owner keeps edit" |
| 2026-12-07 | Also stop made-up rows: scans, acknowledgements, "renter" reports and rentals a member types in | The operator's answer "Yes, stop forged rows" |
| 2026-12-07 | The plan: restrictive policies and column privileges, no trigger and no app change; security tests, an E2E spec, the docs; one local commit, not pushed; nothing applied to staging or Production | The approval card |

### What changed

- **Migration `0047_history_rows_guard.sql`** (SHA-256 `df57028a802b899df51f86638dbf79a1be52ed7c8017b0345a233791eaedc854`):
  - scans and acknowledgements: restrictive `*_update_owner_only` and `*_insert_owner_only` rules, so only the platform owner edits or adds one as a signed-in user. The public pages still add them as anon;
  - submissions: `authenticated` updates only `status` (a column privilege), and `form_submissions_insert_staff_only` lets a member add only a staff submission, which the 0028 trigger attributes to them;
  - rentals: `authenticated` inserts only the six columns the app sends, so the database sets the id and times, and updates only the return fields, the renter label and the reference. `asset_rental_sessions_insert_own`: a member's new rental is active and names them as its creator. `asset_rental_sessions_update_open`: members change only an active rental, and a return names the caller;
  - the privileges sit in a local-parity block. No table, column, key, check, index, trigger (27) or data change; reads, anon's inserts, deletes (0046), the service role, `postgres` and the foreign-key actions are unchanged.
- **Survey:** the signed-in writes are status triage (`lib/submissions/actions.ts`), **Mark rented** and **Mark returned** (`lib/rentals/actions.ts`) and the SECURITY INVOKER functions `mark_return_and_resolve`, `complete_staff_return` and `start_outbound_rental`; all of them fit. Scans, acknowledgements and renters' submissions come only from the public pages, through the anon client that never carries a session (`lib/supabase/public.ts`), so a signed-in visitor still records them. Every other writer (the seeders, the onboarding batch, the Phase E tools, the presenter reset, test clean-up) is the service role or `postgres`. The code Production serves (`ef9808b`) makes the same writes, so no promotion is tied to 0047.
- **App:** no change.
- **Tooling:** `LOCAL_PARITY_MIGRATIONS` and `FUNCTION_ONLY_MIGRATIONS` list 0047. The graph was regenerated: `e715b962…`, 28 tables, 47 migrations; only its migration list changed, so packages under `e8935c3f…`, `98663b2b…` and `e19c4cec…`, the Production rollback point `northridge-production-20261207T170255Z` included, still restore directly. `EXPECTED_TRIGGERS` stays 27.
- **Tests:**
  - `tests/security/rls/history-rows.test.ts`, 13 tests, on machines of its own:
    - members' edits of a scan, an acknowledgement or a returned rental change 0 rows and leave them intact; the owner's change 1;
    - members and the owner change a submission's status, but not its words, contact details, photos, form type, origin, author, rental link, time, machine or template (42501, row intact);
    - nobody changes a rental's start, machine, creator, organization or record time; a return naming someone else is refused; the renter label still changes on an active rental, and the owner corrects a returned one;
    - members can't add a scan, an acknowledgement, a renter-origin submission or a rental that is returned, backdated, has a return time or names someone else; anon and the owner still add scans, acknowledgements and submissions; a member's staff submission names them even when it names someone else;
    - the app's own start and close, `start_outbound_rental`, then `complete_staff_return`, and `mark_return_and_resolve` as staff; the service role edits anything;
    - the seven rules and the column privileges in the catalog;
  - `scripts/lib/local-stack.test.mjs` (the sixth parity block) and `tenant-graph.test.mjs` (four compatible hashes);
  - E2E: `tests/e2e/staff/rental-session.spec.ts` (new, `@critical`): staff mark a machine rented from the Assets list, then returned, each recorded in their own name. The seed helpers gain `readRentalSessions()` and export `profileIdByEmail()`.
- **Docs:** SECURITY_MODEL (a new section; the 0032 and 0046 notes), DATA_MODEL, MIGRATION_LEDGER (the 0047 row: not applied), PRODUCTION_DEPLOYMENT_RUNBOOK (the §1 count; §3, how 0047 goes), SECURITY_TESTING, E2E_TESTING, DEMO_RECOVERY_RUNBOOK §4, LAUNCH_APPROVAL (the archives line) and DECISIONS §7; in this log, 0046's open items 3 and 4.
- **Commit:** one, the change with this record.

### Differences from the plan

1. **Two machines for the three flows.** `complete_staff_return` closes the rental that `start_outbound_rental` opened, so `mark_return_and_resolve` runs on a second machine with its own active rental and a renter's return.
2. **More refusals checked than planned:** a rental's organization and record time, and a new rental carrying a return time.
3. **Two more docs:** E2E_TESTING (the staff specs) and LAUNCH_APPROVAL (its archives line) name 0047.

### Gates (2026-12-07)

| Check | Result |
|---|---|
| Lint, typecheck | Pass (the only lint warning is in the untracked scratch file `qa-artifacts/focus-gap/playwright.config.ts`, as before) |
| `npm test` | 246 files: 3,243 passed, 1 skipped (the new parity and graph checks sit in existing tests) |
| Build | Passes |
| `verify:production-config` | 0 failures, migrations 0001–0047 contiguous; 3 warnings about local environment values, as before |
| `test:security` | 17 files, 235 tests (222 before; 13 new) |
| Tenant graph check | `phase-e:graph:local -- --check`: matches (`e715b962…`: 28 tables, 47 migrations) |
| `test:phase-e-local` | 4 files, 73 tests (12.5 min) with 0047 applied: the Northridge, library, onboarding and launch rehearsals, their archive and restore round trips under the new graph included |
| `test:phase-e-showcase-local` | 1 file, 13 tests (2.9 min); the showcase completes a staff return and resolves it as a signed-in Administrator |
| E2E | 127 tests: 119 passed, 8 skipped (3.7 min; 118 and 8 at 0046, plus the new spec), no retries. `tests/e2e/staff/` included: outbound creates, attaches and is blocked; the new rental spec; both staff returns |
| The mutation check | With the seven 0047 rules dropped and the table-level grants put back (0047 taken out of the local parity list for the run), 9 of the 13 new tests fail; the 4 that pass are the legitimate writes (the app's close, the outbound and return functions, mark returned and resolve, the service role). With the parity list restored (byte-identical) and the database reset, all 13 pass |
| The commit | 19 files, 0 carriage returns; the committed migration has the SHA-256 above; no credential and no Windows user path in the added lines |

### Open, operator-pending

1. **Done: 0047 is on staging and Production** since 2026-12-07, after 0045 and 0046 in the same push: "0045, 0046 and 0047 on staging and Production" below. No promotion and no fresh archive were needed.
2. **Pushed** on 2026-12-07 on the operator's instruction ("Push both"), with 0046's commit (`a255920`): `c2153b8..2db3bd7`.

### Next command

- **Stop:** E5B starts only when the operator runs it, never automatically.

## 0045, 0046 and 0047 on staging and Production (2026-12-07)

The migrations from "`activity_log` append-only", "Machine deletion guard" and "History rows guard" (above) went to staging, then Production, in one push per target, in that order. Nothing else changed: no code was promoted (Production still serves `ef9808b`, which fits all three), no batch ran, and no fresh archive was needed, because the three change only the tenant graph's migration list (the rollback point stays `northridge-production-20261207T170255Z`).

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-07 | Apply 0045 and 0046 | "apply 0045 and 0046" |
| 2026-12-07 | Add 0047 to the rollout, which the first plan left out | The plan card's answer: "Apply 0047 as well." |
| 2026-12-07 | The plan, which approves exactly these three files, on staging and then Production: 0045 `1e6ca04b70a5a14860778ac388980d18742a067a570d4e0289d3f2ff9b7bd87a`, 0046 `91a98577ac742ede0acc27028c9bd0c7779aa15ed14068c4fb98e5cd03c30f50`, 0047 `df57028a802b899df51f86638dbf79a1be52ed7c8017b0345a233791eaedc854` | The approval card |
| 2026-12-07 | The staging push, run by the operator in their own PowerShell window (difference 1) | "Done, I ran it" |

### How it ran

- **From the main checkout:** phase-e at `2db3bd7`, clean and the same as `origin`, through the documented commands: `npm.cmd run db:staging -- …`, and for Production `production-db.ps1 run npm.cmd run db:production -- …` (the encrypted store). No worktree; the local stack was not touched.
- **Operator scripts outside Git**, in `%USERPROFILE%\Mulemark-Ops-Archive\0045-0047\operator-scripts\`. They run SELECTs only, in a read-only transaction that is rolled back, through the reset tools' guard, and never print the address:
  - `check-0045-0047.mjs <repo> staging|production pre|post` reports the target's identity, the latest migrations, the trigger catalog and the counts. **pre** is CLEAN when the latest migration is 0044, `activity_log_rw` is the table's only policy, none of the three migrations' objects exist yet, the helpers they use do, and `authenticated` still has the table-wide grants they replace. **post** is PASS when the latest migration is 0047, the policies, rules, function, index, privileges and column privileges are as the three migrations set them, and the three ledger rows' verify queries, run verbatim, give their expected results;
  - `dump-check.mjs` re-hashes both dump files, confirms the schema dump is 0044's and counts the rows per table in the data dump.
- **Logs:** `0045-0047\staging-logs\` (01–10) and `0045-0047\production-logs\` (01–16); none holds the address.

### Staging (2026-12-07)

| UTC | Step | Result |
|---|---|---|
| 23:37 | Read-only preflight | CLEAN: the staging probe row present; latest migrations 0044, 0043, 0042; 27 triggers, none unexpected; `activity_log_rw` the only policy; no 0045–0047 object yet. Counts: 4 organizations, 28 machines, 22 QR rows, 6 activity lines, 952 scans, 292 submissions, 93 rentals, 55 acknowledgements |
| 23:37 | `list`, `dry-run` | 0001–0044 on both sides, 0045–0047 local only; the dry run listed exactly the three |
| 23:37 | The SHA-256s on disk | The three approved hashes; the tree clean at `2db3bd7`; no carriage return in any of the files |
| by 23:53 | `push` | Run by the operator (difference 1) |
| 23:53 | Post-check (read-only) | PASS: latest 0047; the four `activity_log` policies, for `authenticated`, and 0045's privileges; for 0046, the six rules, `asset_has_history` (security definer, `search_path=public`, not executable by anon) and a valid `scan_events_asset_id_idx`; for 0047, the seven rules and the column privileges; the three ledger rows' verify queries as expected; 27 triggers; the counts unchanged |
| 23:53 | `list`, `dry-run` | 0001–0047 on both sides; "Remote database is up to date." |
| 23:53 | The staging Preview's `/api/version` | `2db3bd7` |
| 23:53–23:54 | `smoke:staging` | 29 checks: 28 pass, 0 fail, 1 skipped, as before |

### Production (2026-12-07, outside the 13:00–15:00 UTC digest window)

| UTC | Step | Result |
|---|---|---|
| 23:54 | `production-db.ps1 status` | Valid: the Production session pooler, project `apeiswnkheiwrpvumder`, with the Supabase CA file |
| 23:54 | Read-only preflight | CLEAN: no staging probe row; latest migrations 0044, 0043, 0042; 27 triggers, none unexpected; `activity_log_rw` the only policy; no 0045–0047 object yet. Counts: 3 organizations, 12 machines, 13 QR rows, 0 activity lines, 1,722 scans, 283 submissions, 97 rentals, 55 acknowledgements |
| 23:55 | `list`, `dry-run` | 0001–0044 on both sides, 0045–0047 local only, no remote-only version; the dry run listed exactly the three |
| 23:55 | Manual dump | `production-schema-20261207T235529Z.sql` (223,368 bytes, `6d89cb78…`) and `production-data-20261207T235529Z.sql` (1,915,697 bytes, `abfbde5f…`), in `%USERPROFILE%\Mulemark-Ops-Archive\db-dumps\` |
| 23:55 | `dump-check.mjs` | PASS: both hashes match; the schema is 0044's (`activity_log_rw` and `launch_holds` present, no 0045–0047 object); the data holds 27 tables and 2,765 rows (3 organizations, 12 machines, 13 QR rows, 0 activity lines, 1,722 scans) |
| 23:57 | The SHA-256s on disk, and a second `dry-run` | The three approved hashes; the tree clean at `2db3bd7`; exactly the three pending |
| 23:57 | `push` | Applied 0045, 0046 and 0047 (23:57:37–23:57:40); "Finished supabase db push." |
| 23:57 | Post-check (read-only) | PASS, as on staging; the counts unchanged |
| 23:58 | `list`, `dry-run` | 0001–0047 on both sides; "Remote database is up to date." |
| 23:58 | `smoke:production`, from the `ack-card-fits-screen` worktree (no smoke env file) | 14 checks: 13 pass, 0 fail, 1 skipped (the scan check, never run on Production) |
| 23:59 | `phase-e:health:production` | 5/5 on `mulemark.io` and on `qr-asset-tags.vercel.app` (scan-free `/nojs/t/`); on the alias host the conditional code `7gzt4aqc` still shows the unavailable notice |
| 23:59 | `/api/version` | Both hosts serve `ef9808b` |
| 23:59 | The post-check again, after the live checks | PASS; the counts unchanged (1,722 scans) |
| 23:59 | USB | Both dumps are in `D:\Mulemark Backup\0045-0047\db-dumps\`, and their hashes match |

### Differences from the plan

1. **The operator ran the staging push.** The safety check stopped this session's `npm.cmd run db:staging -- push` before it ran, so the operator ran the same command in their own PowerShell window ("Done, I ran it"). The Production push ran from this session, through the encrypted store.
2. **The check script was tried on the local stack first** (at 0047): post PASS, and pre not CLEAN, as expected. That run showed the ledger's multi-column verify queries merging columns that share a name; the script has read them as arrays since, before any remote step.
3. **One more read-only post-check on Production**, after the live checks, to confirm that the smoke and health runs wrote nothing.

### Open, operator-pending

1. **Push this record.** It is one local commit ahead of `origin`; pushing needs the operator's own approval.
2. **A Production promotion** carries the E5A screens, and the admin-only delete with its wording, to `mulemark.io`: the operator's call (E5A item 2; "Machine deletion guard" item 2).
3. **The encrypted Production database password** stays until Phase E's Production database work is finished; then `production-db.ps1 forget` deletes it (E5A item 1).

### Next command

- **Stop:** E5B starts only when the operator runs it, never automatically.

## E5B — the concierge service, rehearsed and measured (2026-12-09, done; no migration)

**What it is:** the done-for-you onboarding service, run end to end through the real commands, from the customer's list to the tag files, on this PC's local database.
- **The rehearsal:** synthetic batches of 25, 100 and 250 machines, each with high model reuse and with high variety, plus a messy 25-machine batch. The times are measured.
- **New:**
  - `status`, which names a batch's stage, who owns the next step and the draft to send;
  - a run log for every command;
  - the go-live email and the tag order, written by `release` and `tags`;
  - kit 2.1, so the files match the tools.
- **The routine** is [ONBOARDING_OPERATIONS_RUNBOOK.md](../ONBOARDING_OPERATIONS_RUNBOOK.md), and the measurements are in [E5B_REHEARSAL.md](E5B_REHEARSAL.md).
- **Untouched:** no database change, no app screen change, and no staging or Production write.

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-09 | The E5B prompt ("Rehearse the three-day concierge service and finalize the kit") | Pasted by the operator |
| 2026-12-09 | Promotion waits until Phase E is done | "We can promote once the entire Phase E is done, unless there is reason to do so sooner." |
| 2026-12-09 | Push `cc63620` (the 0045–0047 record) with E5B, at its end | "I'm ok sticking with a push at the end of E5B" |
| 2026-12-09 | The E5B plan, with its defaults D1–D7 unchanged | The approval card |

**The defaults D1–D7:**
- **D1:** the customer's Administrator sets the notification address.
- **D2:** the call sheet's dates and minutes are retired.
- **D3:** support hours are no longer collected.
- **D4:** the ZIPs are kept out of Git; their hashes are committed.
- **D5:** who attaches the tags stays open.
- **D6:** "we answer on business days (Pacific Time); Mulemark is not an emergency service".
- **D7:** no staging run.

### What was built

**Commit 1 `436d35f`** (`feat(onboarding): batch status, run log and go-live drafts from release`). The rehearsal was measured on it, from a clean tree.
- **The batch tool:**
  - `status` (`lib/onboarding/batch/status.ts`): the twelve stages, read-only, with stages 1–4 working from the batch folder alone;
  - the run log (`scripts/lib/run-log.mjs`): one line per command in `check\run-log.jsonl`;
  - `time`'s new activities, and the report's "Time and dates" section;
  - `release` writes email 04 (`lib/onboarding/batch/emails.ts`) and copies the go-live sheets;
  - `tags` writes the version's tag order and the batch's verification sheet;
  - the first-subset rule (`asOfPlan`, finding 1 in E5B_REHEARSAL).
- **Kit 2.1:**
  - field mapping 1.2.0;
  - emails 02-received and 05;
  - three new one-page sheets;
  - the tag order, the verification sheet, the baseline sheet and its queries;
  - two byte-reproducible ZIPs, with their hashes in `ARCHIVES.sha256`;
  - the Office guard for the QA scripts;
  - the visual QA in [intake/QA.md](intake/QA.md).
- **The rehearsal suite:** `tests/phase-e-concierge/rehearsal.local.test.ts` (`npm run test:phase-e-concierge`), and the generator's `--concierge` batch.

**The cold read's fixes**, each on its own commit (E5B_REHEARSAL §5):
- **`fdbeee6`** (`fix(onboarding): cold-read friction in status, time and the batch reports`):
  - dates in Pacific Time;
  - `time` before the organization exists;
  - stage 5 moves on after a clear preflight, and stage 9 puts `tags` first;
  - the template-text item shown as accepted at the group review;
  - the launch report lists the notes the customer sees.
- **`35d03f9`** (`fix(onboarding): cold-read friction in review, update, email 03 and status`):
  - `review` shows each group's review for the plan, and how many are done;
  - a field a batch doesn't update is refused;
  - email 03 for a later version says what's different;
  - `status` follows the work after a change request;
  - `report.html` names the package version and shows the hours waiting on the customer.
- **`829ac8a`** (`fix(onboarding): a version after a release follows it; live machines stay live`): found by re-running the messy batch on `35d03f9` (E5B_REHEARSAL, finding 9).
- **`a4f64b6`** (`fix(onboarding): status asks for answers in the workbook, not the reply in inbox`): the check flags an email saved at the top of `inbox\`.

**Commit 2** (`docs(onboarding): validate concierge launch operating system`):
- **New:** the operations runbook and E5B_REHEARSAL, with the cold read's answers: whom to invite, Day 2's checks and their failure paths, what can change after a change request and who changes it, the counters, and `prepared.json`.
- **Updated:**
  - BATCH_QUICK_GUIDE and both kit READMEs, for kit 2.1;
  - WALKTHROUGH, marked historical;
  - ONBOARDING_RUNBOOK §3, marked superseded;
  - LAUNCH_APPROVAL (§3 commands and §7 tag order) and PRODUCTION_DEPLOYMENT_RUNBOOK §6.1: the tag order is now written by `tags`, with no paste step;
  - ONBOARDING_BATCH: `status`, the run log and the first-subset rule;
  - PHASE_E_PLAN's status, brought up to date from E4A;
  - DEPENDENCY_ADVISORIES;
  - the kit, rebuilt because its internal ZIP carries the READMEs, the guide and the runbook.

### The measured rehearsal

**The run:** `npm run test:phase-e-concierge` at `436d35f`, from a clean tree, finished 2026-12-10 00:34 UTC (2026-12-09 in Pacific Time), on Node 24.16.0 with the local Supabase stack. 29 tests passed in 30.8 minutes. Its JSON is `qa-artifacts/onboarding/concierge/rehearsal.json` (ignored by Git), and E5B_REHEARSAL §2's tables are generated from it.

| Run | Machines | Model groups | Machine time, all commands | Start to finish | Review calls (median) |
|---|---:|---:|---:|---:|---:|
| 25 messy | 25 | 10 | 138 s | 2.8 min | 18 (4.2 s) |
| 25 reuse | 25 | 3 | 58 s | 1.1 min | 3 (3.6 s) |
| 25 many | 25 | 10 | 91 s | 1.8 min | 10 (4.4 s) |
| 100 reuse | 100 | 6 | 99 s | 1.9 min | 6 (4.3 s) |
| 100 many | 100 | 40 | 222 s | 4.3 min | 40 (4.2 s) |
| 250 reuse | 250 | 10 | 164 s | 3.0 min | 10 (4.1 s) |
| 250 many | 250 | 100 | 532 s | 10.3 min | 100 (4.2 s) |

- **Correct in every run:**
  - each released machine that wants a tag has exactly one code, and a held machine none;
  - every decoded tag file matches its exact URL, and every sampled code resolves to its machine;
  - no machine, code or file twice after any forced stop.
- **The first subset:** only the 250-machine, 100-model run didn't fit Days 1–2 (800 estimated minutes against 720). Version 1 held 230 machines in 90 groups; version 2 held the other 20.
- **The messy batch:**
  - 6, then 2, then 0 customer questions, over 2 questions-email versions;
  - the group review caught the wrong manual and the dead link (2 of 10 groups);
  - 2 plan versions and 2 launch versions;
  - the machine changed after approval was held, then went into version 2;
  - `status` named the expected stage at all 20 checkpoints.

### Gates

| Check | Result |
|---|---|
| Lint, typecheck | 0 errors; 1 warning, in an untracked scratch file |
| `npm test` | 252 files: 3,307 passed, 1 skipped (commit 1); 253 files: 3,319 passed, 1 skipped (at `a4f64b6`) |
| `npm run build` | Compiles |
| `phase-e:intake:build -- --check` | 45 generated files and both archive hashes match (commit 1); again after commit 2's rebuild: 45 generated files and both archive hashes match |
| `test:phase-e-local` | 4 files, 74 tests, all passed (11.6 min) |
| `test:phase-e-concierge` | 1 file, 29 tests, all passed (30.8 min after `db:reset`), at `436d35f` from a clean tree |
| `npm audit` | 10 entries, all dev-only (`--omit=dev`: 0). The new one, `unzipper` under `exceljs`, isn't reachable ([DEPENDENCY_ADVISORIES.md](../DEPENDENCY_ADVISORIES.md), 2026-12-09) |
| Security suite and browser tests | Not run, as planned: no app or database change. E5C runs both in full |

### Differences from the plan

1. **Kit 2.1 went into commit 1, not commit 2.** The rehearsal runs the kit's own code (`onboard:check` writes the questions and received emails and proposes the first subset), so the measured commit had to include it. Commit 2 holds the documents only, plus the kit rebuilt for its READMEs and the runbook.
2. **The first-subset rule (`asOfPlan`) is new.** The 250-machine, 100-model run found that the rest of a batch could not be applied after its first subset went live. It is fixed in commit 1 and verified end to end (E5B_REHEARSAL, finding 1).
3. **`review` still takes one group per call.** The several-at-once option was conditional on the 250-machine run showing the wait matters. It measured about 4 seconds per call (median 4.2 s), against about 8 minutes of checking per group, so it wasn't built.
4. **`npm audit` is 10, not 9:** a new advisory (`unzipper`, under `exceljs`) was published since E5A. It isn't reachable, and no dependency changed.
5. **Two limits found and reported, not changed:**
   - **The customer's page-check time:** the kit's "20–30 minutes" holds for about 10–15 models (finding 6). The runbook says what to tell a customer with more, and the wording goes to the commercial review.
   - **A load timeout in `batch-guard.test.mjs`:** it hit its 10-second limit once, during a 22-file run. It takes 0.1 s alone and passed on the rerun.
6. **The cold read found more than expected, so its fixes took their own commits.**
   - A fresh agent ran a messy batch to stage 10 from the documents alone. It got stuck twice: on red items it couldn't clear, and on a change request no documented route could make.
   - Its findings were fixed in four commits (`fdbeee6`, `35d03f9`, `829ac8a`, `a4f64b6`), and the documents in commit 2.
   - The messy batch was re-run after each fix, as a check only (E5B_REHEARSAL §5). The re-run on `35d03f9` found finding 9. The measured tables stay those of `436d35f`.

### Open, operator-pending

1. **The commercial and legal review** of the DRAFT wording. It now includes the customer's time ("1–2 hours", "20–30 minutes") for fleets with many models, and email 03's new lines: what a later version changes, and the notifications ask.
2. **Who attaches the tags**, and the tag maker and specification (runbook §7).
3. **Five decisions E5B reported but didn't make** (E5B_REHEARSAL, findings 2–4, 8 and 9):
   - whether one invalid contact email should stop the whole batch;
   - whether a group's review should carry forward to a new plan when its content is unchanged;
   - whether to check manual links automatically;
   - whether Mulemark should be able to change a drafted page itself (an owner-console editor, or a batch that replaces content). Today only the customer can, in the app;
   - the app's review page lists the machines already live as "Removed" in a version that follows a partly released one (an app change).

   **Answered 2026-12-11** (next section): page editing and the review page built, carried reviews built, the invalid contact accepted for now, link checks not decided. Who attaches the tags: the customer.
4. **A Production promotion**, once Phase E is done (the operator's decision, 2026-12-09).
5. **The encrypted Production database password** stays until E5C decides; then `production-db.ps1 forget`.
6. **Dependencies:** `cross-spawn` 7.1.2 and `minimatch` 11.0.10, in one change after 2026-12-14 19:39 UTC (DEPENDENCY_ADVISORIES).

### Next command

- **Stop:** E5C starts only when the operator runs it, never automatically.

## After E5B — page editing, the review page, carried reviews and the tag decision (2026-12-11, done; no migration)

**What it is:** the operator's answers to the E5B report, built in one round.
- **Mulemark can edit a customer's page** once it's drafted or live, on the customer's instruction, in the owner console (E5B finding 8).
- **The app's review page** shows the machines a released version put live as staying live, not as "Removed" (finding 9).
- **A new plan keeps a group's review** when nothing in that group changed (finding 4).
- **The customer attaches the tags** unless their agreement says Mulemark does (D5, closed).
- **Accepted for now:** one invalid contact email stops the whole import (finding 3).
- **Untouched:** no database change, and no staging or Production write. Production stays on `ef9808b` until Phase E is done.

### Approvals

| When | What | How |
|---|---|---|
| 2026-12-11 | Mulemark edits a page once it's drafted | "Yes, I want Mulemark to be able to edit a page once it's drafted. While I don't want to have to do it for a customer normally, I do need to have the ability." |
| 2026-12-11 | Fix the review page now, not later | "Why would we leave this to a later stage if we know there is a problem now?" |
| 2026-12-11 | One invalid contact stopping the import | "Ok, but that is what it is for now." |
| 2026-12-11 | Who attaches the tags | "I'm going to say that the customer will put tags on 95% of the time." |
| 2026-12-11 | Carried reviews, added to the round | On the plan card: "Carry a group's review forward when nothing in that group changed (finding 4). Add that to this round of fixes." |
| 2026-12-11 | The revised plan, with the defaults P1–P5 unchanged | The approval card |

**The defaults P1–P5** ([DECISIONS.md §8](DECISIONS.md#8-after-e5b-decided-2026-12-11)):
- **P1:** every Mulemark save needs the customer's instruction and is logged.
- **P2:** the editor never publishes or unpublishes.
- **P3:** a live page changes at once.
- **P4:** the showcase organization can't be edited.
- **P5:** the facts from the customer's list (name, unit number, category, make, model, serial number, year, support contact) aren't in the editor; they change through the workbook and the batch.

### What was built

**Commit 1 `b5d6523`** (`fix(launch): machines already live stay live on the review page`):
- `lib/launch/diff.ts` reports a machine that the previous version released, and the new one leaves out, as `live` instead of `removed`.
- The review page, for the customer and the owner, shows one line for them ("23 machines that version 1 put live stay live. This version doesn't change them."), then the real changes.
- The batch tool counts them from the same diff, so email 03 and the launch report no longer explain the page.
- Tests: the diff and view unit tests, a browser test in `tests/e2e/launch/launch-review.spec.ts`, the email and report tests, and the messy rehearsal's email 03 line.

**Commit 2 `fc2f618`** (`feat(owner): Mulemark edits a machine's page on the customer's instruction`):
- A **Machines** tab under each organization in the owner console: every machine with its state, a filter, a preview and an editor. The draft preview that `report.html` links to has an Edit link too.
- The editor changes the page text, the photo and return checklist, and the documents. Every save needs the customer's instruction and writes one `owner.page_edited` activity line, and the edit page lists them ([SECURITY_MODEL.md](../SECURITY_MODEL.md), "The owner's page edits").
- The customer's actions keep their behaviour: their bodies moved into shared cores that take the organization.
- Tests: `lib/owner/page-edit-actions.test.ts` (32 tests), with a mutation check (without the owner check, 8 of them fail; without the organization filter, 7), and the browser test `tests/e2e/owner/page-edit.spec.ts`.

**Commit 3 `6f37fd9`** (`feat(onboarding): the customer attaches the tags unless agreed otherwise`):
- The workbook's tag installer is Customer or Mulemark. A blank, or an older workbook's "Not decided", reads as Customer. `status` and the tag order say the customer.
- The kit's one-pager, tag-install sheet, scope sheet and email 04 speak to the customer's team. Kit 2.1 was rebuilt and the changed pages looked at ([intake/QA.md](intake/QA.md)).

**Commit 4 `bf6c1bc`** (`feat(onboarding): a group's review carries forward when nothing in it changed`):
- `lib/onboarding/batch/carry.ts`: a review stores the group's fingerprint. `apply` of a new plan carries the newest earlier review from the same intake batch when it matches ([ONBOARDING_BATCH.md §7](ONBOARDING_BATCH.md#7-qa-and-review)).
- `apply` prints what it carried, what to review again and what isn't reviewed yet. `review`, `report.html`, the launch report, the owner's launch page and `status` show a carried review.
- Tests: 17 unit tests in `carry.test.ts`, with two mutation checks (with the rolled-back filter removed, or with every machine field counted, a test fails), and the messy rehearsal's Day 2.

**Commit 5** (`docs(phase-e): page editing, the review-page fix, carried reviews and the tag decision`):
- The runbook's Day 2 and §5, BATCH_QUICK_GUIDE and the internal README: the owner console's editor, on the customer's instruction, and carried reviews.
- ONBOARDING_BATCH (the `review` row, §7 and §8), LAUNCH_APPROVAL, DECISIONS §8, SECURITY_MODEL, E5B_REHEARSAL (findings 3, 4, 8 and 9, F-z, a re-run row) and intake/QA.md.
- `plan`'s `--update` refusal and `status`'s change-request step name the owner console too.
- The kit rebuilt, since its internal ZIP carries the runbook and guides (`ARCHIVES.sha256`: the internal hash changed, the customer one didn't).

### The messy run on carried reviews

The messy 25-machine scenario at `bf6c1bc` passed (5 tests, 298 s). It's a check: E5B_REHEARSAL §2's tables stay those of `436d35f`.

| | E5B (`436d35f`) | `bf6c1bc` |
|---|---:|---:|
| Plan v1: groups reviewed, and caught | 8 and 2 | 8 and 2 |
| Plan v2: reviews carried | 0 | 8 |
| Plan v2: groups reviewed | 10 | 2 |
| Plan v2: time in review calls | 46.3 s | 9.7 s |

- `apply` of plan v2 printed "Carried 8 group reviews from plan v1 (nothing in those groups changed)." and listed the 2 corrected groups as not reviewed yet.
- Every command ran slower in this run than at E5B, including ones the change doesn't touch (preflight 8.9 s against 4.9 s, the first launch 8.7 s against 3.6 s). So compare the calls: 2 against 10.
- The saving that matters is the checking: about 8 minutes a group (E5B), so about an hour on this batch.

### Gates

| Check | Result |
|---|---|
| Lint, typecheck | 0 errors; 1 warning, in the gitignored `qa-artifacts/focus-gap` |
| `npm test` | 257 files: 3,382 passed, 1 skipped. One run in between, started right after the kit's rebuild, timed out 4 tests that scan or hash many files (5 s limit). Alone they pass in 1.3 s, and the next full run passed |
| `npm run build` | Compiles |
| `test:security` | 17 files, 235 tests, all passed (after `db:reset`). No policy changed |
| Browser tests (all, no retries) | 129 passed, 8 skipped (4.0 min), including the new owner-editor and review-page tests |
| `test:phase-e-local` | 4 files, 74 tests, all passed (13.8 min) |
| The messy concierge scenario, on the final tree | 5 passed (237 s): 8 reviews carried and 2 groups reviewed again. `rehearsal.json` restored to the E5B measurement afterwards |
| `phase-e:intake:build -- --check` | 45 generated files and both archive hashes match, after each rebuild |
| `npm audit` | 10 entries, all dev-only (`--omit=dev`: 0). Unchanged; no dependency changed |

### Differences from the plan

1. **"Not reviewed yet" is a third list.** The plan's example had only "Review again". A group whose plan v1 review caught a problem was never reviewed, so there is nothing to carry or compare: `apply` lists it as not reviewed yet. Found by the messy rehearsal.
2. **The manual is a new revision row.** The plan expected an unchanged file to be the same stored revision. A new package gives it a new date, so it's a new row. `apply` approves it in the original reviewer's name, with a "Carried from plan vN" note, so it still links on the same `apply`.
3. **The fingerprint covers a little more than the plan listed:** the model's make, model and configuration, and the manual's rights basis. A machine that went live since counts as unchanged.
4. **Two more texts changed:** `plan`'s `--update` refusal and `status`'s change-request step now name the owner console.
5. **The kit was rebuilt twice:** for the tag decision (commit 3) and for the runbook and guides (commit 5).

### Open, operator-pending

1. **The commercial and legal review** of the DRAFT wording. Besides E5B's items (the customer's time, email 03's new lines), it now includes the tag lines: "plus putting tags on", "You put the tags on, with our guide, unless agreed otherwise", and email 04's line.
2. **Link checks** (E5B finding 2): not decided. Checking manual links automatically stays a non-goal unless the operator says otherwise.
3. **The tag maker and specification** (runbook §7).
4. **A Production promotion**, once Phase E is done.
5. **The encrypted Production database password** stays until E5C decides; then `production-db.ps1 forget`.
6. **Dependencies:** `cross-spawn` 7.1.2 and `minimatch` 11.0.10, in one change after 2026-12-14 19:39 UTC (DEPENDENCY_ADVISORIES).
7. *Optional:* try the editor on the staging Preview after the push.

### Next command

- **Stop:** E5C starts only when the operator runs it, never automatically.
