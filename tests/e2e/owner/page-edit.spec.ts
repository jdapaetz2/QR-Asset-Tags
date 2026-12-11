import { randomUUID } from "node:crypto";

import { test, expect, type Locator, type Page } from "@playwright/test";

import { ROLES } from "../support/roles";
import { largeJpeg } from "../support/actions";
import { ASSET, ORG_A, serviceClient } from "../../security/setup/fixtures";
import {
  createHeldDrafts,
  createLaunchOrg,
  createOrgUser,
  isHeld,
  prepareVersion,
  removeLaunchOrg,
  signInAs,
  type LaunchGroupSpec,
  type LaunchMachine,
  type LaunchOrg,
  type LaunchUser,
} from "../support/launch";

/**
 * After E5B (2026-12-11) — Mulemark changes a machine's page on the customer's instruction, in the owner console, on a
 * disposable organization of its own (an applied batch, its held drafts and an open version):
 *   - the Machines tab lists the customer's machines with their state, and the preview links to the editor;
 *   - the owner changes a held machine's quick start, adds a manual link and makes it staff only, and adds a photo:
 *     every save carries who at the customer asked, writes one activity_log line with the owner as actor, and leaves
 *     the machine held and unpublished;
 *   - the customer's review page then says those machines changed after the version was prepared;
 *   - another organization's machine is not found, the showcase organization can't be edited, and customer
 *     Administrators and staff never reach the editor.
 */

const GROUPS: LaunchGroupSpec[] = [{ key: "model-p", label: "Model P trailer", count: 2 }];
const SAVE_TIMEOUT_MS = 60_000;

let org: LaunchOrg;
let showcase: LaunchOrg;
let showcaseAsset: string;
let admin: LaunchUser;
let machines: LaunchMachine[];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  org = await createLaunchOrg("Page edit E2E");
  admin = await createOrgUser(org, "customer_admin", "Dana Smith");
  machines = await createHeldDrafts(org, GROUPS);
  await prepareVersion(org, machines, GROUPS);

  // A showcase organization (the Demo plan) with one machine. The plan guard runs on update only, so the insert keeps it.
  const run = randomUUID().slice(0, 8);
  showcase = { id: randomUUID(), name: `Page edit showcase ${run}`, run };
  const s = serviceClient();
  const created = await s
    .from("organizations")
    .insert({ id: showcase.id, name: showcase.name, slug: `page-edit-showcase-${run}`, status: "active", plan_key: "demo", asset_limit: null });
  if (created.error) throw new Error(`showcase org: ${created.error.message}`);
  showcaseAsset = randomUUID();
  const asset = await s.from("assets").insert({
    id: showcaseAsset,
    organization_id: showcase.id,
    asset_code: `SC-${run.slice(0, 4).toUpperCase()}`,
    asset_name: "Showcase excavator",
    category: "Excavator",
    public_status: "private",
  });
  if (asset.error) throw new Error(`showcase asset: ${asset.error.message}`);
});

test.afterAll(async () => {
  if (org) await removeLaunchOrg(org);
  if (showcase) await removeLaunchOrg(showcase);
});

const machinesUrl = () => `/owner/organizations/${org.id}/machines`;
const editUrl = (assetId: string, orgId = org.id) => `/owner/organizations/${orgId}/assets/${assetId}/edit`;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Who at the customer asked, and how (the date defaults to today). */
async function fillInstruction(scope: Page | Locator, reference: string) {
  await scope.getByLabel("Their name").fill("Dana Smith");
  await scope.getByLabel("Their title").fill("Owner");
  // The "How" label's name also carries the chosen option's text, so the field is found by its name.
  await scope.locator('select[name="channel"]').selectOption("email");
  await scope.getByLabel("Reference").fill(reference);
}

type EditLine = { actor_user_id: string; metadata_json: Record<string, unknown> };

/** The owner's edit lines for one machine, oldest first (the service role reads the log). */
async function editLines(assetId: string): Promise<EditLine[]> {
  const { data, error } = await serviceClient()
    .from("activity_log")
    .select("actor_user_id, metadata_json")
    .eq("organization_id", org.id)
    .eq("entity_type", "asset")
    .eq("entity_id", assetId)
    .eq("action", "owner.page_edited")
    .order("created_at", { ascending: true });
  if (error) throw new Error(`editLines: ${error.message}`);
  return (data ?? []) as EditLine[];
}

