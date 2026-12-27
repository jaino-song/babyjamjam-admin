import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Toaster } from "@/components/ui/toaster";
import { useTokenBusinessDayCalendar } from "@/hooks/useTokenBusinessDayCalendar";
import { dismissServiceRecordGuide } from "@/test-utils/service-record-guide";

import ServiceRecordPage from "../page";

jest.setTimeout(30_000);

let mockToken = "fake-load-test-token";
jest.mock("next/navigation", () => ({ useParams: () => ({ token: mockToken }) }));
// jsdom does not implement the signature canvas, so let the test sign through onChange.
jest.mock("@/components/app/service-record/SignaturePad", () => ({
    SignaturePad: ({ onChange, locked }: { onChange: (value: string) => void; locked: boolean }) => (
        <button type="button" disabled={locked} onClick={() => onChange("data:image/png;base64,AAAA")}>서명 그리기</button>
    ),
}));
jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: jest.fn(() => ({
        calendar: { isBusinessDay: () => true, diffBusinessDays: () => 5 },
        ready: true,
        error: null,
        retry: jest.fn(),
    })),
}));

type TestSentryScope = {
    setLevel: (level: string) => void;
    setTag: (key: string, value: string) => void;
    setContext: (key: string, value: unknown) => void;
    setFingerprint: (fingerprint: string[]) => void;
};
type TestSentryEvent = {
    level?: string;
    tags: Record<string, string>;
    contexts: Record<string, unknown>;
    fingerprint?: string[];
    exception?: { name: string; message: string; stack?: string };
};
const mockCapturedEvents: TestSentryEvent[] = [];
let mockSentryEvent: TestSentryEvent | undefined;

// Exercise the real capture module, recording only what it sends to the SDK.
jest.mock("@sentry/nextjs", () => ({
    withScope: (callback: (scope: TestSentryScope) => void) => {
        const event: TestSentryEvent = { tags: {}, contexts: {} };
        const previous = mockSentryEvent;
        mockSentryEvent = event;
        try {
            callback({
                setLevel: (level) => { event.level = level; },
                setTag: (key, value) => { event.tags[key] = value; },
                setContext: (key, value) => { event.contexts[key] = value; },
                setFingerprint: (fingerprint) => { event.fingerprint = fingerprint; },
            });
        } finally {
            mockSentryEvent = previous;
        }
    },
    captureException: ({ name, message, stack }: Error) => {
        if (mockSentryEvent) mockCapturedEvents.push({ ...mockSentryEvent, exception: { name, message, stack } });
    },
}));

const PAGE = "/service-record/fake-load-test-token";
const LOADING = "불러오는 중…";
const INVALID = "링크를 사용할 수 없습니다";
const EXPIRED = "만료되었거나 더 이상 유효하지 않은 링크입니다. 지점에 문의해 주세요.";
const WRONG_LINK = "잘못된 링크입니다. 다시 확인해 주세요.";
const LOAD_FAILED = "불러오지 못했습니다";
const RETRY = "다시 시도";
const ORDINARY = "잠시 후 다시 시도해 주세요.";
const AFTER_WRITE = "요청은 처리됐어요. 잠시 후 다시 시도해 주세요.";
const SAVE_UNKNOWN = "저장됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 저장해 주세요.";
const ERROR_MODAL = "요청을 완료하지 못했습니다.";
const VERIFY_ERROR = "확인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.";
const PHONE_MISMATCH = "휴대폰 번호가 일치하지 않아요";
const CONTEXT = { totalSessions: 1, startDate: "2026-12-01", sessions: [] };
const TWO_DAY_CONTEXT = { ...CONTEXT, totalSessions: 2, header: {} };
const SUBMITTED_DAY = /(?:^|\s)1\s*제출완료$/;
const OPEN_DAY = /(?:^|\s)1\s*입력 가능$/;
const SERVER_NOTES = "서버에 저장된 테스트 기록";
const SUBMITTED_CONTEXT = {
    ...TWO_DAY_CONTEXT,
    sessions: [{
        sessionIndex: 1, locked: true, serviceDate: "2026-12-01",
        clientSignature: "fake-signature", notes: SERVER_NOTES,
    }],
};
const submittedOverview = () => json(SUBMITTED_CONTEXT);
const SECOND_DAY = /(?:^|\s)2\s*제출완료$/;
const SECOND_SESSION = {
    ...SUBMITTED_CONTEXT.sessions[0], sessionIndex: 2, serviceDate: "2026-12-02", paymentConfirmed: true,
    id: "record-two", serviceRecordCaseId: "case-one",
};
const INSERTED_DRAFT = {
    ...SUBMITTED_CONTEXT.sessions[0], locked: false, clientSignature: null,
};

function json(data: unknown, status = 200): Response {
    return { status, ok: status >= 200 && status < 300, json: async () => data } as Response;
}

function noAnswer(): Promise<Response> {
    return Promise.reject(new TypeError("Failed to fetch"));
}

function deferResponse() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((settle) => { resolve = settle; });
    return { promise, resolve };
}

function waitForAbort<T>(signal?: AbortSignal | null, bodyError?: DOMException): Promise<T> {
    return new Promise<T>((_resolve, reject) => {
        const onAbort = () => reject(bodyError ?? signal?.reason);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
    });
}

const hungRequest = (init?: RequestInit) => waitForAbort<Response>(init?.signal);

function unreadable(status: number): Response {
    return {
        status,
        ok: status >= 200 && status < 300,
        json: async (): Promise<unknown> => { throw new SyntaxError("Not JSON"); },
    } as Response;
}

type Reply = (init?: RequestInit) => Response | Promise<Response>;
const validLink = () => json({ valid: true });
const overview = () => json({ ...CONTEXT, header: {} });
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

function serve(routes: Record<string, Reply> = {}) {
    fetchMock.mockImplementation(async (input, init) => {
        const path = String(input).slice(`/api/service-record/${mockToken}`.length);
        const reply = routes[path] ?? ({ "/link": validLink, "/context": overview } as Record<string, Reply>)[path];
        if (!reply) throw new Error(`Unexpected test request: ${path}`);
        return reply(init);
    });
}

function paths() {
    return fetchMock.mock.calls.map(([input]) => String(input).slice(`/api${PAGE}`.length));
}

function requestCount(path: string) {
    return paths().filter((entry) => entry === path).length;
}

