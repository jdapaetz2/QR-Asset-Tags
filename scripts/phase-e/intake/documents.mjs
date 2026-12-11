/**
 * Engineering Phase E3 — the words of every kit document (kit 2.1 since E5B), as structured blocks rendered to PDF
 * (render-html.mjs via Chromium) and Word (render-docx.mjs). One source, so the PDF and the DOCX carry the same text.
 *
 * The customer gets one-page, picture-first sheets, each only at its stage (CUSTOMER_SHEETS): what to expect (with the
 * welcome email), photos and files (only when they offer some), staff scanning (with the go-live email) and putting
 * the tags on (with the tags). Everything else is Mulemark's: the scope reference for the commercial review and the six
 * email templates, which the tools fill (docs/ONBOARDING_OPERATIONS_RUNBOOK.md). Commercial and legal wording carries a
 * visible DRAFT mark until reviewed; set REVIEWED.* to true after that review and rebuild.
 * Spelling follows the app (US: "color", "license").
 */
import { KIT } from "./kit-config.mjs";

/**
 * Flip after the operator-owned reviews, then rebuild: the DRAFT marks disappear from the affected wording.
 * `approval` names the reviewed version of the approval wording (APPROVAL_LINES, DECISIONS §3): the operator reviewed
 * it on 2026-12-04 as sufficient for a pilot level deployment, to be updated once Mulemark fully goes to market. The
 * app stores the same text under the same version (launch_ack_texts, migration 0044); a test keeps them equal.
 */
export const REVIEWED = { commercial: false, legal: false, approval: "pilot-1" };

export const DRAFT_COMMERCIAL = "DRAFT: commercial review pending";
export const DRAFT_LEGAL = "DRAFT: legal review pending";

const draft = (kind) => (REVIEWED[kind] ? [] : [{ t: "draft", text: kind === "legal" ? DRAFT_LEGAL : DRAFT_COMMERCIAL }]);

// ------------------------------------------------------------------------------------------------ what to expect

/** The one page a customer gets (kit 2.0): picture-first, about 200 words; a test caps the visible words at 220. */
export const WHAT_TO_EXPECT = {
  id: "what-to-expect",
  file: "mulemark-what-to-expect",
  title: "Getting set up on Mulemark",
  footer: `Mulemark: what to expect · kit ${KIT.workbookVersion}`,
  /** One Letter page: tighter spacing and small drawings (render-html.mjs, render-docx.mjs). */
  compact: true,
  blocks: [
    { t: "cover", title: "Getting set up on Mulemark", subtitle: "About 1–2 hours at your desk, plus putting tags on" },
    {
      t: "steps",
      items: [
        { art: "step-call", n: 1, title: "Call", text: "30 minutes, plus your list", who: "You" },
        { art: "step-prepare", n: 2, title: "We build", text: "Your pages and tags", who: "Mulemark" },
        { art: "step-preview", n: 3, title: "You check", text: "One page per model, on a phone", who: "You" },
        { art: "step-approve", n: 4, title: "You approve", text: "Nothing goes live before that", who: "You" },
        { art: "step-tags", n: 5, title: "You're live", text: "Scan a tag, see its page", who: "Mulemark" },
      ],
    },
    { t: "h2", text: "What we need from you" },
    {
      t: "bullets",
      items: [
        "**Your equipment list**: the machines to tag, as your software exports it. Opened it? Close without saving: zeros like 00412 vanish. No software? Use our template.",
        "**A 30-minute call**: who renters contact, who gets alerts and approves, where tags ship, and your rules.",
        "**20–30 minutes** to check your pages on a phone.",
      ],
    },
    { t: "h2", text: "What we do" },
    { t: "p", text: "Set up your account, find each maker's manual, write your pages and make your tags. Anything missing, we ask once." },
    { t: "h2", text: "Optional" },
    {
      t: "icons",
      columns: 2,
      items: [
        { art: "photo-phone", caption: "**Photos:** add them from your phone, any time." },
        { art: "manual-email", caption: "**Your own manuals or instructions:** just email them." },
      ],
    },
    { t: "h2", text: "Please don't send" },
    {
      t: "frames",
      columns: 5,
      small: true,
      items: [
        { art: "no-password", caption: "Passwords" },
        { art: "no-card", caption: "Card or bank details" },
        { art: "no-id", caption: "ID documents" },
        { art: "no-renter", caption: "Renter details" },
        { art: "no-contract", caption: "Rental contracts" },
      ],
    },
    { t: "h2", text: "Good to know" },
    ...draft("commercial"),
    {
      t: "bullets",
      items: [
        `A preview ${KIT.reviewReadyBusinessDays} business days after we have everything: a target, not a promise.`,
        "Renters never see serial numbers or unused columns.",
        `We spend up to ${KIT.researchMinutesPerModel} minutes finding each manual. Photography isn't included.`,
        "You put the tags on, with our guide, unless agreed otherwise.",
      ],
    },
    { t: "p", text: `**Questions?** ${KIT.contactEmail}` },
  ],
};

