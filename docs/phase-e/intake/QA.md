# Onboarding kit QA (kit 2.1, 2026-12-09)

Kit 2.1, field mapping 1.2.0. It replaced kit 2.0 on 2026-12-09 (Phase E5B). The 2.0 QA record is in Git history at `9c35796`.

Every result below was produced on this machine with:
- Microsoft 365 Word and Excel (16.0);
- Chromium, through Playwright, for the kit's PDFs;
- the Windows PDF renderer for page images.

Page images stay in the gitignored `qa-artifacts/intake/v2.1/`.

**The operator's own Word and Excel were never touched.** Since E5B, every QA script goes through `qa/office-session.ps1`:
- it notes the Word and Excel processes already running and leaves them alone;
- it starts its own hidden copy and works only on copies of the files;
- it never closes a document it didn't open, and changes no Office setting;
- it quits only its own copy.

During this QA the operator's Word stayed open the whole time and was left alone.

## Gates

| Check | Result |
|---|---|
| `npm run lint` | 0 errors. 1 warning, in a gitignored QA folder outside the kit (`qa-artifacts/focus-gap`) |
| `npm run typecheck` | Clean |
| `npm test` | 253 files: 3,319 tests pass, 1 skipped, after the cold read's fixes (`a4f64b6`). The kit's own: 12 files, 210 tests |
| `npm run build` | Passes |
| `npm.cmd run phase-e:intake:build -- --check` | A fresh rebuild matches all 45 generated files byte for byte, and both archive hashes |
| `npm.cmd run phase-e:intake:archives` | Writes both ZIPs; their SHA-256 hashes match `ARCHIVES.sha256` |

Every result here comes from the final build, after the fixes below.

## Visual review

Every page was rendered and looked at.

