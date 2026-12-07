import { test, expect } from "@playwright/test";

import { ROLES } from "../support/roles";
import { assetExists, createAsset, createDraftAsset } from "../support/seed";

/**
 * The asset page's Lifecycle section (migration 0046): archiving is the safe path for every member and keeps the
 * asset's history; only an Administrator deletes, and only an asset added by mistake, before it has any history.
 */

const ADMIN_NOTE = "Delete is only for an asset added by mistake, before it has any history.";

test.describe("as an Administrator", () => {
  test.use({ storageState: ROLES.admin.storageState });

  test("deletes a fresh draft after confirming, and returns to the list", async ({ page }) => {
    const { assetId, assetCode } = await createDraftAsset();
    await page.goto(`/dashboard/assets/${assetId}`);
    await expect(page.getByText(ADMIN_NOTE)).toBeVisible();

    let asked = "";
    page.once("dialog", (dialog) => {
      asked = dialog.message();
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Delete permanently" }).click();
    await expect(page).toHaveURL(/\/dashboard\/assets(\?.*)?$/);
    expect(asked).toBe(`Permanently delete ${assetCode}? This cannot be undone.`);
    expect(await assetExists(assetId)).toBe(false);
  });

  test("an asset with a QR code says to archive it, and Archive then Restore both work", async ({ page }) => {
    const { assetId } = await createAsset();
    await page.goto(`/dashboard/assets/${assetId}`);
    await expect(
      page.getByText("This asset has QR links and an equipment page. Archive it instead to keep its history.")
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete permanently" })).toHaveCount(0);

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByText(/This asset is archived\./)).toBeVisible();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(page.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
    expect(await assetExists(assetId)).toBe(true);
  });
});

test.describe("as staff", () => {
  test.use({ storageState: ROLES.staff.storageState });

  test("can archive, but is never offered a permanent delete", async ({ page }) => {
    const { assetId } = await createDraftAsset();
    await page.goto(`/dashboard/assets/${assetId}`);
    await expect(page.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete permanently" })).toHaveCount(0);
    await expect(page.getByText(ADMIN_NOTE)).toHaveCount(0);
  });
});
