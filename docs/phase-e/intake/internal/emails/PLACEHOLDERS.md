# Email template placeholders

The onboard commands fill most of these from the setup workbook; fill the rest before sending. The templates use no others (a test checks), and the customer's files use none.

| Placeholder | Meaning |
|---|---|
| `{{company_name}}` | The customer's company name (filled by the tools). |
| `{{contact_first_name}}` | First name of the person you're writing to (filled from the CALL SHEET's first Administrator, else the approver). |
| `{{call_times}}` | Two or three times that suit you for the 30-minute call, or your booking link. |
| `{{sender_name}}` | Your name (filled once you've given it with --sender, or --operator for launch and release). |
| `{{missing_count}}` | Number of questions (filled by onboard:check). |
| `{{missing_items}}` | The numbered questions, each machine question with the customer's choices (filled by onboard:check). |
| `{{asset_count}}` | Number of machines: in the batch (02-received) or in this version (03) (filled by the tools). |
| `{{model_count}}` | Number of models in the batch (filled by onboard:check). |
| `{{target_date}}` | Day 0 plus 3 working days, Pacific Time (filled by onboard:check; check public holidays before sending). |
| `{{scope_note}}` | The proposed first subset when the batch doesn't fit the target, else nothing (filled by onboard:check). |
| `{{approver_first_name}}` | The approver's first name (filled from the CALL SHEET). |
| `{{approver_title}}` | The approver's job title (filled from the CALL SHEET). |
| `{{preview_link}}` | Where the customer reviews and approves: the app's launch page (filled by launch). |
| `{{content_version}}` | The launch version, e.g. v2-1a2b3c4d (filled by launch and release). |
| `{{included_codes_summary}}` | The version's unit numbers, in short form (filled by launch). |
| `{{excluded_note}}` | Machines not in this version, with the reason, if any (filled by launch; empty when none). |
| `{{changes_note}}` | For a version after another: whether it replaces that version or follows a released one (whose live machines stay live), and which machines changed, are new or are no longer in it (filled by launch; empty for the first version). |
| `{{live_count}}` | Number of machines live from this version (filled by release; type it in a check-in). |
| `{{live_codes_summary}}` | Their unit numbers, in short form (filled by release). |
| `{{not_live_note}}` | Machines of this version not live, with the reason, if any (filled by release; empty when none). |
| `{{notification_line}}` | Where renter reports are emailed, as stored in the app, or that none is set yet (filled by release). |
| `{{tag_status}}` | Where the tags are: being made, shipped or delivered (from the tag order's dates; you fill it). |
| `{{period}}` | week or month (you fill it). |
| `{{scan_count}}` | Scans recorded since go-live (from the baseline queries; observed only). |
| `{{scanned_machines}}` | Live machines scanned at least once (from the baseline queries). |
| `{{report_count}}` | Renter reports (damage and support) since go-live (from the baseline queries). |
| `{{return_count}}` | Return checklists since go-live (from the baseline queries). |
