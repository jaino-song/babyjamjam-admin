import { expect, test, type Page } from "@playwright/test";

import { installDashboardDueFixture, type DashboardDueRow } from "./helpers/dashboard-due-fixture";

const DASHBOARD_LIST_ROW =
  "mobile_dashboard_page_content_list-card_body_section-1_row-1";
const DASHBOARD_DETAIL_TABS =
  "mobile_dashboard_detail-sheet_stack_detail-page_content_tabs";

const CLIENT = {
  id: 62,
  name: "정다라",
  birthday: "960414",
  dueDate: "2026-06-26",
  birthDate: null,
  address: "경기도 고양시",
  phone: "010-0000-6621",
  primaryEmployee: { id: 1, name: "정다라" },
  secondaryEmployee: null,
  type: "A통합2형",
  duration: 23,
  fullPrice: "2136000",
  grant: "1494000",
  actualPrice: "642000",
  // The active service ends on the day pinned by the test clock.
  startDate: "2026-05-20",
  endDate: "2026-06-10",
  careCenter: true,
  voucherClient: true,
  breastPump: true,
  serviceStatus: "active",
  bookingConfirmedAt: "2026-05-19T03:00:00Z",
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
} satisfies Omit<DashboardDueRow, "due">;

const SMS_LOG = {
  id: 31,
  provider: "aligo_sms",
  templateKey: "service_info_sms",
  receiver: "010-0000-6621",
  recipientPhone: "010-0000-6621",
  recipientName: CLIENT.name,
  clientId: CLIENT.id,
  messageBody: "서비스 안내 메시지입니다.",
  status: "sent",
  errorMessage: null,
  createdAt: "2026-07-12T16:58:00.710Z",
  ruleName: null,
  variables: null,
};

async function enableE2EAuth(page: Page) {
  const baseURL = process.env.BASE_URL ?? "http://localhost:3000";
  await page.context().addCookies([{
    name: "e2e_auth",
    value: "1",
    url: baseURL,
    sameSite: "Lax",
  }]);
  await page.addInitScript(() => {
    (window as Window & { __E2E_AUTH__?: boolean }).__E2E_AUTH__ = true;
  });
}

test("dashboard client detail uses the same message history as the clients page", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-06-10T03:00:00Z"));
  await enableE2EAuth(page);
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "e2e-user",
        name: "E2E Tester",
        role: "admin",
        branchName: "테스트 지점",
      }),
    });
  });
  await page.route("**/api/notifications/unread/count", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ count: 0 }),
    });
  });
  await installDashboardDueFixture(page, {
    asOf: "2026-06-10",
    pages: [[{ ...CLIENT, due: { group: "ending", date: "2026-06-10", businessDaysLeft: 0 } }]],
    stats: { activeClients: 1, contractsNotSent: 1 },
  });
  // The shell still prefetches the client list.
  await page.route("**/api/clients?**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: [CLIENT],
        total: 1,
        page: 1,
        limit: 50,
        totalPages: 1,
      }),
    });
  });
  // The client detail reads GET /api/message-logs/client/:id, which answers
  // with a cursor-paged envelope; a bare array is rejected as a broken contract.
  await page.route("**/api/message-logs/client/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [SMS_LOG],
        page: { snapshotAt: "2026-07-12T16:58:00.710Z", nextCursor: null, hasMore: false },
      }),
    });
  });

  await page.goto("/dashboard");
  await page
    .locator(`[data-component="${DASHBOARD_LIST_ROW}"]`, {
      hasText: CLIENT.name,
    })
    .click();
  await page
    .locator(
      `[data-component="${DASHBOARD_DETAIL_TABS}"] [data-tab="message"]`
    )
    .click();

  const messageTab = page.locator('[data-component="mobile_dashboard_detail-sheet_stack_detail-page_content_tab-panel_message"]');
  await expect(messageTab).toContainText("메시지 · 메시지");
  await expect(messageTab).not.toContainText("발송 내역이 없습니다.");
});
