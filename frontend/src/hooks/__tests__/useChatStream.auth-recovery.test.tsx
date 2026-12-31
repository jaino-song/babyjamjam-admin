import { act, renderHook, waitFor } from "@testing-library/react";
import { ReadableStream } from "stream/web";
import { TextDecoder, TextEncoder } from "util";

import {
    advanceAppAuthRefreshGeneration,
    getAppAuthRefreshGeneration,
} from "@/lib/auth/app-auth-refresh-generation";

import { useChatStream } from "../useChatStream";

const refreshAppAuthSessionMock = jest.fn<Promise<void>, [sentAtGeneration?: number]>();

jest.mock("@/lib/api/client", () => ({
    refreshAppAuthSession: (...args: [sentAtGeneration?: number]) => refreshAppAuthSessionMock(...args),
}));

const SESSION_EXPIRED_MESSAGE =
    "세션이 만료됐어요. 페이지를 새로고침하거나 다시 로그인해 주세요.";
const PERMISSION_DENIED_MESSAGE =
    "이 기능에 접근할 권한이 없어요. 관리자에게 문의해 주세요.";
const TEMPORARY_ERROR_MESSAGE =
    "일시적인 오류로 응답을 가져오지 못했어요. 잠시 후 다시 시도해 주세요.";

function createSSEStream(events: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();

    return new ReadableStream<Uint8Array>({
        start(controller) {
            events.forEach((event) => controller.enqueue(encoder.encode(event)));
            controller.close();
        },
    });
}

function createResponse({
    body,
    ok,
    status,
}: {
    body?: ReadableStream<Uint8Array>;
    ok: boolean;
    status: number;
}): Response {
    return {
        body: body ?? null,
        ok,
        status,
    } as unknown as Response;
}

