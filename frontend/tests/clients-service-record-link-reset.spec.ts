import { expect, test, type Page, type Route } from "@playwright/test";
import { clientsListSummary, enableE2EAuth, fulfillShellDefaults } from "./helpers/e2e-shell";

const SERVICE_RECORD_URL = "https://mobile.test/service-record/efl_reset";

const bundleUrl = `https://mobile.test/service-record/efl_bundle__${"R".repeat(35)}`;
const babies = [1, 2].map((rank) => ({
    caseId: `10000000-0000-4000-8000-00000000000${rank}`,
    babyId: `20000000-0000-4000-8000-00000000000${rank}`,
    rank, babyCount: 2, babyName: rank === 1 ? "이아기" : "이애기",
    retired: false, legacyName: null, status: "IN_PROGRESS", assignees: [{ id: 30, name: "관리사" }],
    submittedSessions: 0, totalSessions: 5,
    linkAssignments: [{ scheduleId: 51, employeeId: 30, assignmentVersion: rank }],
}));

async function openResetDialog(page: Page, options: { bundle?: boolean; replaced?: boolean } = {}) {
    await enableE2EAuth(page);
    const origin = new URL(process.env.BASE_URL ?? "http://localhost:3000").origin;
    await page.route(/^https?:\/\//, (route) => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort());
    const resetRequests: { body: unknown; key?: string }[] = [];
    let replaced = false;
    let sendRequestCount = 0;
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text());
    });

    await page.route("**/api/**", async (route: Route) => {
        const pathname = new URL(route.request().url()).pathname;

        if (pathname === "/api/clients/list-summary") {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(clientsListSummary(1)) });
        }
        if (await fulfillShellDefaults(route)) return;

        if (pathname === "/api/auth/me") {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    id: "e2e-user",
                    name: "E2E Tester",
                    role: "admin",
                    branchName: "테스트 지점",
                }),
            });
        }
        if (pathname === "/api/clients") {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    data: [{
                        id: 1,
                        name: "링크 테스트 고객",
                        phone: "010-3333-4444",
                        address: "인천 남동구",
                        serviceStatus: "active",
                        startDate: "2026-07-01",
                        endDate: "2026-07-31",
                        dueDate: "2026-07-01",
                    }],
                    total: 1,
                    page: 1,
                    limit: 50,
                    totalPages: 1,
                }),
            });
        }
        if (pathname === "/api/clients/1") {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    id: 1,
                    name: "링크 테스트 고객",
                    phone: "010-3333-4444",
                    address: "인천 남동구",
                    serviceStatus: "active",
                    startDate: "2026-07-01",
                    endDate: "2026-07-31",
                    dueDate: "2026-07-01",
                }),
            });
        }
        if (pathname === "/api/admin/service-records/client/1") {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    record: null,
                    ...(options.bundle && {
                        legacyLinkAssignment: null,
                        cases: babies.map((baby) => replaced && baby.rank === 2 ? {
                            ...baby, linkAssignments: [{ scheduleId: 51, employeeId: 31, assignmentVersion: 7 }],
                        } : baby),
                    }),
                    assignments: [{
                        scheduleId: 51,
                        startDate: "2026-07-01",
                        endDate: "2026-07-31",
                        replaced: false,
                        employee: { id: 30, name: "관리사", phone: "010-1111-2222" },
                        link: {
                            status: "sent",
                            scheduledFor: null,
                            sentCount: 1,
                            lastSentAt: "2026-07-01",
                            token: null,
                        },
                        header: null,
                        totalSessions: 0,
                        sessions: [],
                        signatureDoc: null,
                    }],
                }),
            });
        }
        if (pathname.endsWith("/events")) {
            return route.fulfill({ status: 200, contentType: "text/event-stream", body: ": keep-alive\n\n" });
        }
        if (pathname === "/api/eformsign-docs/client" || pathname === "/api/eformsign-docs/link-confirmations") {
            return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
        }
        if (pathname === "/api/admin/service-records/schedules/51/reset-link") {
            resetRequests.push({
                body: route.request().postDataJSON(),
                key: route.request().headers()["idempotency-key"],
            });
            if (options.bundle) {
                if (resetRequests.length === 1) return route.fulfill({ status: 502, json: {} });
                return route.fulfill({ status: 201, json: {
                    kind: "group", version: 2, employeeId: 30, serviceRecordUrl: bundleUrl,
                    bundleId: "30000000-0000-4000-8000-000000000001",
                    members: babies.map(({ caseId, babyId, rank }) => ({
                        caseId, babyId, activeRank: rank, assignmentVersion: rank,
                        serviceRecordUrl: bundleUrl, expiresAt: "2026-07-31T11:00:00.000Z",
                    })),
                } });
            }
            return route.fulfill({
                status: 201,
                contentType: "application/json",
                body: JSON.stringify({
                    serviceRecordUrl: SERVICE_RECORD_URL,
                    expiresAt: "2026-07-31T11:00:00.000Z",
                }),
            });
        }
        if (pathname === "/api/admin/service-records/schedules/51/send-link") {
            sendRequestCount += 1;
            return route.fulfill({
                status: 201,
                contentType: "application/json",
                body: JSON.stringify({ ok: true }),
            });
        }
        if (pathname === "/api/clients/alerts" || pathname === "/api/message-trigger-jobs/upcoming") {
            return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
        }
        if (pathname === "/api/notifications/unread/count") {
            return route.fulfill({ status: 200, contentType: "application/json", body: '{"count":0}' });
        }
        if (pathname === "/api/settings/client-registration-policy") {
            return route.fulfill({ status: 200, contentType: "application/json", body: '{"enabled":false}' });
        }

        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.route("**/api/clients/service-record-missing**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ count: 0, items: [] }),
      });
    });

    await page.goto("/clients?id=1", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("링크 테스트 고객", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "고객 작업 메뉴 열기" }).click();
    await page.getByText("제공기록지 링크 재설정", { exact: true }).click();

    const approval = page.getByRole("dialog", { name: "제공기록지 링크를 재설정하시겠습니까?" });
    await expect(approval).toContainText("메시지는 발송되지 않아요.");
    if (options.bundle) await expect(approval).toContainText("관리사 · 첫째(이아기), 둘째(이애기)");
    if (options.replaced) replaced = true;
    return { approval, resetRequests, sendRequestCount: () => sendRequestCount, pageErrors, consoleErrors };
}

