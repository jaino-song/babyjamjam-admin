/**
 * @jest-environment node
 */
import {
    SERVICE_RECORD_CASE_ID_HEADER as CASE_HEADER,
    SERVICE_RECORD_LINK_HEADER as LINK_HEADER,
    type ServiceRecordLinkCasesResponse,
} from "@babyjamjam/shared/types/service-record";
import { NextRequest } from "next/server";
import { createProblemDetails } from "@babyjamjam/shared/errors/problem-details";

import { serverAPIClient } from "@/lib/api/server";

import { GET as getCases } from "../cases/route";
import { GET as getContext } from "../context/route";
import { POST as finalize } from "../finalize/route";
import { PUT as putHeader } from "../header/route";
import { GET as getLinkStatus } from "../link/route";
import { DELETE as deleteSession, PUT as putSession } from "../sessions/[index]/route";
import { POST as changeMissingSession } from "../missing-session/route";
import { POST as submitSession } from "../sessions/[index]/submit/route";
import { POST as verifyPhone } from "../verify/route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));

const mockGet = jest.mocked(serverAPIClient.get);
const mockPost = jest.mocked(serverAPIClient.post);
const mockPut = jest.mocked(serverAPIClient.put);
const mockDelete = jest.mocked(serverAPIClient.delete);

const BUNDLE_LINK = `efl_bundle__${"A".repeat(35)}`;
const OTHER_BUNDLE_LINK = `efl_bundle__${"B".repeat(35)}`;
const SINGLE_LINK = `efl_group___${"C".repeat(35)}`;
const LEGACY_LINK = "legacy-link-fixture";
const ACCESS_TOKEN = "test-access-credential";
const CASE_ID = "bc407e64-284b-4771-ac32-f3be8cc9bdc3";
const OTHER_CASE_ID = "d1b59984-bc6e-4885-891f-950c83b6278b";
const PHONE = "010-0000-0000";
const FIXTURE_NAME = "Synthetic caregiver name";
const COOKIE = { cookie: `service_record_access=${ACCESS_TOKEN}` };

function routeParams(token: string, index = "6") {
    return { params: Promise.resolve({ token, index }) };
}

