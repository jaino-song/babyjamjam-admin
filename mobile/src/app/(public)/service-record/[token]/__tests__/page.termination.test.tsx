import * as Sentry from "@sentry/nextjs";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import { INVALID_COPY } from "@/components/app/service-record/screen/ids";
import { useTokenBusinessDayCalendar } from "@/hooks/useTokenBusinessDayCalendar";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import ServiceRecordPage from "../page";

jest.mock("@sentry/nextjs", () => ({ withScope: jest.fn(), captureException: jest.fn() }));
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
                <span data-testid="locked-days">{Array.from(props.lockedDays).join(",")}</span>
                <span data-testid="has-context">{String(props.context !== null)}</span>
                <span data-testid="busy">{String(props.busy)}</span>
                <input aria-label="Draft notes" value={String(props.draft.notes ?? "")} onChange={(event) => props.onFieldChange("notes", event.target.value)} />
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
const OPEN_CONTEXT = { ...CONTEXT, totalSessions: 2, termination: undefined };
const LOCKED_DAY = { sessionIndex: 1, serviceDate: "2026-12-07", locked: true };
const FIVE_MINUTES = 5 * 60_000;
const TWO_MINUTES_TO_MIDNIGHT_KST = Date.parse("2026-12-10T23:58:00.000+09:00");
const UNTIL_MIDNIGHT_REFRESH = 121_000;
const ONE_DAY = 24 * 60 * 60_000;
const BANNER = "서비스가 중단되었어요. 오늘 23:59까지 12월 10일까지의 기록만 제출할 수 있어요.";
const AUTH_NOTICE = "안전을 위해 휴대폰 번호를 다시 확인해 주세요.";
const MISMATCH = "휴대폰 번호가 일치하지 않아요";
const originalFetch = global.fetch;
const withScope = jest.mocked(Sentry.withScope);