describe("useChatStream auth recovery", () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        localStorage.clear();
        refreshAppAuthSessionMock.mockReset();
        refreshAppAuthSessionMock.mockResolvedValue(undefined);
        Object.assign(globalThis, {
            TextEncoder,
            TextDecoder: TextDecoder as unknown as typeof globalThis.TextDecoder,
        });
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    test("refreshes an expired session and retries the stream request once", async () => {
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce(createResponse({ ok: false, status: 401 }))
            .mockResolvedValueOnce(
                createResponse({
                    body: createSSEStream([
                        'data: {"type":"chunk","content":"갱신 성공"}\n\n',
                        'data: {"type":"done","sessionId":"refreshed-session"}\n\n',
                    ]),
                    ok: true,
                    status: 200,
                }),
            );
        globalThis.fetch = fetchMock as typeof fetch;

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });

        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
            "/api/ai/chat/stream",
            "/api/ai/chat/stream",
        ]);
        expect(refreshAppAuthSessionMock).toHaveBeenCalledTimes(1);
        expect(result.current.messages.at(-1)?.content).toBe("갱신 성공");
        expect(result.current.state).toBe("complete");
    });

    test.each([
        { scenario: "replays a stale request without forcing a refresh", needsSafetyNet: false },
        { scenario: "forces one refresh when the stale request retry is still 401", needsSafetyNet: true },
    ])("$scenario", async ({ needsSafetyNet }) => {
        const sentAt = getAppAuthRefreshGeneration();
        const cancelFirstBody = jest.fn();
        const cancelSecondBody = jest.fn();
        const fetchMock = jest.fn().mockImplementationOnce(async () => {
            advanceAppAuthRefreshGeneration();
            return createResponse({
                body: new ReadableStream({ cancel: cancelFirstBody }),
                ok: false,
                status: 401,
            });
        });
        if (needsSafetyNet) {
            fetchMock.mockResolvedValueOnce(createResponse({
                body: new ReadableStream({ cancel: cancelSecondBody }),
                ok: false,
                status: 401,
            }));
        }
        fetchMock.mockResolvedValueOnce(createResponse({
            body: createSSEStream([
                'data: {"type":"chunk","content":"복구 성공"}\n\n',
                'data: {"type":"done","sessionId":"recovered-session"}\n\n',
            ]),
            ok: true,
            status: 200,
        }));
        globalThis.fetch = fetchMock as typeof fetch;

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });

        expect(refreshAppAuthSessionMock).toHaveBeenNthCalledWith(1, sentAt);
        expect(refreshAppAuthSessionMock).toHaveBeenCalledTimes(needsSafetyNet ? 2 : 1);
        expect(fetchMock).toHaveBeenCalledTimes(needsSafetyNet ? 3 : 2);
        expect(cancelFirstBody).toHaveBeenCalledTimes(1);
        if (needsSafetyNet) {
            expect(refreshAppAuthSessionMock).toHaveBeenNthCalledWith(2);
            expect(cancelSecondBody).toHaveBeenCalledTimes(1);
        }
        expect(result.current.messages.at(-1)?.content).toBe("복구 성공");
        expect(result.current.state).toBe("complete");
    });

    test("does not force a refresh when the current request retry is still 401", async () => {
        const sentAt = getAppAuthRefreshGeneration();
        const fetchMock = jest.fn().mockResolvedValue(createResponse({ ok: false, status: 401 }));
        globalThis.fetch = fetchMock as typeof fetch;
        refreshAppAuthSessionMock.mockImplementation(async () => { advanceAppAuthRefreshGeneration(); });
        jest.spyOn(console, "error").mockImplementation(() => undefined);

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(refreshAppAuthSessionMock).toHaveBeenCalledTimes(1);
        expect(refreshAppAuthSessionMock).toHaveBeenNthCalledWith(1, sentAt);
        expect(result.current.error).toBe(SESSION_EXPIRED_MESSAGE);
        expect(result.current.state).toBe("error");
    });

    test("forces one refresh when the generation advances during 401 body cancellation", async () => {
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce(createResponse({
                body: new ReadableStream({ cancel: advanceAppAuthRefreshGeneration }),
                ok: false,
                status: 401,
            }))
            .mockResolvedValueOnce(createResponse({ ok: false, status: 401 }))
            .mockResolvedValueOnce(createResponse({
                body: createSSEStream(['data: {"type":"done","sessionId":"recovered-session"}\n\n']),
                ok: true,
                status: 200,
            }));
        globalThis.fetch = fetchMock as typeof fetch;

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });

        expect(refreshAppAuthSessionMock).toHaveBeenCalledTimes(2);
        expect(refreshAppAuthSessionMock).toHaveBeenNthCalledWith(2);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    test("shows a session-expired message when the retried stream is still unauthorized", async () => {
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce(createResponse({ ok: false, status: 401 }))
            .mockResolvedValueOnce(createResponse({ ok: false, status: 401 }));
        globalThis.fetch = fetchMock as typeof fetch;
        jest.spyOn(console, "error").mockImplementation(() => undefined);

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(refreshAppAuthSessionMock).toHaveBeenCalledTimes(1);
        expect(result.current.messages.at(-1)?.content).toBe(SESSION_EXPIRED_MESSAGE);
        expect(result.current.error).toBe(SESSION_EXPIRED_MESSAGE);
        expect(result.current.state).toBe("error");
    });

    test("shows a permission message without refreshing or retrying when access is forbidden", async () => {
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce(createResponse({ ok: false, status: 403 }));
        globalThis.fetch = fetchMock as typeof fetch;
        jest.spyOn(console, "error").mockImplementation(() => undefined);

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(refreshAppAuthSessionMock).not.toHaveBeenCalled();
        expect(result.current.messages.at(-1)?.content).toBe(PERMISSION_DENIED_MESSAGE);
        expect(result.current.error).toBe(PERMISSION_DENIED_MESSAGE);
        expect(result.current.state).toBe("error");
    });

    test("shows a temporary-error message for server failures", async () => {
        jest.useFakeTimers();
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce(createResponse({ ok: false, status: 500 }))
            .mockResolvedValueOnce(createResponse({ ok: false, status: 500 }));
        globalThis.fetch = fetchMock as typeof fetch;
        jest.spyOn(console, "error").mockImplementation(() => undefined);

        const { result } = renderHook(() => useChatStream());

        await act(async () => {
            await result.current.sendMessage("안녕");
        });
        await act(async () => {
            jest.advanceTimersByTime(1000);
        });

        await waitFor(() => {
            expect(result.current.state).toBe("error");
        });
        expect(result.current.messages.at(-1)?.content).toBe(TEMPORARY_ERROR_MESSAGE);
        expect(result.current.error).toBe(TEMPORARY_ERROR_MESSAGE);
        expect(result.current.messages.at(-1)?.content).not.toContain("HTTP error");
    });
});