test("resets the service-record link without resending a message and shows the URL", async ({ page }) => {
    const { approval, resetRequests, sendRequestCount, pageErrors, consoleErrors } = await openResetDialog(page);
    await approval.getByRole("button", { name: "링크 재설정" }).click();

    const result = page.getByRole("dialog", { name: "제공기록지 링크가 재설정되었습니다" });
    await expect(result).toBeVisible();
    await expect(result.getByRole("textbox", { name: "제공기록지 링크" })).toHaveValue(SERVICE_RECORD_URL);
    expect(resetRequests).toEqual([{ body: {}, key: undefined }]);
    expect(sendRequestCount()).toBe(0);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
});

test("a failed multi reset keeps its key and a successful retry shows one URL", async ({ page }) => {
    const { approval, resetRequests, sendRequestCount, pageErrors, consoleErrors } = await openResetDialog(page, { bundle: true });
    const approve = approval.getByRole("button", { name: "링크 재설정" });
    await approve.click();
    await expect(page.getByText("제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "제공기록지 링크가 재설정되었습니다" })).toHaveCount(0);
    expect(sendRequestCount()).toBe(0);

    await approve.click();
    const result = page.getByRole("dialog", { name: "제공기록지 링크가 재설정되었습니다" });
    await expect(result.getByRole("textbox", { name: "첫째(이아기), 둘째(이애기)" })).toHaveValue(bundleUrl);
    await expect(result.getByRole("textbox")).toHaveCount(1);
    expect(resetRequests[0]).toEqual({
        body: { employeeId: 30, members: babies.map(({ caseId, rank }) => ({ caseId, assignmentVersion: rank })) },
        key: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i),
    });
    expect(resetRequests).toEqual([resetRequests[0], resetRequests[0]]);
    expect(sendRequestCount()).toBe(0);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors.join("\n")).not.toContain(bundleUrl);
});

test("a replacement after opening confirmation prevents the reset", async ({ page }) => {
    const { approval, resetRequests, sendRequestCount } = await openResetDialog(page, { bundle: true, replaced: true });
    await approval.getByRole("button", { name: "링크 재설정" }).click();
    await expect(page.getByText("배정이 변경되었어요. 재설정할 제공기록지를 다시 확인해 주세요")).toBeVisible();
    await expect(approval).toHaveCount(0);
    expect(resetRequests).toEqual([]);
    expect(sendRequestCount()).toBe(0);
});