// ------------------------------------------------------------------------------------------------ stage sheets

const DONT_SEND = {
  t: "frames",
  columns: 5,
  small: true,
  items: [
    { art: "no-password", caption: "Passwords" },
    { art: "no-card", caption: "Card or bank details" },
    { art: "no-id", caption: "ID documents" },
    { art: "no-renter", caption: "Renter details" },
    { art: "no-contract", caption: "Rental contracts" },
  ],
};

/** Sent only when the customer offers photos or manuals (kit 2.1). */
export const PHOTOS_FILES = {
  id: "photos-and-files",
  file: "mulemark-photos-and-files",
  title: "Sending photos and files",
  footer: `Mulemark: photos and files · kit ${KIT.workbookVersion}`,
  compact: true,
  blocks: [
    { t: "cover", title: "Sending photos and files", subtitle: "Optional, any time: your pages can go live without them" },
    {
      t: "steps",
      items: [
        { art: "photo-whole-machine", n: 1, title: "Whole machine", text: "One machine per photo, in daylight", who: "You" },
        { art: "photo-name-code", n: 2, title: "Name it", text: "Its unit number, like 00412", who: "You" },
        { art: "manual-pages-phone", n: 3, title: "Manuals", text: "A PDF, or photos of the pages", who: "You" },
        { art: "share-link", n: 4, title: "Send", text: "By email, or a share link for big files", who: "You" },
      ],
    },
    { t: "h2", text: "Good to know" },
    {
      t: "bullets",
      items: [
        "Your photos and files are used on your own pages only, never shared with other companies.",
        "Your own instructions for renters are welcome: your pages show them as yours.",
        "Unsure whether a manual fits a machine? Send it and say so: we check it before renters see it.",
      ],
    },
    { t: "h2", text: "Please don't send" },
    DONT_SEND,
    { t: "p", text: `**Questions?** ${KIT.contactEmail}` },
  ],
};

/** Sent with the go-live email (04): the staff side of a scan, in the app's own words. */
export const STAFF_SCAN = {
  id: "staff-scan",
  file: "mulemark-staff-scan",
  title: "Scanning a tag at the yard",
  footer: `Mulemark: scanning a tag · kit ${KIT.workbookVersion}`,
  compact: true,
  blocks: [
    { t: "cover", title: "Scanning a tag at the yard", subtitle: "For your staff, on their own phones" },
    {
      t: "steps",
      items: [
        { art: "scan-tag", n: 1, title: "Scan", text: "Point the phone camera at the tag", who: "Staff" },
        { art: "page-opens", n: 2, title: "Page opens", text: "The machine's page, as renters see it", who: "Staff" },
        { art: "staff-link", n: 3, title: "Staff", text: "Signed in? Tap Open staff workflow", who: "Staff" },
        { art: "outbound-check", n: 4, title: "Going out", text: "Start outbound inspection", who: "Staff" },
        { art: "return-check", n: 5, title: "Coming back", text: "Complete return checklist", who: "Staff" },
      ],
    },
    { t: "h2", text: "Good to know" },
    {
      t: "bullets",
      items: [
        "Each person signs in with their own account. Sign-in links are personal: please don't forward them.",
        "Renters see the same page, without the staff workflow.",
        "Renter reports are listed under Submissions in the app. Email alerts can be delayed or filtered, so check Submissions every day.",
        "A tag won't scan, or opens the wrong machine? Note the unit number and tell us.",
      ],
    },
    { t: "p", text: `**Questions?** ${KIT.contactEmail}` },
  ],
};

