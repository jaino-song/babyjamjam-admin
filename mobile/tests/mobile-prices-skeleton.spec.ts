import { expect, type Locator, type Page, test } from "@playwright/test";

const years = [2024, 2025, 2026];
const priceTypes = ["A가1형", "A통합1형", "A라1형", "A가2형", "A통합2형", "A라2형"];
const listCard = "mobile_prices_page_detail-sheet_stack_list-page_content_list-card";

async function mockPricesApi(page: Page, yearsReady?: Promise<void>, pricesReady?: Promise<void>) {
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: "owner-1", name: "관리자", role: "owner" }),
    });
  });
  await page.route("**/api/voucher-price-infos/years", async (route) => {
    await yearsReady;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(years),
    });
  });
  await page.route("**/api/voucher-price-infos/type**", async (route) => {
    await pricesReady;
    const type = new URL(route.request().url()).searchParams.get("type");
    const matchingPrices = priceTypes.flatMap((priceType, index) => priceType === type ? [{
      id: index + 1,
      type: priceType,
      duration: "5",
      fullPrice: "1000000",
      grant: "700000",
      actualPrice: "300000",
    }] : []);

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(matchingPrices),
    });
  });
}

async function filterGeometry(page: Page, yearFilter: Locator, typeFilter: Locator) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(yearFilter).toBeVisible();
  await expect(typeFilter).toBeVisible();
  const year = await yearFilter.boundingBox();
  const type = await typeFilter.boundingBox();
  expect(year).not.toBeNull();
  expect(type).not.toBeNull();
  return { year, type };
}

