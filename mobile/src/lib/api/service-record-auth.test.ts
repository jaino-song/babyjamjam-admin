/**
 * @jest-environment node
 */
import { SERVICE_RECORD_CASE_ID_HEADER, SERVICE_RECORD_LINK_HEADER } from "@babyjamjam/shared/types/service-record";
import { AxiosError, type AxiosAdapter } from "axios";
import { NextRequest } from "next/server";

import { GET as getContext } from "@/app/api/service-record/[token]/context/route";
import { POST as submitSession } from "@/app/api/service-record/[token]/sessions/[index]/submit/route";

import { serverAPIClient } from "./server";

const mockScope = {
    setLevel: jest.fn(), setTag: jest.fn(), setContext: jest.fn(), setFingerprint: jest.fn(),
};
const mockCaptureException = jest.fn();
const mockFlush = jest.fn().mockResolvedValue(true);

jest.mock("@sentry/nextjs", () => ({
    withScope: (callback: (scope: typeof mockScope) => void) => callback(mockScope),
    captureException: (error: Error) => mockCaptureException(error.message),
    flush: (timeout: number) => mockFlush(timeout),
}));

const BUNDLE_LINK = `efl_bundle__${"A".repeat(35)}`;
const SINGLE_LINK = "test-single-link";
const ACCESS_TOKEN = "test-access-sentinel";
const CASE_ID = "bc407e64-284b-4771-ac32-f3be8cc9bdc3";

const originalAdapter = serverAPIClient.defaults.adapter;

afterEach(() => {
    serverAPIClient.defaults.adapter = originalAdapter;
    jest.restoreAllMocks();
    jest.clearAllMocks();
});

it.each([
    { link: BUNDLE_LINK, caseId: CASE_ID },
    { link: SINGLE_LINK, caseId: null },
])("carries route and access binding through the real server client", async ({ link, caseId }) => {
    const adapter = jest.fn<ReturnType<AxiosAdapter>, Parameters<AxiosAdapter>>(async (config) => ({
        data: { totalSessions: 1 }, status: 200, statusText: "OK", headers: {}, config,
    }));
    serverAPIClient.defaults.adapter = adapter;

    const headers = new Headers({
        cookie: `service_record_access=${ACCESS_TOKEN}`,
        [SERVICE_RECORD_LINK_HEADER]: "client-supplied-link",
    });
    if (caseId) headers.set(SERVICE_RECORD_CASE_ID_HEADER, caseId);
    const request = new NextRequest(`http://localhost/api/service-record/${link}/context`, { headers });
    const response = await getContext(request, { params: Promise.resolve({ token: link }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ totalSessions: 1 });
    expect(adapter).toHaveBeenCalledTimes(1);
    const [config] = adapter.mock.calls[0];
    expect(config.url).toBe("/service-record/context");
    expect(config.headers.get("Authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(config.headers.get(SERVICE_RECORD_LINK_HEADER)).toBe(link);
    expect(config.headers.get(SERVICE_RECORD_CASE_ID_HEADER) ?? null).toBe(caseId);
    expect(config.maxRedirects).toBe(0);
    expect(mockCaptureException).not.toHaveBeenCalled();
});

it("omits credentials and submitted data from upstream failure diagnostics", async () => {
    const phone = "010-0000-0000";
    const name = "Synthetic caregiver name";
    const loggedErrors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    serverAPIClient.defaults.adapter = async (config) => {
        throw new AxiosError(`${BUNDLE_LINK} ${ACCESS_TOKEN} ${phone} ${name}`, "ERR_BAD_RESPONSE", config, undefined, {
            config, data: { phone, name, accessToken: ACCESS_TOKEN }, headers: {}, status: 502, statusText: "Bad Gateway",
        });
    };
    const request = new NextRequest(`http://localhost/api/service-record/${BUNDLE_LINK}/sessions/6/submit`, {
        method: "POST",
        headers: {
            cookie: `service_record_access=${ACCESS_TOKEN}`,
            [SERVICE_RECORD_CASE_ID_HEADER]: CASE_ID,
        },
        body: JSON.stringify({ notes: name, phone }),
    });

    const response = await submitSession(request, { params: Promise.resolve({ token: BUNDLE_LINK, index: "6" }) });
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(loggedErrors).toHaveBeenCalledTimes(1);
    const outputs = [
        await response.text(),
        JSON.stringify(mockCaptureException.mock.calls),
        JSON.stringify(mockScope.setContext.mock.calls),
        JSON.stringify(loggedErrors.mock.calls),
    ].join("\n");
    for (const sentinel of [BUNDLE_LINK, ACCESS_TOKEN, CASE_ID, phone, name]) {
        expect(outputs).not.toContain(sentinel);
    }
});