/** Sent with the tags, for the customer's team (D5: the customer puts them on unless their agreement says Mulemark does). */
export const TAG_INSTALL = {
  id: "tag-install",
  file: "mulemark-tag-install",
  title: "Putting the tags on",
  footer: `Mulemark: putting the tags on · kit ${KIT.workbookVersion}`,
  compact: true,
  blocks: [
    { t: "cover", title: "Putting the tags on", subtitle: "For your team, one machine at a time" },
    {
      t: "steps",
      items: [
        { art: "tag-match", n: 1, title: "Match", text: "Find the machine on the tag list", who: "Your team" },
        { art: "clean-spot", n: 2, title: "Clean", text: "A clean, dry spot at the agreed place", who: "Your team" },
        { art: "place-tag", n: 3, title: "Attach", text: "As the tag's own instructions say", who: "Your team" },
        { art: "scan-check", n: 4, title: "Scan", text: "The page must show this unit number", who: "Your team" },
        { art: "tell-us", n: 5, title: "Tell us", text: "When they're all on, and who did it", who: "Your team" },
      ],
    },
    { t: "h2", text: "Good to know" },
    {
      t: "bullets",
      items: [
        "The page shows a different machine, or none? Stop, keep that tag off, and tell us the unit number.",
        "Put each tag where renters can see and reach it with a phone.",
        "Scanning a new tag counts one scan in the app. That's expected.",
      ],
    },
    { t: "p", text: `**Questions?** ${KIT.contactEmail}` },
  ],
};

/** The customer's sheets, in the order they are sent. Each is one page, picture-first; the PDF is what is sent. */
export const CUSTOMER_SHEETS = [WHAT_TO_EXPECT, PHOTOS_FILES, STAFF_SCAN, TAG_INSTALL];

// ------------------------------------------------------------------------------------------------ scope sheet

