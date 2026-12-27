import { createHash } from "node:crypto";

import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import type {
    ServiceRecordLinkCasesResponse,
    ServiceRecordLinkCaseSummary,
} from "@babyjamjam/shared/types/service-record";
import { SERVICE_RECORD_CASE_ID_HEADER } from "@babyjamjam/shared/types/service-record";

import type { SubmissionBody, TokenServiceRecordContext, TokenSession } from "../src/components/app/service-record/token-session-write";
import { SESSION_INSERTION_HEADER } from "../src/lib/service-records/insertion-marker";

const LINK = "efl_bundle__" + "fixture-only-bundle-link-sentinel".padEnd(35, "x");
const WRONG_LINK = "efl_bundle__" + "fixture-only-wrong-link-sentinel".padEnd(35, "x");
const URL_PATH = `/service-record/${LINK}`;
const SCOPE = "mock-draft-scope";
const PHONE = "010-0000-5678";
const SESSION_SENTINEL = "fixture-only-session-sentinel";
const CAREGIVER = "관리사표시검증";
const DUPLICATE_NAME = "아기표시검증";
const FIRST = `둘째(${DUPLICATE_NAME})`;
const SECOND = `셋째(${DUPLICATE_NAME})`;
const THIRD = "넷째 아기";
const DATE = "2026-07-21";
const DAYS = ["2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17"];
const CASE_IDS = [
    "bc100001-0000-4000-8000-000000000000",
    "bc100002-0000-4000-8000-000000000000",
    "bc100003-0000-4000-8000-000000000000",
];
const caseHeader = SERVICE_RECORD_CASE_ID_HEADER.toLowerCase();
const basic = {
    momName: "대역산모", momBirth: "1990-01-01", babyBirth: "2026-07-13",
    babyWeight: "3.2", deliveryType: "자연분만",
};

interface FixtureCase {
    summary: ServiceRecordLinkCaseSummary;
    context: TokenServiceRecordContext;
}

function fixtureRowVersion(caseId: string, index: number, state: "empty" | "submitted") {
    return createHash("sha256").update(`${caseId}:${index}:${state}`).digest("hex");
}

function fixtureCase(index: number, submitted: number, totalSessions = 15): FixtureCase {
    const displayName = index < 2 ? DUPLICATE_NAME : "";
    const caseId = CASE_IDS[index];
    const sessions = Array.from({ length: submitted }, (_, offset): TokenSession => ({
        id: `${caseId}-${offset + 1}`,
        serviceRecordCaseId: caseId,
        rowVersion: fixtureRowVersion(caseId, offset + 1, "submitted"),
        sessionIndex: offset + 1,
        serviceDate: DAYS[offset] ?? DATE,
        locked: true,
        submittedAt: "2026-07-20T00:00:00.000Z",
    }));
    return {
        summary: {
            caseId, assignmentVersion: 2, rank: index + 2, displayName,
            progress: { submittedSessions: submitted, totalSessions },
            status: submitted === totalSessions ? "completed" : "writable",
            sameDateContinuations: submitted === totalSessions ? [] : [{
                serviceDate: DATE, next: { kind: "session", sessionIndex: submitted + 1 },
            }],
        },
        context: {
            employee: { id: 99, name: CAREGIVER },
            org: { name: "대역 제공기관" },
            header: { ...basic, babyName: displayName || "대역아기" },
            babyId: caseId, babyRank: index + 2, babyCount: 4,
            insertionMarker: String(index + 1),
            sessionWriteVersion: 1,
            emptyRowVersions: Object.fromEntries(Array.from({ length: totalSessions - submitted }, (_, offset) => {
                const sessionIndex = submitted + offset + 1;
                return [sessionIndex, fixtureRowVersion(caseId, sessionIndex, "empty")];
            })),
            totalSessions, sessions, startDate: DAYS[0], endDate: "2026-08-01", recordStatus: "IN_PROGRESS",
        },
    };
}