async function ownerProfileId(): Promise<string> {
  const { data, error } = await serviceClient().from("profiles").select("id").eq("email", ROLES.owner.email).single();
  if (error || !data) throw new Error(`ownerProfileId: ${error?.message}`);
  return data.id as string;
}

test.describe("the platform owner", () => {
  test.use({ storageState: ROLES.owner.storageState });

  test("sees the customer's machines, held, filters them, and opens the editor from the preview", async ({ page }) => {
    await page.goto(machinesUrl());
    await expect(page.getByRole("heading", { name: "Machines", level: 1 })).toBeVisible();
    await expect(page.getByTestId("owner-machine-row")).toHaveCount(machines.length);
    await expect(page.getByTestId("owner-machine-row").getByText("Held", { exact: true })).toHaveCount(machines.length);

    await page.getByLabel("Filter by unit number or name").fill(machines[1].code);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await expect(page.getByTestId("owner-machine-row")).toHaveCount(1);

    await page.getByRole("link", { name: `Preview ${machines[1].code}` }).click();
    await expect(page.getByRole("heading", { name: "Draft page preview" })).toBeVisible();
    await page.getByRole("link", { name: "Change this page" }).click();
    await expect(page).toHaveURL(new RegExp(`${escape(editUrl(machines[1].assetId))}$`));
    await expect(page.getByTestId("after-save-notice")).toContainText("Waiting for its launch approval");
    await expect(page.getByText("None yet.")).toBeVisible();
  });

  test("changes a held machine's quick start on the customer's instruction: still held, unpublished, recorded @critical", async ({ page }) => {
    const m = machines[0];
    const text = "Check the fluids and the tyre pressures, then start the engine and let it warm up.";
    await page.goto(editUrl(m.assetId));
    await page.getByRole("link", { name: "Page text" }).click();
    await expect(page).toHaveURL(new RegExp(`${escape(editUrl(m.assetId))}/text$`));
    // Owner mode: no publish switch, and no link to the public page.
    await expect(page.locator('input[name="is_published"]')).toHaveCount(0);
    await expect(page.getByText("Saving keeps the page's published setting as it is.")).toBeVisible();

    await page.locator('textarea[name="quick_start_text"]').fill(text);
    await fillInstruction(page, "Re: the quick start");
    await page.getByRole("button", { name: "Save page text" }).click();

    await expect(page).toHaveURL(new RegExp(`${escape(editUrl(m.assetId))}\\?done=text$`), { timeout: SAVE_TIMEOUT_MS });
    await expect(page.getByText("The page text is saved and recorded.")).toBeVisible();
    const history = page.getByTestId("page-edit-history");
    await expect(history).toContainText("Page text: Quick start");
    await expect(history).toContainText("Asked by Dana Smith, Owner, by email on");
    await expect(history).toContainText("(Re: the quick start)");

    const stored = await serviceClient().from("equipment_pages").select("quick_start_text, is_published").eq("asset_id", m.assetId).single();
    expect(stored.data).toEqual({ quick_start_text: text, is_published: false });
    expect(await isHeld(m.assetId)).toBe(true);
    const lines = await editLines(m.assetId);
    expect(lines).toHaveLength(1);
    expect(lines[0].actor_user_id).toBe(await ownerProfileId());
    expect(lines[0].metadata_json).toMatchObject({
      change: "text",
      summary: "Page text: Quick start",
      asset_code: m.code,
      instruction: { person: "Dana Smith", title: "Owner", channel: "email", reference: "Re: the quick start" },
    });
  });

  test("adds a manual link, then makes it staff only, each on the customer's instruction", async ({ page }) => {
    const m = machines[0];
    await page.goto(`${editUrl(m.assetId)}/documents`);
    await expect(page.getByText("No documents yet.")).toBeVisible();
    await page.locator('input[name="title"]').fill("Operator manual");
    await page.getByLabel("Visibility").selectOption("public");
    await page.getByLabel("Link URL").fill("https://example.com/operator-manual.pdf");
    await fillInstruction(page, "Re: the manual");
    await page.getByRole("button", { name: "Add document" }).click();
    await expect(page).toHaveURL(/\?done=document_added$/, { timeout: SAVE_TIMEOUT_MS });
    await expect(page.getByTestId("page-edit-history")).toContainText('Added "Operator manual" (Manual, a link, public)');

    await page.goto(`${editUrl(m.assetId)}/documents`);
    await page.getByRole("link", { name: "Change or remove Operator manual" }).click();
    // Two forms carry the instruction here (save and remove): fill the save form's.
    const save = page.locator("form", { has: page.getByRole("button", { name: "Save document" }) });
    await save.getByLabel("Visibility").selectOption("private");
    await fillInstruction(save, "Re: keep the manual for staff");
    await save.getByRole("button", { name: "Save document" }).click();
    await expect(page).toHaveURL(/\?done=document_edited$/, { timeout: SAVE_TIMEOUT_MS });
    await expect(page.getByTestId("page-edit-history")).toContainText('"Operator manual": public → staff only');

    const docs = await serviceClient().from("documents").select("title, visibility, url, organization_id").eq("asset_id", m.assetId);
    expect(docs.data).toEqual([
      { title: "Operator manual", visibility: "private", url: "https://example.com/operator-manual.pdf", organization_id: org.id },
    ]);
    expect((await editLines(m.assetId)).map((l) => l.metadata_json.change)).toEqual(["text", "document_added", "document_edited"]);
    expect(await isHeld(m.assetId)).toBe(true);
  });

  test("adds a photo on the customer's instruction, stored in the customer's own folder", async ({ page }) => {
    const m = machines[1];
    await page.goto(`${editUrl(m.assetId)}/photo`);
    const form = page.locator("form", { has: page.locator('input[name="file"]') });
    await form.locator('input[name="file"]').setInputFiles(await largeJpeg("cover.jpg", 300_000));
    await fillInstruction(form, "Re: a better photo");
    await form.getByRole("button", { name: "Save photo and checklist", exact: true }).click();
    await expect(page).toHaveURL(/\?done=photo$/, { timeout: SAVE_TIMEOUT_MS });
    await expect(page.getByTestId("page-edit-history")).toContainText("Photo added");

    const cover = await serviceClient().from("assets").select("cover_image_url").eq("id", m.assetId).single();
    expect(cover.data?.cover_image_url).toMatch(
      new RegExp(`/storage/v1/object/public/public-assets/org/${org.id}/asset/${m.assetId}/cover/[0-9a-f-]{36}\\.jpg$`)
    );
    expect((await editLines(m.assetId)).map((l) => l.metadata_json.change)).toEqual(["photo"]);
    expect(await isHeld(m.assetId)).toBe(true);
  });

  test("a machine of another organization is not found under this one", async ({ page }) => {
    for (const path of [editUrl(ASSET.A_PRIVATE), `${editUrl(ASSET.A_PRIVATE)}/text`, `${editUrl(ASSET.A_PRIVATE)}/documents`]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
    }
  });

  test("the showcase organization can be previewed but not edited", async ({ page }) => {
    await page.goto(`/owner/organizations/${showcase.id}/machines`);
    await expect(page.getByTestId("owner-machine-row")).toHaveCount(1);
    await expect(page.getByRole("link", { name: /^Preview / })).toHaveCount(1);
    await expect(page.getByRole("link", { name: /^Edit / })).toHaveCount(0);

    await page.goto(editUrl(showcaseAsset, showcase.id));
    await expect(page.getByText("Editing is off for the showcase organization")).toBeVisible();
    await expect(page.getByRole("link", { name: "Page text" })).toHaveCount(0);
    const response = await page.goto(`${editUrl(showcaseAsset, showcase.id)}/text`);
    expect(response?.status()).toBe(404);
  });
});

test("the customer's review page then says those machines changed after the version was prepared", async ({ browser }) => {
  const { context, page } = await signInAs(browser, admin);
  try {
    await page.goto("/dashboard/launch");
    const notice = page.getByText("Something changed after this version was prepared");
    await expect(notice).toBeVisible();
    for (const m of machines) await expect(notice).toContainText(m.code);
  } finally {
    await context.close();
  }
});

test.describe("a customer Administrator", () => {
  test.use({ storageState: ROLES.admin.storageState });

  test("is sent back to their dashboard from the editor, even for their own machine", async ({ page }) => {
    for (const path of [`/owner/organizations/${ORG_A}/machines`, `${editUrl(ASSET.A_PRIVATE, ORG_A)}/text`]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/dashboard/);
    }
  });
});

test.describe("customer staff", () => {
  test.use({ storageState: ROLES.staff.storageState });

  test("are sent back to their dashboard from the editor", async ({ page }) => {
    for (const path of [`/owner/organizations/${ORG_A}/machines`, editUrl(ASSET.A_PRIVATE, ORG_A)]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/dashboard/);
    }
  });
});