function advance(ms = 0) {
    return act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

function expectLoading() {
    expect(screen.getByRole("status", { name: LOADING })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
}

function expectLoadFailed(description = ORDINARY) {
    const alert = within(screen.getByRole("alert"));
    expect(alert.getByText(LOAD_FAILED)).toBeInTheDocument();
    expect(alert.getByText(description)).toBeInTheDocument();
    expect(alert.queryByText(description === ORDINARY ? AFTER_WRITE : ORDINARY)).not.toBeInTheDocument();
    expect(screen.queryByText(INVALID)).not.toBeInTheDocument();
    return alert.getByRole("button", { name: RETRY });
}

describe("service-record page load failures", () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockToken = "fake-load-test-token";
        jest.useFakeTimers({ now: new Date("2026-12-03T04:00:00Z") });
        fetchMock.mockReset();
        mockCapturedEvents.length = 0;
        global.fetch = fetchMock;
        window.sessionStorage.clear();
        window.history.pushState(null, "", PAGE);
    });

    afterEach(() => {
        jest.useRealTimers();
        global.fetch = originalFetch;
    });

    it("keeps loading while /link retries after exactly 1s, 2s and 4s, then shows the ordinary retry alert", async () => {
        serve({ "/link": noAnswer });
        render(<ServiceRecordPage />);
        await advance();
        expectLoading();
        expect(paths()).toEqual(["/link"]);

        for (const [count, wait] of [1000, 2000, 4000].entries()) {
            await advance(wait - 1);
            expect(paths()).toHaveLength(count + 1);
            expectLoading();
            await advance(1);
            expect(paths()).toHaveLength(count + 2);
        }
        expectLoadFailed();
        expect(screen.queryByRole("status", { name: LOADING })).not.toBeInTheDocument();
        expect(paths()).toEqual(Array(4).fill("/link"));
    });

    it("lets only the latest StrictMode run finish or retry", async () => {
        serve({ "/link": noAnswer });
        render(<StrictMode><ServiceRecordPage /></StrictMode>);
        await advance(8000);
        expectLoadFailed();
        expect(screen.getAllByRole("alert")).toHaveLength(1);
        expect(requestCount("/link")).toBeGreaterThanOrEqual(4);
        expect(requestCount("/link")).toBeLessThanOrEqual(5);
        expect(requestCount("/context")).toBe(0);
    });

    it("continues normally if /link recovers after one rejection", async () => {
        const link = jest.fn<ReturnType<Reply>, []>(validLink).mockImplementationOnce(noAnswer);
        serve({ "/link": link });
        render(<ServiceRecordPage />);
        await advance();
        expectLoading();
        await advance(1000);
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/link", "/context"]);
    });

    it("calls fetch with only the URL for a /holidays read", async () => {
        const { useTokenBusinessDayCalendar: useRealCalendar } =
            jest.requireActual<typeof import("@/hooks/useTokenBusinessDayCalendar")>("@/hooks/useTokenBusinessDayCalendar");
        serve(Object.fromEntries([2025, 2026, 2027].map((year) => [
            `/holidays?year=${year}`, () => json({ year, revision: 1, supported: true, holidays: [] }),
        ])));

        await jest.mocked(useTokenBusinessDayCalendar).withImplementation(useRealCalendar, async () => {
            render(<ServiceRecordPage />);
            await advance();
        });
        const holidayCall = fetchMock.mock.calls.find(([input]) => input === `/api${PAGE}/holidays?year=2026`);
        expect(holidayCall).toHaveLength(1);
    });

    it("times out four hung /link reads on schedule, then recovers on manual retry", async () => {
        serve({ "/link": hungRequest });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);

        for (const [attempt, wait] of [1000, 2000, 4000, 0].entries()) {
            await advance(19_999);
            expectLoading();
            expect(requestCount("/link")).toBe(attempt + 1);
            expect(mockCapturedEvents).toHaveLength(attempt);
            await advance(1);
            expect(mockCapturedEvents).toHaveLength(attempt + 1);
            expect(requestCount("/link")).toBe(attempt + 1);
            if (wait) {
                await advance(wait - 1);
                expectLoading();
                expect(requestCount("/link")).toBe(attempt + 1);
                await advance(1);
                expect(requestCount("/link")).toBe(attempt + 2);
            }
        }

        const retry = expectLoadFailed();
        expect(paths()).toEqual(Array(4).fill("/link"));
        expect(mockCapturedEvents.map(({ tags }) => [tags.error_kind, tags.error_name]))
            .toEqual(Array(4).fill(["timeout", "TimeoutError"]));

        serve();
        await user.click(retry);
        await advance();
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(paths()).toEqual([...Array(5).fill("/link"), "/context"]);
        expect(mockCapturedEvents).toHaveLength(4);
    });

    it("gives up after four hung /context reads", async () => {
        serve({ "/context": hungRequest });
        render(<ServiceRecordPage />);
        await advance(86_999);
        expectLoading();
        await advance(1);
        expectLoadFailed();
        expect(paths()).toEqual(["/link", ...Array(4).fill("/context")]);
    });

    it.each(["/link", "/context"])("reports exactly one timeout per cut-off %s fetch that rejects with AbortError", async (path) => {
        serve({
            [path]: (init) => waitForAbort<Response>(
                init?.signal,
                new DOMException("The operation was aborted.", "AbortError"),
            ),
        });
        render(<ServiceRecordPage />);

        await advance(19_999);
        expectLoading();
        expect(mockCapturedEvents).toHaveLength(0);
        await advance(1);
        expect(mockCapturedEvents).toHaveLength(1);
        expect(mockCapturedEvents[0]?.tags).toMatchObject({ error_kind: "timeout", error_name: "TimeoutError" });

        await advance(67_000);
        expectLoadFailed();
        expect(paths()).toEqual(path === "/link" ? Array(4).fill(path) : ["/link", ...Array(4).fill(path)]);
        expect(mockCapturedEvents.map(({ tags }) => [tags.error_kind, tags.error_name]))
            .toEqual(Array(4).fill(["timeout", "TimeoutError"]));
    });

    it.each(["/link", "/context"])("reports exactly one timeout per cut-off %s fetch without AbortSignal.reason", async (path) => {
        serve({
            [path]: ({ signal } = {}) => {
                if (!signal) throw new Error(`Expected a signal on the ${path} read`);
                Object.defineProperty(signal, "reason", { get: () => undefined });
                return waitForAbort<Response>(signal, new DOMException("The operation was aborted.", "AbortError"));
            },
        });
        render(<ServiceRecordPage />);

        await advance(19_999);
        expectLoading();
        expect(mockCapturedEvents).toHaveLength(0);
        await advance(1);
        expect(mockCapturedEvents).toHaveLength(1);
        expect(mockCapturedEvents[0]?.tags).toMatchObject({ error_kind: "timeout", error_name: "TimeoutError" });

        await advance(67_000);
        expectLoadFailed();
        expect(paths()).toEqual(path === "/link" ? Array(4).fill(path) : ["/link", ...Array(4).fill(path)]);
        expect(mockCapturedEvents.map(({ tags }) => [tags.error_kind, tags.error_name]))
            .toEqual(Array(4).fill(["timeout", "TimeoutError"]));
    });

    it.each(["/link", "/context"])("reports a %s retry's network error separately from the previous timeout", async (path) => {
        const read = jest.fn<ReturnType<Reply>, Parameters<Reply>>(noAnswer).mockImplementationOnce((init) =>
            waitForAbort<Response>(init?.signal, new DOMException("The operation was aborted.", "AbortError")),
        );
        serve({ [path]: read });
        render(<ServiceRecordPage />);

        await advance(19_999);
        expect(mockCapturedEvents).toHaveLength(0);
        await advance(1);
        await advance(1000);

        expect(paths()).toEqual(path === "/link" ? [path, path] : ["/link", path, path]);
        expect(mockCapturedEvents.map(({ tags }) => [tags.error_kind, tags.error_name])).toEqual([
            ["timeout", "TimeoutError"],
            ["network", "TypeError"],
        ]);
    });

    it("accepts a /link answer just inside the deadline and never aborts the finished attempt", async () => {
        serve({ "/link": () => new Promise<Response>((resolve) => {
            setTimeout(() => resolve(validLink()), 19_900);
        }) });
        render(<ServiceRecordPage />);
        await advance(19_899);
        expectLoading();
        await advance(1);
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        const signal = fetchMock.mock.calls[0]?.[1]?.signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        await advance(60_000);
        expect(signal?.aborted).toBe(false);
        expect(mockCapturedEvents).toHaveLength(0);
        expect(paths()).toEqual(["/link", "/context"]);
    });

    it.each([
        ["the signal's reason", undefined],
        ["a generic AbortError", new DOMException("The operation was aborted.", "AbortError")],
    ] as const)("reports a cut-off /context body as a timeout even when JSON rejects with %s", async (_reason, bodyError) => {
        serve({ "/context": jest.fn<ReturnType<Reply>, Parameters<Reply>>(overview).mockImplementationOnce((init) => ({
            ...json({}),
            json: () => waitForAbort(init?.signal, bodyError),
        })) });
        render(<ServiceRecordPage />);
        await advance(19_999);
        expectLoading();
        expect(mockCapturedEvents).toHaveLength(0);
        await advance(1);
        expect(mockCapturedEvents).toHaveLength(1);
        expect(mockCapturedEvents[0]).toMatchObject({
            tags: { operation: "context", error_kind: "timeout", error_name: "TimeoutError" },
            contexts: { serviceRecord: { method: "GET", path: "/api/service-record/[Filtered]/context" } },
            fingerprint: ["service-record", "context", "GET", "/api/service-record/[Filtered]/context", "network"],
        });
        expect(paths()).toEqual(["/link", "/context"]);
        await advance(1000);
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/context"]);
        expect(mockCapturedEvents).toHaveLength(1);
    });

    it("reports a cut-off /context body as a timeout without AbortSignal.reason", async () => {
        const context = jest.fn<ReturnType<Reply>, Parameters<Reply>>(overview).mockImplementationOnce(({ signal } = {}) => {
            if (!signal) throw new Error("Expected a signal on the /context read");
            Object.defineProperty(signal, "reason", { get: () => undefined });
            return {
                ...json({}),
                json: () => waitForAbort(signal, new DOMException("The operation was aborted.", "AbortError")),
            };
        });
        serve({ "/context": context });
        render(<ServiceRecordPage />);
        await advance(19_999);
        expectLoading();
        expect(mockCapturedEvents).toHaveLength(0);

        await advance(1);
        expect(paths()).toEqual(["/link", "/context"]);
        expect(mockCapturedEvents).toHaveLength(1);
        expect(mockCapturedEvents[0]?.tags).toMatchObject({
            operation: "context", error_kind: "timeout", error_name: "TimeoutError",
        });

        await advance(1000);
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/context"]);
        expect(mockCapturedEvents).toHaveLength(1);
    });

    it("does not report a cut-off /context body that rejects after unmount", async () => {
        // The Promise executor assigns the reject function synchronously.
        let rejectBody!: (error: DOMException) => void;
        const body = new Promise<unknown>((_resolve, reject) => { rejectBody = reject; });
        const parse = jest.fn(() => body);
        serve({ "/context": () => ({ ...json({}), json: parse }) });
        const { unmount } = render(<ServiceRecordPage />);
        await advance();
        expect(parse).toHaveBeenCalledTimes(1);

        const signal = fetchMock.mock.calls[1]?.[1]?.signal;
        await advance(20_000);
        expect(signal?.aborted).toBe(true);
        expect(mockCapturedEvents).toHaveLength(0);

        unmount();
        rejectBody(new DOMException("The operation was aborted.", "AbortError"));
        await advance(7000);
        expect(mockCapturedEvents).toHaveLength(0);
        expect(paths()).toEqual(["/link", "/context"]);
    });

    it("uses the unavailable copy when a definitive /link reason body times out", async () => {
        serve({ "/link": (init) => ({
            ...json({}, 410),
            json: () => waitForAbort(init?.signal),
        }) });
        render(<ServiceRecordPage />);
        await advance(19_999);
        expectLoading();
        await advance(1);
        expect(screen.getByText(INVALID)).toBeInTheDocument();
        expect(screen.getByText(EXPIRED)).toBeInTheDocument();
        await advance(7000);
        expect(paths()).toEqual(["/link"]);
        expect(mockCapturedEvents).toHaveLength(0);
    });

    it("does not abort or report a hung read after unmount", async () => {
        serve({ "/link": hungRequest });
        const { unmount } = render(<ServiceRecordPage />);
        const signal = fetchMock.mock.calls[0]?.[1]?.signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        unmount();
        await advance(20_001);
        expect(signal?.aborted).toBe(false);
        expect(mockCapturedEvents).toHaveLength(0);
        expect(paths()).toEqual(["/link"]);
    });

    it("times out only the four current attempts in StrictMode", async () => {
        serve({ "/link": hungRequest });
        render(<StrictMode><ServiceRecordPage /></StrictMode>);
        const firstSignal = fetchMock.mock.calls[0]?.[1]?.signal;
        expect(firstSignal).toBeInstanceOf(AbortSignal);
        await advance(87_000);
        expectLoadFailed();
        expect(paths()).toEqual(Array(5).fill("/link"));
        expect(firstSignal?.aborted).toBe(false);
        expect(mockCapturedEvents.map(({ tags }) => tags.error_kind)).toEqual(Array(4).fill("timeout"));
    });

    it.each([
        ["/context", "a 500 response", () => json({}, 500)],
        ["/context", "an unreadable 2xx body", () => unreadable(200)],
        ["/link", "a 500 response with valid: false", () => json({ valid: false }, 500)],
    ] as const)("gives up after four %s attempts with %s", async (path, _reason, reply) => {
        serve({ [path]: reply });
        render(<ServiceRecordPage />);
        await advance(6999);
        expectLoading();
        await advance(1);
        expectLoadFailed();
        expect(paths()).toEqual(path === "/link" ? Array(4).fill(path) : ["/link", ...Array(4).fill(path)]);
    });

    it.each([408, 503])("continues normally if /context recovers after one %i", async (status) => {
        const context = jest.fn(overview).mockReturnValueOnce(json({}, status));
        serve({ "/context": context });
        render(<ServiceRecordPage />);
        await advance();
        expectLoading();
        await advance(1000);
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/context"]);
    });

    it("reports each of four /link 408 answers before showing load failure", async () => {
        serve({ "/link": () => json({}, 408) });
        render(<ServiceRecordPage />);
        await advance(7000);

        expectLoadFailed();
        expect(paths()).toEqual(Array(4).fill("/link"));
        expect(mockCapturedEvents.map(({ tags }) => tags.status_code)).toEqual(Array(4).fill("408"));
    });

    it("does not report the definitive /context 401 answer", async () => {
        serve({ "/context": () => json({}, 401) });
        render(<ServiceRecordPage />);
        await advance(7000);

        expect(screen.getByLabelText("휴대폰 번호")).toBeInTheDocument();
        expect(requestCount("/context")).toBe(1);
        expect(mockCapturedEvents).toHaveLength(0);
    });

    it("reports four unreadable /context answers without parser details and recovers on retry", async () => {
        const fakeName = "홍길동";
        const fakePhone = "010-1234-5678";
        const parse = jest.fn().mockRejectedValue(new SyntaxError(`Invalid JSON near "${fakeName} ${fakePhone}"`));
        serve({ "/context": () => ({ ...json({}), json: parse }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance(7000);

        const retry = expectLoadFailed();
        expect(requestCount("/context")).toBe(4);
        expect(parse).toHaveBeenCalledTimes(4);
        expect(mockCapturedEvents).toHaveLength(4);
        const captured = JSON.stringify(mockCapturedEvents);
        expect(captured).not.toContain(fakeName);
        expect(captured).not.toContain(fakePhone);
        for (const event of mockCapturedEvents) {
            expect(event.tags).toMatchObject({ operation: "context", status_code: "200", error_kind: "parse" });
            expect(event.fingerprint).toEqual(
                ["service-record", "context", "GET", "/api/service-record/[Filtered]/context", "unreadable-body"],
            );
        }

        serve();
        await user.click(retry);
        await advance();
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(mockCapturedEvents).toHaveLength(4);
    });

    it("reports each rejected /link request once as a network failure", async () => {
        serve({ "/link": noAnswer });
        render(<ServiceRecordPage />);
        await advance(7000);

        expectLoadFailed();
        expect(paths()).toEqual(Array(4).fill("/link"));
        expect(mockCapturedEvents.map(({ tags }) => tags.error_kind)).toEqual(Array(4).fill("network"));
    });

    it("does not report a /context parse rejection after unmount", async () => {
        let rejectBody!: (error: Error) => void;
        const body = new Promise<unknown>((_resolve, reject) => { rejectBody = reject; });
        const parse = jest.fn(() => body);
        serve({ "/context": () => ({ ...json({}), json: parse }) });
        const { unmount } = render(<ServiceRecordPage />);
        await advance();
        expect(parse).toHaveBeenCalledTimes(1);

        unmount();
        rejectBody(new SyntaxError("Not JSON"));
        await advance(7000);

        expect(mockCapturedEvents).toHaveLength(0);
        expect(requestCount("/context")).toBe(1);
    });

    it.each([
        ["/link", json({ valid: false, reason: "not_found" }), WRONG_LINK],
        ["/link", json({ valid: false }), EXPIRED],
        ["/link", json({ valid: true, reason: "not_found" }, 410), WRONG_LINK],
        ["/link", unreadable(429), EXPIRED],
        ["/context", json({}, 404), EXPIRED],
    ])("uses the definitive %s answer immediately (%#)", async (path, reply, copy) => {
        serve({ [path]: () => reply });
        render(<ServiceRecordPage />);
        await advance();
        expect(screen.getByText(INVALID)).toBeInTheDocument();
        expect(screen.getByText(copy)).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        await advance(7000);
        expect(paths()).toEqual(path === "/link" ? ["/link"] : ["/link", "/context"]);
    });

    it.each([401, 403])("shows the phone step immediately if /context answers %i", async (status) => {
        serve({ "/context": () => json({}, status) });
        render(<ServiceRecordPage />);
        await advance();
        expect(screen.getByLabelText("휴대폰 번호")).toBeInTheDocument();
        await advance(7000);
        expect(paths()).toEqual(["/link", "/context"]);
    });

    it("shows the phone step without reading a never-ending /context 401 body", async () => {
        const parse = jest.fn(() => new Promise<unknown>(() => {}));
        serve({ "/context": () => ({ ...json({}, 401), json: parse }) });
        render(<ServiceRecordPage />);
        await advance();

        expect(parse).not.toHaveBeenCalled();
        expect(screen.getByLabelText("휴대폰 번호")).toBeInTheDocument();
    });

    it.each([503, 408, 429])("shows a general error without retrying if /verify answers %i", async (status) => {
        serve({ "/context": () => json({}, 401), "/verify": () => json({}, status) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        await verifyPhone(user);
        await advance(7000);

        expect(screen.getByText(VERIFY_ERROR)).toBeInTheDocument();
        expect(screen.queryByText(PHONE_MISMATCH)).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/verify"]);
    });

    it("shows the field mismatch if /verify answers 200 with ok false", async () => {
        serve({ "/context": () => json({}, 401), "/verify": () => json({ ok: false }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        await user.type(screen.getByLabelText("휴대폰 번호"), "01000000000");
        // The mismatch re-checks the link; advance() below settles both answers inside act.
        fireEvent.click(screen.getByRole("button", { name: "확인하기" }));
        await advance(7000);

        expect(screen.getByText(PHONE_MISMATCH)).toBeInTheDocument();
        expect(screen.queryByText(VERIFY_ERROR)).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/verify", "/link"]);
    });

    it("restarts from /link with a loading state, then recovers without adding a history entry", async () => {
        serve({ "/link": noAnswer });
        window.history.replaceState(null, "", `${PAGE}?step=phone`);
        render(<ServiceRecordPage />);
        await advance(7000);
        expect(window.location.search).toBe("?step=phone");
        const historyLength = window.history.length;

        let resolveLink!: (response: Response) => void;
        serve({ "/link": () => new Promise((resolve) => { resolveLink = resolve; }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        await user.click(expectLoadFailed());
        expectLoading();
        expect(paths()).toEqual(Array(5).fill("/link"));
        expect(window.location.search).toBe("?step=phone");

        resolveLink(validLink());
        await advance();
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(paths()).toEqual([...Array(5).fill("/link"), "/context"]);
        expect(window.location.search).toBe("?step=overview");
        expect(window.history.length).toBe(historyLength);
    });

    it("pushes the recovered step when retrying a context load after phone verification", async () => {
        const context = jest.fn(noAnswer).mockResolvedValueOnce(json({}, 401));
        serve({ "/context": context, "/verify": () => json({ ok: true }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        await user.type(screen.getByLabelText("휴대폰 번호"), "01000000000");
        await user.click(screen.getByRole("button", { name: "확인하기" }));
        await advance(7000);

        const retry = expectLoadFailed();
        expect(paths()).toEqual(["/link", "/context", "/verify", ...Array(4).fill("/context")]);
        expect(window.location.search).toBe("?step=phone");
        const historyLength = window.history.length;

        serve();
        await user.click(retry);
        await advance();
        expect(screen.getByRole("button", { name: "기록 시작" })).toBeInTheDocument();
        expect(window.location.search).toBe("?step=overview");
        expect(window.history.length).toBe(historyLength + 1);
    });

    it("offers retry again after another four failures", async () => {
        serve({ "/link": noAnswer });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance(7000);
        await user.click(expectLoadFailed());
        expectLoading();
        await advance(7000);
        expectLoadFailed();
        expect(paths()).toEqual(Array(8).fill("/link"));
    });

    it.each(["/link", "/context"])("cancels the pending %s wait on unmount", async (path) => {
        serve({ [path]: noAnswer });
        const { unmount } = render(<ServiceRecordPage />);
        await advance(999);
        expect(requestCount(path)).toBe(1);
        const timers = jest.getTimerCount();
        unmount();
        expect(jest.getTimerCount()).toBeLessThan(timers);
        await advance(7000);
        expect(requestCount(path)).toBe(1);
    });

    const headerFields = [
        ["산모 성명", "가상산모"], ["산모 생년월일", "19940315"],
        ["신생아 성명", "가상아기"], ["신생아 출생일자", "20261130"], ["신생아 몸무게 (kg)", "3.2"],
    ] as const;

    async function fillHeader() {
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        await dismissServiceRecordGuide(user);
        for (const [label, value] of headerFields) await user.type(screen.getByLabelText(label), value);
        return user;
    }

    it("keeps the after-write message when a successful header save is followed by four hung reloads", async () => {
        serve({
            "/context": jest.fn(hungRequest).mockResolvedValueOnce(json({ ...CONTEXT, header: null })),
            "/header": () => json({ ok: true }),
        });
        const user = await fillHeader();
        await user.click(screen.getByRole("button", { name: "다음" }));
        await advance(87_000);
        expectLoadFailed(AFTER_WRITE);
        expect(paths()).toEqual(["/link", "/context", "/header", ...Array(4).fill("/context")]);
    });

    it("passes signals only to the reads and leaves a hung header save alone", async () => {
        serve({
            "/context": () => json({ ...CONTEXT, header: null }),
            "/header": hungRequest,
        });
        const user = await fillHeader();
        expect(fetchMock).toHaveBeenNthCalledWith(1, `/api${PAGE}/link`, { signal: expect.any(AbortSignal) });
        expect(fetchMock).toHaveBeenNthCalledWith(2, `/api${PAGE}/context`, {
            signal: expect.any(AbortSignal),
            headers: { "Content-Type": "application/json" },
        });
        expect(fetchMock.mock.calls[0]?.[1]?.signal).not.toBe(fetchMock.mock.calls[1]?.[1]?.signal);
        await user.click(screen.getByRole("button", { name: "다음" }));
        expect(fetchMock).toHaveBeenNthCalledWith(3, `/api${PAGE}/header`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: expect.any(String),
        });
        await advance(60_000);
        expect(paths()).toEqual(["/link", "/context", "/header"]);
        expect(screen.getByRole("button", { name: "저장 중" })).toBeDisabled();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(mockCapturedEvents).toHaveLength(0);
    });

    it("reports a PUT /header rejected with AbortError as an abort", async () => {
        serve({
            "/context": () => json({ ...CONTEXT, header: null }),
            "/header": () => Promise.reject(new DOMException("The operation was aborted.", "AbortError")),
        });
        const user = await fillHeader();
        await user.click(screen.getByRole("button", { name: "다음" }));
        await advance();

        expect(paths()).toEqual(["/link", "/context", "/header"]);
        expect(mockCapturedEvents).toHaveLength(1);
        expect(mockCapturedEvents[0]?.tags).toMatchObject({
            operation: "save-header", error_kind: "abort", error_name: "AbortError",
        });
    });

    it("keeps the entered header and clears busy when PUT /header gets no answer", async () => {
        serve({ "/context": () => json({ ...CONTEXT, header: null }), "/header": noAnswer });
        const user = await fillHeader();
        const values = headerFields.map(([label]) => [label, screen.getByLabelText<HTMLInputElement>(label).value] as const);
        await user.click(screen.getByRole("button", { name: "다음" }));

        await advance();
        const dialog = screen.getByRole("dialog", { name: ERROR_MODAL });
        expect(within(dialog).getByText(SAVE_UNKNOWN)).toBeInTheDocument();
        await advance(7000);
        expect(paths()).toEqual(["/link", "/context", "/header"]);
        expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("PUT");
        await user.click(within(dialog).getByRole("button", { name: "확인" }));
        expect(screen.getByRole("button", { name: "다음" })).toBeEnabled();
        expect(window.location.search).toBe("?step=service");
        for (const [label, value] of values) {
            expect(screen.getByLabelText(label)).toHaveValue(value);
        }
    });

    it("distinguishes a successful PUT /header from a failed context reload", async () => {
        let saved = false;
        serve({
            "/context": () => saved ? json({}, 500) : json({ ...CONTEXT, header: null }),
            "/header": () => { saved = true; return json({ ok: true }); },
        });
        const user = await fillHeader();
        await user.click(screen.getByRole("button", { name: "다음" }));
        await advance(6999);
        expect(screen.getByRole("button", { name: "저장 중" })).toBeDisabled();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        await advance(1);
        expectLoadFailed(AFTER_WRITE);
        expect(screen.queryByText(SAVE_UNKNOWN)).not.toBeInTheDocument();
        expect(screen.queryByText(ERROR_MODAL)).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/header", ...Array(4).fill("/context")]);
        expect(window.location.search).toBe("?step=service");
    });

    it("preserves the after-write marker across another failed retry but clears it after recovery", async () => {
        let saved = false;
        serve({
            "/context": () => saved ? noAnswer() : json({ ...CONTEXT, header: null }),
            "/header": () => { saved = true; return json({ ok: true }); },
        });
        const user = await fillHeader();
        await user.click(screen.getByRole("button", { name: "다음" }));
        await advance(7000);

        serve({ "/link": noAnswer });
        await user.click(expectLoadFailed(AFTER_WRITE));
        await advance(7000);
        expect(requestCount("/link")).toBe(5);

        serve({
            "/context": () => json({
                ...CONTEXT, totalSessions: 2, header: {},
                sessions: [{ sessionIndex: 1, locked: true, serviceDate: "2026-12-01", clientSignature: "fake-signature" }],
            }),
            "/sessions/1": () => json({}, 401),
        });
        await user.click(expectLoadFailed(AFTER_WRITE));
        await advance();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(window.location.search).toBe("?step=overview");

        // A later action is refused because verification expired; no second write has succeeded.
        await user.click(screen.getByRole("button", { name: /(?:^|\s)1\s*제출완료$/ }));
        await user.click(screen.getByRole("button", { name: "기록 삭제" }));
        const deleteDialog = screen.getByRole("dialog", { name: "1회차 기록을 삭제할까요?" });
        // The refusal re-checks the link; advance() below settles both answers inside act.
        fireEvent.click(within(deleteDialog).getByRole("button", { name: "삭제" }));
        await advance();
        expect(window.location.search).toBe("?step=phone");

        serve({ "/verify": () => json({ ok: true }), "/context": noAnswer });
        await user.type(screen.getByLabelText("휴대폰 번호"), "01000000000");
        await user.click(screen.getByRole("button", { name: "확인하기" }));
        await advance(7000);
        expectLoadFailed();
        expect(paths().slice(-5)).toEqual(["/verify", ...Array(4).fill("/context")]);
    });

    async function verifyPhone(user: ReturnType<typeof userEvent.setup>) {
        await user.type(screen.getByLabelText("휴대폰 번호"), "01000000000");
        await user.click(screen.getByRole("button", { name: "확인하기" }));
    }

    async function submitFirstDay(
        reload: Reply,
        submit: Reply = () => json({ ok: true }),
        initial: unknown = TWO_DAY_CONTEXT,
    ) {
        const context = jest.fn(reload).mockReturnValueOnce(json(initial));
        serve({
            "/context": context,
            "/sessions/1/submit": submit,
        });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        expect(screen.queryByRole("button", { name: SUBMITTED_DAY })).not.toBeInTheDocument();
        const firstDay = screen.queryByRole("button", { name: "기록 시작" });
        await user.click(firstDay ?? screen.getByRole("button", { name: OPEN_DAY }));
        if (firstDay) {
            await user.click(screen.getByLabelText("서비스 제공일"));
            const dateSheet = within(screen.getByRole("dialog", { name: "1회차 서비스 제공일" }));
            await user.click(dateSheet.getByRole("button", { name: "2026.12.01(화)" }));
            await user.click(dateSheet.getByRole("button", { name: "선택" }));
        }
        await advance();
        for (const [name, value] of [["식사", "2"], ["간식", "1"]]) {
            const input = screen.getByRole("spinbutton", { name });
            if (!(input as HTMLInputElement).value) await user.type(input, value);
        }
        await user.click(screen.getByRole("button", { name: "다음" }));

        for (const [name, value] of [
            ["체온", "36.5"], ["모유수유 횟수", "1"], ["분유수유 횟수", "1"], ["분유수유 회당", "80"],
        ]) {
            const input = screen.getByRole("spinbutton", { name });
            if (!(input as HTMLInputElement).value) await user.type(input, value);
        }
        await user.click(screen.getByRole("button", { name: "다음" }));
        await user.click(screen.getByRole("button", { name: "결제 확인 완료" }));
        await user.click(screen.getByRole("button", { name: "다음" }));
        await user.click(screen.getByRole("button", { name: "서명 그리기" }));
        expect(window.location.search).toBe("?step=day&day=1&page=3");
        await user.click(screen.getByRole("button", { name: "확인" }));
        const dialog = screen.getByRole("dialog", { name: "제출하시겠어요?" });
        await user.click(within(dialog).getByRole("button", { name: "확인" }));
        await advance();
        expect(requestCount("/sessions/1/submit")).toBe(1);
        return user;
    }

    // Let jsdom traverse the real entries and fire its native popstate.
    async function goBackTo(search: string) {
        window.history.back();
        await advance(10);
        expect(window.location.search).toBe(search);
    }

    const A_OPEN = /(?:^|\s)7\s*입력 가능$/;
    const A_SUBMITTED = /(?:^|\s)7\s*제출완료$/;
    const B_OPEN = /(?:^|\s)14\s*입력 가능$/;
    const A_PATH = "/sessions/7/submit";
    const A_DATE = "2026-12-15";
    const A_VERSION = "a".repeat(64);
    const B_VERSION = "b".repeat(64);
    const FRESH_VERSION = "d".repeat(64);
    const QUOTA_KEY = "daily-service-record-draft:fake-load-test-token:1";
    const SIGNATURE = "data:image/png;base64,AAAA";
    const REQUIRED_ANSWERS = {
        perineum: ["이상없음"], breast: ["이상없음"], excretion: ["이상없음"], sitzBath: "실시",
        meals_meal: "2", meals_snack: "1", temperature_temp: "36.5", sleep: "잘 잠",
        breastFeeding_count: "1", formulaFeeding_count: "1", formulaFeeding_ml: "80",
        stool: "정상변", bath: "실시",
    };
    const A_ROW = {
        id: "a", serviceRecordCaseId: "case-one", sessionIndex: 7, serviceDate: A_DATE,
        locked: false, rowVersion: A_VERSION, clientSignature: null as string | null,
        notes: "", etcService: "", paymentConfirmed: false, answers: REQUIRED_ANSWERS,
    };

    function decemberContext() {
        const dates = [
            "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
            "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
        ];
        return {
            ...TWO_DAY_CONTEXT, totalSessions: 40, startDate: "2026-12-07", endDate: "2027-01-25",
            insertionMarker: "1", sessionWriteVersion: 1, emptyRowVersions: { 14: B_VERSION },
            sessions: [
                ...dates.map((serviceDate, index) => ({
                    ...A_ROW, id: `submitted-${index + 1}`, sessionIndex: index < 6 ? index + 1 : index + 2,
                    serviceDate, locked: true, clientSignature: "earlier-signature",
                })),
                A_ROW,
            ],
        };
    }

    function showHistoryStep(query: string, keepRow = true) {
        window.history.pushState(keepRow ? window.history.state : null, "", query);
        fireEvent.popState(window);
    }

    async function confirmDay(user: ReturnType<typeof userEvent.setup>, twice = false) {
        await user.click(screen.getByRole("button", { name: "확인" }));
        const dialog = within(screen.getByRole("dialog", { name: "제출하시겠어요?" }));
        const approve = dialog.getByRole("button", { name: "확인" });
        if (twice) {
            fireEvent.click(approve);
            fireEvent.click(approve);
        } else {
            await user.click(approve);
        }
        await advance();
    }

    function submissionRequests(path: string) {
        return fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, init]) => ({
            headers: init?.headers,
            body: JSON.parse(String(init?.body)),
            signal: init?.signal,
        }));
    }

    it("keeps every real wizard input when an inserted row's submission and storage both fail, then guards its retry", async () => {
        const first = deferResponse();
        const second = deferResponse();
        const refresh = deferResponse();
        const initial = decemberContext();
        const reads = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(initial))
            .mockReturnValueOnce(json(initial)).mockReturnValueOnce(json(initial)).mockReturnValueOnce(refresh.promise);
        const submit = jest.fn<ReturnType<Reply>, Parameters<Reply>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const stale = JSON.stringify({
            drafts: { 7: { pageIdx: 0, draft: { notes: "stale", etcService: "stale walk", paymentConfirmed: true, sleep: "잘 못 잠" } } },
        });
        window.sessionStorage.setItem(QUOTA_KEY, stale);
        const quota = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("Storage quota exceeded", "QuotaExceededError");
        });
        try {
            serve({ "/context": reads, [A_PATH]: submit });
            const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
            render(<ServiceRecordPage />);
            await advance();
            await user.click(screen.getByRole("button", { name: A_OPEN }));
            expect(screen.getByLabelText("서비스 제공일")).toHaveValue(A_DATE);
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "잘 잠" }));
            await user.click(screen.getByRole("button", { name: "다음" }));
            const notes = () => screen.getByRole("textbox", { name: /특이사항/ });
            const services = () => screen.getByRole("textbox", { name: /기타 서비스/ });
            const payment = () => screen.getByRole("button", { name: "결제 확인 완료" });
            expect(services()).toHaveValue("stale walk");
            await user.clear(services());
            fireEvent.change(notes(), { target: { value: "first" } });
            expect(payment()).toHaveAttribute("aria-pressed", "true");
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "서명 그리기" }));
            await confirmDay(user, true);

            const firstBody = {
                serviceDate: "2026-12-15", notes: "first", etcService: "", paymentConfirmed: true,
                momApproval: "approved", clientSignature: "data:image/png;base64,AAAA",
                answers: { ...REQUIRED_ANSWERS, sleep: "잘 잠", notes: "first", etcService: "", paymentConfirmed: true },
            };
            expect(submissionRequests(A_PATH)).toEqual([expect.objectContaining({
                headers: {
                    "Content-Type": "application/json", "x-service-record-insertion": "1", "x-service-record-row-version": A_VERSION,
                },
                body: firstBody,
            })]);
            await goBackTo("?step=day&day=7&page=2");
            expect(notes()).toBeDisabled();
            fireEvent.change(notes(), { target: { value: "late" } });
            expect(notes()).toHaveValue("first");
            await goBackTo("?step=day&day=7&page=1");
            await goBackTo("?step=day&day=7&page=0");
            const date = screen.getByLabelText("서비스 제공일");
            expect(date).toBeDisabled();
            fireEvent.keyDown(date, { key: "Enter" });
            expect(screen.queryByRole("dialog", { name: /서비스 제공일/ })).not.toBeInTheDocument();
            expect(date).toHaveValue(A_DATE);
            await goBackTo("?step=overview");
            await user.click(screen.getByRole("button", { name: B_OPEN }));
            showHistoryStep("?step=day&day=14&page=2");
            expect(notes()).toBeEnabled();
            fireEvent.change(notes(), { target: { value: "B-only" } });

            await act(async () => { first.resolve(json({}, 503)); });
            expect(notes()).toHaveValue("B-only");
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: A_OPEN }));
            // The last editable page before submission is restored without reloading stale storage.
            showHistoryStep("?step=day&day=7&page=2");
            expect(notes()).toHaveValue("first");
            expect(services()).toHaveValue("");
            await user.click(payment());
            expect(payment()).toHaveAttribute("aria-pressed", "false");
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: A_OPEN }));
            expect(payment()).toHaveAttribute("aria-pressed", "false");
            expect(services()).toHaveValue("");
            expect(notes()).toHaveValue("first");
            await user.click(screen.getByRole("button", { name: "다음" }));
            expect(screen.getByText("결제 확인을 눌러 주세요")).toBeInTheDocument();
            expect(requestCount(A_PATH)).toBe(1);
            expect(window.sessionStorage.getItem(QUOTA_KEY)).toBe(stale);
            fireEvent.change(notes(), { target: { value: "second" } });
            await user.click(payment());
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "서명 그리기" }));
            await confirmDay(user, true);
            expect(reads).toHaveBeenCalledTimes(2);
            expect(submissionRequests(A_PATH)).toEqual([
                expect.objectContaining({ body: firstBody }),
                expect.objectContaining({
                    headers: {
                        "Content-Type": "application/json", "x-service-record-insertion": "1", "x-service-record-row-version": A_VERSION,
                    },
                    body: {
                        serviceDate: "2026-12-15", notes: "second", etcService: "", paymentConfirmed: true,
                        momApproval: "approved", clientSignature: "data:image/png;base64,AAAA",
                        answers: { ...REQUIRED_ANSWERS, sleep: "잘 잠", notes: "second", etcService: "", paymentConfirmed: true },
                    },
                }),
            ]);
            await goBackTo("?step=day&day=7&page=2");
            fireEvent.change(notes(), { target: { value: "x".repeat(100) } });
            expect(notes()).toHaveValue("second");
            await act(async () => { second.resolve(json({}, 201)); });
            expect(reads).toHaveBeenCalledTimes(3);
            expect(notes()).toBeDisabled();
            fireEvent.change(services(), { target: { value: "late service" } });
            expect(services()).toHaveValue("");
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: B_OPEN }));
            showHistoryStep("?step=day&day=14&page=2");
            expect(notes()).toHaveValue("B-only");
            expect(notes()).toBeEnabled();
            const committed = {
                ...A_ROW, notes: "second", paymentConfirmed: true, locked: true,
                clientSignature: SIGNATURE, momApproval: "approved", rowVersion: FRESH_VERSION,
            };
            await act(async () => {
                refresh.resolve(json({ ...initial, sessions: initial.sessions.map((row) => row.id === "a" ? committed : row) }));
            });
            expect(notes()).toHaveValue("B-only");
            showHistoryStep("?step=day&day=14&page=3");
            expect(screen.getByRole("button", { name: "서명 그리기" })).toBeEnabled();
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
            expect(screen.getByText("second")).toBeInTheDocument();
            expect(screen.queryByText("first")).not.toBeInTheDocument();
            expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
            expect(requestCount(A_PATH)).toBe(2);
            expect(Object.values(window.sessionStorage)).not.toEqual(expect.arrayContaining([expect.stringContaining(SIGNATURE)]));
        } finally {
            quota.mockRestore();
        }
    });

    it.each(["available", "quota exceeded"])("offers signed recovery for only the edits made after an unknown result (%s)", async (storage) => {
        const initial = decemberContext();
        const saved = {
            ...A_ROW, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE,
            momApproval: "approved", paymentConfirmed: true, notes: "first", etcService: "walk",
        };
        const recheck = { ...initial, sessions: initial.sessions.map(row => row.id === "a" ? saved : row) };
        const reads = jest.fn(() => json(recheck)).mockReturnValueOnce(json(initial));
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        const quota = storage === "quota exceeded" ? jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("Storage quota exceeded", "QuotaExceededError");
        }) : undefined;
        try {
            serve({ "/context": reads, [A_PATH]: () => json({}, 503) });
            let view = render(<ServiceRecordPage />);
            await advance();
            await user.click(screen.getByRole("button", { name: A_OPEN }));
            showHistoryStep("?step=day&day=7&page=2");
            const notes = () => screen.getByRole("textbox", { name: /특이사항/ });
            fireEvent.change(notes(), { target: { value: "first" } });
            fireEvent.change(screen.getByRole("textbox", { name: /기타 서비스/ }), { target: { value: "walk" } });
            await user.click(screen.getByRole("button", { name: "결제 확인 완료" }));
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "서명 그리기" }));
            await confirmDay(user);
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
            showHistoryStep("?step=day&day=7&page=2");
            fireEvent.change(notes(), { target: { value: "second" } });
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "서명 그리기" }));
            await confirmDay(user);
            expect(screen.getByText(/이후 입력한 내용은 이 탭에 남아 있어요/)).toBeInTheDocument();
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));

            if (!quota) {
                view.unmount();
                // Only the notes changed after the first attempt; a subsequent server edit remains visible.
                reads.mockReturnValue(json({ ...recheck, sessions: recheck.sessions.map(row => row.id === "a"
                    ? { ...saved, rowVersion: A_VERSION, etcService: "server walk" } : row) }));
                view = render(<ServiceRecordPage />);
                await advance();
            }
            await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
            const recovery = within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
            expect(screen.queryByText("second")).not.toBeInTheDocument();
            await user.click(recovery.getByRole("button", { name: "이어서 작성" }));
            expect(screen.getByText("second")).toBeInTheDocument();
            expect(screen.getByText(quota ? "walk" : "server walk")).toBeInTheDocument();
            expect(requestCount(A_PATH)).toBe(1);
            expect(Object.values(window.sessionStorage)).not.toEqual(expect.arrayContaining([expect.stringContaining(SIGNATURE)]));
            if (!quota) {
                view.unmount();
                reads.mockReturnValue(json({ ...recheck, insertionMarker: "2" }));
                render(<ServiceRecordPage />);
                await advance();
                await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
                expect(screen.getByText("first")).toBeInTheDocument();
                expect(screen.queryByText("second")).not.toBeInTheDocument();
                const movedRecovery = within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
                await user.click(movedRecovery.getByRole("button", { name: "이어서 작성" }));
                expect(screen.getByText("second")).toBeInTheDocument();
                expect(requestCount(A_PATH)).toBe(1);
            }
        } finally {
            quota?.mockRestore();
        }
    });

    async function acknowledgeWriteNotice(user: ReturnType<typeof userEvent.setup>) {
        await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
    }

    async function acceptLatestRecord(user: ReturnType<typeof userEvent.setup>) {
        await user.click(screen.getByRole("button", { name: "최신 기록 확인" }));
        const review = within(screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" }));
        expect(requestCount(A_PATH)).toBe(1);
        await user.click(review.getByRole("button", { name: "최신 값 확인" }));
    }

    it("keeps a signed draft's required review after reloading a row-version conflict", async () => {
        const initial = decemberContext();
        const signed = { ...A_ROW, locked: true, clientSignature: SIGNATURE, paymentConfirmed: true, etcService: "original walk" };
        const fresh = { ...signed, rowVersion: FRESH_VERSION, etcService: "server walk" };
        const notes = "unsent signed notes";
        const saved = { ...fresh, rowVersion: B_VERSION, notes };
        const withRow = (row: typeof signed) => ({ ...initial, sessions: initial.sessions.map(item => item.id === "a" ? row : item) });
        const reads = jest.fn(() => json(withRow(saved)))
            .mockReturnValueOnce(json(withRow(signed))).mockReturnValueOnce(json(withRow(fresh)));
        const submit = jest.fn(() => json({}, 201)).mockReturnValueOnce(json({
            code: "REQUEST_CONFLICT", errors: [{ pointer: "/rowVersion" }],
        }, 409));
        serve({ "/context": reads, [A_PATH]: submit });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        const mounted = render(<ServiceRecordPage />);
        await advance();
        await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
        await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
        fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notes } });
        await user.click(screen.getByRole("button", { name: "저장" }));
        await confirmDay(user);
        expect(requestCount(A_PATH)).toBe(1);
        expect(screen.getByText(/페이지를 새로고침해 주세요/)).toBeInTheDocument();

        mounted.unmount();
        render(<ServiceRecordPage />);
        await advance();
        await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
        await acknowledgeWriteNotice(user);
        const recovery = within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
        expect(screen.queryByText(notes)).not.toBeInTheDocument();
        await user.click(recovery.getByRole("button", { name: "이어서 작성" }));
        expect(screen.getByText(notes)).toBeInTheDocument();
        await acknowledgeWriteNotice(user);
        await acceptLatestRecord(user);
        expect(screen.getByText(notes)).toBeInTheDocument();
        expect(screen.getByText("server walk")).toBeInTheDocument();
        await confirmDay(user);

        const requests = submissionRequests(A_PATH);
        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ headers: { "x-service-record-row-version": A_VERSION }, body: { notes, etcService: "original walk" } });
        expect(requests[1]).toMatchObject({
            headers: { "x-service-record-insertion": "1", "x-service-record-row-version": FRESH_VERSION },
            body: { notes, etcService: "server walk", serviceDate: A_DATE, paymentConfirmed: true },
        });
        expect(requests[1].body).not.toHaveProperty("clientSignature");
        expect(screen.getByRole("button", { name: A_SUBMITTED })).toBeInTheDocument();
    });

    it.each([
        ...["same row", "overlapping notes", "replacement", "unknown id", "different case", "different baby", "new marker"]
            .map(outcome => [outcome, "reload"] as const),
        ["same row", "retry then reload"],
        ["same row", "review then reload"],
        ["overlapping notes", "repeat retry read"],
        ["replacement", "retry then reload"],
        ["replacement", "review then reload"],
        ["replacement", "retry reads replacement"],
    ] as const)(
        "recovers a first submit's later edits only for the same signed slot (%s, %s)", async (outcome, transition) => {
            const initial = { ...decemberContext(), babyId: 1 };
            const notes = "added after the first submit";
            const overlap = outcome === "overlapping notes";
            const sameSlot = outcome === "same row" || overlap;
            const fresh = {
                ...A_ROW, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE,
                momApproval: "approved", paymentConfirmed: true, notes: overlap ? "changed server notes" : "first notes",
                etcService: "new server walk",
            };
            const refreshed = {
                ...initial, babyId: outcome === "different baby" ? 2 : 1, insertionMarker: outcome === "new marker" ? "2" : "1",
                sessions: initial.sessions.map(row => row.id !== "a" ? row : {
                    ...fresh,
                    id: outcome === "replacement" ? "replacement" : outcome === "unknown id" ? undefined : fresh.id,
                    serviceRecordCaseId: outcome === "different case" ? "other-case" : fresh.serviceRecordCaseId,
                }),
            };
            const saved = { ...refreshed, sessions: refreshed.sessions.map(row => row.id === "a" ? { ...row, notes, rowVersion: B_VERSION } : row) };
            const reads = jest.fn(() => json(saved)).mockReturnValueOnce(json(initial));
            const submit = jest.fn(() => json({}, 201)).mockReturnValueOnce(json({}, 503));
            serve({ "/context": reads, [A_PATH]: submit });
            const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
            const mounted = render(<ServiceRecordPage />);
            await advance();
            await user.click(screen.getByRole("button", { name: A_OPEN }));
            showHistoryStep("?step=day&day=7&page=2");
            const notesInput = () => screen.getByRole("textbox", { name: /특이사항/ });
            fireEvent.change(notesInput(), { target: { value: "first notes" } });
            fireEvent.change(screen.getByRole("textbox", { name: /기타 서비스/ }), { target: { value: "first walk" } });
            await user.click(screen.getByRole("button", { name: "결제 확인 완료" }));
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "서명 그리기" }));
            await confirmDay(user);
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
            showHistoryStep("?step=day&day=7&page=2");
            fireEvent.change(notesInput(), { target: { value: notes } });
            expect(window.sessionStorage.getItem(QUOTA_KEY)).toContain(notes);
            expect(Object.values(window.sessionStorage).join(" ")).not.toContain(SIGNATURE);
            expect(requestCount(A_PATH)).toBe(1);

            const reviewedBeforeReload = transition === "review then reload";
            const recovery = () => within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
            if (transition !== "reload") {
                const changedBeforeRetry = { ...initial, sessions: initial.sessions.map(row => row.id === "a"
                    ? { ...fresh, rowVersion: B_VERSION, etcService: "server walk before retry" } : row) };
                if (transition === "repeat retry read") reads.mockReturnValueOnce(json({}, 503));
                reads.mockReturnValueOnce(json(transition === "retry reads replacement" ? refreshed : changedBeforeRetry));
                await user.click(screen.getByRole("button", { name: "다음" }));
                await user.click(screen.getByRole("button", { name: "서명 그리기" }));
                await confirmDay(user);
                expect(requestCount(A_PATH)).toBe(1);
                await acknowledgeWriteNotice(user);
                if (transition === "repeat retry read") {
                    await confirmDay(user);
                    expect(requestCount(A_PATH)).toBe(1);
                    await acknowledgeWriteNotice(user);
                }
                expect(reads).toHaveBeenCalledTimes(transition === "repeat retry read" ? 3 : 2);
                expect(window.sessionStorage.getItem(QUOTA_KEY)).toContain(notes);
                if (reviewedBeforeReload) {
                    await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
                    await acknowledgeWriteNotice(user);
                    expect(screen.getByText("server walk before retry")).toBeInTheDocument();
                    await user.click(recovery().getByRole("button", { name: "취소" }));
                    await acceptLatestRecord(user);
                    expect(screen.queryByText(notes)).not.toBeInTheDocument();
                }
            }

            mounted.unmount();
            reads.mockReturnValueOnce(json(refreshed));
            render(<ServiceRecordPage />);
            await advance();
            await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
            if (sameSlot && !reviewedBeforeReload) await acknowledgeWriteNotice(user);
            expect(screen.getByText(fresh.notes)).toBeInTheDocument();
            expect(screen.queryByText(notes)).not.toBeInTheDocument();
            if (!sameSlot) {
                expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
                expect(window.sessionStorage.getItem(QUOTA_KEY)).toContain(notes);
                expect(requestCount(A_PATH)).toBe(1);
                return;
            }
            await user.click(recovery().getByRole("button", { name: "취소" }));
            expect(screen.queryByText(notes)).not.toBeInTheDocument();
            expect(window.sessionStorage.getItem(QUOTA_KEY)).toContain(notes);
            expect(requestCount(A_PATH)).toBe(1);
            if (!overlap && !reviewedBeforeReload) await acceptLatestRecord(user);
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: A_SUBMITTED }));
            if (overlap) await acknowledgeWriteNotice(user);
            await user.click(recovery().getByRole("button", { name: "이어서 작성" }));
            expect(screen.getByText(notes)).toBeInTheDocument();
            expect(screen.getByText("first walk")).toBeInTheDocument();
            await acknowledgeWriteNotice(user);
            await acceptLatestRecord(user);
            if (overlap) {
                expect(screen.getByText(fresh.notes)).toBeInTheDocument();
                expect(screen.queryByText(notes)).not.toBeInTheDocument();
                const archive = JSON.parse(window.sessionStorage.getItem(`${QUOTA_KEY}:review:7:${A_VERSION}`) ?? "null");
                expect(archive).toMatchObject({ drafts: { 7: {
                    target: { day: 7, marker: "1", rowVersion: A_VERSION }, baseline: { notes: "first notes" }, draft: { notes },
                } } });
                await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
                fireEvent.change(notesInput(), { target: { value: notes } });
                await user.click(screen.getByRole("button", { name: "저장" }));
            }
            expect(screen.getByText(notes)).toBeInTheDocument();
            expect(screen.getByText("new server walk")).toBeInTheDocument();
            await confirmDay(user);

            const requests = submissionRequests(A_PATH);
            expect(requests).toHaveLength(2);
            expect(requests[0]).toMatchObject({
                headers: { "x-service-record-row-version": A_VERSION },
                body: { notes: "first notes", etcService: "first walk", clientSignature: SIGNATURE },
            });
            expect(requests[1]).toMatchObject({
                headers: { "x-service-record-insertion": "1", "x-service-record-row-version": FRESH_VERSION },
                body: { notes, etcService: "new server walk", serviceDate: A_DATE, paymentConfirmed: true },
            });
            expect(requests[1].body).not.toHaveProperty("clientSignature");
            expect(Object.values(window.sessionStorage).join(" ")).not.toContain(SIGNATURE);
            expect(screen.getByRole("button", { name: A_SUBMITTED })).toBeInTheDocument();
        },
    );

    it.each([false, true])("rebases another row to July 6 and requires review for overlapping edits (%s)", async (overlap) => {
        const post = deferResponse();
        const read = deferResponse();
        const rowA = { ...A_ROW, sessionIndex: 1, serviceDate: "2026-07-03" };
        const rowB = { ...A_ROW, id: "b", sessionIndex: 2, serviceDate: "2026-07-07", rowVersion: B_VERSION, paymentConfirmed: true };
        const initial = {
            ...TWO_DAY_CONTEXT, totalSessions: 3, startDate: "2026-07-03", insertionMarker: "1", sessionWriteVersion: 1,
            sessions: [rowA, rowB, { ...SECOND_SESSION, sessionIndex: 3, serviceDate: "2026-07-08" }],
        };
        const fresh = {
            ...initial, sessions: [
                { ...rowA, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE },
                { ...rowB, serviceDate: "2026-07-06", rowVersion: FRESH_VERSION, notes: overlap ? "server notes" : "" },
                initial.sessions[2],
            ],
        };
        const reload = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(fresh)).mockReturnValueOnce(read.promise);
        const user = await submitFirstDay(reload, () => post.promise, initial);
        showHistoryStep("?step=overview", false);
        await user.click(screen.getByRole("button", { name: /(?:^|\s)2\s*입력 가능$/ }));
        showHistoryStep("?step=day&day=2&page=2");
        const notes = screen.getByRole("textbox", { name: /특이사항/ });
        await user.type(notes, "B-only");
        await act(async () => { post.resolve(json({}, 201)); });
        expect(notes).toHaveFocus();
        await act(async () => { read.resolve(json(fresh)); });
        if (!overlap) expect(notes).toHaveFocus();
        if (overlap) {
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
        }
        expect(notes).toHaveValue("B-only");
        await user.click(screen.getByRole("button", { name: "다음" }));
        await user.click(screen.getByRole("button", { name: "서명 그리기" }));
        if (overlap) {
            await user.click(screen.getByRole("button", { name: "최신 기록 확인" }));
            expect(screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" })).toBeInTheDocument();
            expect(requestCount("/sessions/2/submit")).toBe(0);
            await user.click(screen.getByRole("button", { name: "최신 값 확인" }));
            expect(screen.getByText("server notes")).toBeInTheDocument();
            expect(window.sessionStorage.getItem(`${QUOTA_KEY}:review:2:${B_VERSION}`)).toContain("B-only");
        } else {
            expect(screen.getByText("2회차 · 2026.07.06")).toBeInTheDocument();
            serve({ "/context": () => json(fresh), "/sessions/2/submit": () => json({}, 201) });
            await confirmDay(user);
            expect(submissionRequests("/sessions/2/submit")).toEqual([expect.objectContaining({
                headers: expect.objectContaining({ "x-service-record-row-version": FRESH_VERSION }),
                body: expect.objectContaining({ serviceDate: "2026-07-06", notes: "B-only" }),
            })]);
        }
    });

    it.each(["available", "quota exceeded"])("retains later edits after leaving a row that needs review (%s)", async (storage) => {
        const post = deferResponse();
        const read = deferResponse();
        const rowA = { ...A_ROW, sessionIndex: 1, serviceDate: "2026-07-03" };
        const rowB = { ...A_ROW, id: "b", sessionIndex: 2, serviceDate: "2026-07-07", rowVersion: B_VERSION, paymentConfirmed: true };
        const initial = {
            ...TWO_DAY_CONTEXT, totalSessions: 3, startDate: "2026-07-03", insertionMarker: "1", sessionWriteVersion: 1,
            sessions: [rowA, rowB, { ...SECOND_SESSION, sessionIndex: 3, serviceDate: "2026-07-08" }],
        };
        const fresh = { ...initial, sessions: [
            { ...rowA, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE },
            { ...rowB, serviceDate: "2026-07-06", rowVersion: FRESH_VERSION, notes: "server" },
            initial.sessions[2],
        ] };
        const user = await submitFirstDay(() => read.promise, () => post.promise, initial);
        const bOpen = /(?:^|\s)2\s*입력 가능$/;
        const notes = () => screen.getByRole("textbox", { name: /특이사항/ });
        showHistoryStep("?step=overview", false);
        await user.click(screen.getByRole("button", { name: bOpen }));
        showHistoryStep("?step=day&day=2&page=2");
        fireEvent.change(notes(), { target: { value: "before refresh" } });
        await act(async () => { post.resolve(json({}, 201)); });
        await act(async () => { read.resolve(json(fresh)); });
        await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));

        const quota = storage === "quota exceeded" ? jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("Storage quota exceeded", "QuotaExceededError");
        }) : undefined;
        try {
            fireEvent.change(notes(), { target: { value: "after refresh" } });
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: bOpen }));
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
            expect(notes()).toHaveValue("after refresh");
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "최신 기록 확인" }));
            await user.click(within(screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" })).getByRole("button", { name: "최신 값 확인" }));
            expect(screen.getByText("server")).toBeInTheDocument();
            expect(requestCount("/sessions/2/submit")).toBe(0);
            if (!quota) expect(window.sessionStorage.getItem(`${QUOTA_KEY}:review:2:${B_VERSION}`)).toContain("after refresh");
        } finally {
            quota?.mockRestore();
        }
    });

    it.each(["same row", "replacement", "new marker"])("rebinds an open signed recovery prompt only within the same slot (%s)", async (outcome) => {
        const post = deferResponse();
        const read = deferResponse();
        const rowA = { ...A_ROW, sessionIndex: 1, serviceDate: "2026-07-03" };
        const rowB = { ...SECOND_SESSION, serviceDate: "2026-07-07", rowVersion: B_VERSION };
        const initial = {
            ...TWO_DAY_CONTEXT, totalSessions: 3, startDate: "2026-07-03", insertionMarker: "1", sessionWriteVersion: 1,
            sessions: [rowA, rowB],
        };
        const fresh = { ...initial, insertionMarker: outcome === "new marker" ? "2" : "1", sessions: [
            { ...rowA, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE },
            outcome === "replacement" ? { ...rowB, id: "replacement", rowVersion: FRESH_VERSION } : rowB,
        ] };
        window.sessionStorage.setItem("daily-service-record-signed-draft:fake-load-test-token:case-one:record-two",
            JSON.stringify({ marker: "1", revision: 1, draft: { notes: "recover me" } }));
        const user = await submitFirstDay(() => read.promise, () => post.promise, initial);
        await act(async () => { post.resolve(json({}, 201)); });
        showHistoryStep("?step=overview", false);
        await user.click(screen.getByRole("button", { name: SECOND_DAY }));
        const recovery = () => within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
        expect(recovery().getByRole("button", { name: "이어서 작성" })).toBeEnabled();

        await act(async () => { read.resolve(json(fresh)); });
        if (outcome === "same row") {
            await user.click(recovery().getByRole("button", { name: "이어서 작성" }));
            expect(screen.getByText("recover me")).toBeInTheDocument();
        } else {
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
            expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
            await user.click(screen.getByRole("button", { name: SECOND_DAY }));
            expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
            expect(screen.queryByText("recover me")).not.toBeInTheDocument();
            if (outcome === "new marker") {
                await user.click(recovery().getByRole("button", { name: "이어서 작성" }));
                expect(screen.getByText("recover me")).toBeInTheDocument();
            }
        }
        expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
        expect(requestCount("/sessions/2/submit")).toBe(0);
    });

    it.each([
        ["overlapping notes", "stay"],
        ["overlapping notes", "Back and reopen"],
        ["overlapping notes", "Back and Forward"],
        ["overlapping notes", "reload twice"],
        ["overlapping notes", "Back and reopen under quota"],
        ["unrelated date", "stay"],
        ["unrelated date", "Back and reopen"],
        ["cancel", "stay"],
    ] as const)("checks a legacy signed recovery against the row before refresh (%s, %s)", async (outcome, navigation) => {
        const post = deferResponse();
        const secondPost = deferResponse();
        const read = deferResponse();
        const rowA = { ...A_ROW, sessionIndex: 1, serviceDate: "2026-07-03" };
        const rowB = { ...SECOND_SESSION, serviceDate: "2026-07-07", rowVersion: B_VERSION };
        const initial = {
            ...TWO_DAY_CONTEXT, totalSessions: 3, startDate: "2026-07-03", insertionMarker: "1", sessionWriteVersion: 1,
            sessions: [rowA, rowB],
        };
        const fresh = { ...initial, sessions: [
            { ...rowA, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE },
            { ...rowB, serviceDate: "2026-07-06", rowVersion: FRESH_VERSION,
                notes: outcome === "unrelated date" ? SERVER_NOTES : "new server note" },
        ] };
        const recoveryKey = "daily-service-record-signed-draft:fake-load-test-token:case-one:record-two";
        const legacyDraft = JSON.stringify({
            marker: "1", revision: 1, draft: { notes: "older unsent note", etcService: "unsent walk" },
        });
        window.sessionStorage.setItem(recoveryKey, legacyDraft);
        const user = await submitFirstDay(() => read.promise, () => post.promise, initial);
        await act(async () => { post.resolve(json({}, 201)); });
        const openSecondDay = async () => {
            showHistoryStep("?step=overview", false);
            await user.click(screen.getByRole("button", { name: SECOND_DAY }));
        };
        const recovery = () => within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
        const quota = navigation === "Back and reopen under quota" ? jest.spyOn(Storage.prototype, "setItem")
            .mockImplementation(() => { throw new DOMException("Storage quota exceeded", "QuotaExceededError"); }) : undefined;
        try {
            await openSecondDay();
        } finally {
            quota?.mockRestore();
        }
        expect(recovery().getByRole("button", { name: "이어서 작성" })).toBeEnabled();
        await act(async () => { read.resolve(json(fresh)); });
        serve({ "/context": () => json(fresh), "/sessions/2/submit": () => secondPost.promise });

        if (outcome === "cancel") {
            await user.click(recovery().getByRole("button", { name: "취소" }));
            expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
            expect(screen.getByText("new server note")).toBeInTheDocument();
            const pinnedDraft = window.sessionStorage.getItem(recoveryKey);
            expect(pinnedDraft).not.toContain(SECOND_SESSION.clientSignature);
            expect(JSON.parse(pinnedDraft ?? "null")).toMatchObject({
                ...JSON.parse(legacyDraft),
                baseline: { notes: SERVER_NOTES, _date: "2026-07-07" },
                target: { marker: "1", rowId: "case-one:record-two", rowVersion: B_VERSION },
            });
            expect(requestCount("/sessions/2/submit")).toBe(0);
            return;
        }

        if (navigation === "reload twice") {
            for (let refresh = 0; refresh < 2; refresh++) {
                cleanup();
                render(<ServiceRecordPage />);
                await advance();
                await user.click(screen.getByRole("button", { name: SECOND_DAY }));
                expect(recovery().getByRole("button", { name: "이어서 작성" })).toBeEnabled();
            }
        } else if (navigation !== "stay") {
            await goBackTo("?step=overview");
            if (navigation === "Back and Forward") {
                window.history.forward();
                await advance(10);
            } else {
                await user.click(screen.getByRole("button", { name: SECOND_DAY }));
            }
        }

        if (quota) expect(window.sessionStorage.getItem(recoveryKey)).toBe(legacyDraft);
        await user.click(recovery().getByRole("button", { name: "이어서 작성" }));
        if (outcome === "unrelated date") {
            expect(screen.getByText("2026.07.06(월)")).toBeInTheDocument();
            expect(screen.getByText("older unsent note")).toBeInTheDocument();
            await confirmDay(user);
            expect(submissionRequests("/sessions/2/submit")).toEqual([expect.objectContaining({
                headers: expect.objectContaining({ "x-service-record-row-version": FRESH_VERSION }),
                body: expect.objectContaining({ serviceDate: "2026-07-06", notes: "older unsent note", etcService: "unsent walk" }),
            })]);
            await act(async () => { secondPost.resolve(json({}, 201)); });
            return;
        }

        const dismissNotice = async () => {
            const notice = screen.queryByRole("dialog", { name: ERROR_MODAL });
            if (notice) await user.click(within(notice).getByRole("button", { name: "확인" }));
        };
        const attemptOrdinarySubmit = async () => {
            const confirm = screen.queryByRole("button", { name: "확인" });
            if (confirm) await user.click(confirm);
            const submission = screen.queryByRole("dialog", { name: "제출하시겠어요?" });
            if (submission) await user.click(within(submission).getByRole("button", { name: "확인" }));
            expect(requestCount("/sessions/2/submit")).toBe(0);
            expect(screen.getByRole("button", { name: "최신 기록 확인" })).toBeInTheDocument();
        };
        await dismissNotice();
        expect(screen.getByText("older unsent note")).toBeInTheDocument();
        await attemptOrdinarySubmit();
        if (navigation !== "stay") return;

        await openSecondDay();
        await user.click(recovery().getByRole("button", { name: "이어서 작성" }));
        await dismissNotice();
        expect(screen.getByText("older unsent note")).toBeInTheDocument();
        await attemptOrdinarySubmit();
        await user.click(screen.getByRole("button", { name: "최신 기록 확인" }));
        const review = within(screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" }));
        await user.click(review.getByRole("button", { name: "최신 값 확인" }));
        expect(screen.getByText("new server note")).toBeInTheDocument();
        expect(screen.getByText("unsent walk")).toBeInTheDocument();
        expect(JSON.parse(window.sessionStorage.getItem(`${QUOTA_KEY}:review:2:${B_VERSION}`) ?? "null"))
            .toMatchObject({ drafts: { 2: {
                target: { rowVersion: B_VERSION }, baseline: { notes: SERVER_NOTES }, draft: { notes: "older unsent note" },
            } } });
        expect(requestCount("/sessions/2/submit")).toBe(0);
    }, 90_000);

    it.each(["same draft", "saved", "replacement", "new marker", "archived empty"] as const)(
        "rechecks an ambiguous versioned submit before replay (%s)", async (outcome) => {
            const initial = decemberContext();
            const post = deferResponse();
            const empty = outcome === "archived empty";
            const day = empty ? 14 : 7;
            const path = `/sessions/${day}/submit`;
            const reviewDate = empty ? "2026-12-24" : A_DATE;
            const current = empty ? { ...initial, sessions: initial.sessions.filter((row) => row.id !== "a") } : initial;
            const committed = {
                ...A_ROW, locked: true, rowVersion: FRESH_VERSION, clientSignature: SIGNATURE,
                momApproval: "approved", paymentConfirmed: true, serviceDate: A_DATE,
            };
            const recheck = {
                ...current, insertionMarker: outcome === "new marker" ? "2" : "1",
                emptyRowVersions: { 14: empty ? FRESH_VERSION : B_VERSION },
                sessions: current.sessions.map((row) => row.id !== "a" ? row :
                    outcome === "replacement" ? { ...A_ROW, id: "replacement", rowVersion: FRESH_VERSION } :
                        outcome === "saved" ? committed : row),
            };
            const reads = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(recheck))
                .mockReturnValueOnce(json(current));
            const send = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json({}, 201)).mockReturnValueOnce(post.promise);
            if (empty) {
                window.sessionStorage.setItem(QUOTA_KEY, JSON.stringify({
                    drafts: { 14: { pageIdx: 2, draft: { ...REQUIRED_ANSWERS, _date: reviewDate, paymentConfirmed: true } } },
                }));
            }
            serve({ "/context": reads, [path]: send });
            const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
            render(<ServiceRecordPage />);
            await advance();
            await user.click(screen.getByRole("button", { name: empty ? B_OPEN : A_OPEN }));
            showHistoryStep(`?step=day&day=${day}&page=2`);
            const payment = screen.getByRole("button", { name: "결제 확인 완료" });
            if (!empty) await user.click(payment);
            await user.click(screen.getByRole("button", { name: "다음" }));
            await user.click(screen.getByRole("button", { name: "서명 그리기" }));
            await confirmDay(user);
            const original = submissionRequests(path)[0];
            expect(original.headers).toMatchObject({ "x-service-record-row-version": empty ? B_VERSION : A_VERSION });
            await advance(29_999);
            expect(screen.queryByText(/제출 결과를 확인하지 못했어요/)).not.toBeInTheDocument();
            await advance(1);
            expect(original.signal?.aborted).toBe(true);
            await act(async () => { post.resolve(json({}, 201)); });
            expect(reads).toHaveBeenCalledTimes(1);
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
            await confirmDay(user);
            expect(reads.mock.calls.length).toBeGreaterThanOrEqual(2);
            expect(requestCount(path)).toBe(outcome === "same draft" ? 2 : 1);
            if (outcome === "same draft") {
                expect(submissionRequests(path)[1]).toMatchObject({ body: original.body, headers: original.headers });
            } else if (outcome === "saved") {
                expect(screen.getByRole("button", { name: A_SUBMITTED })).toBeInTheDocument();
                expect(window.sessionStorage.getItem(QUOTA_KEY)).toBeNull();
            } else {
                expect(screen.getByRole("dialog", { name: ERROR_MODAL })).toBeInTheDocument();
                expect(window.sessionStorage.getItem(QUOTA_KEY)).toContain(reviewDate);
                if (empty) {
                    await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
                    await user.click(screen.getByRole("button", { name: "최신 기록 확인" }));
                    await user.click(screen.getByRole("button", { name: "최신 값 확인" }));
                    showHistoryStep("?step=day&day=14&page=0");
                    await user.click(screen.getByLabelText("서비스 제공일"));
                    const dateSheet = within(screen.getByRole("dialog", { name: "14회차 서비스 제공일" }));
                    await user.click(dateSheet.getByRole("button", { name: "2026.12.24(목)" }));
                    await user.click(dateSheet.getByRole("button", { name: "선택" }));
                    await user.type(screen.getByRole("spinbutton", { name: "식사" }), "2");
                    await user.type(screen.getByRole("spinbutton", { name: "간식" }), "1");
                    await user.click(screen.getByRole("button", { name: "다음" }));
                    for (const [name, value] of [
                        ["체온", "36.5"], ["모유수유 횟수", "1"], ["분유수유 횟수", "1"], ["분유수유 회당", "80"],
                    ]) {
                        await user.type(screen.getByRole("spinbutton", { name }), value);
                    }
                    await user.click(screen.getByRole("button", { name: "다음" }));
                    await user.click(screen.getByRole("button", { name: "결제 확인 완료" }));
                    await user.click(screen.getByRole("button", { name: "다음" }));
                    await user.click(screen.getByRole("button", { name: "서명 그리기" }));
                    await confirmDay(user);
                    expect(submissionRequests(path)).toHaveLength(2);
                    expect(submissionRequests(path)[1]).toMatchObject({
                        headers: { "x-service-record-row-version": FRESH_VERSION },
                        body: { serviceDate: "2026-12-24", paymentConfirmed: true },
                    });
                }
            }
        },
    );

    it.each([201, 400])("bounds a stalled POST body while using the received status (%s)", async (status) => {
        const read = deferResponse();
        const body = jest.fn(() => new Promise<never>(() => {}));
        const response = { ...json({}, status), json: body };
        const user = await submitFirstDay(() => read.promise, () => response);
        if (status === 201) {
            expect(body).not.toHaveBeenCalled();
            expect(requestCount("/context")).toBe(2);
            expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();
            await act(async () => { read.resolve(submittedOverview()); });
            expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        } else {
            expect(body).toHaveBeenCalledTimes(1);
            await advance(30_000);
            await user.click(within(screen.getByRole("dialog", { name: ERROR_MODAL })).getByRole("button", { name: "확인" }));
            expect(screen.getByRole("button", { name: "확인" })).toBeEnabled();
            expect(requestCount("/context")).toBe(1);
        }
        expect(requestCount("/sessions/1/submit")).toBe(1);
    });

    it("offers a read-only retry when a confirmed submit gets an incomplete 200 context", async () => {
        const user = await submitFirstDay(() => json({}));
        expect(requestCount("/sessions/1/submit")).toBe(1);
        expect(requestCount("/context")).toBe(2);
        const retry = expectLoadFailed(AFTER_WRITE);
        serve({ "/context": submittedOverview });
        await user.click(retry);
        await advance();
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        expect(requestCount("/sessions/1/submit")).toBe(1);
    });

    it("refreshes the overview when a first submit succeeds after Back", async () => {
        const submit = deferResponse();
        await submitFirstDay(submittedOverview, () => submit.promise);
        for (const step of ["?step=day&day=1&page=2", "?step=day&day=1&page=1", "?step=day&day=1&page=0", "?step=overview"]) {
            await goBackTo(step);
        }
        expect(screen.getByRole("button", { name: OPEN_DAY })).toBeInTheDocument();
        expect(requestCount("/context")).toBe(1);
        const draftKey = `daily-service-record-draft:${mockToken}`;
        expect(window.sessionStorage.getItem(draftKey)).not.toBeNull();

        await act(async () => { submit.resolve(json({ ok: true })); });

        expect(paths()).toEqual(["/link", "/context", "/sessions/1/submit", "/context"]);
        expect(window.location.search).toBe("?step=overview");
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(window.sessionStorage.getItem(draftKey)).toBeNull();
    });

    async function confirmDelete(reply: Reply, initial = SUBMITTED_CONTEXT, reload: Reply = () => json(TWO_DAY_CONTEXT)) {
        const context = jest.fn(reload).mockReturnValueOnce(json(initial));
        serve({ "/context": context, "/sessions/1": reply });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        const view = render(<><ServiceRecordPage /><Toaster /></>);
        await advance();
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        await user.click(screen.getByRole("button", { name: "기록 삭제" }));
        const dialog = screen.getByRole("dialog", { name: "1회차 기록을 삭제할까요?" });
        await user.click(within(dialog).getByRole("button", { name: "삭제" }));
        expect(requestCount("/sessions/1")).toBe(1);
        return { ...view, user };
    }

    it("refreshes the overview when a delete succeeds after Back", async () => {
        const deletion = deferResponse();
        await confirmDelete(() => deletion.promise);
        await goBackTo("?step=overview");
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        expect(requestCount("/context")).toBe(1);

        await act(async () => { deletion.resolve(json({ ok: true })); });

        expect(paths()).toEqual(["/link", "/context", "/sessions/1", "/context"]);
        expect(screen.getByRole("button", { name: OPEN_DAY })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: SUBMITTED_DAY })).not.toBeInTheDocument();
        expect(screen.queryByText("1회차 기록을 삭제했어요")).not.toBeInTheDocument();
    });

    it.each([
        ["submit", false],
        ["delete", false],
        ["delete", true],
    ] as const)("keeps another session's edits after a delayed %s (reload retry: %s)", async (operation, retry) => {
        const write = deferResponse();
        const read = deferResponse();
        const initial = { ...TWO_DAY_CONTEXT, totalSessions: 3, insertionMarker: "1", sessions: [INSERTED_DRAFT, SECOND_SESSION] };
        const savedFirst = operation === "submit" ? SUBMITTED_CONTEXT.sessions : [];
        const refreshed = { ...initial, sessions: [...savedFirst, SECOND_SESSION] };
        const reload = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(refreshed));
        if (retry) {
            reload.mockReturnValueOnce(json({}, 503)).mockReturnValueOnce(json({}, 503))
                .mockReturnValueOnce(json({}, 503)).mockReturnValueOnce(json({}, 503));
        } else {
            reload.mockReturnValueOnce(read.promise);
        }
        let user: ReturnType<typeof userEvent.setup>;
        if (operation === "submit") {
            user = await submitFirstDay(reload, () => write.promise, initial);
            for (const step of ["?step=day&day=1&page=2", "?step=day&day=1&page=1", "?step=day&day=1&page=0"]) {
                await goBackTo(step);
            }
        } else {
            ({ user } = await confirmDelete(
                () => write.promise,
                { ...initial, sessions: [...SUBMITTED_CONTEXT.sessions, SECOND_SESSION] },
                reload,
            ));
        }
        await goBackTo("?step=overview");
        await user.click(screen.getByRole("button", { name: SECOND_DAY }));
        await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
        const notes = screen.getByRole("textbox", { name: /특이사항/ });
        fireEvent.change(notes, { target: { value: "다른 회차에 새로 작성한 메모" } });
        const historyEntry = window.location.search;
        let latestNotes = "다른 회차에 새로 작성한 메모";

        await act(async () => { write.resolve(json({ ok: true })); });
        if (retry) {
            await advance(7000);
            await user.click(expectLoadFailed(AFTER_WRITE));
            await advance();
        } else {
            expect(requestCount("/context")).toBe(2);
            latestNotes += "와 새로고침 중 추가한 메모";
            fireEvent.change(notes, { target: { value: latestNotes } });
            expect(notes).toHaveValue(latestNotes);
            await goBackTo("?step=day&day=2&page=3");
            expect(screen.getByText(latestNotes)).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();
            await act(async () => { read.resolve(json(refreshed)); });
            expect(window.location.search).toBe("?step=day&day=2&page=3");
            expect(screen.getByText(latestNotes)).toBeInTheDocument();
            window.history.forward();
            await advance(10);
            expect(window.location.search).toBe(historyEntry);
        }

        expect(requestCount("/context")).toBe(retry ? 6 : 2);
        expect(window.location.search).toBe(historyEntry);
        expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue(latestNotes);
        await user.click(screen.getByRole("button", { name: "저장" }));
        expect(screen.getByText("2회차 기록 수정")).toBeInTheDocument();
        expect(screen.getByText(latestNotes)).toBeInTheDocument();
        for (const step of [historyEntry, "?step=day&day=2&page=3", "?step=overview"]) {
            await goBackTo(step);
        }
        expect(screen.getByRole("button", { name: operation === "submit" ? SUBMITTED_DAY : OPEN_DAY })).toBeInTheDocument();
    });

    it.each([false, true])("locks a reopened signed record until refresh and then saves fresh edits (edit notes again: %s)", async (editNotesAgain) => {
        const read = deferResponse();
        const record = {
            ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one", caseSessionIndex: 1,
            etcService: "기존 기타 서비스", paymentConfirmed: true, momApproval: "approved", rowVersion: A_VERSION,
        };
        const initial = { ...SUBMITTED_CONTEXT, insertionMarker: "1", sessionWriteVersion: 1, sessions: [record] };
        const savedNotes = "첫 번째 수정에서 저장한 메모";
        const saved = { ...record, notes: savedNotes, rowVersion: FRESH_VERSION };
        const refreshed = { ...initial, sessions: [saved] };
        const context = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(refreshed))
            .mockReturnValueOnce(json(initial)).mockReturnValueOnce(read.promise);
        const submit = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(saved, 201));
        serve({ "/context": context, "/sessions/1/submit": submit });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();

        async function openServiceFields() {
            await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
            await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
        }

        async function saveServiceFields() {
            await user.click(screen.getByRole("button", { name: "저장" }));
            await user.click(screen.getByRole("button", { name: "확인" }));
            const confirmation = screen.getByRole("dialog", { name: "제출하시겠어요?" });
            await user.click(within(confirmation).getByRole("button", { name: "확인" }));
            await advance();
        }

        await openServiceFields();
        fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: savedNotes } });
        await saveServiceFields();
        expect(requestCount("/context")).toBe(2);
        expect(submit).toHaveBeenCalledTimes(1);
        expect(JSON.parse(String(submit.mock.calls[0][0]?.body))).toHaveProperty("notes", savedNotes);
        expect(submit.mock.calls[0][0]?.headers).toMatchObject({ "x-service-record-row-version": A_VERSION });

        for (const step of ["?step=day&day=1&page=2", "?step=day&day=1&page=3", "?step=overview"]) {
            await goBackTo(step);
        }
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        expect(screen.queryByRole("button", { name: "서비스 기록 수정" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "기록 삭제" })).toBeDisabled();
        expect(screen.getByText(savedNotes)).toBeInTheDocument();
        await act(async () => { read.resolve(json(refreshed)); });
        await openServiceFields();
        expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue(savedNotes);
        const details = "다시 열고 수정한 기타 서비스";
        const nextNotes = editNotesAgain ? SERVER_NOTES : savedNotes;
        fireEvent.change(screen.getByRole("textbox", { name: /기타 서비스/ }), { target: { value: details } });
        if (editNotesAgain) {
            const notes = screen.getByRole("textbox", { name: /특이사항/ });
            fireEvent.change(notes, { target: { value: "다시 열고 수정한 메모" } });
            fireEvent.change(notes, { target: { value: nextNotes } });
        }

        await saveServiceFields();
        expect(submit).toHaveBeenCalledTimes(2);
        expect(submit.mock.calls[1][0]?.headers).toMatchObject({ "x-service-record-row-version": FRESH_VERSION });
        expect(JSON.parse(String(submit.mock.calls[1][0]?.body))).toEqual({
            serviceDate: record.serviceDate,
            answers: { etcService: details, notes: nextNotes, paymentConfirmed: true },
            etcService: details,
            notes: nextNotes,
            paymentConfirmed: true,
            momApproval: "approved",
        });
    });

    it.each([false, true])("restores a signed edit on Forward after Back to overview (reload settled: %s)", async (settleBeforeForward) => {
        const deletion = deferResponse();
        const read = deferResponse();
        const initial = { ...TWO_DAY_CONTEXT, totalSessions: 3, insertionMarker: "1", sessions: [...SUBMITTED_CONTEXT.sessions, SECOND_SESSION] };
        const refreshed = { ...initial, sessions: [SECOND_SESSION] };
        const { user } = await confirmDelete(() => deletion.promise, initial, () => read.promise);
        await goBackTo("?step=overview");
        await user.click(screen.getByRole("button", { name: SECOND_DAY }));
        await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
        const editPage = window.location.search;
        await act(async () => { deletion.resolve(json({ ok: true })); });
        expect(requestCount("/context")).toBe(2);
        const notes = "삭제 후 새로고침 중 작성한 두 번째 회차 메모";
        fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notes } });
        await goBackTo("?step=day&day=2&page=3");
        await goBackTo("?step=overview");
        if (settleBeforeForward) await act(async () => { read.resolve(json(refreshed)); });

        window.history.forward();
        await advance(10);
        expect(screen.getByText(notes)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "확인" })).toHaveProperty("disabled", !settleBeforeForward);
        window.history.forward();
        await advance(10);
        expect(window.location.search).toBe(editPage);
        expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue(notes);
        if (!settleBeforeForward) await act(async () => { read.resolve(json(refreshed)); });
        expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue(notes);
        expect(requestCount("/sessions/2/submit")).toBe(0);
    });

    it.each([true, false])("locks first-submission notes before and after the POST result (Back before result: %s)", async (backBeforeResult) => {
        const submit = deferResponse();
        const read = deferResponse();
        const initial = { ...TWO_DAY_CONTEXT, insertionMarker: "1" };
        const saved = { ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one" };
        const user = await submitFirstDay(() => read.promise, () => submit.promise, initial);
        const notesPage = "?step=day&day=1&page=2";
        const draftKey = `daily-service-record-draft:${mockToken}:1`;
        const signedKey = `daily-service-record-signed-draft:${mockToken}:case-one:record-one`;
        const attemptedNotes = "제출이 진행되는 동안 입력한 메모";
        function assertNotesLocked() {
            const notes = screen.getByRole("textbox", { name: /특이사항/ });
            expect(notes).toBeDisabled();
            fireEvent.change(notes, { target: { value: attemptedNotes } });
            expect(notes).toHaveValue("");
            expect(window.sessionStorage.getItem(draftKey) ?? "").not.toContain(attemptedNotes);
            expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
        }
        if (backBeforeResult) {
            await goBackTo(notesPage);
            assertNotesLocked();
        }
        await act(async () => { submit.resolve(json(saved, 201)); });
        expect(requestCount("/context")).toBe(2);
        if (!backBeforeResult) await goBackTo(notesPage);
        assertNotesLocked();
        expect(window.sessionStorage.getItem(draftKey)).toBeNull();
        expect(window.sessionStorage.getItem(signedKey)).toBeNull();

        await act(async () => { read.resolve(json({ ...initial, sessions: [saved] })); });
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
        expect(screen.queryByText(attemptedNotes)).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
        expect(requestCount("/sessions/1/submit")).toBe(1);
    });

    it.each(["same row", "retry", "cancelled read", "replacement row", "new marker"] as const)(
        "reopens a first submission locked through its context reload (%s)",
        async (outcome) => {
            const submit = deferResponse();
            const read = deferResponse();
            const marker = "1";
            const saved = {
                ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one",
                paymentConfirmed: true, momApproval: "approved", etcService: null,
            };
            const replacement = { ...saved, id: "replacement", clientSignature: "replacement-signature" };
            const refreshed = {
                ...SUBMITTED_CONTEXT,
                sessions: [outcome === "replacement row" || outcome === "new marker" ? replacement : saved],
                insertionMarker: outcome === "new marker" ? "2" : marker,
            };
            const reload = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(refreshed)).mockReturnValueOnce(read.promise);
            if (outcome === "retry") {
                reload.mockReturnValueOnce(json({}, 503)).mockReturnValueOnce(json({}, 503)).mockReturnValueOnce(json({}, 503));
            }
            const user = await submitFirstDay(reload, () => submit.promise, { ...TWO_DAY_CONTEXT, insertionMarker: marker });
            const slotKey = `daily-service-record-draft:${mockToken}:${marker}`;
            const signedKey = `daily-service-record-signed-draft:${mockToken}:case-one:record-one`;
            const dayPages = [0, 1, 2].map((page) => `?step=day&day=1&page=${page}`);

            await goBackTo(dayPages[2]);
            const notes = screen.getByRole("textbox", { name: /특이사항/ });
            fireEvent.change(notes, { target: { value: "제출 응답 전 입력 시도" } });
            expect(notes).toHaveValue("");
            await act(async () => { submit.resolve(json(saved, 201)); });
            expect(requestCount("/context")).toBe(2);

            for (const page of [dayPages[1], dayPages[0], "?step=overview"]) await goBackTo(page);
            for (const page of dayPages) {
                window.history.forward();
                await advance(10);
                expect(window.location.search).toBe(page);
            }
            const services = screen.getByRole("textbox", { name: /기타 서비스/ });
            expect(services).toBeDisabled();
            fireEvent.change(services, { target: { value: "다시 연 뒤 입력 시도" } });
            expect(services).toHaveValue("");
            expect(screen.getByRole("button", { name: "결제 확인 완료" })).toBeDisabled();
            expect(window.sessionStorage.getItem(slotKey)).toBeNull();
            expect(window.sessionStorage.getItem(signedKey)).toBeNull();

            if (outcome === "cancelled read") {
                cleanup();
                render(<ServiceRecordPage />);
                await advance();
                await act(async () => { read.resolve(json({ ...refreshed, sessions: [replacement] })); });
            } else {
                await act(async () => { read.resolve(outcome === "retry" ? json({}, 503) : json(refreshed)); });
            }
            if (outcome === "retry") {
                await advance(7000);
                await goBackTo(dayPages[1]);
                expect(requestCount("/sessions/1/submit")).toBe(1);
                await user.click(expectLoadFailed(AFTER_WRITE));
                await advance();
            }
            if (outcome === "new marker") await user.click(screen.getByRole("button", { name: "확인" }));
            await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
            expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
            expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
            expect(screen.getByRole("group", { name: /결제 확인/ })).toHaveTextContent("확인 완료");
            expect(screen.getByText("2026.12.01(화)")).toBeInTheDocument();
            expect(requestCount("/sessions/1/submit")).toBe(1);
        },
    );

    it.each(["empty", "changed marker", "changed case", "occupied"] as const)(
        "cannot edit a row awaiting delete or transfer its input after the reload (%s)",
        async (target) => {
            const deletion = deferResponse();
            const read = deferResponse();
            const record = {
                ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one",
                answers: { meals_meal: 9 }, etcService: "삭제한 기록의 기존 입력", paymentConfirmed: true, momApproval: "approved",
            };
            const initial = { ...SUBMITTED_CONTEXT, insertionMarker: "1", sessions: [record] };
            const { user } = await confirmDelete(() => deletion.promise, initial, () => read.promise);
            await goBackTo("?step=overview");
            await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
            expect(screen.queryByRole("button", { name: "서비스 기록 수정" })).not.toBeInTheDocument();
            expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "기록 삭제" })).toBeDisabled();

            await act(async () => { deletion.resolve(json({ ok: true })); });
            expect(requestCount("/context")).toBe(2);
            expect(screen.queryByRole("button", { name: "서비스 기록 수정" })).not.toBeInTheDocument();
            const marker = target === "changed marker" ? "2" : "1";
            const reload = {
                ...TWO_DAY_CONTEXT,
                insertionMarker: marker,
                sessions: target === "occupied" ? [{
                    ...INSERTED_DRAFT, notes: null, serviceRecordCaseId: record.serviceRecordCaseId, id: "new-row",
                }] : target === "changed case" ? [{ ...SECOND_SESSION, serviceRecordCaseId: "case-two" }] : [],
            };
            await act(async () => { read.resolve(json(reload)); });
            if (target === "changed marker") await user.click(screen.getByRole("button", { name: "확인" }));
            await user.click(screen.getByRole("button", { name: OPEN_DAY }));
            window.history.pushState(window.history.state, "", "?step=day&day=1&page=2");
            fireEvent.popState(window);
            expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue("");
            expect(screen.getByRole("textbox", { name: /기타 서비스/ })).toHaveValue("");
            expect(screen.getByRole("button", { name: "결제 확인 완료" })).toHaveAttribute("aria-pressed", "false");
            expect(window.sessionStorage.getItem(`daily-service-record-signed-draft:${mockToken}:case-one:record-one`)).toBeNull();
            expect(requestCount("/sessions/1")).toBe(1);
        },
    );

    it("allows explicit draft recovery on another session while the post-delete reload waits", async () => {
        const deletion = deferResponse();
        const read = deferResponse();
        const notes = "이어서 작성할 두 번째 회차 메모";
        const initial = { ...TWO_DAY_CONTEXT, insertionMarker: "1", sessions: [...SUBMITTED_CONTEXT.sessions, SECOND_SESSION] };
        window.sessionStorage.setItem(`daily-service-record-draft:${mockToken}:1`, JSON.stringify({
            drafts: { 2: { pageIdx: 3, draft: { notes }, revision: 1, recoverable: true } },
        }));
        const { user } = await confirmDelete(() => deletion.promise, initial, () => read.promise);
        await act(async () => { deletion.resolve(json({ ok: true })); });
        expect(requestCount("/context")).toBe(2);
        await goBackTo("?step=overview");
        await user.click(screen.getByRole("button", { name: SECOND_DAY }));
        const recovery = screen.getByRole("dialog", { name: "이어서 작성할까요?" });
        await user.click(within(recovery).getByRole("button", { name: "이어서 작성" }));
        expect(screen.getByText(notes)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();

        await act(async () => { read.resolve(json({ ...initial, sessions: [SECOND_SESSION] })); });

        expect(window.location.search).toBe("?step=day&day=2&page=3");
        expect(screen.getByText(notes)).toBeInTheDocument();
        expect(screen.queryByText("1회차 기록을 삭제했어요")).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/sessions/1", "/context"]);
    });

    it("keeps an existing slot draft under its original marker when the post-delete reload reveals an insertion", async () => {
        const deletion = deferResponse();
        const read = deferResponse();
        const notes = "회차 번호가 바뀌기 전에 쓴 메모";
        const draftKey = `daily-service-record-draft:${mockToken}`;
        window.sessionStorage.setItem(draftKey, JSON.stringify({ drafts: { 2: { draft: { notes }, pageIdx: 2 } } }));
        const { user } = await confirmDelete(() => deletion.promise, SUBMITTED_CONTEXT, () => read.promise);
        await act(async () => { deletion.resolve(json({ ok: true })); });
        expect(requestCount("/context")).toBe(2);
        await goBackTo("?step=overview");
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        await user.click(screen.getByRole("button", { name: "기록 삭제" }));
        expect(screen.queryByRole("dialog", { name: "1회차 기록을 삭제할까요?" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "서비스 기록 수정" })).not.toBeInTheDocument();
        expect(window.sessionStorage.getItem(draftKey)).toContain(notes);
        const oldEntry = window.history.state;
        const oldUrl = window.location.href;

        await act(async () => {
            read.resolve(json({ ...TWO_DAY_CONTEXT, insertionMarker: "1", sessions: [INSERTED_DRAFT, SECOND_SESSION] }));
        });

        const notification = screen.getByRole("dialog", { name: ERROR_MODAL });
        await user.click(within(notification).getByRole("button", { name: "확인" }));
        expect(window.location.search).toBe("?step=overview");
        window.history.pushState(oldEntry, "", oldUrl);
        act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: oldEntry })); });
        expect(window.location.search).toBe("?step=overview");
        await user.click(screen.getByRole("button", { name: OPEN_DAY }));
        expect(screen.queryByText(notes)).not.toBeInTheDocument();
        expect(window.sessionStorage.getItem(draftKey)).toContain(notes);
        expect(window.sessionStorage.getItem(`${draftKey}:1`)).not.toContain(notes);
        expect(requestCount("/sessions/1")).toBe(1);
        expect(requestCount("/sessions/1/submit")).toBe(0);
    });

    it("ignores a failed delete response after Back retires its confirmation", async () => {
        const deletion = deferResponse();
        await confirmDelete(() => deletion.promise);
        await goBackTo("?step=overview");

        await act(async () => { deletion.resolve(json({}, 500)); });

        expect(requestCount("/context")).toBe(1);
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("keeps the overview from a new insertion marker when an earlier delete reply arrives", async () => {
        const deletion = deferResponse();
        const { user } = await confirmDelete(() => deletion.promise);
        await goBackTo("?step=overview");
        const inserted = {
            ...TWO_DAY_CONTEXT,
            insertionMarker: "1",
            sessions: [{ ...SUBMITTED_CONTEXT.sessions[0], sessionIndex: 2 }],
        };
        const context = jest.fn(() => json(TWO_DAY_CONTEXT)).mockReturnValueOnce(json(inserted));
        serve({ "/context": context });
        act(() => { window.dispatchEvent(new Event("focus")); });
        await advance();
        const notification = screen.getByRole("dialog", { name: ERROR_MODAL });
        await user.click(within(notification).getByRole("button", { name: "확인" }));
        const movedDay = /(?:^|\s)2\s*제출완료$/;
        expect(screen.getByRole("button", { name: movedDay })).toBeInTheDocument();

        await act(async () => { deletion.resolve(json({ ok: true })); });

        expect(context).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("button", { name: movedDay })).toBeInTheDocument();
        expect(screen.queryByText("1회차 기록을 삭제했어요")).not.toBeInTheDocument();
    });

    it("keeps the new case overview when a response arrives for the previous token", async () => {
        const deletion = deferResponse();
        const view = await confirmDelete(() => deletion.promise);
        mockToken = "other-case-token";
        window.history.replaceState(null, "", `/service-record/${mockToken}`);
        const context = jest.fn(submittedOverview);
        serve({ "/context": context });
        view.rerender(<><ServiceRecordPage /><Toaster /></>);
        await advance();
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        const requestTotal = fetchMock.mock.calls.length;

        await act(async () => { deletion.resolve(json({ ok: true })); });

        expect(fetchMock).toHaveBeenCalledTimes(requestTotal);
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        expect(screen.queryByText("1회차 기록을 삭제했어요")).not.toBeInTheDocument();
    });

    it("ignores an edit success toast action after a marker refresh", async () => {
        serve({ "/context": submittedOverview, "/sessions/1/submit": () => json({ ok: true }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<><ServiceRecordPage /><Toaster /></>);
        await advance();
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        await user.click(screen.getByRole("button", { name: "확인" }));
        const confirmation = screen.getByRole("dialog", { name: "제출하시겠어요?" });
        await user.click(within(confirmation).getByRole("button", { name: "확인" }));
        await advance();
        expect(screen.getByRole("button", { name: "기록 보기" })).toBeInTheDocument();

        serve({ "/context": () => json({ ...SUBMITTED_CONTEXT, insertionMarker: "1" }) });
        act(() => { window.dispatchEvent(new Event("focus")); });
        await advance();
        const notification = screen.getByRole("dialog", { name: ERROR_MODAL });
        await user.click(within(notification).getByRole("button", { name: "확인" }));
        await user.click(screen.getByRole("button", { name: "기록 보기" }));

        expect(window.location.search).toBe("?step=overview");
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
    });

    it("ignores browser history after a first day submit until retry loads the fresh record", async () => {
        const user = await submitFirstDay(() => json({}, 503));
        await advance(7000);

        const writeRequests = ["/link", "/context", "/sessions/1/submit", ...Array(4).fill("/context")];
        expect(paths()).toEqual(writeRequests);
        await goBackTo("?step=day&day=1&page=2");
        expectLoadFailed(AFTER_WRITE);
        expect(screen.queryByLabelText("특이사항 (필요 시 기재)")).not.toBeInTheDocument();
        expect(paths()).toEqual(writeRequests);

        serve({ "/context": noAnswer });
        await user.click(expectLoadFailed(AFTER_WRITE));
        window.history.forward();
        await advance(10);
        expect(window.location.search).toBe("?step=day&day=1&page=3");
        expectLoading();
        await advance(7000);
        await goBackTo("?step=day&day=1&page=2");
        expectLoadFailed(AFTER_WRITE);

        serve({ "/context": submittedOverview });
        await user.click(expectLoadFailed(AFTER_WRITE));
        await advance();
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        await goBackTo("?step=day&day=1&page=2");
        expect(screen.getByLabelText("특이사항 (필요 시 기재)")).toHaveValue(SERVER_NOTES);
        expect(screen.getByRole("button", { name: "저장" })).toBeInTheDocument();
        expect(requestCount("/sessions/1/submit")).toBe(1);
    });

    it("ignores browser back to phone after a header save exhausts its reload", async () => {
        const context = jest.fn(() => json({}, 503))
            .mockReturnValueOnce(json({}, 401))
            .mockReturnValueOnce(json({ ...CONTEXT, header: null }));
        serve({ "/context": context, "/verify": () => json({ ok: true }), "/header": () => json({ ok: true }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        expect(window.location.search).toBe("?step=phone");
        await verifyPhone(user);
        await dismissServiceRecordGuide(user);
        for (const [label, value] of headerFields) await user.type(screen.getByLabelText(label), value);
        await user.click(screen.getByRole("button", { name: "다음" }));
        await advance(7000);
        expectLoadFailed(AFTER_WRITE);

        await goBackTo("?step=phone");
        expectLoadFailed(AFTER_WRITE);
        expect(screen.queryByLabelText("휴대폰 번호")).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/verify", "/context", "/header", ...Array(4).fill("/context")]);

        serve({ "/link": () => json({ valid: false }, 410) });
        await user.click(expectLoadFailed(AFTER_WRITE));
        await advance();
        expect(screen.getByText(INVALID)).toBeInTheDocument();
        window.history.forward();
        await advance(10);
        expect(window.location.search).toBe("?step=service");
        expect(screen.getByText(INVALID)).toBeInTheDocument();
    });

    it("ignores browser back to overview after a day delete exhausts its reload", async () => {
        const context = jest.fn(noAnswer).mockResolvedValueOnce(submittedOverview());
        serve({ "/context": context, "/sessions/1": () => json({ ok: true }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        await user.click(screen.getByRole("button", { name: "기록 삭제" }));
        const dialog = screen.getByRole("dialog", { name: "1회차 기록을 삭제할까요?" });
        await user.click(within(dialog).getByRole("button", { name: "삭제" }));
        await advance(7000);
        expectLoadFailed(AFTER_WRITE);

        await goBackTo("?step=overview");
        expectLoadFailed(AFTER_WRITE);
        expect(screen.queryByRole("button", { name: SUBMITTED_DAY })).not.toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/sessions/1", ...Array(4).fill("/context")]);
        expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("DELETE");
    });

    it("honors browser back while a post-submit reload waits and reconciles the submitted day", async () => {
        const reload = jest.fn(submittedOverview).mockReturnValueOnce(json({}, 503));
        await submitFirstDay(reload);
        const reviewStep = /기록 내용 확인 \(4\/4\)/;
        expect(screen.getByText(reviewStep)).toHaveTextContent("1회차");
        expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();
        const initialRequests = ["/link", "/context", "/sessions/1/submit", "/context"];
        expect(paths()).toEqual(initialRequests);

        await goBackTo("?step=day&day=1&page=2");
        expect(screen.getByRole("textbox", { name: /특이사항/ })).toBeInTheDocument();
        expect(screen.queryByText(reviewStep)).not.toBeInTheDocument();
        expect(paths()).toEqual(initialRequests);
        await advance(990);
        expect(paths()).toEqual([...initialRequests, "/context"]);
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
    });

    it("does not start a background refresh while a post-submit reload waits", async () => {
        const reload = jest.fn(submittedOverview).mockReturnValueOnce(json({}, 503));
        await submitFirstDay(reload);
        const requests = ["/link", "/context", "/sessions/1/submit", "/context"];
        act(() => { window.dispatchEvent(new Event("focus")); });
        await advance(500);
        expect(paths()).toEqual(requests);

        await goBackTo("?step=day&day=1&page=2");
        expect(screen.getByRole("textbox", { name: /특이사항/ })).toBeInTheDocument();
        await advance(490);
        expect(paths()).toEqual([...requests, "/context"]);
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();

        // The fresh copy has committed, so background refreshes work again.
        act(() => { window.dispatchEvent(new Event("focus")); });
        await advance();
        expect(paths()).toEqual([...requests, "/context", "/context"]);
    });

    it("stops retrying and stays unavailable if the link closes while a post-delete reload waits", async () => {
        const closesAt = new Date(Date.now() + 60_000).toISOString();
        const context = jest.fn(noAnswer).mockResolvedValueOnce(json({
            ...TWO_DAY_CONTEXT,
            termination: { day: "2026-12-03", closesAt },
            sessions: [{ sessionIndex: 1, locked: true, serviceDate: "2026-12-01", clientSignature: "fake-signature" }],
        }));
        const link = jest.fn<ReturnType<Reply>, []>(() => json({ valid: false })).mockImplementationOnce(validLink);
        serve({ "/link": link, "/context": context, "/sessions/1": () => json({ ok: true }) });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        await user.click(screen.getByRole("button", { name: "기록 삭제" }));
        await advance(Date.parse(closesAt) - Date.now() - 2000);
        const dialog = screen.getByRole("dialog", { name: "1회차 기록을 삭제할까요?" });
        await user.click(within(dialog).getByRole("button", { name: "삭제" }));
        await advance(2000);

        expect(screen.getByText(INVALID)).toBeInTheDocument();
        const requests = paths();
        expect(requests.filter((path) => path === "/link")).toHaveLength(2);
        await advance(30_000);
        expect(screen.getByText(INVALID)).toBeInTheDocument();
        expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
        expect(paths()).toEqual(requests);
    });

    it("restores an earlier step from fresh context after the first post-submit read succeeds", async () => {
        await submitFirstDay(submittedOverview);
        expect(screen.getByRole("button", { name: SUBMITTED_DAY })).toBeInTheDocument();
        await goBackTo("?step=day&day=1&page=3");
        expect(screen.getByText("1회차 기록 수정")).toBeInTheDocument();
        expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
        expect(paths()).toEqual(["/link", "/context", "/sessions/1/submit", "/context"]);
    });
});
