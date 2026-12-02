import axios from "axios";
import type { AxiosError, AxiosRequestConfig } from "axios";
import { resetAuthorityState } from "@/lib/auth/authority-state";
import { AUTH_USER_QUERY_KEY } from "@/lib/auth/query-keys";
import { getQueryClient } from "@/lib/queryClient";
import { QueryObserver } from "@tanstack/react-query";

const mockScope = {
    setLevel: jest.fn(),
    setTag: jest.fn(),
    setContext: jest.fn(),
    setFingerprint: jest.fn(),
};
const mockCaptureException = jest.fn();

jest.mock("@sentry/nextjs", () => ({
    withScope: (callback: (scope: typeof mockScope) => void) => callback(mockScope),
    captureException: (error: unknown) => mockCaptureException(error),
}));

type AxiosMockInternals = {
    requestInterceptorUse: jest.Mock;
    responseInterceptorUse: jest.Mock;
    apiPost: jest.Mock;
    barePost: jest.Mock;
};
type AxiosFunctionMock = jest.Mock & {
    create: jest.Mock;
    post: jest.Mock;
    __mockApi: AxiosMockInternals;
};

jest.mock("axios", () => {
    const requestInterceptorUse = jest.fn();
    const responseInterceptorUse = jest.fn();
    const apiPost = jest.fn();
    const barePost = jest.fn();
    const mockAxios = jest.fn() as AxiosFunctionMock;
    mockAxios.post = barePost;
    mockAxios.create = jest.fn(() => ({
        interceptors: {
            request: { use: requestInterceptorUse },
            response: { use: responseInterceptorUse },
        },
        post: apiPost,
    }));
    mockAxios.__mockApi = {
        requestInterceptorUse,
        responseInterceptorUse,
        apiPost,
        barePost,
    };

    return {
        __esModule: true,
        default: mockAxios,
    };
});

jest.mock("@/lib/auth/authority-state", () => ({
    resetAuthorityState: jest.fn(),
}));

import { refreshAppAuthSession } from "../client";

type RetryableRequestConfig = AxiosRequestConfig & {
    _retry?: boolean;
    _appAuthRetry?: boolean;
};
const mockAxios = axios as unknown as AxiosFunctionMock;
const mockResetAuthorityState = jest.mocked(resetAuthorityState);

function getResponseRejectedHandler(): (err: AxiosError) => Promise<unknown> {
    const rejectedHandler = mockAxios.__mockApi.responseInterceptorUse.mock.calls[0]?.[1];
    if (!rejectedHandler) {
        throw new Error("Response interceptor was not registered");
    }
    return rejectedHandler as (err: AxiosError) => Promise<unknown>;
}

function createNetworkError(config: RetryableRequestConfig): AxiosError {
    return {
        name: "AxiosError",
        message: "Network Error",
        config,
        isAxiosError: true,
        toJSON: () => ({}),
    } as AxiosError;
}

function createUnauthorizedError(
    config: RetryableRequestConfig,
    data: { error: string } | { code: string } = { error: "Unauthorized" },
): AxiosError {
    return {
        name: "AxiosError",
        message: "Request failed with status code 401",
        config,
        response: {
            status: 401,
            data,
        },
        isAxiosError: true,
        toJSON: () => ({}),
    } as AxiosError;
}

function createUnauthorizedErrorWithMessage(
    config: RetryableRequestConfig,
    errorMessage: string,
): AxiosError {
    return {
        name: "AxiosError",
        message: "Request failed with status code 401",
        config,
        response: {
            status: 401,
            data: { error: errorMessage },
        },
        isAxiosError: true,
        toJSON: () => ({}),
    } as AxiosError;
}

function createResponseError(
    config: RetryableRequestConfig,
    status: number,
): AxiosError {
    return {
        name: "AxiosError",
        message: `Request failed with status code ${status}`,
        config,
        response: {
            status,
            data: { error: `Upstream returned ${status}` },
        },
        isAxiosError: true,
        toJSON: () => ({}),
    } as AxiosError;
}

