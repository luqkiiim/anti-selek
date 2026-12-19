import { devices, expect, test, type Page } from "@playwright/test";
import { expectCurrentUi } from "./current-ui";
import { hostClubId, signInAsAdmin } from "./helpers";

const clubUrl = `/club/${hostClubId}?tab=club`;
const title = "Add to Home Screen";

async function openClub(page: Page) {
  await page.goto(clubUrl);
  await expectCurrentUi(page, "club");
  await expect(page.getByRole("region", { name: "Club activity" })).toBeVisible();
}

test.describe("Home screen on iPhone", () => {
  test.use({ userAgent: devices["iPhone 13"].userAgent, viewport: devices["iPhone 13"].viewport });

  test("waits for a return visit and keeps instructions available after dismissal", async ({ page, context }) => {
    await signInAsAdmin(page);
    await openClub(page);
    await expect(page.getByRole("button", { name: title })).toHaveCount(0);

    const returning = await context.newPage();
    await openClub(returning);
    await returning.getByRole("button", { name: "Dismiss home screen suggestion" }).click();
    await openClub(returning);
    await expect(returning.getByRole("button", { name: title })).toHaveCount(0);

    await returning.getByRole("button", { name: "Profile", exact: true }).click();
    await returning.getByRole("button", { name: "Account settings" }).click();
    await returning.getByRole("dialog", { name: "Your account" }).getByRole("button", { name: title }).click();
    await expect(returning.getByRole("dialog", { name: title })).toContainText("Share");
  });
});

test.describe("Home screen on Android", () => {
  test.use({ userAgent: devices["Pixel 5"].userAgent, viewport: devices["Pixel 5"].viewport });

  test("uses each native prompt once, falls back to instructions and hides after install", async ({ page, context }) => {
    await signInAsAdmin(page);
    const returning = await context.newPage();
    await openClub(returning);
    const install = returning.getByRole("button", { name: title });
    await returning.evaluate(() => {
      const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt: async () => {
          document.body.dataset.prompted = "true";
          return { outcome: "dismissed" };
        },
      });
      window.dispatchEvent(event);
    });
    await install.click();
    await expect(returning.locator("body")).toHaveAttribute("data-prompted", "true");
    const guide = returning.getByRole("dialog", { name: title });
    await expect(guide).toHaveCount(0);
    await install.click();
    await expect(guide).toContainText("Chrome");
    await guide.getByRole("button", { name: "Close" }).click();
    await returning.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(install).toHaveCount(0);
  });
});
