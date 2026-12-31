import { expect, test, type Locator, type Page } from "@playwright/test";

import { installDashboardDueFixture, type DashboardDueRow } from "./helpers/dashboard-due-fixture";
import { QUERY_RETRY_SETTLE_MS } from "./helpers/query-retry";

const DASHBOARD = '[data-component="mobile_dashboard_page"]';
const ROW = ".list-item";
const TILE_VALUE = '[data-slot="stat-mini-value"]';
const AS_OF = "2026-06-10";

test.use({ viewport: { width: 390, height: 844 } });

function dueRow(id: number, due: DashboardDueRow["due"]): DashboardDueRow {
  const starting = due.group === "starting";
  return {
    id,
    name: `고객 ${id}`,
    due,
    birthday: null,
    dueDate: null,
    birthDate: null,
    address: null,
    phone: null,
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: null,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    startDate: starting ? due.date : null,
    endDate: starting ? null : due.date,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: starting ? "waiting" : "active",
    bookingConfirmedAt: "2026-06-09T03:00:00Z",
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
  };
}

const rows = [
  dueRow(3, { group: "starting", date: "2026-06-12", businessDaysLeft: 2 }),
  dueRow(1, { group: "starting", date: AS_OF, businessDaysLeft: 0 }),
  dueRow(7, { group: "ending", date: "2026-06-11", businessDaysLeft: 1 }),
];

async function openDashboard(
  page: Page,
  { asOf = AS_OF, ...options }: NonNullable<Parameters<typeof installDashboardDueFixture>[1]> = {},
): Promise<Locator> {
  await page.clock.setFixedTime(new Date(`${asOf}T03:00:00Z`));
  await installDashboardDueFixture(page, { asOf, ...options });
  await page.route("**/api/clients?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, page: 1, limit: 50, totalPages: 0 } }),
  );
  await page.route("**/api/eformsign/auth-status*", (route) =>
    route.fulfill({ json: { hasAppAuthToken: false } }),
  );
  await page.route("**/api/notifications/unread/count", (route) =>
    route.fulfill({ json: { count: 0 } }),
  );
  await page.goto("/dashboard");
  return page.locator(DASHBOARD);
}

test("renders due rows and labels in the order received", async ({ page }) => {
  const dashboard = await openDashboard(page, { pages: [rows] });
  const clientRows = dashboard.locator(ROW);

  await expect(clientRows).toHaveCount(3);
  await expect(clientRows.locator(".list-name")).toHaveText(["고객 3", "고객 1", "고객 7"]);
  await expect(clientRows.locator(".dday")).toHaveText([
    "서비스 시작 2 영업일 남음",
    "서비스 시작 오늘",
    "서비스 종료 1 영업일 남음",
  ]);
});

test("uses server counts and stats for the chips and tiles", async ({ page }) => {
  const dashboard = await openDashboard(page, {
    pages: [rows],
    counts: { starting: 7, ending: 5, total: 12 },
    stats: { activeClients: 31, contractsPendingSignature: 2, contractsNotSent: 4 },
  });

  for (const name of ["전체 12", "시작 예정 7", "종료 예정 5"]) {
    await expect(dashboard.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(dashboard.locator(TILE_VALUE)).toHaveText(["31", "7", "2", "4"]);
});

test("shows the Saturday date for a future start with no business days left", async ({ page }) => {
  const saturday = dueRow(5, { group: "starting", date: "2026-06-13", businessDaysLeft: 0 });
  const dashboard = await openDashboard(page, { asOf: "2026-06-12", pages: [[saturday]] });

  await expect(dashboard.locator(ROW).locator(".dday")).toHaveText("서비스 시작 6/13(토)");
});

test("filters the list by the selected due group", async ({ page }) => {
  const dashboard = await openDashboard(page, { pages: [rows] });
  const names = dashboard.locator(ROW).locator(".list-name");

  await dashboard.getByRole("button", { name: "시작 예정 2", exact: true }).click();
  await expect(names).toHaveText(["고객 3", "고객 1"]);

  await dashboard.getByRole("button", { name: "종료 예정 1", exact: true }).click();
  await expect(names).toHaveText(["고객 7"]);
});

test("requests page two and lists all four rows in order", async ({ page }) => {
  const secondEnding = dueRow(8, { group: "ending", date: "2026-06-12", businessDaysLeft: 2 });
  const pageTwoRequested = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/dashboard/due" && url.searchParams.get("page") === "2";
  });
  const [dashboard] = await Promise.all([
    openDashboard(page, {
      pages: [rows.slice(0, 2), [rows[2], secondEnding]],
      total: 4,
      totalPages: 2,
    }),
    pageTwoRequested,
  ]);

  await expect(dashboard.locator(ROW).locator(".list-name")).toHaveText(["고객 3", "고객 1", "고객 7", "고객 8"]);
});

async function expectFirstLoadFailure(dashboard: Locator, timeout?: number) {
  const alerts = dashboard.locator('[role="alert"]');
  await expect(alerts).toHaveCount(1, { timeout });
  await expect(alerts.getByText("최근 현황을 불러오지 못했습니다.", { exact: true })).toBeVisible({ timeout });
  await expect(dashboard.locator(TILE_VALUE)).toHaveText(["-", "-", "-", "-"], { timeout });
  await expect(dashboard.locator(ROW)).toHaveCount(0, { timeout });
}

test("shows one alert and unknown tiles when the first load fails", async ({ page }) => {
  const dashboard = await openDashboard(page, { status: 422 });
  await expectFirstLoadFailure(dashboard);
});

test("shows one alert and unknown tiles after server error retries", async ({ page }) => {
  const dashboard = await openDashboard(page, { status: 503 });
  await expectFirstLoadFailure(dashboard, QUERY_RETRY_SETTLE_MS);
});

test("shows the empty state when there are no due clients", async ({ page }) => {
  const dashboard = await openDashboard(page);
  await expect(dashboard.getByText("3영업일 내 시작·종료 예정인 고객이 없습니다.", { exact: true })).toBeVisible();
});