function request(token: string, path: string, method: string, headers: HeadersInit = {}, body?: unknown) {
    return new NextRequest(`http://localhost/api/service-record/${token}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

function expectNoStore(response: Response) {
    expect(response.headers.get("cache-control")).toContain("no-store");
}

function relayOptions(token: string, caseId?: string) {
    return {
        maxRedirects: 0,
        validateStatus: expect.any(Function),
        headers: {
            "Cache-Control": "no-store, no-cache",
            Authorization: `Bearer ${ACCESS_TOKEN}`,
            [LINK_HEADER]: token,
            ...(caseId === undefined ? {} : { [CASE_HEADER]: caseId }),
        },
    };
}

beforeEach(() => jest.resetAllMocks());

describe("public link status and phone verification", () => {
    it.each([BUNDLE_LINK, SINGLE_LINK, LEGACY_LINK])("stores the verified access in an HttpOnly cookie scoped to the link", async (token) => {
        mockPost.mockResolvedValue({
            status: 200,
            data: { ok: true, accessToken: ACCESS_TOKEN, name: FIXTURE_NAME, linkToken: token },
        });

        const response = await verifyPhone(request(token, "/verify", "POST", {
            ...COOKIE,
            Authorization: "Bearer ignored",
            [LINK_HEADER]: OTHER_BUNDLE_LINK,
        }, { phone: PHONE, linkToken: OTHER_BUNDLE_LINK }), routeParams(token));

        expect(mockPost).toHaveBeenCalledWith("/service-record/verify", {
            linkToken: token,
            phone: PHONE,
        }, expect.objectContaining({ maxRedirects: 0, headers: { "Cache-Control": "no-store, no-cache" } }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        const cookie = response.headers.get("set-cookie");
        expect(cookie).toContain(`service_record_access=${ACCESS_TOKEN}`);
        expect(cookie).toContain("HttpOnly");
        expect(cookie).toContain("SameSite=lax");
        expect(cookie).toContain(`Path=/api/service-record/${token};`);
        expectNoStore(response);
    });

    it("exposes only link validity before verification", async () => {
        mockGet.mockResolvedValue({
            status: 200,
            data: { valid: true, name: FIXTURE_NAME, caseCount: 2, accessToken: ACCESS_TOKEN },
        });
        const response = await getLinkStatus(request(BUNDLE_LINK, "/link", "GET", {
            ...COOKIE,
            [LINK_HEADER]: OTHER_BUNDLE_LINK,
        }), routeParams(BUNDLE_LINK));

        expect(mockGet).toHaveBeenCalledWith(`/service-record/link/${BUNDLE_LINK}`, expect.objectContaining({
            maxRedirects: 0,
            headers: { "Cache-Control": "no-store, no-cache" },
        }));
        expect(await response.json()).toEqual({ valid: true });
        expectNoStore(response);
    });

    it("forwards the legacy mismatch outcome using only public fields", async () => {
        mockPost.mockResolvedValue({
            status: 200,
            data: { ok: false, reason: "verification_failed", accessToken: ACCESS_TOKEN, phone: PHONE },
        });
        const response = await verifyPhone(request(BUNDLE_LINK, "/verify", "POST", {}, { phone: PHONE }), routeParams(BUNDLE_LINK));

        expect(await response.json()).toEqual({ ok: false, reason: "verification_failed" });
        expect(response.headers.get("set-cookie")).toBeNull();
        expectNoStore(response);
    });

    it("rejects an unusable upstream success without reflecting the payload or setting a cookie", async () => {
        mockPost.mockResolvedValue({ status: 200, data: { ok: true, accessToken: { value: ACCESS_TOKEN } } });
        const response = await verifyPhone(request(BUNDLE_LINK, "/verify", "POST", {}, { phone: PHONE }), routeParams(BUNDLE_LINK));
        expect(response.status).toBe(502);
        expect(await response.text()).not.toContain(ACCESS_TOKEN);
        expect(response.headers.get("set-cookie")).toBeNull();
        expectNoStore(response);
    });

    it("rejects malformed challenge input before contacting the backend", async () => {
        const response = await verifyPhone(request(BUNDLE_LINK, "/verify", "POST", {}, { phone: { value: PHONE } }), routeParams(BUNDLE_LINK));
        expect(response.status).toBe(400);
        expectNoStore(response);
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("redacts unexpected backend phone challenge failures", async () => {
        mockPost.mockRejectedValue({ response: { status: 429, data: { phone: PHONE, name: FIXTURE_NAME, accessToken: ACCESS_TOKEN } } });
        const response = await verifyPhone(request(BUNDLE_LINK, "/verify", "POST", {}, { phone: PHONE }), routeParams(BUNDLE_LINK));

        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ code: "UPSTREAM_ERROR", error: "Backend request failed" });
        expect(response.headers.get("set-cookie")).toBeNull();
        expectNoStore(response);
    });
});

const CASE_LIST: ServiceRecordLinkCasesResponse = {
    draftScopeId: "public-draft-scope",
    cases: [{
        caseId: CASE_ID,
        assignmentVersion: 2,
        rank: 2,
        displayName: "둘째 아기",
        progress: { submittedSessions: 5, totalSessions: 15 },
        status: "writable",
        sameDateContinuations: [{ serviceDate: "2026-08-12", next: { kind: "session", sessionIndex: 6 } }],
    }],
};

describe("bundle cases relay", () => {
    it("scopes a list read to the route link and omits case selectors and extra upstream fields", async () => {
        mockGet.mockResolvedValue({
            status: 200,
            data: {
                ...CASE_LIST,
                accessToken: ACCESS_TOKEN,
                cases: CASE_LIST.cases.map((summary) => ({ ...summary, phone: PHONE })),
            },
        });
        const response = await getCases(request(BUNDLE_LINK, `/cases?caseId=${OTHER_CASE_ID}`, "GET", {
            ...COOKIE,
            [CASE_HEADER]: OTHER_CASE_ID,
            [LINK_HEADER]: OTHER_BUNDLE_LINK,
        }), routeParams(BUNDLE_LINK));

        expect(mockGet).toHaveBeenCalledWith("/service-record/cases", relayOptions(BUNDLE_LINK));
        expect(await response.json()).toEqual(CASE_LIST);
        expectNoStore(response);
    });

    it("relays a wrong-link rejection without retry or diagnostic data", async () => {
        const errorLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            mockGet.mockRejectedValue({
                response: {
                    status: 401,
                    data: { code: "AUTH_REQUIRED", accessToken: ACCESS_TOKEN, linkToken: BUNDLE_LINK, phone: PHONE, name: FIXTURE_NAME },
                },
            });
            const response = await getCases(request(OTHER_BUNDLE_LINK, "/cases", "GET", {
                ...COOKIE,
                [LINK_HEADER]: BUNDLE_LINK,
            }), routeParams(OTHER_BUNDLE_LINK));

            expect(mockGet).toHaveBeenCalledTimes(1);
            expect(mockGet).toHaveBeenCalledWith("/service-record/cases", relayOptions(OTHER_BUNDLE_LINK));
            expect(response.status).toBe(401);
            expectNoStore(response);
            const publicOutput = (await response.text()) + JSON.stringify(errorLog.mock.calls);
            for (const privateValue of [ACCESS_TOKEN, BUNDLE_LINK, OTHER_BUNDLE_LINK, PHONE, FIXTURE_NAME]) {
                expect(publicOutput).not.toContain(privateValue);
            }
        } finally {
            errorLog.mockRestore();
        }
    });

    it.each<HeadersInit>([{}, { Authorization: `Bearer ${ACCESS_TOKEN}` }, { ...COOKIE, Authorization: "Basic malformed" }])(
        "fails closed without an unambiguous cookie credential",
        async (headers) => {
            const response = await getCases(request(BUNDLE_LINK, "/cases", "GET", headers), routeParams(BUNDLE_LINK));
            expect(response.status).toBe(401);
            expectNoStore(response);
            expect(mockGet).not.toHaveBeenCalled();
        },
    );

    it("treats an unexpected upstream 304 as an uncached failure", async () => {
        mockGet.mockRejectedValue({ response: { status: 304 } });
        const response = await getCases(request(BUNDLE_LINK, "/cases", "GET", COOKIE), routeParams(BUNDLE_LINK));

        const options = mockGet.mock.calls[0][1];
        expect(options?.validateStatus?.(304)).toBe(false);
        expect(response.status).toBe(502);
        expectNoStore(response);
    });
});

const SAVE_BODY = { notes: "fixture notes" };
const CASE_ID_PAIR = `${CASE_ID}, ${OTHER_CASE_ID}`;

const caseRoutes = [
    { handler: getContext, method: "GET", path: "/context", backend: mockGet },
    { handler: putHeader, method: "PUT", path: "/header", backend: mockPut, body: SAVE_BODY },
    { handler: putSession, method: "PUT", path: "/sessions/6", backend: mockPut, body: SAVE_BODY },
    { handler: deleteSession, method: "DELETE", path: "/sessions/6", backend: mockDelete },
    { handler: submitSession, method: "POST", path: "/sessions/6/submit", backend: mockPost, body: SAVE_BODY },
    { handler: changeMissingSession, method: "POST", path: "/missing-session", backend: mockPost, body: SAVE_BODY },
    { handler: finalize, method: "POST", path: "/finalize", backend: mockPost, body: {} },
];

describe.each(caseRoutes)("$method $path service record relay", ({ handler, method, path, backend, body }) => {
    it.each([
        [BUNDLE_LINK, CASE_ID],
        [SINGLE_LINK, undefined],
        [SINGLE_LINK, CASE_ID],
        [LEGACY_LINK, undefined],
        [LEGACY_LINK, CASE_ID],
    ] as const)("relays link %s with case header %j and preserves success", async (token, caseId) => {
        backend.mockResolvedValue({ status: 200, data: { result: "ok" } });
        const response = await handler(request(token, path, method, {
            ...COOKIE,
            [LINK_HEADER]: OTHER_BUNDLE_LINK,
            ...(caseId === undefined ? {} : { [CASE_HEADER]: caseId }),
        }, body), routeParams(token));

        expect(backend).toHaveBeenCalledTimes(1);
        expect(backend).toHaveBeenCalledWith(
            `/service-record${path}`,
            ...(body === undefined ? [] : [body]),
            relayOptions(token, caseId),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ result: "ok" });
        expectNoStore(response);
    });

    it.each([
        [BUNDLE_LINK, undefined],
        [BUNDLE_LINK, ""],
        [BUNDLE_LINK, "bad-id"],
        [BUNDLE_LINK, CASE_ID_PAIR],
        [BUNDLE_LINK, `${CASE_ID}/${OTHER_CASE_ID}`],
        [SINGLE_LINK, "bad-id"],
        [SINGLE_LINK, CASE_ID_PAIR],
        [LEGACY_LINK, "bad-id"],
        [LEGACY_LINK, CASE_ID_PAIR],
    ] as const)("rejects link %s with case header %j even when a query selector is present", async (token, caseId) => {
        const response = await handler(request(token, `${path}?caseId=${CASE_ID}`, method, {
            ...COOKIE,
            ...(caseId === undefined ? {} : { [CASE_HEADER]: caseId }),
        }, body), routeParams(token));
        expect(response.status).toBe(400);
        expectNoStore(response);
        expect(mockGet).not.toHaveBeenCalled();
        expect(mockPost).not.toHaveBeenCalled();
        expect(mockPut).not.toHaveBeenCalled();
        expect(mockDelete).not.toHaveBeenCalled();
    });
});

it("refuses a malformed bundle path instead of treating it as a single link", async () => {
    const token = BUNDLE_LINK.slice(0, -1);
    const response = await getContext(request(token, "/context", "GET", COOKIE), routeParams(token));

    expect(response.status).toBe(400);
    expectNoStore(response);
    expect(mockGet).not.toHaveBeenCalled();
});

it("preserves the legacy explicit bearer path and refuses an invalid explicit bearer without using the cookie", async () => {
    mockGet.mockResolvedValue({ status: 200, data: { totalSessions: 1 } });
    const response = await getContext(request(LEGACY_LINK, "/context", "GET", {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
    }), routeParams(LEGACY_LINK));

    expect(response.status).toBe(200);
    expect(mockGet).toHaveBeenCalledWith("/service-record/context", relayOptions(LEGACY_LINK));

    const rejected = await getContext(request(LEGACY_LINK, "/context", "GET", {
        ...COOKIE,
        Authorization: "Bearer x, Bearer y",
    }), routeParams(LEGACY_LINK));
    expect(rejected.status).toBe(401);
    expectNoStore(rejected);
    expect(mockGet).toHaveBeenCalledTimes(1);
});

it("rejects an invalid session index before it enters a backend path", async () => {
    const response = await deleteSession(request(SINGLE_LINK, "/sessions/6", "DELETE", COOKIE), routeParams(SINGLE_LINK, "1/2"));
    expect(response.status).toBe(400);
    expectNoStore(response);
    expect(mockDelete).not.toHaveBeenCalled();
});

it.each([[404, "RESOURCE_NOT_FOUND"], [409, "REQUEST_CONFLICT"]] as const)(
    "preserves a backend session delete %s problem",
    async (status, code) => {
        mockDelete.mockRejectedValue({ response: { status, data: { code } } });
        const response = await deleteSession(request(BUNDLE_LINK, "/sessions/6", "DELETE", {
            ...COOKIE, [CASE_HEADER]: CASE_ID,
        }), routeParams(BUNDLE_LINK));
        expect(response.status).toBe(status);
        expect((await response.json()).code).toBe(code);
        expectNoStore(response);
    },
);

describe("session write preconditions", () => {
    const marker = "2";
    const rowVersion = "a".repeat(64);
    const body = { serviceDate: "2026-12-15" };

    it("returns persisted and empty row versions with the selected case context", async () => {
        const context = {
            totalSessions: 2,
            sessionWriteVersion: 1,
            insertionMarker: marker,
            sessions: [{ sessionIndex: 1, rowVersion }],
            emptyRowVersions: { 2: "b".repeat(64) },
        };
        mockGet.mockResolvedValue({ status: 200, data: context });
        const response = await getContext(request(BUNDLE_LINK, "/context", "GET", {
            ...COOKIE, [CASE_HEADER]: CASE_ID,
        }), routeParams(BUNDLE_LINK));
        expect(mockGet).toHaveBeenCalledWith("/service-record/context", relayOptions(BUNDLE_LINK, CASE_ID));
        expect(await response.json()).toEqual(context);
    });

    it.each([
        ["PUT", putSession, mockPut, "/sessions/7"],
        ["POST", changeMissingSession, mockPost, "/missing-session"],
        ["POST", submitSession, mockPost, "/sessions/7/submit"],
        ["DELETE", deleteSession, mockDelete, "/sessions/7"],
    ] as const)("forwards both preconditions alongside the selected case on %s", async (method, handler, upstream, path) => {
        upstream.mockResolvedValue({ status: 200, data: {} });
        const headers = {
            "x-service-record-insertion": marker,
            "x-service-record-row-version": rowVersion,
        };
        for (const [token, caseId] of [[BUNDLE_LINK, OTHER_CASE_ID], [LEGACY_LINK, undefined]] as const) {
            const options = relayOptions(token, caseId);
            const response = await handler(request(token, path, method, {
                ...COOKIE,
                ...headers,
                ...(caseId ? { [CASE_HEADER]: caseId } : {}),
            }, method === "DELETE" ? undefined : body), routeParams(token, "7"));
            expect(upstream).toHaveBeenLastCalledWith(
                `/service-record${path}`,
                ...(method === "DELETE" ? [] : [body]),
                { ...options, headers: { ...options.headers, ...headers } },
            );
            expect(response.status).toBe(200);
            expectNoStore(response);
        }
    });

    it.each(["/insertionMarker", "/rowVersion"])("preserves a conflict at %s in the sanitized response", async (pointer) => {
        const problem = createProblemDetails({
            code: "REQUEST_CONFLICT",
            requestId: "e3b8cfea-187a-4958-a26a-32a4deef71eb",
            locale: "ko-KR",
            errors: [{ pointer, code: "INVALID_VALUE", location: "custom", detail: "회차를 다시 확인해 주세요." }],
        });
        mockPost.mockRejectedValue({ response: { status: 409, data: problem } });
        const response = await submitSession(request(BUNDLE_LINK, "/sessions/7/submit", "POST", {
            ...COOKIE, [CASE_HEADER]: CASE_ID,
        }, body), routeParams(BUNDLE_LINK, "7"));

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
            code: "REQUEST_CONFLICT", errors: [expect.objectContaining({ pointer })],
        });
        expectNoStore(response);
    });

    it("forwards a present but empty version for server rejection", async () => {
        mockPost.mockResolvedValue({ status: 201, data: {} });
        await submitSession(request(LEGACY_LINK, "/sessions/7/submit", "POST", {
            ...COOKIE, "x-service-record-row-version": "",
        }, body), routeParams(LEGACY_LINK, "7"));
        const options = relayOptions(LEGACY_LINK);
        expect(mockPost).toHaveBeenLastCalledWith("/service-record/sessions/7/submit", body, {
            ...options, headers: { ...options.headers, "x-service-record-row-version": "" },
        });
    });

    it("passes the saved session body through the public submit proxy", async () => {
        const saved = {
            id: "saved-row", serviceRecordCaseId: CASE_ID, sessionIndex: 7, caseSessionIndex: 7,
            serviceDate: "2026-12-15", locked: true, notes: "Saved notes", rowVersion,
        };
        mockPost.mockResolvedValue({ status: 201, data: saved });
        const response = await submitSession(request(BUNDLE_LINK, "/sessions/7/submit", "POST", {
            ...COOKIE, [CASE_HEADER]: CASE_ID,
        }, body), routeParams(BUNDLE_LINK, "7"));

        expect(response.status).toBe(201);
        expect(await response.json()).toEqual(saved);
    });
});