function jsonResponse(data: unknown, status = 200): Response {
    return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

function installFetch(routes: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {}, context = jsonResponse(CONTEXT)) {
    const link = jest.fn(() => jsonResponse({ valid: true }));
    const responses: typeof routes = { "/link": link, "/context": () => context, ...routes };
    const fetch = jest.fn<ReturnType<typeof global.fetch>, Parameters<typeof global.fetch>>(async (input, init) => {
        const route = Object.entries(responses).find(([suffix]) => String(input).endsWith(suffix))?.[1];
        return route ? route(init) : jsonResponse({}, 404);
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

/** Never answers; rejects only when the page aborts the request. */
function hungRequest(init?: RequestInit) {
    return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
}

/** Answers with headers at once; the body rejects with a plain AbortError when the page aborts, as some browsers do. */
function hungBody(init?: RequestInit) {
    const json = () => hungRequest(init).catch(() => { throw new DOMException("Aborted", "AbortError"); });
    return { ...jsonResponse({}), json } as Response;
}

const HUNG_READS = [["before the headers", hungRequest], ["during the body", hungBody]] as const;

function expectOneTimeoutReport(operation: string) {
    expect(withScope).toHaveBeenCalledTimes(1);
    const scope = { setLevel: jest.fn(), setTag: jest.fn(), setContext: jest.fn(), setFingerprint: jest.fn() };
    const report: unknown = withScope.mock.calls[0]?.[0];
    if (typeof report !== "function") throw new Error("No scope callback");
    report(scope);
    expect(scope.setTag).toHaveBeenCalledWith("operation", operation);
    expect(scope.setTag).toHaveBeenCalledWith("error_kind", "timeout");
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

function triggerRefresh(event: "focus" | "visibilitychange" = "focus") {
    return act(async () => {
        (event === "focus" ? window : document).dispatchEvent(new Event(event));
    });
}

function click(name: string) {
    return act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
}

beforeEach(() => {
    jest.useFakeTimers({ now: PRESS_TIME });
    withScope.mockReset();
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

it.each(["focus", "visibilitychange", "five-minute interval"] as const)("learns termination on %s without changing the draft, sheet, history or sessions", async (trigger) => {
    const initial = { ...OPEN_CONTEXT, endDate: "2026-12-28" };
    const context = jest.fn(() => jsonResponse({ ...initial, sessions: [LOCKED_DAY], termination: TERMINATION }))
        .mockReturnValueOnce(jsonResponse(initial));
    const link = linkResponses(() => jsonResponse({ valid: false }));
    installFetch({ "/context": context, "/link": link });
    await renderPage();
    await click("open day");
    const notes = screen.getByRole("textbox", { name: "Draft notes" });
    fireEvent.change(notes, { target: { value: "notes in progress" } });
    await click("open date sheet");

    const dialog = screen.getByRole("dialog", { name: "1회차 서비스 제공일" });
    const sheet = within(dialog);
    const thursday = sheet.getByRole("button", { name: "2026.12.10(목) 오늘" });
    const friday = sheet.getByRole("button", { name: "2026.12.11(금)" });
    const nextMonth = sheet.getByRole("button", { name: "다음 달 1월" });
    fireEvent.click(thursday);
    expect(thursday).toHaveAttribute("aria-pressed", "true");
    expect(friday).toHaveAttribute("data-day-state", "available");
    expect(nextMonth).toBeEnabled();
    expect(screen.queryByText(BANNER)).toBeNull();
    const url = window.location.href;
    const push = jest.spyOn(window.history, "pushState");
    const replace = jest.spyOn(window.history, "replaceState");
    let elapsed = 0;

    if (trigger === "visibilitychange") {
        const visibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        await triggerRefresh(trigger);
        expect(context).toHaveBeenCalledTimes(1);
        visibility.mockReturnValue("visible");
        await triggerRefresh(trigger);
    } else if (trigger === "five-minute interval") {
        await advance(FIVE_MINUTES - 1);
        expect(context).toHaveBeenCalledTimes(1);
        await advance(1);
        elapsed = FIVE_MINUTES;
    } else {
        await triggerRefresh();
    }

    expect(context).toHaveBeenCalledTimes(2);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expectStep("day");
    expect(screen.getByRole("dialog", { name: "1회차 서비스 제공일" })).toBe(dialog);
    expect(thursday).toHaveAttribute("aria-pressed", "true");
    expect(friday).toHaveAttribute("data-day-state", "blocked");
    expect(nextMonth).toBeDisabled();
    expect(notes).toHaveValue("notes in progress");
    expect(screen.getByTestId("locked-days")).toBeEmptyDOMElement();
    expect(window.location.href).toBe(url);
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();

    await advance(UNTIL_CUTOFF - elapsed - 1);
    expect(link).toHaveBeenCalledTimes(1);
    await advance(1);
    expectUnavailable();
    expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
    ["service", { header: null }],
    ["overview", {}],
    ["done", { totalSessions: 1, sessions: [LOCKED_DAY] }],
] as const)("learns termination while staying on %s", async (step, fields) => {
    const initial = { ...OPEN_CONTEXT, ...fields };
    const context = jest.fn(() => jsonResponse({ ...initial, termination: TERMINATION }))
        .mockReturnValueOnce(jsonResponse(initial));
    installFetch({ "/context": context });
    await renderPage(step);
    await triggerRefresh();
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expectStep(step);
});

it("coalesces refresh triggers and keeps a submit dialog open while loading termination silently", async () => {
    const pending = deferredResponse();
    const context = jest.fn(() => pending.response).mockResolvedValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/context": context });
    await renderPage();
    await click("open day");
    await click("open submit modal");
    const modal = screen.getByRole("dialog", { name: "제출하시겠어요?" });
    await triggerRefresh();
    await triggerRefresh("visibilitychange");
    await advance(FIVE_MINUTES);
    expect(context).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("busy")).toHaveTextContent("false");
    await act(async () => { pending.resolve(jsonResponse({ ...OPEN_CONTEXT, termination: TERMINATION })); });
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "제출하시겠어요?" })).toBe(modal);
});

it("drops termination from a silent response that arrives after a submit reload and keeps day 1 locked", async () => {
    const pending = deferredResponse();
    const context = jest.fn((): Response | Promise<Response> => jsonResponse({ ...OPEN_CONTEXT, sessions: [LOCKED_DAY] }))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT)).mockReturnValueOnce(pending.response);
    installFetch({ "/context": context, "/sessions/1/submit": () => jsonResponse({}) });
    await renderPage();
    await click("open day");
    await triggerRefresh();
    await click("open submit modal");
    await click("확인");
    expectStep("overview");
    expect(screen.getByTestId("locked-days")).toHaveTextContent("1");

    await act(async () => { pending.resolve(jsonResponse({ ...OPEN_CONTEXT, termination: TERMINATION })); });
    expect(context).toHaveBeenCalledTimes(3);
    expectStep("overview");
    expect(screen.getByTestId("locked-days")).toHaveTextContent("1");
    expect(screen.queryByText(BANNER)).toBeNull();
});

it.each(["context", "link"] as const)("drops a stale %s auth refusal as soon as a submit reload starts", async (pendingCall) => {
    const pending = deferredResponse();
    const reload = deferredResponse();
    const link = linkResponses(() => pending.response);
    const context = jest.fn(() => reload.response).mockResolvedValueOnce(jsonResponse(OPEN_CONTEXT))
        .mockReturnValueOnce(pendingCall === "context" ? pending.response : Promise.resolve(jsonResponse({}, 401)));
    installFetch({ "/link": link, "/context": context, "/sessions/1/submit": () => jsonResponse({}) });
    await renderPage();
    await click("open day");
    await triggerRefresh();
    await click("open submit modal");
    await click("확인");
    expect(context).toHaveBeenCalledTimes(3);

    await act(async () => { pending.resolve(pendingCall === "context" ? jsonResponse({}, 401) : jsonResponse({ valid: false })); });
    expect(link).toHaveBeenCalledTimes(pendingCall === "context" ? 1 : 2);
    expectStep("day");
    await act(async () => { reload.resolve(jsonResponse({ ...OPEN_CONTEXT, sessions: [LOCKED_DAY] })); });
    expectStep("overview");
});

it("does not restore context or let Back reach overview after a write sends the provider to phone", async () => {
    const pending = deferredResponse();
    const context = jest.fn(() => pending.response).mockResolvedValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/context": context, "/sessions/1/submit": () => jsonResponse({}, 401) });
    await renderPage();
    await click("open day");
    await triggerRefresh();
    await click("open submit modal");
    await click("확인");
    expectStep("phone");

    await act(async () => { pending.resolve(jsonResponse({ ...OPEN_CONTEXT, termination: TERMINATION })); });
    expect(screen.getByTestId("has-context")).toHaveTextContent("false");
    await act(async () => {
        window.history.replaceState(null, "", "/service-record/test-token?step=overview");
        window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expectStep("phone");
    await triggerRefresh();
    await triggerRefresh("visibilitychange");
    await advance(FIVE_MINUTES);
    expect(context).toHaveBeenCalledTimes(2);
});

it.each([
    [401, false, "invalid"],
    [401, true, "phone"],
    [403, true, "phone"],
] as const)("rechecks a silent %s with link valid=%s and replaces the current history entry", async (status, valid, step) => {
    const link = linkResponses(() => jsonResponse({ valid }));
    const context = jest.fn(() => jsonResponse({}, status)).mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/link": link, "/context": context });
    await renderPage();
    const push = jest.spyOn(window.history, "pushState");
    const replace = jest.spyOn(window.history, "replaceState");
    await triggerRefresh();

    expect(link).toHaveBeenCalledTimes(2);
    expectStep(step);
    if (valid) expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
    else expectUnavailable();
    expect(screen.getByTestId("has-context")).toHaveTextContent("false");
    expect(push).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe(valid ? "?step=phone" : "");
    await triggerRefresh();
    await advance(FIVE_MINUTES);
    expect(context).toHaveBeenCalledTimes(2);
});

it("ignores a silent 500 and tries again at the next trigger", async () => {
    const link = linkResponses(() => jsonResponse({ valid: false }));
    const context = jest.fn(() => jsonResponse({ ...OPEN_CONTEXT, termination: TERMINATION }))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT)).mockReturnValueOnce(jsonResponse({}, 500));
    installFetch({ "/link": link, "/context": context });
    await renderPage();
    const replace = jest.spyOn(window.history, "replaceState");
    await triggerRefresh();
    expectStep("overview");
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledTimes(1);
    await triggerRefresh("visibilitychange");
    expect(context).toHaveBeenCalledTimes(3);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
});

it("stops polling and refreshing on return once termination is known", async () => {
    const context = jest.fn(() => jsonResponse({ ...OPEN_CONTEXT, termination: TERMINATION }))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/context": context });
    await renderPage();
    await triggerRefresh();
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    await triggerRefresh();
    await triggerRefresh("visibilitychange");
    await advance(FIVE_MINUTES);
    expect(context).toHaveBeenCalledTimes(2);
});

it.each([
    ["invalid", false],
    ["phone", true],
] as const)("rechecks a 401 at 00:00:01 KST and replaces day with %s when link valid=%s", async (step, valid) => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const link = linkResponses(() => jsonResponse({ valid }));
    const context = jest.fn(() => jsonResponse({}, 401)).mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/link": link, "/context": context });
    await renderPage();
    await click("open day");
    const push = jest.spyOn(window.history, "pushState");
    const replace = jest.spyOn(window.history, "replaceState");

    await advance(UNTIL_MIDNIGHT_REFRESH - 1);
    expectStep("day");
    expect(context).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(context).toHaveBeenCalledTimes(2);
    expect(link).toHaveBeenCalledTimes(2);
    expectStep(step);
    if (!valid) expectUnavailable();
    expect(screen.getByTestId("has-context")).toHaveTextContent("false");
    expect(window.location.search).toBe(valid ? "?step=phone" : "");
    expect(push).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledTimes(1);
});

