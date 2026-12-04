import { test, expect } from "@playwright/test";

import { ROLES } from "../support/roles";
import { ASSET, ORG_A } from "../../security/setup/fixtures";

/**
 * Engineering Phase E4B — the owner's draft page preview (/owner/organizations/<org>/assets/<asset>/preview), which
 * every machine of an onboarding batch report links to: the scan page's own view before release, readable on a phone
 * (390 px wide, no sideways scrolling), always inside the organization in the URL, and for the platform owner only.
 */
const preview = (org: string, asset: string) => `/owner/organizations/${org}/assets/${asset}/preview`;

test.describe("the platform owner", () => {
  test.use({ storageState: ROLES.owner.storageState });

  test("sees a private machine's draft page, readable at phone width @critical", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(preview(ORG_A, ASSET.A_PRIVATE));
    await expect(page.getByRole("heading", { name: "Draft page preview" })).toBeVisible();
    await expect(page.getByText("No page yet: not visible to visitors")).toBeVisible();
    await expect(page.getByText("A Private", { exact: true }).first()).toBeVisible();
    // Staff-only documents never appear, even to the owner, because the preview shows what visitors would see.
    await expect(page.getByText("A private manual")).toHaveCount(0);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways).toBeLessThanOrEqual(0);
  });

  test("a machine of another organization is not found under this one", async ({ page }) => {
    const response = await page.goto(preview(ORG_A, ASSET.B_PRIVATE));
    expect(response?.status()).toBe(404);
  });
});

test.describe("a customer admin", () => {
  test.use({ storageState: ROLES.admin.storageState });

  test("is sent back to their dashboard, even for their own machine", async ({ page }) => {
    await page.goto(preview(ORG_A, ASSET.A_PRIVATE));
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole("heading", { name: "Draft page preview" })).toHaveCount(0);
  });
});