async function intercept(
    context: BrowserContext,
    fixture = [fixtureCase(0, 5), fixtureCase(1, 4), fixtureCase(2, 0)],
    { verified = true } = {},
) {
    const baseURL = test.info().project.use.baseURL;
    if (!baseURL || !URL.canParse(baseURL)) {
        throw new Error("Service record fixtures require an absolute Playwright baseURL");
    }
    const appURL = new URL(baseURL);
    if (
        (appURL.protocol !== "http:" && appURL.protocol !== "https:") ||
        !["127.0.0.1", "localhost"].includes(appURL.hostname)
    ) {
        throw new Error("Service record fixtures require a loopback HTTP(S) Playwright baseURL");
    }

    let authorized = verified;
    let allowed = [...fixture];
    const requests: Array<{ suffix: string; caseId?: string; method: string }> = [];
    const submissions: Array<{ caseId: string; index: number; body: SubmissionBody }> = [];
    let beforeDetail: (record: FixtureCase) => Promise<void> = async () => {};
    const submitNormally = async (route: Route, commit: () => void) => {
        commit();
        await route.fulfill({ status: 201, json: { ok: true } });
    };
    let beforeSubmit = submitNormally;
    await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== appURL.origin || url.protocol !== appURL.protocol) return route.abort();
        if (!url.pathname.startsWith("/api/")) return route.continue();
        if (!url.pathname.startsWith(`/api${URL_PATH}/`)) {
            if (url.pathname === `/api/service-record/${WRONG_LINK}/link`) {
                return route.fulfill({ json: { valid: false, reason: "not_found" } });
            }
            return route.fulfill({ json: {} });
        }
        const suffix = url.pathname.slice(`/api${URL_PATH}`.length);
        const id = route.request().headers()[caseHeader];
        const method = route.request().method();
        requests.push({ suffix, caseId: id, method });
        if (["/link", "/verify", "/holidays", "/cases"].includes(suffix)) {
            expect(id).toBeUndefined();
        }
        if (suffix === "/link") return route.fulfill({ json: { valid: allowed.length > 0 } });
        if (suffix === "/verify") {
            authorized = route.request().postDataJSON().phone === PHONE;
            return route.fulfill({ status: 201, json: { ok: authorized, accessToken: SESSION_SENTINEL } });
        }
        if (!authorized) return route.fulfill({ status: 401, json: {} });
        if (suffix === "/cases") {
            const cases: ServiceRecordLinkCasesResponse = { draftScopeId: SCOPE, cases: allowed.map(({ summary }) => summary) };
            return route.fulfill({ json: cases });
        }
        if (suffix === "/holidays") return route.fulfill({ json: {
            year: Number(url.searchParams.get("year")), revision: 1, supported: true, holidays: [],
        } });
        const record = allowed.find(({ summary }) => summary.caseId === id);
        if (!record) return route.fulfill({ status: 403, json: {} });
        if (suffix === "/context") {
            const snapshot = structuredClone(record.context);
            await beforeDetail(record);
            return route.fulfill({ json: snapshot }).catch(() => {});
        }
        if (suffix === "/header" && method === "PUT") {
            record.context.header = route.request().postDataJSON();
            return route.fulfill({ json: record.context.header });
        }
        const submit = /^\/sessions\/(\d+)\/submit$/.exec(suffix);
        if (submit && method === "POST") {
            const index = Number(submit[1]);
            const caseId = record.summary.caseId;
            const body = route.request().postDataJSON() as SubmissionBody;
            const headers = route.request().headers();
            const rowVersion = record.context.emptyRowVersions?.[index];
            expect(headers[SESSION_INSERTION_HEADER]).toBe(record.context.insertionMarker);
            expect(rowVersion).toBeDefined();
            expect(headers["x-service-record-row-version"]).toBe(rowVersion);
            submissions.push({ caseId, index, body });
            return beforeSubmit(route, () => {
                expect(record.context.sessions.some((item) => item.sessionIndex === index && item.locked)).toBe(false);
                // The context endpoint returns the persisted row with these fields outside answers.
                const answers = Object.fromEntries(Object.entries(body.answers).filter(([key]) =>
                    !["etcService", "notes", "paymentConfirmed"].includes(key)));
                record.context.sessions.push({
                    id: `${caseId}-${index}`,
                    serviceRecordCaseId: caseId,
                    rowVersion: fixtureRowVersion(caseId, index, "submitted"),
                    sessionIndex: index, serviceDate: body.serviceDate, locked: true,
                    submittedAt: "2026-07-21T02:00:00.000Z",
                    momApproval: body.momApproval, clientSignature: body.clientSignature, answers,
                    etcService: body.etcService?.trim() || null, notes: body.notes?.trim() || null,
                    paymentConfirmed: body.paymentConfirmed,
                });
                delete record.context.emptyRowVersions?.[index];
                record.summary.progress.submittedSessions += 1;
                record.summary.sameDateContinuations = [];
                if (record.summary.progress.submittedSessions === record.summary.progress.totalSessions) {
                    record.summary.status = "completed";
                }
            });
        }
        return route.fulfill({ status: 404, json: {} });
    });
    return {
        requests, submissions, fixture,
        allow: (records: FixtureCase[]) => { allowed = records; },
        expire: () => { authorized = false; },
        beforeDetail: (handle: typeof beforeDetail) => { beforeDetail = handle; },
        beforeSubmit: (handle = submitNormally) => { beforeSubmit = handle; },
    };
}