it("merges only termination learned at KST midnight and switches at its closesAt", async () => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const termination = { day: "2026-12-11", closesAt: "2026-12-12T00:00:00.000+09:00" };
    const link = linkResponses(() => jsonResponse({ valid: false }));
    const context = jest.fn(() => jsonResponse({ ...OPEN_CONTEXT, sessions: [LOCKED_DAY], termination }))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/link": link, "/context": context });
    await renderPage();
    await click("open day");

    await advance(UNTIL_MIDNIGHT_REFRESH);
    expectStep("day");
    expect(screen.getByText(BANNER.replace("10일", "11일"))).toBeInTheDocument();
    expect(screen.getByTestId("locked-days")).toBeEmptyDOMElement();
    expect(context).toHaveBeenCalledTimes(2);

    await advance(Date.parse(termination.closesAt) - Date.now() - 1);
    expectStep("day");
    expect(link).toHaveBeenCalledTimes(1);
    await advance(1);
    expectUnavailable();
    await advance(1);
    expect(context).toHaveBeenCalledTimes(2);
});

it.each([
    ["open", jsonResponse(OPEN_CONTEXT), 3, "overview"],
    ["401", jsonResponse({}, 401), 2, "phone"],
    ["terminated", jsonResponse({ ...OPEN_CONTEXT, termination: { ...TERMINATION, closesAt: "2026-12-12T00:00:00.000+09:00" } }), 2, "overview"],
] as const)("drains the pending KST midnight check after an in-flight %s response only when still armed", async (_result, response, calls, step) => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const pending = deferredResponse();
    const context = jest.fn((): Response | Promise<Response> => jsonResponse(OPEN_CONTEXT))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT)).mockReturnValueOnce(pending.response);
    installFetch({ "/context": context });
    await renderPage();
    await advance(UNTIL_MIDNIGHT_REFRESH - 1);
    await triggerRefresh();
    expect(context).toHaveBeenCalledTimes(2);

    await advance(1);
    expect(context).toHaveBeenCalledTimes(2);
    await act(async () => { pending.resolve(response); });
    expect(context).toHaveBeenCalledTimes(calls);
    expectStep(step);
});

