import { test, expect, type Page } from "@playwright/test";
import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";
import { KR_BUILTIN_HOLIDAYS } from "../src/lib/date/business-days";

type MockEmployee = {
  id: number;
  name: string;
} | null;

type MockClient = {
  id: number;
  name: string;
  birthday: string | null;
  dueDate: string | null;
  address: string;
  phone: string;
  primaryEmployee: MockEmployee;
  secondaryEmployee: MockEmployee;
  type: string;
  duration: number | null;
  fullPrice: number | null;
  grant: number | null;
  actualPrice: number | null;
  startDate: string | null;
  endDate: string | null;
  careCenter: boolean;
  voucherClient: boolean;
  breastPump: boolean;
  serviceStatus: string | null;
  eDocId: string | null;
  hasSigned: boolean;
  documentStatus: string | null;
};

type DueClient = MockClient & { due: DashboardDueInfo };

// The dashboard query uses the current Korea date in its cache key.
const TODAY_ISO = "2026-10-13";
const TOMORROW_ISO = "2026-10-14";

const DEFAULT_STATS = {
  activeClients: 0,
  contractsNotSent: 0,
  contractsPendingSignature: 0,
  upcomingThisMonth: 0,
  upcomingNextMonth: 0,
};

function createMockClient({
  id,
  name,
  ...overrides
}: Partial<MockClient> & Pick<MockClient, "id" | "name">): MockClient {
  return {
    id,
    name,
    birthday: null,
    dueDate: null,
    address: "서울시 강남구",
    phone: "010-1111-2222",
    primaryEmployee: { id: 1, name: "이영희" },
    secondaryEmployee: null,
    type: "산모신생아",
    duration: 25,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    startDate: null,
    endDate: null,
    careCenter: false,
    voucherClient: true,
    breastPump: false,
    serviceStatus: "active",
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    ...overrides,
  };
}

function dueRow(client: Parameters<typeof createMockClient>[0], due: DashboardDueInfo): DueClient {
  return { ...createMockClient(client), due };
}

function dueBody(data: DueClient[], {
  page = 1,
  total = data.length,
  starting = data.filter(({ due }) => due.group === "starting").length,
  stats = DEFAULT_STATS,
} = {}) {
  return {
    asOf: TODAY_ISO,
    windowBusinessDays: 3,
    stats,
    counts: { starting, ending: total - starting, total },
    data,
    total,
    page,
    limit: 50,
    totalPages: Math.ceil(total / 50),
  };
}

async function mockDueRoute(
  page: Page,
  handler: (params: URLSearchParams) => { status?: number; body: unknown },
) {
  await page.route("**/api/dashboard/due**", async (route) => {
    const response = handler(new URL(route.request().url()).searchParams);
    await route.fulfill({
      status: response.status ?? 200,
      json: response.body,
    });
  });
}

const ITEM = '[data-component="desktop_dashboard_split_activities-panel_list-panel_list_item"]';

