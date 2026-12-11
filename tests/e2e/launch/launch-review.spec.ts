import { test, expect } from "@playwright/test";

import { E2E_BASE_URL, ROLES } from "../support/roles";
import { expectNoHorizontalOverflow } from "../support/actions";
import {
  createHeldDrafts,
  createLaunchOrg,
  createOrgUser,
  isHeld,
  prepareVersion,
  readApproval,
  readReviewStatus,
  releaseVersion,
  removeLaunchOrg,
  setHeadline,
  signInAs,
  type LaunchGroupSpec,
  type LaunchMachine,
  type LaunchOrg,
  type LaunchUser,
  type PreparedVersion,
} from "../support/launch";

/**
 * Engineering Phase E5A — the customer's launch review in the browser, on a disposable organization of its own:
 *   - staff never see it (no notice, and the pages send them back to their dashboard);
 *   - an Administrator checks it on a phone: one preview per model, every machine listed, no sideways scrolling;
 *   - a held machine says it is waiting, with no way to publish it or make its tag code;
 *   - the platform owner records an approval on the customer's instruction, and both sides see it labelled as
 *     Mulemark's record, never as the customer's own. Nothing goes live on an approval.
 */

const GROUPS: LaunchGroupSpec[] = [
  { key: "model-l", label: "Model L excavator", count: 2 },
  { key: "model-m", label: "Model M trailer", count: 1 },
];

let org: LaunchOrg;
let admin: LaunchUser;
let staff: LaunchUser;
let machines: LaunchMachine[];
let v1: PreparedVersion;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  org = await createLaunchOrg("Launch review E2E");
  admin = await createOrgUser(org, "customer_admin", "Dana Smith");
  staff = await createOrgUser(org, "customer_staff", "Sam Staff");
  machines = await createHeldDrafts(org, GROUPS);
  v1 = await prepareVersion(org, machines, GROUPS);
});

test.afterAll(async () => {
  if (org) await removeLaunchOrg(org);
});

test("staff never see the launch review: no notice, and its pages send them back", async ({ browser }) => {
  const { context, page } = await signInAs(browser, staff);
  try {
    await page.goto("/dashboard");
    await expect(page.getByTestId("launch-ready-notice")).toHaveCount(0);
    await page.goto("/dashboard/launch");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto(`/dashboard/launch/${v1.reviewId}/${machines[0].assetId}`);
    await expect(page).toHaveURL(/\/dashboard$/);
  } finally {
    await context.close();
  }
});

