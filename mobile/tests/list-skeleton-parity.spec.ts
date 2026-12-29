import { expect, type Page, test } from "@playwright/test";

import { installDashboardDueFixture, type DashboardDueRow } from "./helpers/dashboard-due-fixture";

// Pins the list-skeleton no-reflow contract for the surfaces whose skeletons
// used to change size when the data landed. Rows are measured only after
// finite entrance animations settle; the pulsing skeleton animation is
// deliberately ignored.

async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const animations = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming?.();
      const iterations = timing ? Number(timing.iterations) : 1;
      return animation.playState === "running" && Number.isFinite(iterations);
    });
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
  });
}

async function rowRects(page: Page, selector: string, count = 2) {
  await settle(page);
  return page.evaluate(
    ({ selector, count }) => {
      return Array.from(document.querySelectorAll(selector))
        .slice(0, count)
        .map((row) => {
          const rect = row.getBoundingClientRect();
          return { y: Math.round(rect.y), height: Math.round(rect.height) };
        });
    },
    { selector, count },
  );
}

function expectSameHeight(loading: Array<{ y: number; height: number }>, loaded: Array<{ y: number; height: number }>) {
  // Guards against a vacuous pass if a selector stops matching: an empty pair
  // would satisfy the length equality below without measuring anything.
  expect(loading.length).toBeGreaterThan(0);
  expect(loaded).toHaveLength(loading.length);
  for (let index = 0; index < loading.length; index += 1) {
    expect(
      Math.abs(loaded[index].height - loading[index].height),
      `row ${index} height`,
    ).toBeLessThanOrEqual(1);
  }
}

function expectSameFootprint(loading: Array<{ y: number; height: number }>, loaded: Array<{ y: number; height: number }>) {
  expectSameHeight(loading, loaded);
  for (let index = 0; index < loading.length; index += 1) {
    expect(Math.abs(loaded[index].y - loading[index].y), `row ${index} y`).toBeLessThanOrEqual(1);
  }
}

async function mockAuthUser(page: Page) {
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: "owner-1", name: "관리자", role: "owner" }),
    });
  });
}

const pricesBody = "mobile_prices_page_detail-sheet_stack_list-page_content_list-card_body";
const pricesSkeleton = `${pricesBody}_rows-skeleton`;
const pricesVariant = `${pricesBody}_variant`;
const priceTypes = ["A가1형", "A통합1형", "A라1형", "A가2형", "A통합2형", "A라2형"];

async function mockGroupedPrices(page: Page, rowsReady: Promise<void>, yearsReady?: Promise<void>) {
  await mockAuthUser(page);
  await page.route("**/api/voucher-price-infos/years", async (route) => {
    await yearsReady;
    await route.fulfill({ status: 200, json: [2024, 2025, 2026] });
  });
  await page.route((url) => url.pathname === "/api/voucher-price-infos/type", async (route) => {
    await rowsReady;
    const type = new URL(route.request().url()).searchParams.get("type");
    const typeIndex = priceTypes.findIndex((priceType) => priceType === type);
    await route.fulfill({
      status: 200,
      json: typeIndex === -1 ? [] : [
        { id: typeIndex * 2 + 1, type, duration: "10", fullPrice: "2196000", grant: "1734000", actualPrice: "462000" },
        { id: typeIndex * 2 + 2, type, duration: "15", fullPrice: "2500000", grant: "1900000", actualPrice: "600000" },
      ],
    });
  });
}

async function priceGroupRects(page: Page, base: string) {
  const variant = page.locator(`[data-component="${base}"]`);
  const sections = variant.locator(`[data-component="${base}_section"]`);
  await expect(variant.locator(`[data-component="${base}_header"]`)).toBeVisible();
  await expect(sections).toHaveCount(2);
  for (const section of await sections.all()) {
    await expect(section.locator(`[data-component="${base}_section_header"]`)).toBeVisible();
    const rows = section.locator(`[data-component="${base}_section_row"]`);
    await expect(rows).toHaveCount(3);
    for (const row of await rows.all()) {
      await expect(row).toBeVisible();
    }
  }

  await settle(page);
  return variant.evaluate((element, base) => {
    const rects = (suffix: string) => Array.from(element.querySelectorAll(`[data-component="${base}${suffix}"]`), (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    });
    return {
      windowScroll: { x: window.scrollX, y: window.scrollY },
      listScroll: element.closest('[data-slot="list-card-scroll"]')?.scrollTop,
      variantHeader: rects("_header"),
      sectionHeaders: rects("_section_header"),
      rows: rects("_section_row"),
    };
  }, base);
}

