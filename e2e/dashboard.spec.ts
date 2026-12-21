import { expect, test } from "@playwright/test";
import { expectCurrentUi } from "./current-ui";
import { getHostPlayerCredentials, signIn, signInAsAdmin } from "./helpers";

test("an admin creates a club with a join code and approves another player", async ({
  page, browser, baseURL,
}) => {
  const clubName = `E2E Dashboard Club ${Date.now()}`;
  const code = "ClubSecret123";
  await page.setViewportSize({ width: 320, height: 568 });
  await signInAsAdmin(page);
  await expectCurrentUi(page);
  await page.getByRole("button", { name: "Create club", exact: true }).click();
  const create = page.getByRole("dialog", { name: "Create club" });
  const submit = create.getByRole("button", { name: "Create club" });
  const name = create.getByLabel("Club name");
  await name.fill("E2E Host Club");
  await create.getByRole("switch", { name: "Require join code" }).click();
  await create.getByLabel("Club join code").fill(code);
  await submit.click();
  await expect(create.getByRole("alert")).toHaveText("Club name already exists");
  await expect(submit).toBeInViewport({ ratio: 1 });
  await name.fill(clubName);
  await expect(create.getByRole("alert")).toHaveCount(0);
  await submit.click();
  await expectCurrentUi(page, "club");
  const createdClubPath = new URL(page.url()).pathname;
  await expect(page.getByRole("button", { name: `Switch club, current ${clubName}` })).toBeVisible();

  const player = await browser.newPage({ baseURL });
  try {
    await signIn(player, getHostPlayerCredentials(1));
    await player.goto("/?chooser=1");
    await expectCurrentUi(player);
    await player.getByRole("button", { name: "Join a club", exact: true }).click();
    const join = player.getByRole("dialog", { name: "Join a club" });
    await join.getByLabel("Search clubs by name").fill(clubName);
    await join.getByRole("button", { name: new RegExp(clubName) }).click();
    await join.getByLabel("Club join code").fill(code);
    await join.getByRole("button", { name: "Continue" }).click();
    await join.getByRole("button", { name: "I’m new to this club" }).click();
    await join.getByRole("button", { name: "Send request" }).click();
    await expect(join.getByText("Waiting for admin approval")).toBeVisible();

    await page.goto(`${createdClubPath}/admin?tab=requests`);
    await expectCurrentUi(page, "club");
    const request = page.locator(".admission-review-card").filter({ hasText: "Host Player 1" });
    await request.getByRole("button", { name: "Approve as new local profile" }).click();
    await expect(request).toHaveCount(0);
    await join.getByRole("button", { name: "Refresh status" }).click();
    await join.getByRole("button", { name: "Open club" }).click();
    await expectCurrentUi(player, "club");
    expect(new URL(player.url()).pathname).toBe(createdClubPath);
  } finally {
    await player.close();
  }
});
