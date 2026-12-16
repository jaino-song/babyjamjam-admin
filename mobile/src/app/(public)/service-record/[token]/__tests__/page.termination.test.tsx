import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import { INVALID_COPY } from "@/components/app/service-record/screen/ids";
import { useTokenBusinessDayCalendar } from "@/hooks/useTokenBusinessDayCalendar";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import ServiceRecordPage from "../page";

jest.mock("next/navigation", () => ({ useParams: () => ({ token: "test-token" }) }));
jest.mock("@/hooks/useTokenBusinessDayCalendar");
jest.mock("@/components/app/service-record/ServiceRecordWizard", () => ({
    MobileServiceRecordWizard: (props: MobileServiceRecordWizardProps) => {
        const { MobileServiceRecordWizard: Wizard } = jest.requireActual<typeof import("@/components/app/service-record/ServiceRecordWizard")>("@/components/app/service-record/ServiceRecordWizard");
        return (
            <div>
                <span data-testid="screen">{props.screen}</span>
                {props.screen === "invalid" ? <Wizard {...props} /> : null}
                <span data-testid="phone-notice">{props.phoneNotice ?? ""}</span>
                <span data-testid="phone-error">{props.phoneFieldError ?? ""}</span>
                <span data-testid="phone-generic-error">{props.phoneError ?? ""}</span>
                <span data-testid="date">{String(props.draft._date ?? "")}</span>
                <button onClick={() => props.onOpenDay(1)}>open day</button>
                <button onClick={props.onOpenDateSheet}>open date sheet</button>
                <button onClick={props.onOpenSubmitModal}>open submit modal</button>
                <button onClick={props.onDeleteSession}>open delete modal</button>
                <button onClick={() => void props.onSaveHeader()}>save header</button>
                <button onClick={() => props.onPhoneChange("01012345678")}>type phone</button>
                <button onClick={() => void props.onSubmitPhone()}>verify phone</button>
                {props.slots?.serviceDateSheet}
                {props.slots?.submitModal}
                {props.slots?.deleteModal}
            </div>
        );
    },
}));

const PRESS_TIME = Date.parse("2026-12-10T06:00:00.000Z");
const TERMINATION = { day: "2026-12-10", closesAt: "2026-12-10T15:00:00.000Z" };
const UNTIL_CUTOFF = Date.parse(TERMINATION.closesAt) - PRESS_TIME;
const CONTEXT = { totalSessions: 1, startDate: "2026-12-07", endDate: "2026-12-15", sessions: [], header: {}, termination: TERMINATION };
const BANNER = "서비스가 중단되었어요. 오늘 23:59까지 12월 10일까지의 기록만 제출할 수 있어요.";
const AUTH_NOTICE = "안전을 위해 휴대폰 번호를 다시 확인해 주세요.";
const MISMATCH = "휴대폰 번호가 일치하지 않아요";
const originalFetch = global.fetch;

function jsonResponse(data: unknown, status = 200): Response {
    return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

function installFetch(routes: Record<string, () => Response | Promise<Response>> = {}, context = jsonResponse(CONTEXT)) {
    const link = jest.fn(() => jsonResponse({ valid: true }));
    const responses = { "/link": link, "/context": () => context, ...routes };
    const fetch = jest.fn<ReturnType<typeof global.fetch>, Parameters<typeof global.fetch>>(async (input) => {
        const route = Object.entries(responses).find(([suffix]) => String(input).endsWith(suffix))?.[1];
        return route ? route() : jsonResponse({}, 404);
    });
    global.fetch = fetch;
    return fetch;
}

function linkResponses(recheck: () => Response | Promise<Response>) {
    return jest.fn(recheck).mockReturnValueOnce(jsonResponse({ valid: true }));
}

function deferredResponse() {
    let resolve: (response: Response) => void = () => undefined;
    const response = new Promise<Response>((done) => { resolve = done; });
    return { response, resolve };
}

function expectStep(step: string) {
    expect(screen.getByTestId("screen")).toHaveTextContent(step);
}

function expectUnavailable() {
    expectStep("invalid");
    expect(screen.getByText(INVALID_COPY)).toBeInTheDocument();
    expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
    expect(screen.queryByText(BANNER)).toBeNull();
}

async function renderPage(step = "overview") {
    // waitFor advances the fake clock in this repo's RTL version.
    const view = render(<ServiceRecordPage />);
    await act(async () => {});
    expectStep(step);
    return view;
}

function advance(ms: number) {
    return act(async () => { jest.advanceTimersByTime(ms); });
}

function click(name: string) {
    return act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
}

beforeEach(() => {
    jest.useFakeTimers({ now: PRESS_TIME });
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/service-record/test-token");
    jest.mocked(useTokenBusinessDayCalendar).mockReturnValue({ calendar: KR_BUILTIN_CALENDAR, ready: true, error: null, retry: jest.fn() });
});

afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
});