test.describe("Mobile prices skeletons", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("renders skeleton filters, count, and rows while prices load", async ({ page }) => {
    let releaseYears: () => void = () => {};
    let releasePrices: () => void = () => {};
    const yearsReady = new Promise<void>((resolve) => {
      releaseYears = resolve;
    });
    const pricesReady = new Promise<void>((resolve) => {
      releasePrices = resolve;
    });

    await mockPricesApi(page, yearsReady, pricesReady);

    await page.goto("/prices");
    await expect(page.locator('[data-slot="prices-page"]')).toBeVisible();
    await page.waitForFunction(() => document.body.classList.contains("mobile-prices-route"));

    const yearFilter = page.locator(`[data-component="${listCard}_year-filter"]`);
    const typeFilter = page.locator(`[data-component="${listCard}_filters"]`);
    const yearPlaceholders = yearFilter.locator('[data-loading="true"]');
    const typePlaceholders = typeFilter.locator('[data-loading="true"]');
    const countPlaceholder = page.locator(`[data-component="${listCard}_header_count-skeleton"]`);
    const skeletonBase = `${listCard}_body_rows-skeleton`;
    const rowsSkeleton = page.locator(`[data-component="${skeletonBase}"]`);
    const variantPlaceholder = page.locator(`[data-component="${skeletonBase}_header"]`);
    const sectionPlaceholders = page.locator(`[data-component="${skeletonBase}_section_header"]`);
    const rowPlaceholders = page.locator(`[data-component="${skeletonBase}_section_row"]`);

    await expect(countPlaceholder).toBeVisible();
    await expect(yearPlaceholders).toHaveCount(3);
    await expect(typePlaceholders).toHaveCount(5);
    await expect(rowsSkeleton).toBeVisible();
    await expect(variantPlaceholder).toBeVisible();
    await expect(sectionPlaceholders).toHaveCount(2);
    await expect(rowPlaceholders).toHaveCount(6);
    const loadingGeometry = await filterGeometry(page, yearFilter, typeFilter);

    releaseYears();
    await expect(yearFilter.getByRole("button")).toHaveText(["2024년", "2025년", "2026년"]);
    await expect(yearPlaceholders).toHaveCount(0);
    await expect(countPlaceholder).toBeVisible();
    await expect(typePlaceholders).toHaveCount(5);
    await expect(rowPlaceholders).toHaveCount(6);
    expect(await filterGeometry(page, yearFilter, typeFilter)).toEqual(loadingGeometry);

    releasePrices();

    await expect(countPlaceholder).toHaveCount(0);
    await expect(yearPlaceholders).toHaveCount(0);
    await expect(typePlaceholders).toHaveCount(0);
    await expect(rowPlaceholders).toHaveCount(0);
    await expect(variantPlaceholder).toHaveCount(0);
    await expect(sectionPlaceholders).toHaveCount(0);
    const loadedRows = page.locator(`[data-component="${listCard}_body_variant_section_row"]`);
    await expect(loadedRows).toHaveCount(6);
    await expect(loadedRows.first()).toBeVisible();
    await expect(page.locator(`[data-component="${listCard}_body_variant_section_header"]`)).toHaveText(["1형", "2형"]);
    expect(await filterGeometry(page, yearFilter, typeFilter)).toEqual(loadingGeometry);
  });

  test("uses the shared detail page geometry for price details", async ({ page }) => {
    await page.setViewportSize({ width: 467, height: 852 });
    await mockPricesApi(page);

    await page.goto("/prices");
    await expect(page.locator('[data-slot="prices-page"]')).toBeVisible();

    const listMetrics = await page.evaluate(() => {
      const appRoot = document.querySelector('[data-slot="app-root"]')?.getBoundingClientRect();
      const listCard = document
        .querySelector('[data-component="mobile_prices_page_detail-sheet_stack_list-page_content_list-card"]')
        ?.getBoundingClientRect();

      return {
        viewportWidth: window.innerWidth,
        appRoot: appRoot ? { x: appRoot.x, width: appRoot.width } : null,
        listCard: listCard ? { x: listCard.x, width: listCard.width, right: listCard.right } : null,
      };
    });

    expect(listMetrics.appRoot).not.toBeNull();
    expect(listMetrics.listCard).not.toBeNull();
    expect(listMetrics.appRoot?.x).toBe(0);
    expect(listMetrics.appRoot?.width).toBe(listMetrics.viewportWidth);
    expect(listMetrics.listCard?.width).toBeGreaterThan(390);
    expect(listMetrics.listCard?.right).toBeLessThanOrEqual(listMetrics.viewportWidth);

    await page.locator('[data-component="mobile_prices_page_detail-sheet_stack_list-page_content_list-card_body_variant_section_row"]').first().click();

    await expect(page.locator('[data-component="mobile_prices_page_detail-sheet_stack"]')).toHaveClass(/show-detail/);
    const detailPage = page.locator(
      '[data-component="mobile_prices_page_detail-sheet_stack_detail-page"][data-slot="mobile-detail-stack-detail-page"]',
    );
    await expect(detailPage).toBeVisible();
    await expect
      .poll(async () =>
        detailPage.evaluate((element) => {
          const transform = window.getComputedStyle(element).transform;

          if (transform === "none") {
            return 0;
          }

          return Math.round(new DOMMatrixReadOnly(transform).m42);
        }),
      )
      .toBe(0);

    const detailMetrics = await detailPage.evaluate((element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const scrim = document.querySelector(
        '[data-component="mobile_prices_page_detail-sheet_stack_scrim"]',
      );
      const scrimStyle = scrim ? window.getComputedStyle(scrim) : null;
      const scrimRect = scrim?.getBoundingClientRect();

      return {
        position: style.position,
        top: Number.parseFloat(style.top),
        right: style.right,
        bottom: style.bottom,
        left: style.left,
        width: style.width,
        rectTop: rect.top,
        expectedTop: window.innerHeight * 0.05,
        viewportWidth: window.innerWidth,
        scrim:
          scrimStyle && scrimRect
            ? {
                position: scrimStyle.position,
                x: scrimRect.x,
                y: scrimRect.y,
                width: scrimRect.width,
                height: scrimRect.height,
                viewportHeight: window.innerHeight,
              }
            : null,
      };
    });

    expect(detailMetrics.position).toBe("fixed");
    expect(Math.abs(detailMetrics.top - detailMetrics.expectedTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(detailMetrics.rectTop - detailMetrics.expectedTop)).toBeLessThanOrEqual(1);
    expect(detailMetrics.left).toBe("0px");
    expect(detailMetrics.right).toBe("0px");
    expect(detailMetrics.bottom).toBe("0px");
    expect(Number.parseFloat(detailMetrics.width)).toBe(detailMetrics.viewportWidth);
    expect(detailMetrics.scrim).not.toBeNull();
    expect(detailMetrics.scrim?.position).toBe("fixed");
    expect(detailMetrics.scrim?.x).toBe(0);
    expect(detailMetrics.scrim?.y).toBe(0);
    expect(detailMetrics.scrim?.width).toBe(detailMetrics.viewportWidth);
    expect(detailMetrics.scrim?.height).toBe(detailMetrics.scrim?.viewportHeight);

    const detailBody = page.locator(
      '[data-component="mobile_prices_page_detail-sheet_stack_detail-page_body"]',
    );
    await expect(detailBody).toHaveClass(/detail-body/);
    await expect(detailBody).toHaveClass(/detail-column/);
  });
});