test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-07-21T02:00:00Z"));
    await page.addInitScript(() => sessionStorage.setItem("bjj:service-record:guide-hint-shown", "1"));
});

const tab = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(name.replace(/[()]/g, "\\$&")) });
const overview = (page: Page) => page.getByText("제공기록표", { exact: true });
const meal = (page: Page) => page.getByLabel("식사", { exact: true });
const next = (page: Page) => page.getByRole("button", { name: "다음", exact: true });

async function startDay(page: Page) {
    await page.getByRole("button", { name: /^(기록 시작|다음 회차 입력)$/ }).click();
}

async function selectDate(page: Page) {
    const field = page.getByLabel("서비스 제공일", { exact: true });
    await field.click();
    const calendar = page.getByRole("dialog");
    await calendar.getByRole("button", { name: "2026.07.21(화) 오늘", exact: true }).click();
    await calendar.getByRole("button", { name: "선택", exact: true }).click();
    await expect(calendar).toBeHidden();
    await expect(field).toHaveValue(DATE);
}

async function fillPages(page: Page, note: string) {
    await meal(page).fill("3");
    await page.getByLabel("간식", { exact: true }).fill("2");
    await next(page).click();
    await page.getByLabel("체온", { exact: true }).fill("36.5");
    await page.locator('[data-component$="_day-field_breast-feeding"]').getByRole("spinbutton").fill("5");
    const formula = page.locator('[data-component$="_day-field_formula-feeding"]');
    await formula.getByLabel("횟수").fill("4");
    await formula.getByLabel("회당").fill("80");
    await next(page).click();
    await page.getByLabel(/특이사항/).fill(note);
    await page.getByRole("button", { name: "결제 확인 완료" }).click();
    await next(page).click();
    await expect(page.getByLabel("산모 서명 입력")).toBeVisible();
}

async function sign(page: Page, endY = 56) {
    const pad = page.getByLabel("산모 서명 입력");
    await pad.scrollIntoViewIfNeeded();
    const box = await pad.boundingBox();
    expect(box).not.toBeNull();
    if (!box) throw new Error("Signature bounds missing");
    await page.mouse.move(box.x + 24, box.y + 24);
    await page.mouse.down();
    await page.mouse.move(box.x + 96, box.y + endY, { steps: 5 });
    await page.mouse.up();
}

async function submit(page: Page) {
    await page.getByRole("button", { name: "확인", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "제출하시겠어요?" });
    await dialog.getByRole("button", { name: "확인", exact: true }).click();
}