describe("api client permission denial", () => {
    const client = getQueryClient();

    beforeEach(() => {
        mockAxios.mockClear();
        mockAxios.__mockApi.barePost.mockReset();
        mockResetAuthorityState.mockClear();
        client.clear();
    });

    afterEach(() => {
        client.clear();
        jest.restoreAllMocks();
    });

    it("refreshes active authority only, preserving the session and original plain 403 error", async () => {
        const admin = { id: "user-1", role: "admin" };
        const refreshed = { id: "user-1", role: "user" };
        client.setQueryData(AUTH_USER_QUERY_KEY, admin);
        client.setQueryData(["clients"], "unrelated cache");
        const queryFn = jest.fn().mockResolvedValue(refreshed);
        const observer = new QueryObserver(client, {
            queryKey: AUTH_USER_QUERY_KEY,
            queryFn,
            staleTime: Infinity,
        });
        const unsubscribe = observer.subscribe(() => undefined);
        const invalidate = jest.spyOn(client, "invalidateQueries");
        const originalHref = window.location.href;
        const error = createUnauthorizedError({ method: "PATCH", url: "/clients/1" });
        error.response!.status = 403;
        error.response!.data = { message: "Permission denied" };
        try {
            await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);
            await invalidate.mock.results[0].value;

            expect(invalidate).toHaveBeenCalledTimes(1);
            expect(invalidate).toHaveBeenCalledWith({ queryKey: AUTH_USER_QUERY_KEY });
            expect(queryFn).toHaveBeenCalledTimes(1);
            expect(client.getQueryData(AUTH_USER_QUERY_KEY)).toEqual(refreshed);
            expect(client.getQueryData(["clients"])).toBe("unrelated cache");
            expect(client.getQueryState(["clients"])?.isInvalidated).toBe(false);
            expect(mockResetAuthorityState).not.toHaveBeenCalled();
            expect(mockAxios).not.toHaveBeenCalled();
            expect(mockAxios.__mockApi.barePost).not.toHaveBeenCalled();
            expect(window.location.href).toBe(originalHref);
        } finally {
            unsubscribe();
        }
    });

    it.each([
        "/auth/me", "/api/auth/me", "https://example.test/api/auth/me?refresh=1",
        "/eformsign/documents/doc-1", "/api/eformsign/documents/doc-1", "/refresh-access-token", "/api/access-token",
    ])("does not invalidate authority for 403 from %s", async (url) => {
        client.setQueryData(AUTH_USER_QUERY_KEY, { role: "admin" });
        const invalidate = jest.spyOn(client, "invalidateQueries");
        const error = createUnauthorizedError({ method: "GET", url });
        error.response!.status = 403;

        await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);

        expect(invalidate).not.toHaveBeenCalled();
        expect(mockResetAuthorityState).not.toHaveBeenCalled();
        expect(mockAxios.__mockApi.barePost).not.toHaveBeenCalled();
    });
});

describe("api client network retry", () => {
    beforeEach(() => {
        mockAxios.mockClear();
        mockAxios.__mockApi.barePost.mockReset();
        window.history.replaceState({}, "", "/login");
    });

    it("should retry GET network errors exactly once", async () => {
        const originalRequest: RetryableRequestConfig = {
            method: "GET",
            url: "/clients",
        };

        await getResponseRejectedHandler()(createNetworkError(originalRequest));

        expect(originalRequest._retry).toBe(true);
        expect(mockAxios).toHaveBeenCalledTimes(1);
        expect(mockAxios).toHaveBeenCalledWith(originalRequest);
    });

    it("should not retry POST network errors", async () => {
        const originalRequest: RetryableRequestConfig = {
            method: "POST",
            url: "/message-trigger-rules",
        };
        const error = createNetworkError(originalRequest);

        await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);

        expect(originalRequest._retry).toBeUndefined();
        expect(mockAxios).not.toHaveBeenCalled();
    });

    it("should not retry PATCH network errors", async () => {
        const originalRequest: RetryableRequestConfig = {
            method: "PATCH",
            url: "/message-trigger-rules/rule-1",
        };
        const error = createNetworkError(originalRequest);

        await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);

        expect(originalRequest._retry).toBeUndefined();
        expect(mockAxios).not.toHaveBeenCalled();
    });
});

