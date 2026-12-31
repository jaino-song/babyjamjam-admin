import { expect, test } from "@playwright/test";

test.describe("Mobile messages route", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("redirects /messages to the maker while explicit send links retain their query", async ({ page }) => {
    await page.goto("/messages");
    await expect(page).toHaveURL(/\/messages\/compose$/);
    await expect(page.getByRole("button", { name: "메시지 제작", exact: true })).toHaveAttribute("aria-pressed", "true");

    await page.goto("/messages/new?template=PRICE_INFO");
    await expect(page).toHaveURL(/\/messages\/new\?template=PRICE_INFO$/);
    await expect(page.locator('form[data-form="messages-new-form"]')).toBeVisible();
  });

  test("opens the maker from the bottom tab without an intermediate screen", async ({ page }) => {
    await page.route("**/api/settings/message-sender-approval*", async (route) => {
      // Hold approval long enough for a permission skeleton to be observable.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.fulfill({
        json: { approvalStatus: "approved", isApproved: true, canRequest: true, senderPhone: "01012345678" },
      });
    });
    await page.goto("/clients");
    const messagesTab = page.locator('[data-slot="mobile-bottom-nav-messages"]');
    await expect(messagesTab).toBeVisible();

    // Record what each painted frame shows between leaving this page and the maker.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as Window & { __screens?: string[] }).__screens = seen;
      const sample = () => {
        if (location.pathname.startsWith("/messages")) {
          const screen = document.querySelector<HTMLElement>('[data-slot="messages-page"]');
          const name = screen?.dataset.component ?? "blank";
          if (seen.at(-1) !== name) seen.push(name);
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await messagesTab.click();
    await expect(page).toHaveURL(/\/messages\/compose$/);
    await expect(page.locator('[data-component="mobile_messages-compose_page"]')).toBeVisible();

    const screens = await page.evaluate(() => (window as Window & { __screens?: string[] }).__screens);
    expect(screens).toEqual(["mobile_messages-compose_page"]);
  });
});