test("an Administrator checks the version on a phone: a preview per model and every machine @critical", async ({ browser }) => {
  const { context, page } = await signInAs(browser, admin);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    const notice = page.getByTestId("launch-ready-notice");
    await expect(notice).toContainText("3 machines");
    await expect(notice).toContainText(v1.label);
    await expectNoHorizontalOverflow(page);

    await notice.getByRole("link", { name: "Check your pages" }).click();
    await expect(page).toHaveURL(/\/dashboard\/launch$/);
    await expect(page.getByRole("heading", { name: "Launch review", level: 1 })).toBeVisible();
    await expect(page.getByText("Ready to check", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Draft: not public yet")).toHaveCount(GROUPS.length);
    for (const m of machines) await expect(page.getByRole("link", { name: `Preview ${m.code}` })).toBeVisible();
    await expect(page.getByRole("button", { name: `Approve ${v1.label}` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask for changes" })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const last = machines[machines.length - 1];
    await page.getByRole("link", { name: `Preview ${last.code}` }).click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/launch/${v1.reviewId}/${last.assetId}$`));
    await expect(page.getByRole("heading", { name: last.name, level: 1 }).first()).toBeVisible();
    await expect(page.getByText("Draft: not public yet")).toBeVisible();
    await expect(page.getByText("Gets a new tag when it goes live.")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  } finally {
    await context.close();
  }
});

test("a held machine waits for its approval, with no way to publish it or make its tag code", async ({ browser }) => {
  const { context, page } = await signInAs(browser, admin);
  try {
    await page.goto(`/dashboard/assets/${machines[0].assetId}`);
    await expect(page.getByText("Waiting for launch approval")).toBeVisible();
    await expect(page.getByText("This machine goes live when its launch approval is released.")).toBeVisible();
    await expect(page.getByText("This machine gets its tag code when its launch approval is released.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Make public" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create QR link" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test.describe("the platform owner", () => {
  test.use({ storageState: ROLES.owner.storageState });

  test("records an approval on the customer's instruction, and both sides see it as Mulemark's record", async ({ page, browser }) => {
    await page.goto(`/owner/organizations/${org.id}/launch`);
    await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
    const button = page.getByRole("button", { name: `Record approval of ${v1.label}` });
    const form = page.locator("form").filter({ has: button });
    await form.getByLabel("The customer told us they checked one page for each model and the list of machines.").check();
    await form.getByLabel("Who approved at the customer", { exact: true }).fill("Dana Smith");
    await form.getByLabel("Their title", { exact: true }).fill("Owner");
    await form.getByRole("combobox", { name: "How" }).selectOption("phone");
    await form.getByRole("textbox", { name: /^Reference/ }).fill("Call with Dana");
    await button.click();

    await expect(page).toHaveURL(/done=approved/);
    await expect(page.getByText("The approval is recorded on the customer's instruction.")).toBeVisible();
    await expect(
      page.getByText(/^Approved by Dana Smith, Owner, by phone on .+Recorded by .+ at Mulemark on their instruction\.$/).first()
    ).toBeVisible();

    const stored = await readApproval(v1.reviewId);
    expect(stored).toMatchObject({
      approver_kind: "owner_on_instruction",
      typed_name: "Dana Smith",
      typed_title: "Owner",
      instructed_channel: "phone",
      ack_version: "pilot-1",
      content_sha256: v1.contentSha,
      review_label: v1.label,
    });
    expect(stored?.recorded_by_name).toBeTruthy();
    expect(await readReviewStatus(v1.reviewId)).toBe("approved");
    // An approval publishes nothing: every machine stays held until the operator's release.
    for (const m of machines) expect(await isHeld(m.assetId)).toBe(true);

    // The customer's Administrator sees the same approval, labelled as Mulemark's record and never as their own.
    const { context, page: adminPage } = await signInAs(browser, admin);
    try {
      await adminPage.goto("/dashboard/launch");
      await expect(adminPage.getByText("Approved", { exact: true }).first()).toBeVisible();
      await expect(adminPage.getByText(/Recorded by .+ at Mulemark on their instruction\./).first()).toBeVisible();
      await expect(adminPage.getByText(/Approved in the app/)).toHaveCount(0);
      await expect(adminPage.getByRole("button", { name: `Approve ${v1.label}` })).toHaveCount(0);
      await adminPage.goto("/dashboard");
      await expect(adminPage.getByTestId("launch-ready-notice")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("an unknown organization's launch page is not found", async ({ page }) => {
    const response = await page.goto("/owner/organizations/00000000-0000-4000-8000-000000000000/launch");
    expect(response?.status()).toBe(404);
  });
});

test("the launch pages are for signed-in Administrators only", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: E2E_BASE_URL });
  try {
    const page = await context.newPage();
    await page.goto("/dashboard/launch");
    await expect(page).toHaveURL(/\/login/);
  } finally {
    await context.close();
  }
});

test("after a partly released version, the next one shows the machines already live as staying live, never removed", async ({ browser }) => {
  // v1 is approved (the owner recorded it above). One machine changes after the approval, so the release holds it back
  // and v1 ends partly released; v2 is prepared for that machine alone, as the batch's launch does.
  const changed = machines[machines.length - 1];
  await setHeadline(changed.assetId, `${changed.name}: corrected after approval`);
  expect((await releaseVersion(v1.reviewId)).status).toBe("partly_released");
  await prepareVersion(
    org,
    [changed],
    GROUPS.filter((g) => g.key === changed.group).map((g) => ({ ...g, count: 1 }))
  );

  const { context, page } = await signInAs(browser, admin);
  try {
    await page.goto("/dashboard/launch");
    await expect(page.getByText("What changed since version 1")).toBeVisible();
    const live = machines.length - 1;
    await expect(page.getByTestId("diff-stay-live")).toHaveText(
      `${live} machines that version 1 put live stay live. This version doesn't change them.`
    );
    await expect(page.getByText(/^Changed: Headline/)).toBeVisible();
    await expect(page.getByText("Removed", { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