describe("api client app-session refresh", () => {
    beforeEach(() => {
        mockAxios.mockClear();
        mockAxios.__mockApi.barePost.mockReset();
        mockResetAuthorityState.mockReset();
        window.history.replaceState({}, "", "/login");
    });

    it("refreshes once and retries the original non-eformsign request", async () => {
        mockAxios.__mockApi.barePost.mockResolvedValue({ data: { success: true } });
        const originalRequest: RetryableRequestConfig = {
            method: "GET",
            url: "/message-logs",
        };

        await getResponseRejectedHandler()(createUnauthorizedError(originalRequest));

        expect(originalRequest._appAuthRetry).toBe(true);
        expect(mockAxios.__mockApi.barePost).toHaveBeenCalledTimes(1);
        expect(mockAxios.__mockApi.barePost).toHaveBeenCalledWith(
            "/api/auth/refresh",
            undefined,
            { withCredentials: true },
        );
        expect(mockAxios).toHaveBeenCalledWith(originalRequest);
    });

    it.each([
        ["2", 2000],
        [undefined, 1000],
        ["invalid", 1000],
        ["0", 1000],
    ])("waits on concurrent refresh 409 then replays without logout (Retry-After %s)", async (retryAfter, delay) => {
        jest.useFakeTimers();
        window.history.replaceState({}, "", "/dashboard");
        mockAxios.__mockApi.barePost.mockRejectedValue({
            response: {
                status: 409,
                data: { code: "AUTH_REFRESH_REPLAY_CONCURRENT" },
                headers: { "retry-after": retryAfter },
            },
        });
        const success = { data: { success: true } };
        mockAxios.mockResolvedValueOnce(success);
        const originalRequest: RetryableRequestConfig = { method: "GET", url: "/clients" };
        const request = getResponseRejectedHandler()(createUnauthorizedError(originalRequest));
        // Attach a rejection handler immediately so the RED run is deterministic.
        const outcome = request.then(value => ({ value }), error => ({ error }));

        try {
            await jest.advanceTimersByTimeAsync(delay - 1);
            expect(mockAxios).not.toHaveBeenCalled();
            await jest.advanceTimersByTimeAsync(1);
            await expect(outcome).resolves.toEqual({ value: success });
            expect(mockAxios.__mockApi.barePost).toHaveBeenCalledTimes(1);
            expect(mockAxios).toHaveBeenCalledTimes(1);
            expect(mockAxios).toHaveBeenCalledWith(originalRequest);
            expect(originalRequest._appAuthRetry).toBe(true);
            expect(mockResetAuthorityState).not.toHaveBeenCalled();
            expect(window.location.pathname).toBe("/dashboard");
        } finally {
            jest.useRealTimers();
        }
    });

    it("does not replay for an unrelated refresh 409", async () => {
        mockAxios.__mockApi.barePost.mockRejectedValue({
            response: { status: 409, data: { code: "OTHER_CONFLICT" } },
        });
        const error = createUnauthorizedError({ method: "GET", url: "/clients" });

        await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);

        expect(mockAxios).not.toHaveBeenCalled();
        expect(mockResetAuthorityState).not.toHaveBeenCalled();
    });

    it("shares one refresh across concurrent 401 responses and retries both originals", async () => {
        let resolveRefresh: (() => void) | undefined;
        mockAxios.__mockApi.barePost.mockImplementation(
            () => new Promise((resolve) => {
                resolveRefresh = () => resolve({ data: { success: true } });
            }),
        );
        const firstRequest: RetryableRequestConfig = { method: "GET", url: "/clients" };
        const secondRequest: RetryableRequestConfig = { method: "GET", url: "/message-logs" };

        const first = getResponseRejectedHandler()(createUnauthorizedError(firstRequest));
        const second = getResponseRejectedHandler()(createUnauthorizedError(secondRequest));
        resolveRefresh?.();
        await Promise.all([first, second]);

        expect(mockAxios.__mockApi.barePost).toHaveBeenCalledTimes(1);
        expect(mockAxios).toHaveBeenCalledTimes(2);
        expect(mockAxios).toHaveBeenCalledWith(firstRequest);
        expect(mockAxios).toHaveBeenCalledWith(secondRequest);
    });

    it("does not start another refresh after the retried request returns 401", async () => {
        const originalRequest: RetryableRequestConfig = {
            method: "GET",
            url: "/message-logs",
            _appAuthRetry: true,
        };
        const error = createUnauthorizedError(originalRequest);

        await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);

        expect(mockAxios.__mockApi.barePost).not.toHaveBeenCalled();
        expect(mockAxios).not.toHaveBeenCalled();
    });

    it("settles the initiating 401 while redirect reset skips its own cancellation", async () => {
        let resolveReset: (() => void) | undefined;
        mockResetAuthorityState.mockImplementation((_client, options) => {
            if (options?.waitForCancellation === false) {
                return new Promise<void>((resolve) => {
                    resolveReset = resolve;
                });
            }
            return new Promise<void>(() => undefined);
        });
        const refreshError = createUnauthorizedError({
            method: "POST",
            url: "/api/auth/refresh",
        });
        mockAxios.__mockApi.barePost.mockRejectedValue(refreshError);
        window.history.replaceState({}, "", "/dashboard");

        const originalLocation = Object.getOwnPropertyDescriptor(window, "location");
        const location = { pathname: "/dashboard", href: "http://localhost/dashboard" };
        Object.defineProperty(window, "location", {
            configurable: true,
            value: location,
        });

        try {
            const originalRequest: RetryableRequestConfig = {
                method: "GET",
                url: "/clients",
            };
            const request = getResponseRejectedHandler()(createUnauthorizedError(originalRequest));
            const pendingOutcome = await Promise.race([
                request.then(() => "resolved", () => "rejected"),
                new Promise<string>((resolve) => setTimeout(() => resolve("timed out"), 100)),
            ]);

            expect(pendingOutcome).toBe("timed out");
            expect(mockResetAuthorityState).toHaveBeenCalledWith(
                undefined,
                { waitForCancellation: false },
            );
            expect(location.href).toBe("http://localhost/dashboard");

            resolveReset?.();
            await expect(request).rejects.toBe(refreshError);
            expect(location.href).toBe("/login");
        } finally {
            resolveReset?.();
            if (originalLocation) {
                Object.defineProperty(window, "location", originalLocation);
            }
        }
    });
});