/** Internal since kit 2.0: the reference for the commercial review and the pilot agreement. Never sent as is. */
export const SCOPE = {
  id: "scope",
  file: "scope-and-assumptions",
  title: "Scope and assumptions",
  footer: `Mulemark scope and assumptions · kit ${KIT.workbookVersion}`,
  blocks: [
    { t: "cover", title: "Scope and assumptions", subtitle: "Setting up a customer's equipment on Mulemark (internal reference)" },
    ...(REVIEWED.commercial && REVIEWED.legal ? [] : [{ t: "callout", text: "DRAFT for commercial and legal review. Internal reference for the pilot agreement; not a contract, and not sent to customers as is." }]),
    { t: "h2", text: "What's included" },
    {
      t: "bullets",
      items: [
        "A 30-minute setup call, and the customer's equipment list taken exactly as their software exports it.",
        "Setting up the company and the team's first sign-in in Mulemark. Their Administrator sets where email alerts go.",
        "Importing the equipment as private drafts.",
        "An equipment page for each machine, built from the customer's rules and the maker's manuals, using approved reusable templates where they exist.",
        "One consolidated list of anything still missing, each item with the customer's choices.",
        "A preview of every page for the customer's approval.",
        "Tags for the approved equipment.",
      ],
    },
    { t: "h2", text: "Who does what" },
    {
      t: "table",
      head: ["Step", "The customer", "Mulemark"],
      widths: [20, 40, 40],
      rows: [
        ["Equipment list", "Sends it as their software exports it.", "Reads it as it is; never retypes it."],
        ["Call", "30 minutes of answers.", "Fills in the setup workbook."],
        ["Missing facts", "Answers the one list, or leaves a machine out for now.", "Asks once. Never guesses safety facts."],
        ["Pages", "Nothing.", "Finds manuals (capped), prepares and checks one page per model."],
        ["Review", "Checks one page per model on a phone; an Administrator approves in the app.", "Sends the preview. Records an emailed approval only as given on the customer's instruction."],
        ["Notifications", "Their Administrator sets where reports go (Settings › Notifications).", "Reminds them; the go-live email says what is set."],
        ["Tags", "Receives them and puts them on, with the one-page guide.", "Makes the artwork, orders and ships the tags. Puts them on only if the agreement says so."],
        ["After go-live", "Scans each tag once after it's on.", "Checks in at 7 and 30 days with what the app recorded."],
      ],
    },
    { t: "h2", text: "What the customer provides" },
    {
      t: "bullets",
      items: [
        "Their equipment list: unit numbers, names, makes and models, plus serial numbers or years where a manual depends on them.",
        "On the call: who renters contact, who gets alerts, who approves, where tags ship, and any rules that aren't on their website.",
        "Answers to the one list, if there is one, and an approval before anything goes live.",
        "Optional: photos (from a phone, any time) and their own manuals or instructions.",
      ],
    },
    { t: "h2", text: "Limits" },
    {
      t: "bullets",
      items: [
        `Research: up to about ${KIT.researchMinutesPerModel} minutes per model, using the maker's official sources, with no purchases and no sign-ins. Anything unresolved goes back to the customer in the one list.`,
        "Mulemark doesn't write safety instructions of its own. Page guidance cites the maker's manual or the customer's rules, and the customer approves it.",
        "Custom drawings and research beyond the limit are quoted separately.",
        "Professional photography isn't included. Photos are optional at launch.",
        "A maker's manual is linked from the maker's official copy; a copy is hosted only with the maker's permission on record.",
        "The customer's files are used for their own pages only, and never shared with other companies.",
        "Reusable templates come from makers' manuals. They never include a customer's files, photos or rules.",
      ],
    },
    { t: "h2", text: "Timing" },
    {
      t: "bullets",
      items: [
        "A batch is the equipment set up together. It's complete (Day 0) when the list and the call answers are in, and every question is answered or the customer has chosen to leave that machine out for now.",
        `The working target is a preview ready for review ${KIT.reviewReadyBusinessDays} business days after Day 0 (Pacific Time). It's a target, not a promise: if it moves, the customer hears the same day, with a new date. Time waiting for their answers pauses it.`,
        "A large batch can start with a first set of models, if the customer agrees, with the rest in a second preview.",
        "Time waiting on the customer, tag manufacturing and Mulemark's hands-on time are recorded separately, to plan the work. What the customer pays is set by their agreement.",
        "Metal tags may take longer than the pages.",
        "The customer puts the tags on, unless the agreement says Mulemark does. It's on top of the customer's time estimate (about 1–2 hours at their desk).",
      ],
    },
    { t: "h2", text: "Support" },
    { t: "p", text: "Renters reach the customer's own support contact, shown on every page. Mulemark answers the customer on business days (Pacific Time) and is not an emergency service. Email alerts can be delayed or filtered: the app's Submissions page is the record." },
    { t: "h2", text: "Launching in parts" },
    { t: "p", text: "If some machines aren't ready, the complete ones can go live first, but only when the customer asks. The approval lists what's included and what's left out." },
    { t: "h2", text: "Approval" },
    { t: "p", text: "An active Administrator of the customer's company approves a specific content version for the listed machines in the app, typing their name and title under the approval wording. A reply of \"Approved\" to the preview email also works: Mulemark records it in the app as approved on the customer's instruction, never as the customer's own. Nothing goes live and no tag is made before that approval. The approval records who checked what and when. It isn't an electronic signature, a contract or a waiver, and it doesn't change either company's responsibilities." },
    { t: "h2", text: "The customer's data" },
    {
      t: "bullets",
      items: [
        "Never asked for: passwords, card numbers, ID documents, renter details or rental contracts.",
        "Their list, call answers and files are kept in private storage, never in shared or public folders.",
        "Serial numbers and years help match the right manual. They aren't shown on public pages.",
        "Columns not used from their list, such as rates, are left out and never published.",
        "Daily summaries and charts currently use Pacific Time.",
      ],
    },
    { t: "h2", text: "Commercial terms" },
    { t: "p", text: "Pricing, plan and tag details are set out in the customer's agreement, not here. Scans are unlimited." },
  ],
};

// ------------------------------------------------------------------------------------------------ emails

