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

  test("shows immediately, snoozes until reload and remembers a confirmed addition", async ({ page }) => {
    await signInAsAdmin(page);
    await openClub(page);
    const install = page.getByRole("button", { name: title });
    await expect(install).toBeVisible();
    await page.getByRole("button", { name: "Dismiss home screen suggestion" }).click();
    await expect(install).toHaveCount(0);

    await openClub(page);
    await install.click();
    const guide = page.getByRole("dialog", { name: title });
    await expect(guide).toContainText("Share");
    await guide.getByRole("button", { name: "I’ve already added it" }).click();
    await expect(install).toHaveCount(0);
    await openClub(page);
    await expect(install).toHaveCount(0);

    await page.getByRole("button", { name: "Profile", exact: true }).click();
    await page.getByRole("button", { name: "Account settings" }).click();
    await page.getByRole("dialog", { name: "Your account" }).getByRole("button", { name: title }).click();
    await expect(guide).toContainText("Share");
  });
});

test.describe("Home screen on Android", () => {
  test.use({ userAgent: devices["Pixel 5"].userAgent, viewport: devices["Pixel 5"].viewport });

  test("detects an existing installation and shows the banner again after removal", async ({ page }) => {
    await signInAsAdmin(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "getInstalledRelatedApps", {
        value: async () => sessionStorage.removed ? [] : [{ platform: "webapp", url: "/manifest.webmanifest" }],
      });
    });
    await openClub(page);
    const install = page.getByRole("button", { name: title });
    await expect(install).toHaveCount(0);
    await page.evaluate(() => { sessionStorage.removed = "true"; });
    await openClub(page);
    await expect(install).toBeVisible();
  });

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