describe("app session refresh generation", () => {
    const refreshPost = mockAxios.__mockApi.barePost;
    const refreshResponse = { data: { success: true } };

    function sentRequest(url: string): AxiosError {
        const stampRequest = mockAxios.__mockApi.requestInterceptorUse.mock.calls[0][0];
        const config = stampRequest({ method: "GET", url });
        return createUnauthorizedError(config, { code: "AUTH_REQUIRED" });
    }

    beforeEach(() => {
        mockAxios.mockReset();
        refreshPost.mockReset().mockResolvedValue(refreshResponse);
    });

    afterEach(() => {
        mockAxios.mockReset();
        jest.useRealTimers();
    });

    it("replays all three requests once after a single refresh despite staggered 401s", async () => {
        const errors = ["/clients", "/message-logs", "/notifications"].map(sentRequest);
        const handle401 = getResponseRejectedHandler();

        for (const error of errors) {
            const replayResponse = { data: { url: error.config?.url } };
            mockAxios.mockResolvedValueOnce(replayResponse);
            await expect(handle401(error)).resolves.toBe(replayResponse);
        }

        expect(refreshPost.mock.calls).toEqual([["/api/auth/refresh", undefined, { withCredentials: true }]]);
        expect(mockAxios.mock.calls).toEqual(errors.map((error) => [error.config]));
    });

    it("starts a new refresh for a request sent after the previous refresh completed", async () => {
        const handle401 = getResponseRejectedHandler();
        await handle401(sentRequest("/clients"));
        await handle401(sentRequest("/message-logs"));

        expect(refreshPost).toHaveBeenCalledTimes(2);
        expect(mockAxios).toHaveBeenCalledTimes(2);
    });

    it("waits for a newer in-flight refresh before replaying a late 401", async () => {
        const handle401 = getResponseRejectedHandler();
        const lateError = sentRequest("/message-logs");
        await handle401(sentRequest("/clients"));

        let finishRefresh: (() => void) | undefined;
        refreshPost.mockImplementationOnce(() => new Promise((resolve) => {
            finishRefresh = () => resolve(refreshResponse);
        }));
        const latestError = sentRequest("/notifications");
        const latest = handle401(latestError);
        const late = handle401(lateError);
        // A late 401 that skips the in-flight refresh would replay on this microtask.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const replaysBeforeRefreshCompleted = mockAxios.mock.calls.length;
        finishRefresh?.();
        await Promise.all([latest, late]);

        expect(replaysBeforeRefreshCompleted).toBe(1);
        expect(refreshPost).toHaveBeenCalledTimes(2);
        expect(mockAxios).toHaveBeenCalledTimes(3);
        expect(mockAxios).toHaveBeenCalledWith(latestError.config);
        expect(mockAxios).toHaveBeenCalledWith(lateError.config);
    });

    it("does not refresh again for a stale generation during refresh completion", async () => {
        const stampRequest = mockAxios.__mockApi.requestInterceptorUse.mock.calls[0][0];
        const { _appAuthGeneration: staleStamp } = stampRequest({ method: "GET", url: "/clients" }) as {
            _appAuthGeneration?: number;
        };
        expect(staleStamp).toEqual(expect.any(Number));

        let finishRefresh!: () => void;
        refreshPost.mockReturnValueOnce(new Promise((resolve) => {
            finishRefresh = () => resolve(refreshResponse);
        }));
        const refreshes = [refreshAppAuthSession(staleStamp)];
        finishRefresh();

        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
            refreshes.push(refreshAppAuthSession(staleStamp));
        }
        await Promise.all(refreshes);

        expect(refreshPost).toHaveBeenCalledTimes(1);
    });

    it("starts another refresh after a 502 rejects the first request's refresh", async () => {
        const handle401 = getResponseRejectedHandler();
        const first = sentRequest("/clients");
        const late = sentRequest("/message-logs");
        refreshPost.mockRejectedValueOnce(createResponseError({ url: "/api/auth/refresh" }, 502));

        await expect(handle401(first)).rejects.toBe(first);
        const replayResponse = { data: { success: true } };
        mockAxios.mockResolvedValueOnce(replayResponse);
        await expect(handle401(late)).resolves.toBe(replayResponse);

        expect(refreshPost).toHaveBeenCalledTimes(2);
        expect(mockAxios.mock.calls).toEqual([[late.config]]);
    });

    it("replays a late 401 without refreshing again after the concurrent-refresh 409 wait", async () => {
        jest.useFakeTimers();
        refreshPost.mockRejectedValueOnce({
            response: {
                status: 409,
                data: { code: "AUTH_REFRESH_REPLAY_CONCURRENT" },
                headers: { "retry-after": "1" },
            },
        });
        const handle401 = getResponseRejectedHandler();
        const first = sentRequest("/clients");
        const late = sentRequest("/message-logs");
        const firstReplay = handle401(first);
        await jest.advanceTimersByTimeAsync(1000);
        await firstReplay;

        const replayResponse = { data: { success: true } };
        mockAxios.mockResolvedValueOnce(replayResponse);
        await expect(handle401(late)).resolves.toBe(replayResponse);

        expect(refreshPost).toHaveBeenCalledTimes(1);
        expect(mockAxios.mock.calls).toEqual([[first.config], [late.config]]);
    });

    it("starts and joins a refresh without a generation after an earlier refresh completed", async () => {
        await getResponseRejectedHandler()(sentRequest("/clients"));

        const refresh = refreshAppAuthSession();
        const joined = refreshAppAuthSession();
        await Promise.all([refresh, joined]);

        expect(refreshPost).toHaveBeenCalledTimes(2);
        expect(joined).toBe(refresh);
    });
});

