import { test, expect } from "@playwright/test";

import { ROLES } from "../support/roles";
import { createAsset, profileIdByEmail, readAssetActiveSession, readRentalSessions } from "../support/seed";

/**
 * Part C — staff rent a machine out and take it back from the Assets list: the "Mark rented" dialog, then the
 * "Mark returned" button. Both are signed-in writes to asset_rental_sessions, which migration 0047 narrows: a member
 * starts only an active rental in their own name (the start time comes from the database), and a return names
 * whoever closed it. Checked with service-role reads.
 */
test.use({ storageState: ROLES.staff.storageState });

test("staff mark a machine rented, then returned, from the assets list @critical", async ({ page }) => {
  const { assetId, shortCode } = await createAsset();
  const staffProfile = await profileIdByEmail(ROLES.staff.email);
  const reference = `PO-${shortCode.slice(-6).toUpperCase()}`;

  // The search matches the disposable machine's name, so its row is the only one listed.
  await page.goto(`/dashboard/assets?q=${shortCode}`);
  const row = page.getByRole("row", { name: new RegExp(shortCode) });
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "Mark rented" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "Mark rented" })).toBeVisible();
  await dialog.getByLabel("Renter / customer").fill("E2E Rental Co");
  await dialog.getByLabel("Rental reference").fill(reference);
  await dialog.getByRole("button", { name: "Mark rented" }).click();

  await expect(row.getByRole("button", { name: "Mark returned" })).toBeVisible();
  const [started] = await readRentalSessions(assetId);
  expect(started).toMatchObject({
    status: "active",
    created_by_profile_id: staffProfile,
    renter_label: "E2E Rental Co",
    rental_reference: reference,
    returned_at: null,
    returned_by_profile_id: null,
  });
  expect(started.started_at).toBeTruthy();
  expect(await readAssetActiveSession(assetId)).toBe(started.id);

  // "Mark returned" asks for a native confirm first.
  page.once("dialog", (confirm) => void confirm.accept());
  await row.getByRole("button", { name: "Mark returned" }).click();

  await expect(row.getByRole("button", { name: "Mark rented" })).toBeVisible();
  const sessions = await readRentalSessions(assetId);
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ id: started.id, status: "returned", returned_by_profile_id: staffProfile });
  expect(sessions[0].returned_at).not.toBeNull();
  expect(await readAssetActiveSession(assetId)).toBeNull();
});
