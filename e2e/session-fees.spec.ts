import { test, expect } from "@playwright/test";
import { expectCurrentUi } from "./current-ui";
import { signIn, signInAsAdmin, getHostPlayerCredentials, hostClubId } from "./helpers";

test("host collects early and after completion, with private, revision-checked fees", async ({
  page,
  context,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(["clipboard-write", "clipboard-read"]);
  await signInAsAdmin(page);
  await page.goto("/club/" + hostClubId + "?tab=setup");
  await expectCurrentUi(page);
  await expect(page.getByRole("region", { name: "Session setup" })).toBeVisible();
  await page.getByLabel("Session name", { exact: true }).fill("Thursday doubles");
  await page.locator(".session-setup summary").filter({ hasText: "Session fees" }).click();
  await page.getByLabel("Enable fees").check();
  await page.getByRole("button", { name: "Calculate expenses" }).click();
  await page.getByLabel("Court rental (RM)").fill("60");
  await page.getByLabel("Shuttle price").selectOption("tube");
  await page.getByLabel("Tube cost (RM)").fill("108");
  await page.locator(".setup-roster-summary").click();
  const roster = page.getByRole("dialog", { name: "Who’s playing?" });
  for (let i = 0; i < 4; i++) await roster.getByRole("checkbox").nth(i).check();
  await roster.getByRole("button", { name: "Done · 4 players" }).click();
  await page.getByRole("button", { name: "Prepare session", exact: true }).click();
  await expect(page).toHaveURL(/\/session\//);
  await expectCurrentUi(page);
  const fees = page.getByRole("button", { name: /Session fees/ });
  await expect(fees).toContainText("RM 15.00");
  await page.getByRole("button", { name: "Share session", exact: true }).click();
  const invite = page.getByRole("region", { name: "Session message" });
  await expect(invite).not.toContainText("RM 15.00");
  await page.getByLabel(/Use RM 15.00/).check();
  await expect(invite).toContainText("Fee: RM 15.00 per person (estimated)");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Start session", exact: true }).click();
  await expectCurrentUi(page, "session");
  const nav = page.getByRole("navigation", { name: "Session navigation" });
  await expect(nav.getByRole("button")).toHaveCount(3);
  await nav.getByRole("button", { name: "Players" }).click();
  await expect(fees).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "test-results/fees-players.png" });
  await fees.click();
  const dialog = page.getByRole("dialog", { name: "Session fees" });
  const early = dialog.getByRole("button", { name: "Record early payment" });
  const back = dialog.getByRole("button", { name: "Back", exact: true });
  const code = new URL(page.url()).pathname.split("/").at(-1);
  const url = "/api/sessions/" + code + "/fees";
  const stale = await (await page.request.get(url)).json();
  await expect(early).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await early.click();
  await dialog.getByRole("checkbox").first().click();
  await expect(dialog.getByText(/15.00 collected/)).toBeVisible();
  const changed = await page.request.patch(url, { data: { ...stale, change: { type: "finalise" } } });
  expect(changed.status()).toBe(409);
  await back.click();
  await dialog.getByRole("button", { name: "One more shuttle" }).click();
  await expect(dialog.getByText("RM 69.00 total · 4 players")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.screenshot({ path: "test-results/fees-live.png" });
  await early.click();
  await expect(dialog.getByRole("button", { name: /Partial.*RM 3.00/ })).toBeVisible();
  await dialog.screenshot({ path: "test-results/fees-early.png" });
  await back.click();
  await back.click();
  await page.getByRole("button", { name: "Finish session", exact: true }).click();
  await page.getByRole("button", { name: /Finish &/ }).click();
  await expectCurrentUi(page);
  await expect(page.getByRole("heading", { name: "Session complete" })).toBeVisible();
  await fees.click();
  await dialog.getByRole("button", { name: "Finalise fees" }).click();
  await expect(dialog.getByText("RM 57.00", { exact: true })).toBeVisible();
  await expect(early).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Partial.*RM 3.00/ })).toBeVisible();
  await dialog.getByRole("button", { name: "Share payment details" }).click();
  await expect(dialog.getByLabel("Message")).toHaveValue(/RM 18.00 per person/);
  await expect(dialog.getByLabel("Message")).not.toHaveValue(/Host Player|Admin E2E/);
  await dialog.getByRole("button", { name: /Add payment instructions/ }).click();
  await dialog.getByLabel("Payment instructions").fill("DuitNow fixture");
  await dialog
    .getByLabel("DuitNow QR")
    .setInputFiles({
      name: "sample.png",
      mimeType: "image/png",
      buffer: await (await import("qrcode")).toBuffer("test payment QR"),
    });
  await expect(dialog.getByAltText("DuitNow QR")).toBeVisible();
  await dialog.getByRole("button", { name: "Save payment details" }).click();
  await expect(dialog.getByLabel("Message")).toHaveValue(/DuitNow fixture/);
  await expect(dialog.getByAltText("DuitNow QR")).toBeVisible();
  await page.goto("/club/" + hostClubId + "?tab=sessions");
  await expectCurrentUi(page, "club");
  await page.getByRole("button", { name: /4 unpaid · RM 57/ }).click();
  await expect(page).toHaveURL(/\/session\//);
  await expectCurrentUi(page);
  await expect(dialog.getByText("Outstanding", { exact: true })).toBeVisible();
  await dialog.screenshot({ path: "test-results/fees-final.png" });
  await dialog.getByRole("checkbox").first().click();
  await expect(dialog.getByText("RM 54.00", { exact: true })).toBeVisible();
  await dialog.locator("summary").click();
  await dialog.getByRole("button", { name: "Edit finalised fees" }).click();
  await dialog.getByRole("button", { name: "Reopen fees", exact: true }).click();
  await dialog.getByRole("button", { name: "Edit fees" }).click();
  await dialog.getByRole("button", { name: "Add expense" }).click();
  await dialog.getByLabel("Expense", { exact: true }).fill("Water");
  await dialog.getByLabel("Cost (RM)", { exact: true }).fill("3");
  await dialog.getByRole("button", { name: "Save fees" }).click();
  await dialog.getByRole("button", { name: /Split between/ }).click();
  await dialog.getByLabel("Host who paid upfront").selectOption({ label: "Host Player 1" });
  await dialog.getByLabel("Host Player 3", { exact: true }).uncheck();
  await dialog.getByRole("button", { name: "Save split" }).click();
  await early.click();
  await expect(dialog.getByText("RM 18.00 collected · RM 30.00 due")).toBeVisible();
  await dialog.getByRole("button", { name: /Admin E2E Partial/ }).click();
  await dialog.getByLabel("Total received (RM)").fill("24");
  await dialog.getByRole("button", { name: "Save payment" }).click();
  await expect(dialog.getByText(/24.00 collected/)).toBeVisible();
  await back.click();
  await dialog.getByRole("button", { name: "Finalise fees" }).click();
  await expect(dialog.getByText("RM 24.00", { exact: true }).first()).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Mark paid for Host Player 2" }).click();
  await expect(dialog.getByText("All paid", { exact: true })).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Undo payment for Host Player 2" }).click();
  await expect(dialog.getByText("Outstanding", { exact: true })).toBeVisible();
  await signIn(page, getHostPlayerCredentials(1));
  expect((await page.request.get(url)).status()).toBe(403);
  expect((await page.request.patch(url, { data: { ...stale, change: { type: "finalise" } } })).status()).toBe(403);
  expect((await page.request.get("/api/clubs/" + hostClubId + "/fees")).status()).toBe(403);
  expect(await (await page.request.get("/api/session-fees/preferences")).json()).toMatchObject({
    instructions: "",
    qrImage: null,
  });
});