for (const width of [320, 375, 390, 420]) {
    test(`${width}px에서 실제 순번, 진행률, 선택 체크와 키보드 전환을 표시한다`, async ({ page, context }) => {
        const mock = await intercept(context);
        await page.setViewportSize({ width, height: 820 });
        await page.goto(URL_PATH);
        const first = tab(page, FIRST);
        const third = tab(page, THIRD);
        await expect(first).toHaveAttribute("aria-selected", "true");
        await expect(first).toHaveAccessibleName(/5회 제출, 전체 15회/);
        await expect(first).toHaveAccessibleName(new RegExp(`${CAREGIVER} 관리사`));
        await expect(first.locator('[data-slot="selected-mark"]')).toBeVisible();
        await expect(tab(page, SECOND)).toBeAttached();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${FIRST} 제공기록지`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        expect(await page.getByRole("tablist").evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(true);
        expect(mock.requests.filter(({ suffix }) => suffix === "/cases")).toHaveLength(1);
        expect(mock.requests.filter(({ suffix }) => suffix === "/context").map(({ caseId }) => caseId)).toEqual([CASE_IDS[0]]);
        await first.focus();
        await first.press("End");
        await expect(third).toBeFocused();
        await third.press("Enter");
        await expect(third).toHaveAttribute("aria-selected", "true");
        await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", await third.getAttribute("id") ?? "");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${THIRD} 제공기록지`);
        await expect.poll(async () => third.evaluate((element) => {
            const viewport = element.parentElement!.getBoundingClientRect();
            const target = element.getBoundingClientRect();
            return target.left >= viewport.left && target.right <= viewport.right;
        })).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
}

test("한 번 확인한 뒤 아기별 초안과 뒤로가기를 복원하고 권한이 남은 마지막 선택을 기억한다", async ({ page, context }) => {
    const mock = await intercept(context, undefined, { verified: false });
    const consoleMessages: string[] = [];
    page.on("console", (message) => consoleMessages.push(message.text()));
    page.on("pageerror", (error) => consoleMessages.push(error.message));
    await page.goto(URL_PATH);
    await expect(page.getByText("제공인력 본인 확인", { exact: true })).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(0);
    await page.getByLabel("휴대폰 번호").fill(PHONE);
    await page.getByRole("button", { name: "확인하기" }).click();
    await expect(overview(page)).toBeVisible();
    await startDay(page);
    await selectDate(page);
    await meal(page).fill("3");
    await tab(page, SECOND).click();
    await expect(overview(page)).toBeVisible();
    await startDay(page);
    await selectDate(page);
    await expect(meal(page)).toHaveValue("");
    await meal(page).fill("5");
    await page.goBack();
    await expect(overview(page)).toBeVisible();
    await page.goBack();
    await expect(tab(page, FIRST)).toHaveAttribute("aria-selected", "true");
    await expect(meal(page)).toHaveValue("3");
    await tab(page, SECOND).click();
    await expect(overview(page)).toBeVisible();
    await page.reload();
    await expect(tab(page, SECOND)).toHaveAttribute("aria-selected", "true");
    await startDay(page);
    await expect(meal(page)).toHaveValue("5");
    expect(mock.requests.filter(({ suffix }) => suffix === "/verify")).toHaveLength(1);
    const serialized = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
    for (const sentinel of [LINK, PHONE, SESSION_SENTINEL]) {
        expect(serialized).not.toContain(sentinel);
    }
    for (const sentinel of [LINK, PHONE, SESSION_SENTINEL, CAREGIVER, DUPLICATE_NAME]) {
        expect(consoleMessages.join("\n")).not.toContain(sentinel);
    }
});

test("서버에서 제출을 확인한 뒤 같은 날짜의 다른 회차로 이동하고 서명과 실패를 분리한다", async ({ page, context }) => {
    const mock = await intercept(context);
    const firstNote = "아기별 첫 입력";
    const secondNote = "아기별 둘째 입력";
    const consoleMessages: string[] = [];
    page.on("console", (message) => consoleMessages.push(message.text()));
    page.on("pageerror", (error) => consoleMessages.push(error.message));
    let started!: () => void;
    let finish!: () => void;
    const inFlight = new Promise<void>((resolve) => { started = resolve; });
    const release = new Promise<void>((resolve) => { finish = resolve; });
    mock.beforeSubmit(async (route, commit) => {
        started();
        await release;
        commit();
        await route.abort("internetdisconnected");
    });
    await page.goto(URL_PATH);
    await expect(overview(page)).toBeVisible();
    await startDay(page);
    await selectDate(page);
    await fillPages(page, firstNote);
    await sign(page);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("data:image/");
    const firstAttemptStart = mock.requests.length;
    await submit(page);
    await inFlight;
    await expect(page.locator('[role="tab"]').filter({ hasText: SECOND })).toBeDisabled();
    await expect(page.getByRole("dialog", { name: /6회차 제출 완료/ })).toHaveCount(0);
    finish();
    const completion = page.getByRole("dialog", { name: `${FIRST} 6회차 제출 완료` });
    await expect(completion).toBeVisible();
    expect(mock.requests.slice(firstAttemptStart, firstAttemptStart + 2)).toEqual([
        { suffix: "/sessions/6/submit", caseId: CASE_IDS[0], method: "POST" },
        { suffix: "/context", caseId: CASE_IDS[0], method: "GET" },
    ]);
    await completion.getByRole("button", { name: `${SECOND} 5회차 작성하기` }).click();
    await expect(page.getByLabel("서비스 제공일", { exact: true })).toHaveValue(DATE);
    await fillPages(page, secondNote);
    await expect(page.getByLabel("산모 서명 입력")).toBeVisible();
    await expect(page.getByRole("button", { name: "확인", exact: true })).toBeDisabled();
    await sign(page, 72);
    mock.beforeSubmit((route) => route.abort("internetdisconnected"));
    const secondAttemptStart = mock.requests.length;
    await submit(page);
    const failure = page.getByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    await expect(failure.getByText(
        "제출 결과를 확인하지 못했어요. 입력 내용은 남아 있어요. 다시 제출하면 먼저 저장 여부를 확인해요.",
        { exact: true },
    )).toBeVisible();
    const secondCompletion = page.getByRole("dialog", { name: `${SECOND} 5회차 제출 완료` });
    await expect(secondCompletion).toHaveCount(0);
    await expect(page.getByText(secondNote, { exact: true })).toBeVisible();
    expect(mock.requests.slice(secondAttemptStart, secondAttemptStart + 2)).toEqual([
        { suffix: "/sessions/5/submit", caseId: CASE_IDS[1], method: "POST" },
        { suffix: "/context", caseId: CASE_IDS[1], method: "GET" },
    ]);
    expect(mock.submissions.map(({ caseId, index }) => [caseId, index])).toEqual([[CASE_IDS[0], 6], [CASE_IDS[1], 5]]);
    const [firstSubmission, failedSubmission] = mock.submissions;
    expect(firstSubmission.body.notes).toBe(firstNote);
    expect(failedSubmission.body.notes).toBe(secondNote);
    expect(firstSubmission.body.clientSignature?.startsWith("data:image/")).toBe(true);
    expect(failedSubmission.body.clientSignature?.startsWith("data:image/")).toBe(true);
    expect(firstSubmission.body.clientSignature === failedSubmission.body.clientSignature).toBe(false);
    expect(mock.fixture[0].summary.progress.submittedSessions).toBe(6);
    expect(mock.fixture[1].summary.progress.submittedSessions).toBe(4);
    expect(mock.fixture[1].context.sessions.some((row) => row.sessionIndex === 5)).toBe(false);

    await failure.getByRole("button", { name: "확인", exact: true }).click();
    mock.beforeSubmit();
    const retryStart = mock.requests.length;
    await submit(page);
    await expect(secondCompletion).toBeVisible();
    expect(mock.requests.slice(retryStart, retryStart + 2)).toEqual([
        { suffix: "/context", caseId: CASE_IDS[1], method: "GET" },
        { suffix: "/sessions/5/submit", caseId: CASE_IDS[1], method: "POST" },
    ]);
    expect(mock.submissions.map(({ caseId, index }) => [caseId, index])).toEqual([
        [CASE_IDS[0], 6], [CASE_IDS[1], 5], [CASE_IDS[1], 5],
    ]);
    const firstSaved = mock.fixture[0].context.sessions.find((row) => row.sessionIndex === 6);
    const secondSaved = mock.fixture[1].context.sessions.find((row) => row.sessionIndex === 5);
    expect(firstSaved?.notes).toBe(firstNote);
    expect(secondSaved?.notes).toBe(secondNote);
    expect(firstSaved?.clientSignature === firstSubmission.body.clientSignature).toBe(true);
    expect(secondSaved?.clientSignature === failedSubmission.body.clientSignature).toBe(true);
    await secondCompletion.getByRole("button", { name: "제공기록표로 돌아가기" }).click();
    await expect(tab(page, FIRST)).toHaveAccessibleName(/6회 제출, 전체 15회/);
    await expect(tab(page, SECOND)).toHaveAccessibleName(/5회 제출, 전체 15회/);
    for (const sentinel of [LINK, PHONE, SESSION_SENTINEL, CAREGIVER, DUPLICATE_NAME, firstNote, secondNote, "data:image/"]) {
        expect(consoleMessages.join("\n")).not.toContain(sentinel);
    }
});

test("응답이 늦은 탭을 취소하고 회수 후 남은 단건에도 선택 헤더를 유지한다", async ({ page, context }) => {
    const mock = await intercept(context);
    let started!: () => void;
    let finish!: () => void;
    const inFlight = new Promise<void>((resolve) => { started = resolve; });
    const release = new Promise<void>((resolve) => { finish = resolve; });
    mock.beforeDetail(async ({ summary }) => {
        if (summary.caseId !== CASE_IDS[1]) return;
        started();
        await release;
    });
    await page.goto(URL_PATH);
    await expect(overview(page)).toBeVisible();
    await tab(page, SECOND).click();
    await inFlight;
    await tab(page, THIRD).click();
    await expect(overview(page)).toBeVisible();
    finish();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${THIRD} 제공기록지`);
    mock.allow([mock.fixture[0]]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${FIRST} 제공기록지`);
    await expect(page.getByRole("tab")).toHaveCount(0);
    expect(mock.requests.filter(({ suffix }) => suffix === "/context").at(-1)?.caseId).toBe(CASE_IDS[0]);
    mock.expire();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText("제공인력 본인 확인", { exact: true })).toBeVisible();
    await expect(tab(page, FIRST)).toHaveCount(0);
    await page.goto(`/service-record/${WRONG_LINK}`);
    await expect(page.getByText("잘못된 링크입니다. 다시 확인해 주세요.")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(0);
});

