import { randomUUID } from "node:crypto";

import { test, expect } from "@playwright/test";

import { E2E_BASE_URL, ROLES } from "../support/roles";
import { expectNoHorizontalOverflow } from "../support/actions";
import {
  createHeldDrafts,
  createLaunchOrg,
  isHeld,
  prepareVersion,
  readApproval,
  readReviewStatus,
  removeLaunchOrg,
  setHeadline,
  type LaunchGroupSpec,
  type LaunchMachine,
  type LaunchOrg,
  type PreparedVersion,
} from "../support/launch";

/**
 * Engineering Phase E5A — the whole customer path on a fresh organization, at phone width:
 *   1. the platform owner creates an Administrator's invite link (no email is sent);
 *   2. the invitee opens it, continues, sets a password and lands on their dashboard;
 *   3. they check version 1 and ask for changes to one model;
 *   4. the operator corrects that page and prepares version 2;
 *   5. they see what changed and approve version 2 with their name and title.
 * The database then holds their own approval of exactly version 2, with the pilot wording, and nothing went live.
 */

const GROUPS: LaunchGroupSpec[] = [
  { key: "model-l", label: "Model L excavator", count: 2 },
  { key: "model-m", label: "Model M trailer", count: 1 },
];

let org: LaunchOrg;
let machines: LaunchMachine[];
let v1: PreparedVersion;

test.beforeAll(async () => {
  org = await createLaunchOrg("Launch invite E2E");
  machines = await createHeldDrafts(org, GROUPS);
  v1 = await prepareVersion(org, machines, GROUPS);
});

test.afterAll(async () => {
  if (org) await removeLaunchOrg(org);
});

test("an invited Administrator accepts, asks for changes, then approves the next version @critical", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const email = `dana-${org.run}@launch.e2e.a3test`;
  const password = `Lx-${randomUUID()}`;

  // 1. The platform owner creates the invite link.
  let inviteUrl = "";
  const owner = await browser.newContext({ baseURL: E2E_BASE_URL, storageState: ROLES.owner.storageState });
  try {
    const op = await owner.newPage();
    await op.goto(`/owner/organizations/${org.id}/users`);
    const create = op.getByRole("button", { name: "Create invite link" });
    const form = op.locator("form").filter({ has: create });
    await form.getByLabel("Email").fill(email);
    await form.getByLabel("Name", { exact: true }).fill("Dana Smith");
    await form.getByRole("combobox", { name: "Role" }).selectOption("customer_admin");
    await create.click();
    const link = form.locator("code");
    await expect(link).toContainText("/auth/action?token_hash=");
    inviteUrl = ((await link.textContent()) ?? "").trim();
  } finally {
    await owner.close();
  }
  expect(inviteUrl.startsWith(`${E2E_BASE_URL}/auth/action?`)).toBe(true);

  // 2. The invitee accepts, sets a password and lands on the dashboard, where the version waits for them.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(inviteUrl);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL("**/auth/set-password");
  await page.getByLabel("New password").fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Set password & continue" }).click();
  await page.waitForURL("**/dashboard");
  await page.goto("/dashboard");
  const notice = page.getByTestId("launch-ready-notice");
  await expect(notice).toContainText(v1.label);

  // 3. They check version 1 and ask for changes to one model.
  await notice.getByRole("link", { name: "Check your pages" }).click();
  await expect(page).toHaveURL(/\/dashboard\/launch$/);
  const ask = page.getByRole("button", { name: "Ask for changes" });
  const changes = page.locator("form").filter({ has: ask });
  await changes.getByLabel("What should change?").fill("The Model L page should say to check the tracks first.");
  await changes.getByLabel("Model L excavator", { exact: true }).check();
  await ask.click();
  await expect(page).toHaveURL(/done=changes/);
  await expect(page.getByText(/^Your changes are sent\./)).toBeVisible();
  await expect(page.getByText("Changes asked for", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: `Approve ${v1.label}` })).toHaveCount(0);
  const history = page.getByTestId("launch-history");
  await expect(history).toContainText("Dana Smith asked for changes.");
  await expect(history).toContainText("The Model L page should say to check the tracks first.");
  expect(await readReviewStatus(v1.reviewId)).toBe("changes_requested");

  // 4. The operator corrects the page and prepares version 2.
  await setHeadline(machines[0].assetId, "Check the tracks first, then the fluids");
  const v2 = await prepareVersion(org, machines, GROUPS);
  expect(v2.version).toBe(2);

  // 5. They see what changed, and approve version 2 with their name and title.
  await page.goto("/dashboard/launch");
  await expect(page.getByText(v2.label).first()).toBeVisible();
  await expect(page.getByText("What changed since version 1")).toBeVisible();
  await expect(page.getByText("Changed: Headline")).toHaveCount(1);
  await expectNoHorizontalOverflow(page);

  const approveButton = page.getByRole("button", { name: `Approve ${v2.label}` });
  const approve = page.locator("form").filter({ has: approveButton });
  await approve.getByLabel("Your title", { exact: true }).fill("Operations manager");
  await expect(approve.getByTestId("launch-ack-text")).toContainText("Operations manager");
  await approve.getByLabel("Your name", { exact: true }).fill("Dana Smith");
  await approve.getByLabel("I checked one page for each model and the list of machines.").check();
  await approveButton.click();

  await expect(page).toHaveURL(/done=approved/);
  await expect(page.getByText(/^Thank you\. Your approval is recorded\./)).toBeVisible();
  await expect(page.getByText(/^Approved in the app by Dana Smith, Operations manager on /).first()).toBeVisible();
  await expect(page.getByText(/on their instruction/)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // The database holds their own approval of exactly version 2; version 1 stays superseded without one.
  const stored = await readApproval(v2.reviewId);
  expect(stored).toMatchObject({
    approver_kind: "customer",
    typed_name: "Dana Smith",
    typed_title: "Operations manager",
    recorded_by_name: null,
    instructed_channel: null,
    ack_version: "pilot-1",
    content_sha256: v2.contentSha,
    review_label: v2.label,
  });
  expect(await readApproval(v1.reviewId)).toBeNull();
  expect(await readReviewStatus(v1.reviewId)).toBe("superseded");
  expect(await readReviewStatus(v2.reviewId)).toBe("approved");
  // Nothing went live: the release is the operator's separate step.
  for (const m of machines) expect(await isHeld(m.assetId)).toBe(true);
});