it("shows the banner on overview and day and blocks the day after termination in the sheet", async () => {
    installFetch();
    await renderPage();
    expect(screen.getByText(BANNER)).toBeInTheDocument();

    await click("open day");
    expectStep("day");
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    await click("open date sheet");
    const sheet = within(screen.getByRole("dialog", { name: "1회차 서비스 제공일" }));
    expect(sheet.getByRole("button", { name: "2026.12.10(목) 오늘" })).toHaveAttribute("aria-disabled", "false");
    const friday = sheet.getByRole("button", { name: "2026.12.11(금)" });
    expect(friday).toHaveAttribute("data-day-state", "blocked");
    fireEvent.click(friday);
    expect(sheet.getByRole("button", { name: "선택" })).toBeDisabled();
});

it.each([
    ["service", { header: null }],
    ["done", { sessions: [{ sessionIndex: 1, serviceDate: TERMINATION.day, locked: true }] }],
] as const)("shows the banner on %s", async (step, fields) => {
    installFetch({}, jsonResponse({ ...CONTEXT, ...fields }));
    await renderPage(step);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
});

it("renders the termination banner ahead of the calendar notice", async () => {
    jest.mocked(useTokenBusinessDayCalendar).mockReturnValue({ calendar: KR_BUILTIN_CALENDAR, ready: false, error: "load-failed", retry: jest.fn() });
    installFetch();
    await renderPage();
    const termination = screen.getByText(BANNER).closest('[data-source-component="ServiceRecordTerminationBanner"]');
    const calendar = screen.getByRole("button", { name: "다시 시도" }).closest('[data-source-component="ServiceRecordCalendarBanner"]');
    expect(termination).toBeVisible();
    expect(calendar).toBeVisible();
    expect(calendar && termination?.compareDocumentPosition(calendar)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("clears the date after termination from a restored draft and keeps its answers", async () => {
    const key = "daily-service-record-draft:test-token";
    window.sessionStorage.setItem(key, JSON.stringify({ drafts: { 1: { pageIdx: 0, draft: { _date: "2026-12-11", notes: "keep me" } } } }));
    installFetch();
    await renderPage();
    await click("open day");
    expect(screen.getByTestId("date")).toBeEmptyDOMElement();
    expect(JSON.parse(window.sessionStorage.getItem(key) ?? "null").drafts[1].draft).toMatchObject({ _date: "", notes: "keep me" });
});

it.each([
    ["on the termination day", "2026-12-10", TERMINATION],
    ["without termination", "2026-12-11", undefined],
] as const)("keeps the date from a restored draft %s", async (_name, date, termination) => {
    const key = "daily-service-record-draft:test-token";
    window.sessionStorage.setItem(key, JSON.stringify({ drafts: { 1: { pageIdx: 0, draft: { _date: date } } } }));
    installFetch({}, jsonResponse({ ...CONTEXT, termination }));
    await renderPage();
    await click("open day");
    expect(screen.getByTestId("date")).toHaveTextContent(date);
});

it("rechecks exactly at the cutoff, closes the sheet, and stays invalid on browser back", async () => {
    const link = linkResponses(() => jsonResponse({ valid: false }));
    installFetch({ "/link": link });
    await renderPage();
    await click("open day");
    await click("open date sheet");
    await advance(UNTIL_CUTOFF - 1);
    expect(link).toHaveBeenCalledTimes(1);
    expectStep("day");

    await advance(1);
    expect(link).toHaveBeenCalledTimes(2);
    expectUnavailable();
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
        window.history.replaceState(null, "", "/service-record/test-token?step=overview");
        window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expectUnavailable();
});

it.each([
    ["valid", () => jsonResponse({ valid: true })],
    ["429 with a problem body", () => jsonResponse({ title: "Too many requests" }, 429)],
    ["500 with valid false", () => jsonResponse({ valid: false }, 500)],
    ["missing valid", () => jsonResponse({})],
    ["non-JSON", () => ({ ...jsonResponse({}), json: async () => { throw new SyntaxError("Invalid JSON"); } })],
    ["network error", () => Promise.reject(new Error("Network error"))],
] as const)("stays verified and retries after 60 seconds for a %s re-check", async (_name, response) => {
    const link = linkResponses(() => jsonResponse({ valid: false })).mockImplementationOnce(response);
    installFetch({ "/link": link });
    await renderPage();
    await advance(UNTIL_CUTOFF);
    expect(link).toHaveBeenCalledTimes(2);
    expectStep("overview");
    await advance(59_999);
    expect(link).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(link).toHaveBeenCalledTimes(3);
    expectUnavailable();
});

it.each(["visibilitychange", "focus"] as const)("rechecks on %s past the cutoff and coalesces concurrent checks", async (event) => {
    const pending = deferredResponse();
    const link = linkResponses(() => pending.response);
    installFetch({ "/link": link });
    const { unmount } = await renderPage();
    jest.setSystemTime(Date.parse(TERMINATION.closesAt) + 1);

    await act(async () => {
        (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event));
        expect(link).toHaveBeenCalledTimes(2);
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        jest.advanceTimersByTime(UNTIL_CUTOFF);
    });
    expect(link).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { pending.resolve(jsonResponse({ valid: true })); });
    await advance(60_000);
    window.dispatchEvent(new Event("focus"));
    expect(link).toHaveBeenCalledTimes(2);
});

it("reschedules when the timer fires before the device clock reaches the cutoff", async () => {
    const link = linkResponses(() => jsonResponse({ valid: false }));
    installFetch({ "/link": link });
    await renderPage();
    jest.setSystemTime(PRESS_TIME - 1);
    await advance(UNTIL_CUTOFF);
    expect(link).toHaveBeenCalledTimes(1);
    await advance(1);
    expectUnavailable();
});

it.each([true, false])("keeps the retry schedule on refreshed context only when it still has termination=%s", async (hasTermination) => {
    const link = linkResponses(() => jsonResponse({ valid: false })).mockReturnValueOnce(jsonResponse({ valid: true }));
    const context = jest.fn(() => jsonResponse({ ...CONTEXT, termination: hasTermination ? TERMINATION : undefined }))
        .mockReturnValueOnce(jsonResponse({ ...CONTEXT, header: null }));
    installFetch({ "/link": link, "/context": context, "/header": () => jsonResponse({}) });
    await renderPage("service");
    await advance(UNTIL_CUTOFF);
    await click("save header");
    expectStep("overview");
    await advance(59_999);
    expect(link).toHaveBeenCalledTimes(2);
    await advance(1);
    if (hasTermination) {
        expect(link).toHaveBeenCalledTimes(3);
        expectUnavailable();
    } else {
        window.dispatchEvent(new Event("focus"));
        expect(link).toHaveBeenCalledTimes(2);
        expect(screen.queryByText(BANNER)).toBeNull();
    }
});

it.each([undefined, { ...TERMINATION, closesAt: "invalid date" }])("does not schedule a cutoff for %j", async (termination) => {
    const link = linkResponses(() => jsonResponse({ valid: false }));
    installFetch({ "/link": link }, jsonResponse({ ...CONTEXT, termination }));
    await renderPage();
    await advance(UNTIL_CUTOFF);
    expect(link).toHaveBeenCalledTimes(1);
    expectStep("overview");
});

it.each([
    ["invalid", jsonResponse({ valid: false }), "invalid"],
    ["valid", jsonResponse({ valid: true }), "phone"],
    ["500", jsonResponse({ title: "Internal server error" }, 500), "phone"],
] as const)("handles a write 401 followed by a %s link response", async (_name, response, step) => {
    const link = linkResponses(() => response);
    installFetch({ "/link": link, "/sessions/1/submit": () => jsonResponse({}, 401) });
    await renderPage();
    await click("open submit modal");
    await click("확인");
    expect(link).toHaveBeenCalledTimes(2);
    expectStep(step);
    if (step === "invalid") expectUnavailable();
    else expect(screen.getByTestId("phone-notice")).toHaveTextContent(AUTH_NOTICE);
});

it("closes a refused submit dialog while the link re-check is pending", async () => {
    const pending = deferredResponse();
    const link = linkResponses(() => pending.response);
    installFetch({ "/link": link, "/sessions/1/submit": () => jsonResponse({}, 401) });
    await renderPage();
    await click("open day");
    await click("open submit modal");
    expect(screen.getByRole("dialog", { name: "제출하시겠어요?" })).toBeVisible();
    await click("확인");

    expect(link).toHaveBeenCalledTimes(2);
    expectStep("day");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await act(async () => { pending.resolve(jsonResponse({ valid: true })); });
    expectStep("phone");
    expect(screen.getByTestId("phone-notice")).toHaveTextContent(AUTH_NOTICE);
});

it.each([true, false])("rechecks a post-header-save context 401 with link valid=%s", async (valid) => {
    const link = linkResponses(() => jsonResponse({ valid }));
    const context = jest.fn(() => jsonResponse({}, 401)).mockReturnValueOnce(jsonResponse({ ...CONTEXT, header: null }));
    installFetch({ "/link": link, "/context": context, "/header": () => jsonResponse({}) });
    await renderPage("service");
    await click("save header");
    expect(link).toHaveBeenCalledTimes(2);
    if (valid) {
        expectStep("phone");
        expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
    } else expectUnavailable();
});

it.each([
    ["submit", true],
    ["submit", false],
    ["delete", true],
    ["delete", false],
] as const)("rechecks a post-%s context 401 with link valid=%s", async (operation, valid) => {
    const deleting = operation === "delete";
    const initialContext = deleting
        ? { ...CONTEXT, totalSessions: 2, sessions: [{ sessionIndex: 1, serviceDate: TERMINATION.day, locked: true }] }
        : CONTEXT;
    const link = linkResponses(() => jsonResponse({ valid }));
    const context = jest.fn(() => jsonResponse({}, 401)).mockReturnValueOnce(jsonResponse(initialContext));
    const writePath = deleting ? "/sessions/1" : "/sessions/1/submit";
    const fetch = installFetch({ "/link": link, "/context": context, [writePath]: () => jsonResponse({}) });
    await renderPage();
    await click("open day");
    await click(deleting ? "open delete modal" : "open submit modal");
    await click(deleting ? "삭제" : "확인");

    expect(fetch).toHaveBeenNthCalledWith(3, `/api/service-record/test-token${writePath}`, expect.objectContaining({
        method: deleting ? "DELETE" : "POST",
    }));
    expect(context).toHaveBeenCalledTimes(2);
    if (valid) {
        expectStep("phone");
        expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
    } else expectUnavailable();
    expect(link).toHaveBeenCalledTimes(2);
});

it.each([true, false])("rechecks a verify failure with link valid=%s and skips rechecking the initial context 401", async (valid) => {
    const link = linkResponses(() => jsonResponse({ valid }));
    const fetch = installFetch({ "/link": link, "/verify": () => jsonResponse({ ok: false }) }, jsonResponse({}, 401));
    await renderPage("phone");
    expect(fetch).toHaveBeenCalledTimes(2);
    await click("type phone");
    await click("verify phone");
    expect(link).toHaveBeenCalledTimes(2);
    if (valid) {
        expectStep("phone");
        expect(screen.getByTestId("phone-error")).toHaveTextContent(MISMATCH);
    } else {
        expectUnavailable();
        expect(screen.getByTestId("phone-error")).toBeEmptyDOMElement();
    }
});

it("shows the generic phone error without a link re-check when verify returns a non-JSON 504", async () => {
    const link = linkResponses(() => jsonResponse({ valid: true }));
    const verify = () => ({
        ...jsonResponse({}, 504),
        json: async () => { throw new SyntaxError("Invalid JSON"); },
    });
    installFetch({ "/link": link, "/verify": verify }, jsonResponse({}, 401));
    await renderPage("phone");
    await click("type phone");
    await click("verify phone");

    expectStep("phone");
    expect(screen.getByTestId("phone-generic-error")).toHaveTextContent("확인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.");
    expect(screen.queryByText(MISMATCH)).not.toBeInTheDocument();
    expect(link).toHaveBeenCalledTimes(1);
});

it.each(["write", "context"] as const)("ignores a late %s success after the link closes", async (pendingCall) => {
    const pending = deferredResponse();
    const link = linkResponses(() => jsonResponse({ valid: false }));
    const context = jest.fn(() => pending.response).mockResolvedValueOnce(jsonResponse({ ...CONTEXT, header: null }));
    installFetch({
        "/link": link,
        "/context": context,
        "/header": () => pendingCall === "write" ? pending.response : jsonResponse({}),
    });
    await renderPage("service");
    await click("save header");
    await advance(UNTIL_CUTOFF);
    expectUnavailable();

    await act(async () => { pending.resolve(jsonResponse(CONTEXT)); });
    expectUnavailable();
    expect(context).toHaveBeenCalledTimes(pendingCall === "write" ? 1 : 2);
});