| Document | Pages | Found and fixed |
|---|---|---|
| What to expect, PDF (the intake sheet) | 1 | Nothing to fix |
| Photos and files, PDF (new) | 1 | **First render:** the do/don't photo frames were too small to read. **Fix:** bigger frames, and the "please don't send" row crossed out |
| Staff scan, PDF (new) | 1 | Nothing to fix. Its steps use the app's own button names |
| Tag install, PDF (new) | 1 | **First render:** the trailer hitch didn't read as a hitch. **Fix:** redrawn |
| Scope and assumptions (DRAFT), PDF | 3 | **First render:** the heading "What the customer provides" was stranded at the foot of page 1. **Fix:** headings now stay with the text under them, in every PDF the kit prints |
| Word copies of the five documents above | 1, 1, 1, 1, 3 | Same text and pictures as the PDFs. In the page images, the scope copy's footer reads "1 / 2" on its first page. Word's own PDF export of the same file reads "1 / 3", so the document is right: the page-image route doesn't refresh the page-count field |
| The six email drafts, Word copies | 1 each | Nothing to fix. **After the cold read:** email 03 gained a line for a later version's changes and a reworded notifications ask. Rendered again (`e5b-coldread/`): still 1 page |
| Setup workbook, blank and EXAMPLE | 5 each (Excel's PDF export) | **LISTS tab:** the lists added in 2.1 had no title in their header cell. **Fix:** titles added, and a test checks every LISTS column has one. CALL SHEET prints on one landscape page |
| Tag order (`tag-order-v2.1.xlsx`) | 2 | **First render:** the note under the title overlapped it. **Fix:** a title row tall enough for the 14 pt title, and the note top-aligned in a two-line row. Every cell in Arial |
| Pilot verification sheet | 1 | **First render:** each line's number sat below its check, and the text wasn't Arial. **Fix:** every cell of a line top-aligned and in Arial |
| Pilot baseline sheet | 1 | **First render:** the labels spilled into the next column, and the text wasn't Arial. **Fix:** the label column widened, and Arial throughout |
| Readiness workbook (the example run's) | 3 | **First render:** ASSETS headings clipped and the rows in Calibri. **Fix:** wider columns and Arial. **Second render:** the longest SUMMARY labels and the CUSTOMER_INPUT_REQUIRED status were clipped. **Fix:** both columns widened, and a test checks they fit |
| Equipment list template | 1 | Nothing to fix |

**Render quirk, not a defect.** In the tag order's page images, one "0" looks like a serif digit. Excel reports the cell as Arial 10, so nothing in the file changes.

**After E5B: who attaches the tags (2026-12-11, `6f37fd9`).** The customer does, unless their agreement says Mulemark does ([DECISIONS.md §8](../DECISIONS.md#8-after-e5b-decided-2026-12-11)). The changed customer pages were rendered again in `qa-artifacts/intake/v2.1/tags-decision/` and looked at:
- What to expect, PDF: 1 page. It still has exactly 220 visible words, with "plus putting tags on" and "You put the tags on, with our guide, unless agreed otherwise."
- Tag install, PDF: 1 page, now for the customer's team.
- Scope and assumptions (DRAFT), PDF: 3 pages. Its Tags row says the customer.
- The Word copies of those three: 1, 1 and 3 pages. Email 04: 1 page.

The kit was rebuilt twice that day: for the tag decision, then because the internal ZIP carries the runbook and guides updated for page editing and carried reviews. Each time `--check` matched all 45 generated files and both archive hashes. The customer ZIP's hash didn't change the second time.

## Real Excel (always on copies)

| Check | Result |
|---|---|
| Opens without repair | **No repair logs:** the setup workbook (blank and EXAMPLE), the list template, the example's readiness workbook, the tag order, the verification sheet and the baseline sheet |
| Tab order | CALL SHEET, MODELS, ASSETS, FILES & NOTES, LISTS |
| Dropdowns | **ASSETS:** model, photo, tag, category, and the new "in this launch" choice. **MODELS:** manual, sharing, "changes by year or serial" and fuel. **FILES & NOTES:** what it is, where it's from and who may see it. All fed from LISTS. The CALL SHEET's "everything in" date carries a date rule with a warning |
| CALL SHEET date and hours | **Typed into the protected sheet:** the date is stored as a real date and shows `2026-11-26`; the hours waiting on the customer show `6`. **The EXAMPLE:** shows its stored date and hours the same way |
| Print setup | CALL SHEET print area `$A$1:$I$41`, 1 page wide by 1 tall, landscape |
| EXAMPLE Check results | 46 OK and 1 "Model to confirm" (PC-07), as stored. MODELS shows "40 machines \| 1 machine \| 3 machines \| 2 machines". Zeros kept (`00101`, `00140`) |
| Typed edge cases | **Kept:** `00412` stays `00412`. **Duplicates:** `ab-1` and `AB-1` both show "Duplicate code". **Numbers:** a code stored as the number 412 is flagged. **No wildcards:** `A*1` / `AB1` and `X?2` / `XY2` aren't treated as duplicates. Unprotect works with no password |
| Paste from a fleet export | Opened the usual way, `00412` becomes `412`; imported as text, it survives (`00412`, `00413`, `07001`). Pasted cells stay unlocked |
| List template | **Layout:** one unprotected sheet with the six headers. **Prompt** on the unit number: "Exactly as on the machine, e.g. 00412. Leading zeros are kept." **Typed:** `00412` stays `00412`, and the year shows `2022` |

## Real Word

| Check | Result |
|---|---|
| Opens, pages | **The four sheets:** 1 page each. **Scope:** 3 pages. **Each of the six emails:** 1 page. **The example's to-do list:** 5 pages; its questions email: 1 |
| Spelling (US English) | **Clean:** the four sheets and the example's to-do list. **Flagged, by design:** the `{{placeholder}}` tokens in the email drafts and the example's questions email, the command names in the drafts' notes (`onboard:start`, `onboard:check`), and "Mulemark's" |

Word counts words by its own rules (the what-to-expect copy: 228). The kit's word budgets are counted by `documents.test.mjs` on the visible text, and all are met.

Word's PDF export was used once, for the scope copy's page count, through the guard above. Every other Word page image comes from `qa/word-render.ps1`; the kit's PDFs are printed by Chromium.

## Unit tests (12 files, 210 tests)

| Test file | Proves |
|---|---|
| `mapping.test.mjs` | **Every field** maps once to a real import column, contract path, app column, or a stated reason. **1.2.0 keeps the 1.1.0 keys but five**, each retired with its reason: the three call-sheet dates and the hands-on minutes (now recorded in the app, or by the batch tool's `time`), and support hours (they read as an emergency promise on a page). It adds who attaches the tags and "This batch". **Safety keys:** the facts page guidance depends on are marked, and never guessed. **The CSV copy** has one row per current and retired key. **App mirrors** still match the app |
| `workbook.test.mjs` | **CALL SHEET:** in the order of the work, printing on one landscape page. **Structure:** labels equal to the mapping; frozen panes, widths, dropdowns, password-free protection; no macros, links, comments or hidden sheets. **Example and template:** the EXAMPLE stamp and its Check results; the list template's headers, text unit numbers and prompts. Reproducible bytes |
| `reader.test.mjs` | **The example:** 47 machines, zeros kept. **What gets typed or pasted:** unknown answers, a number code, a formula (never run), formula-like text and a card number (held back). **2.0 workbooks still read.** **Encodings:** BOM, LF and Windows-1252 lists |
| `readiness.test.mjs` | **Customer:** asked only what only they know. **Leave out for now** (ASSETS › This batch): such a machine is neither asked about, worked on nor drafted, and takes its model's work with it only when the whole model waits. **Company and people:** the approver, an Administrator and the brand are checked; a bad notification email only warns. **Day 0 and the customer's wait** stay on the CALL SHEET as Mulemark's record. **Statuses:** precedence, inheritance, READY only with nothing at all, and no count ever clears a blocker |
| `outputs.test.mjs` | **Importer:** the derived CSV goes through the app's own importer with zero errors. **Manifest:** valid against the schema. **Questions email:** plain text, customer items only, each question with its choices: a company fact is supplied; for a safety fact or the machine's identity, supply it or leave the machine out. **Day 0:** the target is three working days later in Pacific Time, weekends skipped. A first subset is proposed only when the model groups don't fit the build days, taking the groups with the most machines. **A machine left out for now** stays out of the import, the manifest, the questions and the counts. **Readiness workbook:** formula-like text guarded; every heading and the longest values fit their columns; every cell in Arial |
| `documents.test.mjs` | **Emails:** exactly six, one per moment of the service; every placeholder documented and used; no upload link and no invented link; no guarantee, emergency or round-the-clock promise, and email never called the record. **Customer folder:** exactly the four sheets and the list template. **Sheets:** one page each, picture-first, within the word budgets, in the app's own words. **DRAFT and Word:** DRAFT marks on commercial and legal wording; no signature lines; Word text equal to the PDF source. **Kit:** MANIFEST hashes, no secrets, and customer outputs never written inside the repository or OneDrive |
| `trackers.test.mjs` | **Tag order:** the version's facts and one TAGS row per tag-manifest row, in the manifest's own columns; HANDOFF dates read back. **Verification sheet:** eleven lines; 9 and 10 need a person; the tool fills in only what it checked itself. **Baseline:** observed numbers only, no estimate, money or ROI column; its queries only read, one organization at a time, and leave the test event out. **Printing:** Arial, a title row that fits, the note top-aligned |
| `archives.test.mjs` | **Both ZIPs** are byte-reproducible, also from a CRLF checkout. **The customer ZIP** holds only the customer's files and says it is never emailed. **The internal ZIP** holds the generated files and the manifest, never a local path |
| `onboard.test.mjs` | **onboard:start:** the batch layout, your name remembered, no overwrite, refusals. **onboard:check:** before the list arrives; the list fill once, after a backup; the questions email numbered anew each time its questions change, then replaced by the received email (Day 0) once nothing is left to ask; a workbook open in Excel stops the run. **2.1:** the early preview and go-live drafts and the old tag order are no longer written, and old copies are removed |
| `inbox.test.mjs`, `package.test.mjs`, `zip.test.mjs` | **Inbox:** unsafe names and links refused. **Package:** the frozen, read-only copy of a batch, and its tamper check. **ZIP:** a workbook is unpacked under size and count caps, and refused when its parts could escape, overlap or disguise themselves |

## Commands end to end

The real commands ran end to end in the rehearsal, from `onboard:start` to the tag files, at 25, 100 and 250 machines and in a messy run. See [E5B_REHEARSAL.md](../E5B_REHEARSAL.md).

**The cold read:** a fresh agent then ran a messy batch to the tag files from the runbook and this kit alone. What confused it was fixed in the tools and the documents ([E5B_REHEARSAL.md §5](../E5B_REHEARSAL.md#5-the-cold-read)).

## Not tested (stated, not papered over)

- **Other spreadsheet apps:** Google Sheets, Apple Numbers and LibreOffice aren't available here. The list template is a plain sheet any of them can fill; the setup workbook is Mulemark's own and is used in Excel.
- **Excel's warning dialogs:** automation can't click "Yes, keep my answer". The rule settings were verified instead.
- **Paper:** nothing was printed on a printer, and no tag was attached to a machine. Verification lines 9 and 10 stay "Not yet — needs a person".
- **Email:** no draft was sent. The ZIPs are never emailed, by design.
- **No real customer data:** the example and the fixtures are fictional.
