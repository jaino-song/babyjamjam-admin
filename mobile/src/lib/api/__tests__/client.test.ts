import { AxiosError, type InternalAxiosRequestConfig } from "axios";

import { resetAuthorityState } from "@/lib/auth/authority-state";
import { captureApiError } from "@/lib/observability/capture-service-record-error";

import { api } from "../client";
import { authenticatedFetch } from "../authenticated-fetch";

jest.mock("@/lib/observability/capture-service-record-error", () => ({
    captureApiError: jest.fn(),
    captureSessionRefreshNetworkError: jest.fn(),
}));

jest.mock("@/lib/auth/authority-state", () => ({
    resetAuthorityState: jest.fn(),
}));

const mockCaptureApiError = jest.mocked(captureApiError);
const mockResetAuthorityState = jest.mocked(resetAuthorityState);

describe("service-record API error monitoring", () => {
    const originalAdapter = api.defaults.adapter;

    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        mockCaptureApiError.mockReset();
    });

    it("captures a service-record network failure once after the retry is exhausted", async () => {
        const adapter = jest.fn(async (config) => {
            throw new AxiosError("Network Error", "ERR_NETWORK", config);
        });
        api.defaults.adapter = adapter;

        await expect(api.get("/admin/service-records/client/42")).rejects.toMatchObject({
            code: "ERR_NETWORK",
        });

        expect(adapter).toHaveBeenCalledTimes(2);
        expect(mockCaptureApiError).toHaveBeenCalledTimes(1);
        expect(mockCaptureApiError).toHaveBeenCalledWith(
            expect.objectContaining({
                code: "ERR_NETWORK",
                config: expect.objectContaining({
                    method: "get",
                    url: "/admin/service-records/client/42",
                }),
            }),
        );
    });

    it("does not retry a mutation when the network result is ambiguous", async () => {
        const adapter = jest.fn(async (config) => {
            throw new AxiosError("Network Error", "ERR_NETWORK", config);
        });
        api.defaults.adapter = adapter;

        await expect(
            api.post("/message-deliveries/sms", {
                receiver: "01000000000",
                message: "test",
            }),
        ).rejects.toMatchObject({ code: "ERR_NETWORK" });

        expect(adapter).toHaveBeenCalledTimes(1);
    });

    it("captures a resolved service-record 5xx failure without retrying", async () => {
        const adapter = jest.fn(async (config) => {
            throw new AxiosError(
                "Request failed with status code 503",
                "ERR_BAD_RESPONSE",
                config,
                undefined,
                {
                    status: 503,
                    statusText: "Service Unavailable",
                    headers: {},
                    config,
                    data: {},
                },
            );
        });
        api.defaults.adapter = adapter;

        await expect(api.get("/admin/service-records/client/42")).rejects.toMatchObject({
            response: expect.objectContaining({ status: 503 }),
        });

        expect(adapter).toHaveBeenCalledTimes(1);
        expect(mockCaptureApiError).toHaveBeenCalledTimes(1);
    });
});

describe("general API error monitoring", () => {
    const originalAdapter = api.defaults.adapter;

    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        mockCaptureApiError.mockReset();
    });

    it("captures a non-service-record 502 once without replacing the failure", async () => {
        let failure: AxiosError | undefined;
        api.defaults.adapter = async (config) => {
            failure = new AxiosError("upstream failure", "ERR_BAD_RESPONSE", config, undefined, {
                status: 502, statusText: "Bad Gateway", headers: {}, config, data: {},
            });
            throw failure;
        };
        const caught = await api.get("/clients/123").catch((error: unknown) => error);
        expect(caught).toBe(failure);
        expect(mockCaptureApiError).toHaveBeenCalledTimes(1);
        expect(mockCaptureApiError).toHaveBeenCalledWith(failure);
    });

    it("captures a non-service-record network error after the single retry", async () => {
        const adapter = jest.fn(async (config) => {
            throw new AxiosError("Network Error", "ERR_NETWORK", config);
        });
        api.defaults.adapter = adapter;
        await expect(api.get("/clients")).rejects.toMatchObject({ code: "ERR_NETWORK" });
        expect(adapter).toHaveBeenCalledTimes(2);
        expect(mockCaptureApiError).toHaveBeenCalledTimes(1);
    });
});