describe("api client eformsign refresh failure classification", () => {
    beforeEach(() => {
        mockAxios.mockClear();
        mockAxios.__mockApi.apiPost.mockReset();
        mockAxios.__mockApi.barePost.mockReset();
        window.history.replaceState({}, "", "/login");
    });

    it("rejects a vendor-flavored refresh failure without starting an app-session refresh", async () => {
        const originalRequest: RetryableRequestConfig = {
            method: "POST",
            url: "/refresh-access-token",
        };
        const error = createUnauthorizedErrorWithMessage(
            originalRequest,
            "Failed to refresh token: 401 - Authentication required by upstream gateway",
        );

        await expect(getResponseRejectedHandler()(error)).rejects.toBe(error);

        expect(mockAxios.__mockApi.barePost).not.toHaveBeenCalled();
        expect(mockAxios).not.toHaveBeenCalled();
    });

    it("falls back to app-session refresh when the app's own auth check rejects the refresh request", async () => {
        mockAxios.__mockApi.barePost.mockResolvedValue({ data: { success: true } });
        const originalRequest: RetryableRequestConfig = {
            method: "POST",
            url: "/refresh-access-token",
        };
        const error = createUnauthorizedErrorWithMessage(
            originalRequest,
            "Authentication required. Please log in.",
        );

        await getResponseRejectedHandler()(error);

        expect(originalRequest._appAuthRetry).toBe(true);
        expect(mockAxios.__mockApi.barePost).toHaveBeenCalledTimes(1);
        expect(mockAxios).toHaveBeenCalledWith(originalRequest);
    });

    it("authenticates from configured credentials and retries once when provider refresh returns 400", async () => {
        const refreshError = createResponseError(
            { method: "POST", url: "/refresh-access-token" },
            400,
        );
        mockAxios.__mockApi.apiPost
            .mockRejectedValueOnce(refreshError)
            .mockResolvedValueOnce({ data: { success: true } });
        const originalRequest: RetryableRequestConfig = {
            method: "POST",
            url: "/eformsign/documents/document-1/re-request",
        };

        await getResponseRejectedHandler()(createUnauthorizedError(originalRequest));

        expect(mockAxios.__mockApi.apiPost).toHaveBeenCalledTimes(2);
        expect(mockAxios.__mockApi.apiPost.mock.calls[0]?.[0]).toBe("/refresh-access-token");
        expect(mockAxios.__mockApi.apiPost.mock.calls[1]?.[0]).toBe("/access-token");
        expect(mockAxios).toHaveBeenCalledTimes(1);
        expect(mockAxios).toHaveBeenCalledWith(originalRequest);
    });

    it("does not replay the original request when provider refresh and credential authentication both fail", async () => {
        const refreshError = createResponseError(
            { method: "POST", url: "/refresh-access-token" },
            400,
        );
        const authenticationError = createResponseError(
            { method: "POST", url: "/access-token" },
            503,
        );
        mockAxios.__mockApi.apiPost
            .mockRejectedValueOnce(refreshError)
            .mockRejectedValueOnce(authenticationError);
        const originalRequest: RetryableRequestConfig = {
            method: "POST",
            url: "/eformsign/documents/document-1/re-request",
        };

        await expect(
            getResponseRejectedHandler()(createUnauthorizedError(originalRequest)),
        ).rejects.toBe(authenticationError);

        expect(mockAxios.__mockApi.apiPost).toHaveBeenCalledTimes(2);
        expect(mockAxios).not.toHaveBeenCalled();
    });

    it("shares one credential authentication across concurrent eformsign 401 responses", async () => {
        const refreshError = createResponseError(
            { method: "POST", url: "/refresh-access-token" },
            400,
        );
        let rejectRefresh: ((reason: AxiosError) => void) | undefined;
        mockAxios.__mockApi.apiPost
            .mockImplementationOnce(
                () => new Promise((_, reject) => {
                    rejectRefresh = reject;
                }),
            )
            .mockResolvedValueOnce({ data: { success: true } });
        const firstRequest: RetryableRequestConfig = {
            method: "POST",
            url: "/eformsign/documents/document-1/re-request",
        };
        const secondRequest: RetryableRequestConfig = {
            method: "DELETE",
            url: "/eformsign/documents/document-2",
        };

        const first = getResponseRejectedHandler()(createUnauthorizedError(firstRequest));
        const second = getResponseRejectedHandler()(createUnauthorizedError(secondRequest));
        rejectRefresh?.(refreshError);
        await Promise.all([first, second]);

        expect(mockAxios.__mockApi.apiPost).toHaveBeenCalledTimes(2);
        expect(mockAxios.__mockApi.apiPost.mock.calls[1]?.[0]).toBe("/access-token");
        expect(mockAxios).toHaveBeenCalledTimes(2);
        expect(mockAxios).toHaveBeenCalledWith(firstRequest);
        expect(mockAxios).toHaveBeenCalledWith(secondRequest);
    });
});

