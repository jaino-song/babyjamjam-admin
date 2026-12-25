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

    it.each([false, true])("saves a reopened signed record with fresh values and new edits (notes edited again: %s)", async (editNotesAgain) => {
        const read = deferResponse();
        const record = {
            ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one", caseSessionIndex: 1,
            etcService: "기존 기타 서비스", paymentConfirmed: true, momApproval: "approved",
        };
        const initial = { ...SUBMITTED_CONTEXT, insertionMarker: "1", sessions: [record] };
        const savedNotes = "첫 번째 수정에서 저장한 메모";
        const saved = { ...record, notes: savedNotes };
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

        for (const step of ["?step=day&day=1&page=2", "?step=day&day=1&page=3", "?step=overview"]) {
            await goBackTo(step);
        }
        await openServiceFields();
        const details = "다시 열고 수정한 기타 서비스";
        const nextNotes = editNotesAgain ? SERVER_NOTES : savedNotes;
        fireEvent.change(screen.getByRole("textbox", { name: /기타 서비스/ }), { target: { value: details } });
        if (editNotesAgain) {
            const notes = screen.getByRole("textbox", { name: /특이사항/ });
            fireEvent.change(notes, { target: { value: "다시 열고 수정한 메모" } });
            fireEvent.change(notes, { target: { value: nextNotes } });
        }

        await act(async () => { read.resolve(json(refreshed)); });
        await saveServiceFields();
        expect(submit).toHaveBeenCalledTimes(2);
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

    it.each([true, false])("recovers same-session notes added during the submit reload (edited before response: %s)", async (editBeforeResponse) => {
        const submit = deferResponse();
        const read = deferResponse();
        const marker = "1";
        const initial = { ...TWO_DAY_CONTEXT, insertionMarker: marker };
        const saved = { ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one", caseSessionIndex: 1 };
        const refreshed = { ...SUBMITTED_CONTEXT, sessions: [saved], insertionMarker: marker };
        const reload = jest.fn<ReturnType<Reply>, Parameters<Reply>>(() => json(refreshed)).mockReturnValueOnce(read.promise);
        const user = await submitFirstDay(reload, () => submit.promise, initial);
        const notesPage = "?step=day&day=1&page=2";
        const draftKey = `daily-service-record-draft:${mockToken}:${marker}`;
        const signedKey = `daily-service-record-signed-draft:${mockToken}:case-one:record-one`;
        if (editBeforeResponse) {
            await goBackTo(notesPage);
            const notes = "제출 응답 전에 작성한 메모";
            fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notes } });
            expect(window.sessionStorage.getItem(draftKey)).toContain(notes);
        }
        await act(async () => { submit.resolve(json(saved, 201)); });
        expect(requestCount("/context")).toBe(2);
        if (!editBeforeResponse) {
            expect(window.sessionStorage.getItem(draftKey)).toBeNull();
            await goBackTo(notesPage);
            expect(window.sessionStorage.getItem(draftKey)).toBeNull();
        }
        const newNotes = "제출 요청 후에 추가한 메모";
        fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: newNotes } });
        expect(window.sessionStorage.getItem(signedKey)).toContain(newNotes);
        expect(window.sessionStorage.getItem(`daily-service-record-draft:${mockToken}`)).toBeNull();
        const request = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/sessions/1/submit"))?.[1];
        expect(request?.body).not.toContain(newNotes);
        await user.click(screen.getByRole("button", { name: "다음" }));
        expect(screen.getByText(newNotes)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();
        expect(requestCount("/sessions/1/submit")).toBe(1);

        await act(async () => { read.resolve(json(refreshed)); });

        expect(window.sessionStorage.getItem(signedKey)).toContain(newNotes);
        expect(window.sessionStorage.getItem(draftKey)).toBeNull();
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        let recovery = screen.getByRole("dialog", { name: "이어서 작성할까요?" });
        expect(screen.queryByText(newNotes)).not.toBeInTheDocument();
        await user.click(within(recovery).getByRole("button", { name: "취소" }));
        expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
        await goBackTo("?step=overview");
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        recovery = screen.getByRole("dialog", { name: "이어서 작성할까요?" });
        await user.click(within(recovery).getByRole("button", { name: "이어서 작성" }));
        expect(screen.getByText(newNotes)).toBeInTheDocument();
        expect(requestCount("/sessions/1/submit")).toBe(1);
        await user.click(screen.getByRole("button", { name: "확인" }));
        const confirmation = screen.getByRole("dialog", { name: "제출하시겠어요?" });
        await user.click(within(confirmation).getByRole("button", { name: "확인" }));
        const requests = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/sessions/1/submit"));
        expect(requests).toHaveLength(2);
        expect(JSON.parse(String(requests[1][1]?.body))).toMatchObject({ notes: newNotes });
        expect(JSON.parse(String(requests[1][1]?.body))).not.toHaveProperty("clientSignature");
        expect(window.sessionStorage.getItem(signedKey)).toBeNull();
    });

    it.each(["same row", "retry", "cancelled read", "replacement row", "new marker"] as const)(
        "reopens a first submission with its latest draft while the context reload waits (%s)",
        async (outcome) => {
            const submit = deferResponse();
            const read = deferResponse();
            const marker = "1";
            const saved = {
                ...SUBMITTED_CONTEXT.sessions[0], id: "record-one", serviceRecordCaseId: "case-one", caseSessionIndex: 1,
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
            const notes = "제출 응답 전에 작성한 메모";
            const etcService = "다시 열고 작성한 기타 서비스";

            await goBackTo(dayPages[2]);
            fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notes } });
            await act(async () => { submit.resolve(json(saved, 201)); });
            expect(requestCount("/context")).toBe(2);
            expect(window.sessionStorage.getItem(slotKey)).toBeNull();

            async function reopenNotesPage() {
                for (const page of [dayPages[1], dayPages[0], "?step=overview"]) await goBackTo(page);
                for (const page of dayPages) {
                    window.history.forward();
                    await advance(10);
                    expect(window.location.search).toBe(page);
                }
                expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue(notes);
                expect(screen.getByText("1회차 · 2026.12.01")).toBeInTheDocument();
                expect(screen.getByRole("button", { name: "결제 확인 완료" })).toHaveAttribute("aria-pressed", "true");
            }

            await reopenNotesPage();
            fireEvent.change(screen.getByRole("textbox", { name: /기타 서비스/ }), { target: { value: etcService } });
            await reopenNotesPage();
            expect(screen.getByRole("textbox", { name: /기타 서비스/ })).toHaveValue(etcService);
            expect(JSON.parse(window.sessionStorage.getItem(signedKey) ?? "null")).toEqual({
                marker, revision: expect.any(Number), draft: { notes, etcService },
            });
            expect(window.sessionStorage.getItem(slotKey)).toBeNull();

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
                await user.click(expectLoadFailed(AFTER_WRITE));
                await advance();
            }
            if (outcome === "new marker") await user.click(screen.getByRole("button", { name: "확인" }));
            await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));

            if (outcome === "replacement row" || outcome === "new marker") {
                expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
                expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
                expect(screen.queryByText(notes)).not.toBeInTheDocument();
                expect(screen.queryByText(etcService)).not.toBeInTheDocument();
            } else {
                let recovery = screen.getByRole("dialog", { name: "이어서 작성할까요?" });
                await user.click(within(recovery).getByRole("button", { name: "취소" }));
                expect(screen.getByText(SERVER_NOTES)).toBeInTheDocument();
                await goBackTo("?step=overview");
                await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
                recovery = screen.getByRole("dialog", { name: "이어서 작성할까요?" });
                await user.click(within(recovery).getByRole("button", { name: "이어서 작성" }));
                expect(screen.getByText(notes)).toBeInTheDocument();
                expect(screen.getByText(etcService)).toBeInTheDocument();
                expect(screen.getByRole("group", { name: /결제 확인/ })).toHaveTextContent("확인 완료");
                expect(screen.getByText("2026.12.01(화)")).toBeInTheDocument();
            }
            expect(requestCount("/sessions/1/submit")).toBe(1);
        },
    );

    it.each(["empty", "changed marker", "changed case", "occupied"] as const)(
        "recovers a newer signed edit after a delayed delete only in the original empty slot (%s)",
        async (target) => {
            const deletion = deferResponse();
            const read = deferResponse();
            const record = {
                ...SUBMITTED_CONTEXT.sessions[0],
                id: "ad82088d-a3f6-4e3b-a2b7-30b8e5bd0ffd",
                serviceRecordCaseId: "027d5a0a-b12a-4ab5-849d-ce18ad644189",
                answers: { meal: 9 },
                etcService: "삭제한 기록의 기존 입력",
                paymentConfirmed: true,
                momApproval: "approved",
            };
            const initial = { ...SUBMITTED_CONTEXT, insertionMarker: "1", sessions: [record] };
            const { user } = await confirmDelete(() => deletion.promise, initial, () => read.promise);
            await goBackTo("?step=overview");
            await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
            await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
            const notesBefore = "삭제 요청 후에 다시 작성한 메모";
            const etcService = "삭제 요청 후에 새로 쓴 기타 서비스";
            fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notesBefore } });
            fireEvent.change(screen.getByRole("textbox", { name: /기타 서비스/ }), { target: { value: etcService } });

            await act(async () => { deletion.resolve(json({ ok: true })); });
            expect(requestCount("/context")).toBe(2);
            const notes = `${notesBefore}와 새로고침 중 추가한 메모`;
            fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notes } });
            const signedKey = `daily-service-record-signed-draft:${mockToken}:${record.serviceRecordCaseId}:${record.id}`;
            expect(window.sessionStorage.getItem(signedKey)).toContain(notes);
            const marker = target === "changed marker" ? "2" : "1";
            const reload = {
                ...TWO_DAY_CONTEXT,
                insertionMarker: marker,
                sessions: target === "occupied" ? [{
                    ...INSERTED_DRAFT, notes: null, serviceRecordCaseId: record.serviceRecordCaseId, id: "new-row",
                }] : target === "changed case" ? [SECOND_SESSION] : [],
            };
            await act(async () => { read.resolve(json(reload)); });

            expect(requestCount("/sessions/1")).toBe(1);
            if (target === "empty") {
                const stored = JSON.parse(window.sessionStorage.getItem(`daily-service-record-draft:${mockToken}:1`) ?? "{}");
                expect(stored.drafts[1].draft).toEqual({ notes, etcService });
                expect(window.sessionStorage.getItem(signedKey)).toBeNull();
            }
            if (target === "changed marker") {
                await user.click(screen.getByRole("button", { name: "확인" }));
            }
            await user.click(screen.getByRole("button", { name: OPEN_DAY }));
            window.history.pushState(window.history.state, "", "?step=day&day=1&page=2");
            fireEvent.popState(window);
            expect(screen.getByRole("textbox", { name: /특이사항/ })).toHaveValue(target === "empty" ? notes : "");
            expect(screen.getByRole("textbox", { name: /기타 서비스/ })).toHaveValue(target === "empty" ? etcService : "");
            if (target === "empty") {
                const draft = JSON.parse(window.sessionStorage.getItem(`daily-service-record-draft:${mockToken}:1`) ?? "{}")
                    .drafts[1].draft;
                expect(draft).toMatchObject({ paymentConfirmed: false, _date: "" });
                expect(draft).not.toHaveProperty("momApproval");
                expect(draft).not.toHaveProperty("clientSignature");
            }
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

    it("keeps input under its original marker when the post-delete reload reveals an insertion", async () => {
        const deletion = deferResponse();
        const read = deferResponse();
        const { user } = await confirmDelete(() => deletion.promise, SUBMITTED_CONTEXT, () => read.promise);
        await act(async () => { deletion.resolve(json({ ok: true })); });
        expect(requestCount("/context")).toBe(2);
        await goBackTo("?step=overview");
        await user.click(screen.getByRole("button", { name: SUBMITTED_DAY }));
        await user.click(screen.getByRole("button", { name: "기록 삭제" }));
        expect(screen.queryByRole("dialog", { name: "1회차 기록을 삭제할까요?" })).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "서비스 기록 수정" }));
        const notes = "회차 번호가 바뀌기 전에 쓴 메모";
        fireEvent.change(screen.getByRole("textbox", { name: /특이사항/ }), { target: { value: notes } });
        const draftKey = `daily-service-record-draft:${mockToken}`;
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