describe("application-session 401 recovery", () => {
    const originalAdapter = api.defaults.adapter;
    const originalLocation = Object.getOwnPropertyDescriptor(window, "location");
    const originalFetch = global.fetch;

    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        global.fetch = originalFetch;
        mockResetAuthorityState.mockReset();
        if (originalLocation) {
            Object.defineProperty(window, "location", originalLocation);
        }
    });

    it("shares one application refresh across concurrent Axios, eformsign, and native fetch requests", async () => {
        let sessionRefreshed = false;
        let nativeFetchAttempts = 0;
        const response = (status: number, data: unknown): Response => ({
            ok: status >= 200 && status < 300,
            status,
            headers: { get: () => null },
            clone() {
                return response(status, data);
            },
            json: async () => data,
        } as unknown as Response);
        const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
            if (input === "/api/auth/refresh") {
                await new Promise((resolve) => setTimeout(resolve, 10));
                sessionRefreshed = true;
                return response(204, null);
            }

            nativeFetchAttempts += 1;
            return sessionRefreshed
                ? response(200, { success: true })
                : response(401, { code: "AUTH_REFRESH_REQUIRED" });
        });
        global.fetch = fetchMock;
        const adapter = jest.fn(async (config) => {
            if (config.url === "/refresh-access-token") {
                throw new Error("application session recovery must not refresh eformsign credentials");
            }

            if (!sessionRefreshed) {
                throw new AxiosError(
                    "Request failed with status code 401",
                    "ERR_BAD_RESPONSE",
                    config,
                    undefined,
                    {
                        status: 401,
                        statusText: "Unauthorized",
                        headers: {},
                        config,
                        data: {
                            code: "AUTH_REFRESH_REQUIRED",
                            error: "Session refresh required",
                        },
                    },
                );
            }

            return {
                config,
                data: { success: true },
                headers: {},
                status: 200,
                statusText: "OK",
            };
        });
        api.defaults.adapter = adapter;

        const results = await Promise.allSettled([
            api.get("/clients"),
            api.get("/eformsign-docs/client-names"),
            authenticatedFetch("/api/notifications"),
        ]);

        expect(results.map((result) => result.status)).toEqual([
            "fulfilled",
            "fulfilled",
            "fulfilled",
        ]);

        expect(fetchMock.mock.calls.filter(([input]) => (
            input === "/api/auth/refresh"
        ))).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledWith("/api/auth/refresh", {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
        });
        expect(nativeFetchAttempts).toBe(2);
        expect(adapter).not.toHaveBeenCalledWith(
            expect.objectContaining({ url: "/refresh-access-token" }),
        );
    });

    it("uses one app session refresh generation for three axios requests with staggered 401s", async () => {
        const urls = ["/clients", "/notifications", "/message-logs"];
        const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 204 });
        global.fetch = fetchMock;

        let markAllSent: (() => void) | undefined;
        const allSent = new Promise<void>((resolve) => { markAllSent = resolve; });
        let releaseLate401s: (() => void) | undefined;
        const late401s = new Promise<void>((resolve) => { releaseLate401s = resolve; });
        const originals = new Set<string>();
        const adapter = jest.fn(async (config: InternalAxiosRequestConfig) => {
            const url = config.url ?? "";
            if (!originals.has(url)) {
                originals.add(url);
                if (originals.size === urls.length) markAllSent?.();
                await (url === urls[0] ? allSent : late401s);
                throw new AxiosError("Unauthorized", "ERR_BAD_REQUEST", config, undefined, {
                    status: 401, statusText: "Unauthorized", headers: {}, config,
                    data: { code: "AUTH_REQUIRED" },
                });
            }

            return { status: 200, statusText: "OK", headers: {}, config, data: { url } };
        });
        api.defaults.adapter = adapter;

        const [first, ...late] = urls.map((url) => api.get(url));
        const firstResponse = await first;
        releaseLate401s?.();
        const responses = [firstResponse, ...await Promise.all(late)];

        expect(responses.map((response) => response.data)).toEqual(urls.map((url) => ({ url })));
        expect(fetchMock.mock.calls).toEqual([["/api/auth/refresh", {
            method: "POST", cache: "no-store", credentials: "same-origin",
        }]]);
        expect(adapter.mock.calls.map(([config]) => config.url).sort()).toEqual([...urls, ...urls].sort());
    });

    it("refreshes a revoked unexpired session and settles authority reset before redirect", async () => {
        let resolveReset: (() => void) | undefined;
        global.fetch = jest.fn(async () => ({
            ok: false,
            status: 401,
            headers: { get: () => null },
            json: async () => ({ error: "Unauthorized" }),
        } as unknown as Response));
        const adapter = jest.fn(async (config) => {
            throw new AxiosError(
                "Request failed with status code 401",
                "ERR_BAD_RESPONSE",
                config,
                undefined,
                {
                    status: 401,
                    statusText: "Unauthorized",
                    headers: {},
                    config,
                    data: { error: "Unauthorized" },
                },
            );
        });
        api.defaults.adapter = adapter;

        const location = { pathname: "/dashboard", href: "http://localhost/dashboard" };
        Object.defineProperty(window, "location", {
            configurable: true,
            value: location,
        });

        mockResetAuthorityState.mockImplementation((_client, options) => {
            if (options?.waitForCancellation === false) {
                return new Promise<void>((resolve) => {
                    resolveReset = resolve;
                });
            }
            return new Promise<void>(() => undefined);
        });

        const request = api.get("/clients");
        try {
            const pendingOutcome = await Promise.race([
                request.then(() => "resolved", () => "rejected"),
                new Promise<string>((resolve) => setTimeout(() => resolve("timed out"), 100)),
            ]);

            expect(pendingOutcome).toBe("timed out");
            expect(adapter).toHaveBeenCalledTimes(1);
            expect(mockResetAuthorityState).toHaveBeenCalledWith(
                undefined,
                { waitForCancellation: false },
            );
            expect(location.href).toBe("http://localhost/dashboard");

            resolveReset?.();
            await expect(request).rejects.toMatchObject({
                name: "ApplicationSessionRefreshError",
                status: 401,
            });
            expect(location.href).toBe("/login");
        } finally {
            resolveReset?.();
        }
    });

    it("treats a generic eformsign BFF 401 as application auth without calling retired provider refresh", async () => {
        let eformsignRequestAttempts = 0;
        global.fetch = jest.fn(async () => ({
            ok: true,
            status: 204,
            headers: { get: () => null },
            json: async () => null,
        } as unknown as Response));

        const adapter = jest.fn(async (config) => {
            eformsignRequestAttempts += 1;
            if (eformsignRequestAttempts === 1) {
                throw new AxiosError(
                    "Revoked application session",
                    "ERR_BAD_RESPONSE",
                    config,
                    undefined,
                    {
                        status: 401,
                        statusText: "Unauthorized",
                        headers: {},
                        config,
                        data: { code: "UPSTREAM_ERROR" },
                    },
                );
            }

            return {
                config,
                data: { success: true },
                headers: {},
                status: 200,
                statusText: "OK",
            };
        });
        api.defaults.adapter = adapter;

        await expect(api.get("/eformsign-docs/client-names")).resolves.toMatchObject({
            data: { success: true },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(eformsignRequestAttempts).toBe(2);
        expect(adapter).not.toHaveBeenCalledWith(expect.objectContaining({
            url: "/refresh-access-token",
        }));
    });
});