describe.each([
    "app session",
    "eformsign refresh",
    "eformsign credential recovery",
    "queued eformsign refresh",
    "queued eformsign credential recovery",
])("api client replay after %s", (refreshPath) => {
    beforeEach(() => {
        mockAxios.mockReset();
        mockAxios.__mockApi.apiPost.mockReset();
        mockAxios.__mockApi.barePost.mockReset();
        mockResetAuthorityState.mockReset();
        mockCaptureException.mockClear();
        Object.values(mockScope).forEach((mock) => mock.mockClear());
        window.history.replaceState({}, "", "/login");
        sessionStorage.clear();
    });

    it.each(["502", "network", "401", "404", "canceled"])(
        "preserves the replay %s failure and captures only reportable errors once",
        async (failure) => {
            const isAppSession = refreshPath === "app session";
            const isQueued = refreshPath.startsWith("queued");
            const usesCredentials = refreshPath.endsWith("credential recovery");
            const originalRequest: RetryableRequestConfig = {
                method: "GET",
                url: isAppSession ? "/clients/123" : "/eformsign/documents/document-1",
            };
            const replayError = failure === "network" || failure === "canceled"
                ? createNetworkError(originalRequest)
                : createResponseError(originalRequest, Number(failure));
            if (failure === "canceled") replayError.code = "ERR_CANCELED";
            mockAxios.mockImplementation((config) => config === originalRequest
                ? Promise.reject(replayError)
                : Promise.resolve({ data: { success: true } }));
            mockAxios.__mockApi.barePost.mockResolvedValue({ data: { success: true } });

            const refreshError = createResponseError(
                { method: "POST", url: "/refresh-access-token" }, 400,
            );
            let finishRefresh: (() => void) | undefined;
            mockAxios.__mockApi.apiPost.mockImplementationOnce(() => new Promise((resolve, reject) => {
                finishRefresh = () => usesCredentials ? reject(refreshError) : resolve({ data: {} });
            }));
            mockAxios.__mockApi.apiPost.mockResolvedValue({ data: { success: true } });

            const handler = getResponseRejectedHandler();
            const initiatingRequest = isQueued
                ? handler(createUnauthorizedError({ method: "GET", url: "/eformsign/documents/document-2" }))
                : undefined;
            const request = handler(createUnauthorizedError(originalRequest));
            const rejection = expect(request).rejects.toBe(replayError);
            finishRefresh?.();
            await Promise.all([rejection, initiatingRequest]);

            const shouldCapture = failure === "502" || failure === "network";
            expect(mockCaptureException).toHaveBeenCalledTimes(shouldCapture ? 1 : 0);
            if (shouldCapture) {
                expect(mockCaptureException).toHaveBeenCalledWith(expect.objectContaining({
                    name: "ApiRequestError",
                }));
                expect(mockScope.setLevel).toHaveBeenCalledWith(failure === "502" ? "error" : "warning");
                expect(mockScope.setFingerprint).toHaveBeenCalledWith([
                    "api-error", "GET", originalRequest.url?.replace("123", ":id").replace("/documents/document-1", "/documents/:id"), failure,
                ]);
            }
            expect(mockAxios).toHaveBeenCalledTimes(isQueued ? 2 : 1);
            expect(mockAxios.__mockApi.apiPost).toHaveBeenCalledTimes(isAppSession ? 0 : usesCredentials ? 2 : 1);
            expect(mockAxios.__mockApi.barePost).toHaveBeenCalledTimes(isAppSession ? 1 : 0);
            expect(mockResetAuthorityState).not.toHaveBeenCalled();
            if (!isAppSession) expect(sessionStorage.getItem("eformsign_auth_time")).not.toBeNull();
        },
    );
});
