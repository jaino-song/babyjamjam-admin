/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { createProblemDetails } from "@babyjamjam/shared/errors/problem-details";

import { serverAPIClient } from "@/lib/api/server";

import { DELETE as deleteSession, PUT as saveSession } from "../sessions/[index]/route";
import { POST as submitSession } from "../sessions/[index]/submit/route";
import { GET as getContext } from "../context/route";
import { POST as verifyPhone } from "../verify/route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: {
        get: jest.fn(),
        post: jest.fn(),
        put: jest.fn(),
        delete: jest.fn(),
    },
}));

const mockGet = serverAPIClient.get as jest.Mock;
const mockPost = serverAPIClient.post as jest.Mock;

describe("service-record authentication routes", () => {
    beforeEach(() => {
        mockGet.mockReset();
        mockPost.mockReset();
    });

    it("stores the verified access token in a path-scoped HttpOnly cookie", async () => {
        mockPost.mockResolvedValue({
            status: 200,
            data: { ok: true, accessToken: "persisted-access-token" },
        });
        const request = new NextRequest("http://localhost/api/service-record/link-token/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phone: "010-1234-5678" }),
        });

        const response = await verifyPhone(request, {
            params: Promise.resolve({ token: "link-token" }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        expect(response.headers.get("set-cookie")).toEqual(expect.stringContaining("service_record_access=persisted-access-token"));
        expect(response.headers.get("set-cookie")).toEqual(expect.stringContaining("HttpOnly"));
        expect(response.headers.get("set-cookie")).toEqual(expect.stringContaining("SameSite=lax"));
        expect(response.headers.get("set-cookie")).toEqual(expect.stringContaining("Path=/api/service-record/link-token"));
    });

    it("forwards the access cookie and passes both kinds of row version through context", async () => {
        const context = {
            totalSessions: 2,
            sessionWriteVersion: 1,
            sessions: [{ sessionIndex: 1, rowVersion: "a".repeat(64) }],
            emptyRowVersions: { 2: "b".repeat(64) },
        };
        mockGet.mockResolvedValue({ status: 200, data: context });
        const request = new NextRequest("http://localhost/api/service-record/link-token/context", {
            headers: { cookie: "service_record_access=persisted-access-token" },
        });

        const response = await getContext(request);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(context);
        expect(mockGet).toHaveBeenCalledWith("/service-record/context", {
            headers: { Authorization: "Bearer persisted-access-token" },
        });
    });
});

describe("session write preconditions BFF", () => {
    const params = { params: Promise.resolve({ token: "t", index: "7" }) };
    const body = { serviceDate: "2026-12-15" };
    const rowVersion = "a".repeat(64);

    it.each([
        ["PUT", saveSession, serverAPIClient.put, "/service-record/sessions/7"],
        ["POST", submitSession, serverAPIClient.post, "/service-record/sessions/7/submit"],
        ["DELETE", deleteSession, serverAPIClient.delete, "/service-record/sessions/7"],
    ] as const)("forwards both originating preconditions and the access cookie on %s", async (method, handler, upstream, path) => {
        const upstreamMock = upstream as jest.Mock;
        upstreamMock.mockResolvedValue({ status: 200, data: {} });
        const response = await handler(new NextRequest("http://localhost/api/service-record/t/sessions/7", {
            method,
            headers: {
                cookie: "service_record_access=synthetic-access",
                "x-service-record-insertion": "2",
                "x-service-record-row-version": rowVersion,
                "Content-Type": "application/json",
            },
            ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }),
        }), params);

        const config = { headers: {
            Authorization: "Bearer synthetic-access",
            "x-service-record-insertion": "2",
            "x-service-record-row-version": rowVersion,
        } };
        expect(upstreamMock).toHaveBeenLastCalledWith(path, ...(method === "DELETE" ? [config] : [body, config]));
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toContain("no-store");
    });

    it.each(["/insertionMarker", "/rowVersion"])("preserves a conflict at %s in the sanitized response", async (pointer) => {
        const problem = createProblemDetails({
            code: "REQUEST_CONFLICT",
            requestId: "e3b8cfea-187a-4958-a26a-32a4deef71eb",
            locale: "ko-KR",
            errors: [{ pointer, code: "INVALID_VALUE", location: "custom", detail: "회차를 다시 확인해 주세요." }],
        });
        mockPost.mockRejectedValue({ response: { status: 409, data: problem } });
        const response = await submitSession(new NextRequest("http://localhost/api/service-record/t/sessions/7/submit", {
            method: "POST", body: JSON.stringify(body),
        }), params);

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
            code: "REQUEST_CONFLICT", errors: [expect.objectContaining({ pointer })],
        });
    });

    it("forwards a present but empty version for server rejection", async () => {
        mockPost.mockResolvedValue({ status: 201, data: {} });
        await submitSession(new NextRequest("http://localhost/api/service-record/t/sessions/7/submit", {
            method: "POST",
            headers: { "x-service-record-row-version": "" },
            body: JSON.stringify(body),
        }), params);
        expect(mockPost).toHaveBeenLastCalledWith("/service-record/sessions/7/submit", body, {
            headers: expect.objectContaining({ "x-service-record-row-version": "" }),
        });
    });

    it("passes the saved session body through the public submit proxy", async () => {
        const saved = {
            id: "saved-row", serviceRecordCaseId: "case-one", sessionIndex: 7, caseSessionIndex: 7,
            serviceDate: "2026-12-15", locked: true, notes: "Saved notes", rowVersion,
        };
        mockPost.mockResolvedValue({ status: 201, data: saved });
        const response = await submitSession(new NextRequest("http://localhost/api/service-record/t/sessions/7/submit", {
            method: "POST", body: JSON.stringify(body),
        }), params);

        expect(response.status).toBe(201);
        expect(await response.json()).toEqual(saved);
    });
});


describe("session DELETE BFF", () => {
    it("forwards the access cookie and encoded index, preserves response, and disables caching", async () => {
        (serverAPIClient.delete as jest.Mock).mockResolvedValue({ status: 200, data: { deleted: true, sessionIndex: 1 } });
        const response = await deleteSession(new NextRequest("http://localhost/api/service-record/t/sessions/1", { method: "DELETE", headers: { cookie: "service_record_access=persisted-access-token" } }), { params: Promise.resolve({ token: "t", index: "1/2" }) });
        expect(serverAPIClient.delete).toHaveBeenCalledWith("/service-record/sessions/1%2F2", { headers: { Authorization: "Bearer persisted-access-token" } });
        expect(await response.json()).toEqual({ deleted: true, sessionIndex: 1 });
        expect(response.headers.get("cache-control")).toContain("no-store");
    });
    it.each([404, 409])("passes upstream %s problems through", async (status) => {
        (serverAPIClient.delete as jest.Mock).mockRejectedValue({ response: { status, data: { code: status === 404 ? "RESOURCE_NOT_FOUND" : "REQUEST_CONFLICT" } } });
        const response = await deleteSession(new NextRequest("http://localhost/api/service-record/t/sessions/1", { method: "DELETE" }), { params: Promise.resolve({ token: "t", index: "1" }) });
        expect(response.status).toBe(status);
    });
});