test("완료된 첫 항목을 건너뛰고, 기본정보가 비어 있는 아기를 연다", async ({ page, context }) => {
    const first = fixtureCase(0, 1, 1);
    const second = fixtureCase(1, 0, 1);
    second.context.header = null;
    await intercept(context, [first, second]);
    await page.goto(URL_PATH);
    const guide = page.getByRole("dialog", { name: "제공기록지 작성 가이드" });
    await guide.getByRole("button", { name: "건너뛰기" }).click();
    await expect(tab(page, SECOND)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel("산모 성명", { exact: true })).toBeVisible();
    await tab(page, FIRST).click();
    await expect(page.getByText(`${FIRST}의 모든 회차를 제출했어요`)).toBeVisible();
    await expect(page.getByText("최종 제출 완료")).toHaveCount(0);
});

test("임시저장 용량이 부족하면 안내하고 현재 페이지의 아기별 입력을 보존한다", async ({ page, context }) => {
    await page.addInitScript(() => {
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith("daily-service-record-bundle:") && this === sessionStorage) {
                throw new DOMException("fixture quota", "QuotaExceededError");
            }
            return originalSetItem.call(this, key, value);
        };
    });
    await intercept(context);
    await page.goto(URL_PATH);
    await expect(overview(page)).toBeVisible();
    await startDay(page);
    await selectDate(page);
    await meal(page).fill("7");
    await expect(page.getByRole("alert").filter({
        hasText: "이 기기의 임시저장 공간을 사용할 수 없어요. 화면을 닫거나 새로고침하면 입력 내용이 사라져요.",
    })).toBeVisible();
    await tab(page, SECOND).click();
    await expect(overview(page)).toBeVisible();
    await tab(page, FIRST).click();
    await startDay(page);
    await expect(meal(page)).toHaveValue("7");
});