/** Every placeholder the email templates may use. The tests check the templates use no others, and each is used. */
export const PLACEHOLDERS = [
  ["company_name", "The customer's company name (filled by the tools)."],
  ["contact_first_name", "First name of the person you're writing to (filled from the CALL SHEET's first Administrator, else the approver)."],
  ["call_times", "Two or three times that suit you for the 30-minute call, or your booking link."],
  ["sender_name", "Your name (filled once you've given it with --sender, or --operator for launch and release)."],
  ["missing_count", "Number of questions (filled by onboard:check)."],
  ["missing_items", "The numbered questions, each machine question with the customer's choices (filled by onboard:check)."],
  ["asset_count", "Number of machines: in the batch (02-received) or in this version (03) (filled by the tools)."],
  ["model_count", "Number of models in the batch (filled by onboard:check)."],
  ["target_date", "Day 0 plus 3 working days, Pacific Time (filled by onboard:check; check public holidays before sending)."],
  ["scope_note", "The proposed first subset when the batch doesn't fit the target, else nothing (filled by onboard:check)."],
  ["approver_first_name", "The approver's first name (filled from the CALL SHEET)."],
  ["approver_title", "The approver's job title (filled from the CALL SHEET)."],
  ["preview_link", "Where the customer reviews and approves: the app's launch page (filled by launch)."],
  ["content_version", "The launch version, e.g. v2-1a2b3c4d (filled by launch and release)."],
  ["included_codes_summary", "The version's unit numbers, in short form (filled by launch)."],
  ["excluded_note", "Machines not in this version, with the reason, if any (filled by launch; empty when none)."],
  ["changes_note", "For a version after another: whether it replaces that version or follows a released one (whose live machines stay live), and which machines changed, are new or are no longer in it (filled by launch; empty for the first version)."],
  ["live_count", "Number of machines live from this version (filled by release; type it in a check-in)."],
  ["live_codes_summary", "Their unit numbers, in short form (filled by release)."],
  ["not_live_note", "Machines of this version not live, with the reason, if any (filled by release; empty when none)."],
  ["notification_line", "Where renter reports are emailed, as stored in the app, or that none is set yet (filled by release)."],
  ["tag_status", "Where the tags are: being made, shipped or delivered (from the tag order's dates; you fill it)."],
  ["period", "week or month (you fill it)."],
  ["scan_count", "Scans recorded since go-live (from the baseline queries; observed only)."],
  ["scanned_machines", "Live machines scanned at least once (from the baseline queries)."],
  ["report_count", "Renter reports (damage and support) since go-live (from the baseline queries)."],
  ["return_count", "Return checklists since go-live (from the baseline queries)."],
];

/**
 * The approval wording, version pilot-1 (DECISIONS §3; REVIEWED.approval). The app shows it filled in above the
 * Approve button (launch_render_ack, migration 0044) and email 3 quotes it.
 */
export const APPROVAL_LINES = [
  "Content approval: {{company_name}}, content version {{content_version}}. Included: {{asset_count}} machines ({{included_codes_summary}}).{{excluded_note}}",
  "I confirm, as {{approver_title}}, that I have reviewed the content in this preview. To the best of my knowledge, the equipment facts and files our company supplied are accurate. The content may be published on the public equipment pages for the included machines, and tags may be produced for them.",
  "Mulemark does not author operating or safety instructions. Guidance shown here cites its sources, and our company remains responsible for its equipment, rental terms and safety obligations.",
  "This approval records a division of responsibility for this content version. It does not waive Mulemark's responsibility for defects in its service, or our company's remedies. It is not a rental agreement, a contract amendment or an electronic signature. Commercial and legal terms are agreed separately.",
];