test.describe("Dashboard activities panel", () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${TODAY_ISO}T12:00:00+09:00`));
    // The customer detail panel still requests the branch holiday calendar.
    await page.route("**/api/branches/*/holidays**", async (route) => {
        const year = Number(new URL(route.request().url()).searchParams.get("year"));
        const holidays = KR_BUILTIN_HOLIDAYS
            .filter((date) => date.startsWith(`${year}-`))
            .map((date) => ({ date, name: "공휴일", source: "builtin", excluded: false, overrideId: null }));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ year, revision: 1, supported: holidays.length > 0, synced: true, lastSyncedAt: null, holidays, inactiveOverrides: [] }) });
    });
  });

  test("lists upcoming starts before active service endings within three business days", async ({ page }) => {
    await mockDueRoute(page, () => ({
      body: dueBody([
        dueRow({ id: 6, name: "오늘시작", serviceStatus: "waiting", startDate: TODAY_ISO },
          { group: "starting", date: TODAY_ISO, businessDaysLeft: 0 }),
        dueRow({ id: 5, name: "금요일시작", serviceStatus: "waiting", startDate: "2026-10-16" },
          { group: "starting", date: "2026-10-16", businessDaysLeft: 3 }),
        dueRow({ id: 2, name: "오늘종료", endDate: TODAY_ISO },
          { group: "ending", date: TODAY_ISO, businessDaysLeft: 0 }),
        dueRow({ id: 1, name: "내일종료", endDate: TOMORROW_ISO },
          { group: "ending", date: TOMORROW_ISO, businessDaysLeft: 1 }),
      ]),
    }));

    await page.goto("/dashboard");

    await expect(page.getByRole("heading", { name: "최근 현황" })).toBeVisible();
    const rows = page.locator(ITEM);
    await expect(rows.locator('[data-component$="_content-title"]')).toHaveText([
      "오늘시작", "금요일시작", "오늘종료", "내일종료",
    ]);
    await expect(rows.locator('[data-component$="_content-subtitle"]')).toHaveText([
      "서비스 시작 오늘",
      "서비스 시작 3 영업일 남음",
      "서비스 종료 오늘",
      "서비스 종료 1 영업일 남음",
    ]);
  });

  test("shows the server counts in the stat cards", async ({ page }) => {
    await mockDueRoute(page, () => ({
      body: dueBody([
        dueRow({ id: 1, name: "대기1", serviceStatus: "waiting", startDate: TODAY_ISO },
          { group: "starting", date: TODAY_ISO, businessDaysLeft: 0 }),
        dueRow({ id: 2, name: "대기2", serviceStatus: "waiting", startDate: TOMORROW_ISO },
          { group: "starting", date: TOMORROW_ISO, businessDaysLeft: 1 }),
      ], { total: 9, starting: 7, stats: { ...DEFAULT_STATS, activeClients: 31, contractsNotSent: 4 } }),
    }));

    await page.goto("/dashboard");

    const stat = (label: string) =>
      page.locator('[data-slot="stat-mini-content"]').filter({ has: page.locator('[data-slot="stat-mini-label"]', { hasText: label }) })
        .locator('[data-slot="stat-mini-value"]');
    await expect(stat("서비스 진행 중")).toHaveText("31");
    await expect(stat("3일 내 시작 예정")).toHaveText("7");
    await expect(stat("계약서 필요")).toHaveText("4");
  });

  test("detail panel opens when clicking an activity item", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });

    await mockDueRoute(page, () => ({
      body: dueBody([
        dueRow({ id: 1, name: "김종료", endDate: TOMORROW_ISO },
          { group: "ending", date: TOMORROW_ISO, businessDaysLeft: 1 }),
      ]),
    }));

    await page.goto("/dashboard");

    const splitTrack = page.locator('[data-component="desktop_dashboard_split-layout"] > [data-slot="split-layout-track"]');
    await expect(splitTrack).toBeVisible();

    await expect
      .poll(async () => splitTrack.evaluate((el) => (el as HTMLElement).style.transform))
      .toContain("translateX(0");

    const firstItem = page.locator(ITEM).first();
    await expect(firstItem).toBeVisible();
    await firstItem.click();

    const detailPanel = page.locator('[data-component="desktop_dashboard_client-detail_panel"]');
    await expect(detailPanel).toBeVisible();
    await expect(detailPanel).toContainText("김종료");

    await expect
      .poll(async () => splitTrack.evaluate((el) => (el as HTMLElement).style.transform))
      .toContain("translateX(calc(-1 *");
  });

  test("shows error state with retry button on API failure", async ({ page }) => {
    let shouldFail = true;

    await mockDueRoute(page, () => {
      if (shouldFail) {
        return { status: 422, body: { message: "Invalid request" } };
      }
      return {
        body: dueBody([
          dueRow({ id: 1, name: "김종료", endDate: TOMORROW_ISO },
            { group: "ending", date: TOMORROW_ISO, businessDaysLeft: 1 }),
        ]),
      };
    });

    await page.goto("/dashboard");

    await expect(page.getByText("데이터를 불러올 수 없습니다")).toBeVisible();
    const retryButton = page.getByRole("button", { name: "다시 시도" });
    await expect(retryButton).toBeVisible();

    shouldFail = false;
    await retryButton.click();
    await expect(page.getByText("김종료")).toBeVisible();
  });

  test("shows empty state when no service starts or ends within the due window", async ({ page }) => {
    await mockDueRoute(page, () => ({ body: dueBody([]) }));

    await page.goto("/dashboard");

    await expect(page.getByText("3영업일 내 시작·종료 예정인 고객이 없습니다")).toBeVisible();
    await expect(page.getByText("데이터를 불러올 수 없습니다")).toHaveCount(0);
  });

  test("loads the next client page when more clients exist than the first page holds", async ({ page }) => {
    const pageRequests: string[] = [];
    const due = { group: "ending", date: TOMORROW_ISO, businessDaysLeft: 1 } as const;
    const firstPage = Array.from({ length: 50 }, (_, index) =>
      dueRow({ id: index + 1, name: `첫페이지 ${index + 1}`, endDate: TOMORROW_ISO }, due),
    );
    const secondPage = [dueRow({ id: 51, name: "둘째페이지", endDate: TOMORROW_ISO }, due)];

    await mockDueRoute(page, (params) => {
      const requestedPage = params.get("page") ?? "";
      pageRequests.push(requestedPage);
      const pageNumber = Number(requestedPage);
      return { body: dueBody(pageNumber === 2 ? secondPage : firstPage, { total: 51, page: pageNumber }) };
    });

    await page.goto("/dashboard");

    const rows = page.locator(ITEM);
    await expect(rows.first()).toContainText("첫페이지 1");
    expect(pageRequests).toEqual(["1"]);
    const listContent = page.locator('[data-component="desktop_dashboard_split_activities-panel_list-panel"] [data-slot="list-panel-content"]');
    await listContent.evaluate((element) => { element.scrollTop = element.scrollHeight; });

    await expect(rows).toHaveCount(51);
    await expect(rows.last()).toContainText("둘째페이지");
    expect(pageRequests).toEqual(["1", "2"]);
    await expect(page.getByRole("link", { name: /전체 고객 보기/ })).toHaveCount(0);
  });
});