test("모호한 날짜는 목록만 열고 완료된 기록은 다시 작성하지 않는다", async ({ page, context }) => {
    const first = fixtureCase(0, 0, 1);
    const second = fixtureCase(1, 0, 2);
    second.summary.sameDateContinuations = [
        { serviceDate: DATE, next: { kind: "session", sessionIndex: 1 } },
        { serviceDate: DATE, next: { kind: "session", sessionIndex: 2 } },
    ];
    const locked = fixtureCase(2, 0, 1);
    locked.summary.status = "read_only";
    const mock = await intercept(context, [first, second, locked]);
    await page.goto(URL_PATH);
    await expect(overview(page)).toBeVisible();
    await startDay(page);
    await selectDate(page);
    await fillPages(page, "다른 아기 날짜 검증");
    await sign(page);
    await submit(page);
    const completion = page.getByRole("dialog", { name: `${FIRST} 1회차 제출 완료` });
    await completion.getByRole("button", { name: `${SECOND} 제공기록표 보기` }).click();
    await expect(overview(page)).toBeVisible();
    await expect(page.getByLabel("서비스 제공일", { exact: true })).toHaveCount(0);
    await expect(page.getByText("최종 제출 완료")).toHaveCount(0);
    await tab(page, THIRD).click();
    await expect(page.getByText("현재 이 기록지에 입력할 수 없어요.")).toBeVisible();
    await expect(page.getByRole("button", { name: "기록 시작" })).toHaveCount(0);
    expect(mock.submissions).toHaveLength(1);
});