export const EMAILS = [
  {
    file: "01-welcome",
    title: "Welcome email",
    when: "Right after the customer agrees to a pilot. onboard:start writes it as email-1-welcome.txt with the company name filled in. Attach the two files in to-send\\.",
    subject: "Getting {{company_name}} set up on Mulemark",
    body: [
      "Hi {{contact_first_name}},",
      {
        lead: "Thanks for choosing Mulemark. Getting set up takes about 1–2 hours of your time, in three steps:",
        list: [
          "Email me your equipment list: the machines you want tags on, exactly as your rental software exports it (CSV or Excel). Opened it in Excel? Close without saving: saving can drop the zeros from unit numbers like 00412. No rental software? Use the attached template.",
          "A 30-minute call: {{call_times}}. We'll ask who approves your pages, who gets renter reports and where the tags go.",
          "Later, 20–30 minutes on your phone to check your pages and approve them.",
        ],
        numbered: true,
      },
      "Next: once we have your list and the call answers, we'll email you the date your preview should be ready.",
      "Please don't send passwords, card numbers, ID documents or renter details.",
      "{{sender_name}}\nMulemark",
    ],
  },
  {
    file: "02-questions",
    title: "Questions email (the one correction request)",
    when: "Only if something is still missing after the call. onboard:check writes it, filled in, as check\\questions-email.txt (and a numbered copy each time it changes), and removes it once nothing is left to ask.",
    subject: "{{company_name}}: {{missing_count}} quick questions to finish your pages",
    body: [
      "Hi {{contact_first_name}},",
      "Thanks for your list. To finish your pages, we need the answers below. This is the complete list; we won't send another unless something changes.",
      "{{missing_items}}",
      "Just reply to this email, by number. For any machine, you can also say \"leave it out\": we'll launch the others first and add it later. We never guess manuals, fuel or fitted equipment.",
      "We'll confirm your preview date once we have the answers.",
      "{{sender_name}}\nMulemark",
    ],
  },
  {
    file: "02-received",
    title: "Everything received (Day 0)",
    when: "Day 0: nothing is left to ask the customer. onboard:check writes it as check\\received-email.txt with the target date and any first subset. Check public holidays before sending.",
    review: "commercial",
    subject: "{{company_name}}: we have everything we need",
    body: [
      "Hi {{contact_first_name}},",
      "Thanks: we have everything we need for your {{asset_count}} machines ({{model_count}} models).",
      "We aim to have your preview ready by {{target_date}} (3 business days, Pacific Time). It's a target, not a guarantee: if it moves, we'll tell you the same day, with a new date.",
      "{{scope_note}}",
      "There's nothing for you to do until then, and nothing goes live before you approve it.",
      "{{sender_name}}\nMulemark",
    ],
  },
  {
    file: "03-preview-ready",
    title: "Preview email (with the approval wording)",
    when: "When a launch version is ready for the customer. The launch command writes it as check\\email-03-v<k>.txt with the version, the machines and the link filled in. The customer approves in the app. If they reply \"Approved\" instead, record it in the owner console as approved on their instruction.",
    review: "approval",
    subject: "Your Mulemark pages are ready to check",
    body: [
      "Hi {{approver_first_name}},",
      "Your pages are ready to check: {{preview_link}}",
      "{{changes_note}}",
      "First time signing in? Use the personal link we sent you to choose your password.",
      {
        lead: "Please check them on your phone. Machines of the same model share the same page content, so one page per model is enough, plus the list of names:",
        list: ["Names and models", "Your support phone and email", "The manual buttons", "Your rules"],
      },
      "Everything right? Choose Approve on that page and type your name and title. Want changes? Choose Ask for changes, and we'll send a new version. You can also reply \"Approved\", or reply with your changes. Only an Administrator of your company can approve: if someone else approves, please forward this email to them.",
      "If it isn't set yet, please open Settings › Notifications while you're signed in and set where renter reports are emailed. Only an Administrator can.",
      "Approving confirms this:",
      ...APPROVAL_LINES,
      "{{sender_name}}\nMulemark",
    ],
  },
  {
    file: "04-live",
    title: "Go-live email",
    when: "When a version is released. The release command writes it as check\\email-04-v<k>.txt from what was actually released and what the app has stored. Fill in the tag status, attach the staff and tag sheets, then send.",
    review: "commercial",
    subject: "{{company_name}} is live on Mulemark",
    body: [
      "Hi {{contact_first_name}},",
      "Your equipment pages are live: {{live_count}} machines ({{live_codes_summary}}), content version {{content_version}}. Scanning a tag opens the page for that machine.{{not_live_note}}",
      {
        list: [
          "Tags: {{tag_status}}",
          "Renter reports: {{notification_line}}",
          "Email can be delayed or filtered, so the Submissions page in the app is the record: please check it every day.",
          "Your team: each person signs in with their own account. Sign-in links are personal; please don't forward them.",
          "Staff: the first attached page shows how to scan a tag and open the staff workflow.",
          "Putting the tags on: the second attached page shows your team how.",
        ],
      },
      "Support: we answer on business days (Pacific Time). Mulemark is not an emergency service.",
      `If anything looks wrong, reply here or write to ${KIT.contactEmail}.`,
      "{{sender_name}}\nMulemark",
    ],
  },
  {
    file: "05-check-in",
    title: "Check-in (7 and 30 days)",
    when: "7 days and 30 days after go-live. Fill in the numbers from the baseline queries (observed counts only, never estimates), then send.",
    subject: "{{company_name}}: your first {{period}} on Mulemark",
    body: [
      "Hi {{contact_first_name}},",
      {
        lead: "A quick check-in, a {{period}} after go-live. What Mulemark recorded so far:",
        list: ["Scans: {{scan_count}}, on {{scanned_machines}} of your {{live_count}} live machines", "Renter reports: {{report_count}}", "Return checklists: {{return_count}}"],
      },
      "Anything not working for you or your staff? Machines to add, pages to change, a tag that won't scan? Just reply.",
      "{{sender_name}}\nMulemark",
    ],
  },
];

/** The DRAFT note an email carries until its wording is reviewed (shown in the template and on top of each draft). */
export function emailReviewNote(email) {
  if (!email.review || REVIEWED[email.review]) return null;
  if (email.review === "commercial") return `${DRAFT_COMMERCIAL}. Don't send this wording to a real customer until it's reviewed.`;
  return `${email.review === "legal" ? DRAFT_LEGAL : DRAFT_COMMERCIAL}. Don't send the approval wording to a customer until it's reviewed.`;
}