test.describe("list skeleton parity", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("prices rows and both group headers keep their exact bounds", async ({ page }) => {
    test.setTimeout(180_000);
    let releaseYears: () => void = () => {};
    let releaseRows: () => void = () => {};
    const yearsReady = new Promise<void>((resolve) => (releaseYears = resolve));
    const rowsReady = new Promise<void>((resolve) => (releaseRows = resolve));

    await mockGroupedPrices(page, rowsReady, yearsReady);

    await page.goto("/prices", { waitUntil: "domcontentloaded", timeout: 120_000 });
    // The client effect applies the route's shell styles before prices load.
    await page.waitForFunction(() => document.body.classList.contains("mobile-prices-route"));
    const loading = await priceGroupRects(page, pricesSkeleton);

    releaseYears();
    await expect(page.getByRole("button", { name: "2026년", exact: true })).toBeVisible();
    expect(await priceGroupRects(page, pricesSkeleton)).toEqual(loading);

    releaseRows();
    await expect(page.locator(`[data-component="${pricesSkeleton}_section_row"]`)).toHaveCount(0);
    expect(await priceGroupRects(page, pricesVariant)).toEqual(loading);
  });

  test("prices loading baseline is measured with the hydrated route styles (delayed-hydration regression)", async ({ page }) => {
    test.setTimeout(180_000);
    let releaseRows: () => void = () => {};
    let releaseHydration: () => void = () => {};
    const rowsReady = new Promise<void>((resolve) => (releaseRows = resolve));
    const hydrationReleased = new Promise<void>((resolve) => (releaseHydration = resolve));

    await mockGroupedPrices(page, rowsReady);
    // Gate the route chunks so the server-rendered skeleton can paint before
    // the client effect adds the route's body class.
    await page.route("**/_next/static/**/*.js", async (route) => {
      await hydrationReleased;
      await route.continue();
    });

    await page.goto("/prices", { waitUntil: "commit", timeout: 120_000 });

    const rowPlaceholders = page.locator(`[data-component="${pricesSkeleton}_section_row"]`);
    await expect(rowPlaceholders.first()).toBeVisible({ timeout: 60_000 });
    await expect(rowPlaceholders).toHaveCount(6);
    expect(await page.evaluate(() => document.body.classList.contains("mobile-prices-route"))).toBe(false);
    // Do not settle here: every route chunk is held, so only the server shell
    // exists and awaiting load-dependent promises would block before the release.

    releaseHydration();
    // Measure with the route's hydrated shell styles on both sides of the data gate.
    await page.waitForFunction(
      () => document.body.classList.contains("mobile-prices-route"),
      undefined,
      { timeout: 60_000 },
    );
    await expect(page.getByRole("button", { name: "2026년", exact: true })).toBeVisible({ timeout: 60_000 });
    const loading = await priceGroupRects(page, pricesSkeleton);

    releaseRows();
    await expect(rowPlaceholders).toHaveCount(0, { timeout: 60_000 });
    expect(await priceGroupRects(page, pricesVariant)).toEqual(loading);
  });

  test("employee doc panels keep their footprint", async ({ page }) => {
    test.setTimeout(180_000);
    let releaseList: () => void = () => {};
    let releaseClients: () => void = () => {};
    let releaseHistory: () => void = () => {};
    const listReady = new Promise<void>((resolve) => (releaseList = resolve));
    const clientsReady = new Promise<void>((resolve) => (releaseClients = resolve));
    const historyReady = new Promise<void>((resolve) => (releaseHistory = resolve));

    await mockAuthUser(page);
    await page.route(
      (url) => url.pathname === "/api/employees",
      async (route) => {
        await listReady;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            { id: 1, name: "김제공", workArea: ["Seogu"], phone: "01012341234", grade: "1급", openToNextWork: true, registeredDate: "2025-01-01", status: "available" },
          ]),
        });
      },
    );
    await page.route(
      (url) => /\/api\/employees\/\d+\/active-clients$/.test(url.pathname),
      async (route) => {
        await clientsReady;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            { clientId: 101, clientName: "고객하나", role: "primary", startDate: "2026-01-05", endDate: "2026-02-05", serviceStatus: "진행중" },
            { clientId: 102, clientName: "고객둘", role: "secondary", startDate: "2026-02-05", endDate: "2026-03-05", serviceStatus: "진행중" },
          ]),
        });
      },
    );
    await page.route(
      (url) => /\/api\/employees\/\d+\/work-history$/.test(url.pathname),
      async (route) => {
        await historyReady;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            data: [
              { scheduleId: 201, clientId: 201, clientName: "고객셋", role: "primary", startDate: "2025-01-01", endDate: "2025-02-01", status: "completed" },
              { scheduleId: 202, clientId: 202, clientName: "고객넷", role: "secondary", startDate: "2025-03-01", endDate: "2025-04-01", status: "replaced" },
            ],
            total: 2,
            page: 1,
            limit: 20,
            totalPages: 1,
          }),
        });
      },
    );

    await page.goto("/employees", { waitUntil: "domcontentloaded", timeout: 120_000 });
    releaseList();

    const listRow = '[data-component="mobile_employees_detail-sheet_stack_list-page_content_list-card_body_section_row"]';
    await expect(page.locator(listRow).first()).toBeVisible({ timeout: 60_000 });
    await page.locator(listRow).first().click();

    const card3 = '[data-component="mobile_employees_detail-panel_info-card-3"]';
    const card4 = '[data-component="mobile_employees_detail-panel_info-card-4"]';

    await page.getByRole("button", { name: "담당 고객" }).click();
    await expect(page.locator(`${card3} .doc-row`).first()).toBeVisible();
    const clientsLoading = await rowRects(page, `${card3} .doc-row`);

    await page.getByRole("button", { name: "근무 내역" }).click();
    await expect(page.locator(`${card4} .doc-row`).first()).toBeVisible();
    const historyLoading = await rowRects(page, `${card4} .doc-row`);

    releaseClients();
    releaseHistory();
    await expect(page.locator('[data-component="mobile_employees_detail-panel_info-card-4_loading_row"]')).toHaveCount(0);

    const historyLoaded = await rowRects(page, `${card4} .doc-row`);
    await page.getByRole("button", { name: "담당 고객" }).click();
    await expect(page.locator('[data-component="mobile_employees_detail-panel_info-card-3_clients-loading_row"]')).toHaveCount(0);
    const clientsLoaded = await rowRects(page, `${card3} .doc-row`);

    expectSameFootprint(clientsLoading, clientsLoaded);
    expectSameFootprint(historyLoading, historyLoaded);
  });

  test("message settings rows keep their footprint", async ({ page }) => {
    test.setTimeout(180_000);
    let releaseApproval: () => void = () => {};
    let releasePolicies: () => void = () => {};
    const approvalReady = new Promise<void>((resolve) => (releaseApproval = resolve));
    const policiesReady = new Promise<void>((resolve) => (releasePolicies = resolve));

    // Match the existing browser E2E identity used by useGetAuthUser.
    const branchId = "e2e-branch";
    await page.route("**/api/auth/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "owner-1", name: "관리자", role: "owner", branchId }),
      });
    });
    await page.route("**/api/settings/message-sender-approval**", async (route) => {
      await approvalReady;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          approvalStatus: "approved",
          isApproved: true,
          canRequest: true,
          requestedAt: null,
          approvedAt: null,
        }),
      });
    });
    await page.route((url) => url.pathname === "/api/settings/message-automation-policies", async (route) => {
      await policiesReady;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          policies: [
            {
              id: "trigger-dispatch",
              title: "자동 전송 실행",
              description: "등록된 자동 전송 규칙을 실행합니다.",
              active: true,
              requiresApproval: true,
              rows: [{ id: "status", label: "상태", value: "활성" }],
            },
            {
              id: "client-registration",
              title: "고객 등록",
              description: "신규 고객을 자동 등록합니다.",
              active: true,
              requiresApproval: true,
              rows: [{ id: "status", label: "상태", value: "활성" }],
            },
          ],
        }),
      });
    });

    // Keep the canonical read distinct from the legacy policy list. A wildcard
    // over both endpoints gives /config the wrong envelope and crashes the list.
    await page.route((url) => url.pathname === "/api/settings/message-automation-policies/config", async (route) => {
      expect(route.request().method()).toBe("GET");
      expect(new URL(route.request().url()).searchParams.get("expectedBranchId")).toBe(branchId);
      await policiesReady;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          version: "skeleton-settings-v1",
          permissions: { canRead: true, canWrite: true },
          warnings: [],
          configuration: {
            schemaVersion: 1,
            dispatchCheckIntervalMinutes: 7,
            defaultRuleSendTime: "10:10",
            triggerRetryIntervalMinutes: 7,
            processingReclaimMinutes: 10,
            smsRetryIntervalMinutes: 7,
            pastExpiryHours: 96,
            pastSendIntervalMinutes: 7,
            pastRuleOrder: [],
            duplicateWindowHours: 96,
            quietHours: { enabled: true, start: "21:00", end: "08:00", recipientGroups: ["CLIENT", "CAREGIVER", "STAFF"], action: "DEFER", timezone: "Asia/Seoul" },
          },
        }),
      });
    });
    const canonicalRequest = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/settings/message-automation-policies/config");

    await page.goto("/messages/settings", { waitUntil: "domcontentloaded", timeout: 120_000 });

    await canonicalRequest;
    const container = '[data-component$="_settings-list_items"]';
    await expect(page.locator('[data-source-component="SettingsRowsSkeleton"]').first()).toBeVisible({ timeout: 60_000 });
    const loading = await rowRects(page, `${container} > div`);

    const canonicalResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/settings/message-automation-policies/config" && response.status() === 200);
    releaseApproval();
    releasePolicies();
    await canonicalResponse;
    await expect(page.locator('[data-source-component="SettingsRowsSkeleton"]')).toHaveCount(0);
    await expect(page.locator(`${container} > div > button`).first()).toBeVisible();
    await expect(page.getByRole("switch", { name: "심야 시간 메시지 전송 금지 활성화" })).toBeChecked();
    await expect(page.locator(`${container} > [data-source-component="SettingsListItem"]`)).toHaveCount(5);
    const loaded = await rowRects(page, `${container} > div`);

    expectSameFootprint(loading, loaded);
  });

  test("dashboard rows keep their footprint", async ({ page }) => {
    test.setTimeout(180_000);
    await page.clock.setFixedTime(new Date("2026-06-10T03:00:00Z"));
    let releaseClients: () => void = () => {};
    const clientsReady = new Promise<void>((resolve) => (releaseClients = resolve));

    const baseClient = {
      createdAt: null,
      updatedAt: null,
      birthday: null,
      dueDate: null,
      birthDate: null,
      address: "인천",
      phone: "01099990000",
      primaryEmployee: null,
      secondaryEmployee: null,
      type: "A통합-2형",
      duration: 10,
      fullPrice: "2196000",
      grant: "1734000",
      actualPrice: "462000",
      careCenter: false,
      voucherClient: false,
      breastPump: false,
      eDocId: null,
      areaId: "Seogu",
      hasSigned: false,
      documentStatus: null,
      bookingConfirmedAt: "2026-06-09T03:00:00Z",
    };
    const clients: DashboardDueRow[] = [
      {
        ...baseClient,
        id: 1,
        name: "오늘시작고객",
        serviceStatus: "waiting",
        startDate: "2026-06-10",
        endDate: null,
        due: { group: "starting", date: "2026-06-10", businessDaysLeft: 0 },
      },
      {
        ...baseClient,
        id: 2,
        name: "시작고객",
        serviceStatus: "waiting",
        startDate: "2026-06-15",
        endDate: null,
        due: { group: "starting", date: "2026-06-15", businessDaysLeft: 3 },
      },
      {
        ...baseClient,
        id: 3,
        name: "종료고객",
        serviceStatus: "active",
        startDate: null,
        endDate: "2026-06-11",
        due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 },
      },
    ];

    await mockAuthUser(page);
    await installDashboardDueFixture(page, { asOf: "2026-06-10", pages: [clients], waitFor: clientsReady });
    await page.route(
      (url) => url.pathname === "/api/clients",
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: clients, total: clients.length, page: 1, limit: 50, totalPages: 1 }),
        });
      },
    );

    await page.goto("/dashboard", { waitUntil: "domcontentloaded", timeout: 120_000 });

    const body = "mobile_dashboard_page_content_list-card_body";
    await expect(page.locator(`[data-component="${body}_loading-skeleton_row"]`).first()).toBeVisible({ timeout: 60_000 });
    const loading = await rowRects(page, `[data-component="${body}"] .list-item`);

    releaseClients();
    await expect(page.locator(`[data-component="${body}_loading-skeleton_row"]`)).toHaveCount(0);
    await expect(page.locator(`[data-component="${body}"] .list-item`).first()).toBeVisible();
    const loaded = await rowRects(page, `[data-component="${body}"] .list-item`);

    expectSameFootprint(loading, loaded);
  });
});