test("브라우저 탭마다 새로고침 후 아기별 초안을 복원하고 서명은 공유하지 않는다", async ({ page, context }) => {
    await intercept(context, [fixtureCase(0, 5), fixtureCase(1, 5)]);
    const otherPage = await context.newPage();
    await otherPage.clock.setFixedTime(new Date("2026-07-21T02:00:00Z"));
    await otherPage.addInitScript(() => sessionStorage.setItem("bjj:service-record:guide-hint-shown", "1"));

    const browserTabs = [
        { browserPage: page, drafts: [[FIRST, "첫 탭의 둘째 초안"], [SECOND, "첫 탭의 셋째 초안"]] },
        { browserPage: otherPage, drafts: [[FIRST, "다른 탭의 둘째 초안"], [SECOND, "다른 탭의 셋째 초안"]] },
    ];
    for (const { browserPage, drafts } of browserTabs) {
        await browserPage.goto(URL_PATH);
        await expect(overview(browserPage)).toBeVisible();
        for (const [baby, note] of drafts) {
            await tab(browserPage, baby).click();
            await startDay(browserPage);
            await selectDate(browserPage);
            await fillPages(browserPage, note);
        }
    }

    await sign(otherPage);
    await expect(otherPage.getByRole("button", { name: "확인", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: "확인", exact: true })).toBeDisabled();

    for (const { browserPage, drafts } of browserTabs) {
        await browserPage.reload();
        await expect(overview(browserPage)).toBeVisible();
        for (const [baby, note] of drafts) {
            const babyTab = tab(browserPage, baby);
            await babyTab.click();
            await expect(babyTab).toHaveAttribute("aria-selected", "true");
            await startDay(browserPage);
            await expect(browserPage.getByText(note, { exact: true })).toBeVisible();
            await expect(browserPage.getByLabel("산모 서명 입력")).toBeVisible();
            await expect(browserPage.getByRole("button", { name: "확인", exact: true })).toBeDisabled();
        }
    }
    await otherPage.close();
});