it("keeps the KST midnight check when a previous effect's refresh is still in flight", async () => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const initial = { ...OPEN_CONTEXT, header: null };
    const pending = deferredResponse();
    const context = jest.fn((): Response | Promise<Response> => jsonResponse(initial))
        .mockReturnValueOnce(jsonResponse(initial)).mockReturnValueOnce(pending.response);
    installFetch({ "/context": context });
    await renderPage("service");
    await triggerRefresh();
    await act(async () => {
        window.history.replaceState(null, "", "?step=phone");
        window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expectStep("phone");
    await act(async () => {
        window.history.replaceState(null, "", "?step=service");
        window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expectStep("service");

    await advance(UNTIL_MIDNIGHT_REFRESH);
    expect(context).toHaveBeenCalledTimes(2);
    await act(async () => { pending.resolve(jsonResponse(initial)); });
    expect(context).toHaveBeenCalledTimes(3);
});

it("re-arms the context check for the following KST midnight", async () => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const context = jest.fn(() => jsonResponse(OPEN_CONTEXT));
    installFetch({ "/context": context });
    await renderPage();
    await advance(UNTIL_MIDNIGHT_REFRESH);
    expect(context).toHaveBeenCalledTimes(2);

    // Let each interval response settle so it cannot hide the second midnight check.
    for (let elapsed = 0; elapsed < ONE_DAY - FIVE_MINUTES; elapsed += FIVE_MINUTES) {
        await advance(FIVE_MINUTES);
    }
    await advance(FIVE_MINUTES - 1);
    expect(context).toHaveBeenCalledTimes(2 + ONE_DAY / FIVE_MINUTES);
    await advance(1);
    expect(context).toHaveBeenCalledTimes(3 + ONE_DAY / FIVE_MINUTES);
});

it("stops all silent refresh triggers after Back to phone with context retained", async () => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST - FIVE_MINUTES);
    const context = jest.fn(() => jsonResponse({ ...OPEN_CONTEXT, header: null }));
    installFetch({ "/context": context });
    await renderPage("service");
    await act(async () => {
        window.history.replaceState(null, "", "?step=phone");
        window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expectStep("phone");
    expect(screen.getByTestId("has-context")).toHaveTextContent("true");
    await triggerRefresh();
    await triggerRefresh("visibilitychange");
    await advance(FIVE_MINUTES);
    await advance(UNTIL_MIDNIGHT_REFRESH);
    expect(context).toHaveBeenCalledTimes(1);
});

it("clears both silent refresh timers and listeners on unmount and ignores an in-flight response", async () => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const pending = deferredResponse();
    const link = linkResponses(() => jsonResponse({ valid: false }));
    const context = jest.fn(() => pending.response).mockResolvedValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/context": context, "/link": link });
    const addFocus = jest.spyOn(window, "addEventListener");
    const addVisibility = jest.spyOn(document, "addEventListener");
    const removeFocus = jest.spyOn(window, "removeEventListener");
    const removeVisibility = jest.spyOn(document, "removeEventListener");
    const setInterval = jest.spyOn(window, "setInterval");
    const clearInterval = jest.spyOn(window, "clearInterval");
    const setTimeout = jest.spyOn(window, "setTimeout");
    const clearTimeout = jest.spyOn(window, "clearTimeout");
    const { unmount } = await renderPage();
    await triggerRefresh();
    const focus = addFocus.mock.calls.find(([event]) => event === "focus")?.[1];
    const visibility = addVisibility.mock.calls.find(([event]) => event === "visibilitychange")?.[1];
    const intervalIndex = setInterval.mock.calls.findIndex(([, delay]) => delay === FIVE_MINUTES);
    const midnightIndex = setTimeout.mock.calls.findIndex(([, delay]) => delay === UNTIL_MIDNIGHT_REFRESH);
    expect(focus).toEqual(expect.any(Function));
    expect(visibility).toEqual(expect.any(Function));
    expect(intervalIndex).toBeGreaterThanOrEqual(0);
    expect(midnightIndex).toBeGreaterThanOrEqual(0);

    unmount();
    expect(removeFocus).toHaveBeenCalledWith("focus", focus);
    expect(removeVisibility).toHaveBeenCalledWith("visibilitychange", visibility);
    expect(clearInterval).toHaveBeenCalledWith(setInterval.mock.results[intervalIndex].value);
    expect(clearTimeout).toHaveBeenCalledWith(setTimeout.mock.results[midnightIndex].value);
    await act(async () => { pending.resolve(jsonResponse({}, 401)); });
    await triggerRefresh();
    await triggerRefresh("visibilitychange");
    await advance(UNTIL_MIDNIGHT_REFRESH);
    await advance(FIVE_MINUTES - UNTIL_MIDNIGHT_REFRESH);
    expect(context).toHaveBeenCalledTimes(2);
    expect(link).toHaveBeenCalledTimes(1);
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
    await click("open day");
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

it.each(["save header", "submit", "delete"] as const)("shows no error dialog when a pending %s fails after the link closes", async (write) => {
    let fail: (error: Error) => void = () => undefined;
    const pending = () => new Promise<Response>((_resolve, reject) => { fail = reject; });
    const initial = write === "save header"
        ? { ...CONTEXT, header: null }
        : { ...CONTEXT, totalSessions: 2, sessions: write === "delete" ? [LOCKED_DAY] : [] };
    const fetch = installFetch({
        "/link": linkResponses(() => jsonResponse({ valid: false })),
        "/header": pending,
        "/sessions/1/submit": pending,
        "/sessions/1": pending,
    }, jsonResponse(initial));
    await renderPage(write === "save header" ? "service" : "overview");
    if (write === "save header") await click("save header");
    else {
        await click("open day");
        await click(write === "delete" ? "open delete modal" : "open submit modal");
        await click(write === "delete" ? "삭제" : "확인");
    }
    expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(1);
    await advance(UNTIL_CUTOFF);
    expectUnavailable();

    await act(async () => { fail(new TypeError("Failed to fetch")); });
    expectUnavailable();
    expect(screen.queryByText("요청을 완료하지 못했습니다.")).toBeNull();
});

it.each([
    ["closed", 401, "invalid"],
    ["still open", 200, "overview"],
] as const)("rechecks after KST midnight when a post-submit reload spans it and the link is %s", async (_state, status, step) => {
    jest.setSystemTime(TWO_MINUTES_TO_MIDNIGHT_KST);
    const reload = deferredResponse();
    const link = linkResponses(() => jsonResponse({ valid: false }));
    const context = jest.fn((): Response | Promise<Response> => jsonResponse(OPEN_CONTEXT, status))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT)).mockReturnValueOnce(reload.response);
    installFetch({ "/link": link, "/context": context, "/sessions/1/submit": () => jsonResponse({}) });
    await renderPage();
    await click("open day");
    await advance(UNTIL_MIDNIGHT_REFRESH - 1000);
    await click("open submit modal");
    await click("확인");
    expect(context).toHaveBeenCalledTimes(2);

    await advance(1000);
    await advance(3000);
    expect(context).toHaveBeenCalledTimes(2);
    await act(async () => { reload.resolve(jsonResponse({ ...OPEN_CONTEXT })); });
    await advance(1000);
    expect(context).toHaveBeenCalledTimes(3);
    expectStep(step);

    // One owed check, not a repeating one.
    await advance(60_000);
    expect(context).toHaveBeenCalledTimes(3);
});

it.each(HUNG_READS)("stops waiting for a link re-check that hangs %s after a refused post-submit reload", async (_when, hang) => {
    const context = jest.fn(() => jsonResponse({}, 401)).mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    const hungLink = jest.fn((init?: RequestInit): Response | Promise<Response> => hang(init))
        .mockReturnValueOnce(jsonResponse({ valid: true }));
    installFetch({ "/link": hungLink, "/context": context, "/sessions/1/submit": () => jsonResponse({}) });
    await renderPage();
    await click("open day");
    await click("open submit modal");
    await click("확인");
    expect(screen.getByTestId("busy")).toHaveTextContent("true");

    await advance(19_999);
    expectStep("day");
    await advance(1);
    expectStep("phone");
    expect(screen.getByTestId("busy")).toHaveTextContent("false");
    expectOneTimeoutReport("public-link");
});

it("does not report a link re-check whose body times out after the page unmounts", async () => {
    const context = jest.fn(() => jsonResponse({}, 401)).mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    const hungLink = jest.fn((init?: RequestInit): Response | Promise<Response> => hungBody(init))
        .mockReturnValueOnce(jsonResponse({ valid: true }));
    installFetch({ "/link": hungLink, "/context": context, "/sessions/1/submit": () => jsonResponse({}) });
    await renderPage();
    await click("open day");
    await click("open submit modal");
    await click("확인");
    expect(hungLink).toHaveBeenCalledTimes(2);

    cleanup();
    await advance(20_000);
    expect(withScope).not.toHaveBeenCalled();
});

it.each(HUNG_READS)("lets later refreshes run after a background refresh that hangs %s times out", async (_when, hang) => {
    const context = jest.fn((init?: RequestInit): Response | Promise<Response> => hang(init))
        .mockReturnValueOnce(jsonResponse(OPEN_CONTEXT));
    installFetch({ "/context": context });
    await renderPage();
    await triggerRefresh();
    await advance(19_999);
    await triggerRefresh();
    expect(context).toHaveBeenCalledTimes(2);

    await advance(1);
    expectOneTimeoutReport("context");
    context.mockReturnValue(jsonResponse(CONTEXT));
    await triggerRefresh();
    expect(context).toHaveBeenCalledTimes(3);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
});
