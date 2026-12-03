import { StrictMode } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { dismissServiceRecordGuide } from "@/test-utils/service-record-guide";
import ServiceRecordPage from "../page";

jest.mock("next/navigation", () => ({ useParams: () => ({ token: "fake-load-test-token" }) }));
// The recovery test opens a submitted day. jsdom does not implement its signature canvas.
jest.mock("@/components/app/service-record/SignaturePad", () => ({ SignaturePad: () => null }));
jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: () => ({
        calendar: { isBusinessDay: () => true, diffBusinessDays: () => 5 },
        ready: true,
        error: null,
        retry: jest.fn(),
    }),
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
const CONTEXT = { totalSessions: 1, startDate: "2026-12-01", sessions: [] };

function json(data: unknown, status = 200): Response {
    return { status, ok: status >= 200 && status < 300, json: async () => data } as Response;
}

function noAnswer(): Promise<Response> {
    return Promise.reject(new TypeError("Failed to fetch"));
}

function unreadable(status: number): Response {
    return {
        status,
        ok: status >= 200 && status < 300,
        json: async (): Promise<unknown> => { throw new SyntaxError("Not JSON"); },
    } as Response;
}

type Reply = () => Response | Promise<Response>;
const validLink = () => json({ valid: true });
const overview = () => json({ ...CONTEXT, header: {} });
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

function serve(routes: Record<string, Reply> = {}) {
    fetchMock.mockImplementation(async (input) => {
        const path = String(input).slice(`/api${PAGE}`.length);
        const reply = routes[path] ?? ({ "/link": validLink, "/context": overview } as Record<string, Reply>)[path];
        if (!reply) throw new Error(`Unexpected test request: ${path}`);
        return reply();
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
        jest.useFakeTimers({ now: new Date("2026-12-03T04:00:00Z") });
        fetchMock.mockReset();
        global.fetch = fetchMock;
        window.sessionStorage.clear();
        window.history.replaceState(null, "", PAGE);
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
        await user.click(within(deleteDialog).getByRole("button", { name: "삭제" }));
        await advance();
        expect(window.location.search).toBe("?step=phone");

        serve({ "/verify": () => json({ ok: true }), "/context": noAnswer });
        await user.type(screen.getByLabelText("휴대폰 번호"), "01000000000");
        await user.click(screen.getByRole("button", { name: "확인하기" }));
        await advance(7000);
        expectLoadFailed();
        expect(paths().slice(-5)).toEqual(["/verify", ...Array(4).fill("/context")]);
    });

    it("restores the overview on browser back after a successful day submit exhausts its reload", async () => {
        let submitted = false;
        serve({
            "/context": () => submitted ? noAnswer() : json({
                ...CONTEXT, totalSessions: 2, header: {},
                sessions: [{ sessionIndex: 1, locked: true, serviceDate: "2026-12-01", clientSignature: "fake-signature" }],
            }),
            "/sessions/1/submit": () => { submitted = true; return json({ ok: true }); },
        });
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await advance();
        expect(window.location.search).toBe("?step=overview");
        const historyLength = window.history.length;

        const submittedDay = /(?:^|\s)1\s*제출완료$/;
        await user.click(screen.getByRole("button", { name: submittedDay }));
        expect(window.history.length).toBe(historyLength + 1);
        expect(window.location.search).toMatch(/^\?step=day&day=1&page=\d+$/);
        await user.click(screen.getByRole("button", { name: "확인" }));
        const dialog = screen.getByRole("dialog", { name: "제출하시겠어요?" });
        await user.click(within(dialog).getByRole("button", { name: "확인" }));
        await advance(7000);

        expectLoadFailed(AFTER_WRITE);
        expect(paths()).toEqual(["/link", "/context", "/sessions/1/submit", ...Array(4).fill("/context")]);
        // Let jsdom traverse the entries written by the page and fire its native popstate.
        window.history.back();
        await advance(10);
        expect(window.location.search).toBe("?step=overview");
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: submittedDay })).toBeInTheDocument();
    });
});
