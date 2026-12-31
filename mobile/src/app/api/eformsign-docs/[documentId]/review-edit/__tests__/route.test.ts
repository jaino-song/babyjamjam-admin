/**
 * @jest-environment node
 */
import { AxiosError, AxiosHeaders } from "axios";
import { createProblemDetails } from "@babyjamjam/shared";
import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import { GET, POST } from "../route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: {
        get: jest.fn(),
        post: jest.fn(),
    },
}));

const mockGet = serverAPIClient.get as jest.Mock;
const mockPost = serverAPIClient.post as jest.Mock;
const URL = "http://localhost/api/eformsign-docs/doc-1/review-edit";
const context = { params: Promise.resolve({ documentId: "doc-1" }) };
const saveBody = { revision: 11, changes: { provider1Name: "새이름" } };

function readRequest(authenticated = true): NextRequest {
    return new NextRequest(URL, { headers: authenticated ? { cookie: "auth_token=token-1" } : {} });
}

function saveRequest(authenticated = true): NextRequest {
    return new NextRequest(URL, {
        method: "POST",
        headers: {
            ...(authenticated ? { cookie: "auth_token=token-1" } : {}),
            "content-type": "application/json",
        },
        body: JSON.stringify(saveBody),
    });
}

function upstreamError(status: number, data: unknown): AxiosError {
    return new AxiosError("upstream", "ERR_BAD_RESPONSE", undefined, undefined, {
        status,
        statusText: String(status),
        headers: {},
        config: { headers: new AxiosHeaders() },
        data,
    });
}

beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe("GET /api/eformsign-docs/[documentId]/review-edit", () => {
    it("forwards the read to the backend with the session token", async () => {
        const snapshot = { revision: 11, values: { provider1Name: "이전이름" } };
        mockGet.mockResolvedValue({ status: 200, data: snapshot });

        const response = await GET(readRequest(), context);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(snapshot);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(mockGet).toHaveBeenCalledWith(
            "/eformsign-docs/doc-1/review-edit",
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: "Bearer token-1" }),
            }),
        );
    });

    it("passes an upstream conflict through with its status and problem body", async () => {
        mockGet.mockRejectedValue(upstreamError(
            409,
            createProblemDetails({ code: "REQUEST_CONFLICT", requestId: "req-1", outcome: "NOT_APPLIED" }),
        ));

        const response = await GET(readRequest(), context);

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({ code: "REQUEST_CONFLICT", status: 409 });
    });

    it("url-encodes the document id in the backend path", async () => {
        mockGet.mockResolvedValue({ status: 200, data: {} });

        await GET(readRequest(), { params: Promise.resolve({ documentId: "a/b?c=1" }) });

        expect(mockGet.mock.calls[0][0]).toBe("/eformsign-docs/a%2Fb%3Fc%3D1/review-edit");
    });

    it("requires authentication before contacting the backend", async () => {
        const response = await GET(readRequest(false), context);

        expect(response.status).toBe(401);
        expect(mockGet).not.toHaveBeenCalled();
    });
});

describe("POST /api/eformsign-docs/[documentId]/review-edit", () => {
    it("forwards the body and token, waiting long enough for the headless save", async () => {
        mockPost.mockResolvedValue({ status: 200, data: { ok: true } });

        const response = await POST(saveRequest(), context);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ ok: true });
        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(mockPost).toHaveBeenCalledWith(
            "/eformsign-docs/doc-1/review-edit",
            saveBody,
            { headers: { Authorization: "Bearer token-1" }, timeout: 170_000 },
        );
    });

    it.each([
        ["a missing revision", { changes: { provider1Name: "새이름" } }],
        ["a revision below 1", { revision: 0, changes: { provider1Name: "새이름" } }],
        ["changes that are not an object", { revision: 11, changes: "provider1Name" }],
    ])("refuses %s without calling the backend", async (_label, body) => {
        const request = new NextRequest(URL, {
            method: "POST",
            headers: { cookie: "auth_token=token-1", "content-type": "application/json" },
            body: JSON.stringify(body),
        });

        const response = await POST(request, context);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ code: "VALIDATION_FAILED", outcome: "NOT_APPLIED" });
        expect(mockPost).not.toHaveBeenCalled();
    });

    it.each([
        ["REQUEST_STALE" as const, 409],
        ["DISPATCH_UNCERTAIN" as const, 502],
    ])("keeps %s so the dialog can tell the outcomes apart", async (code, status) => {
        mockPost.mockRejectedValue(upstreamError(
            status,
            createProblemDetails({ code, requestId: "req-1" }),
        ));

        const response = await POST(saveRequest(), context);

        expect(response.status).toBe(status);
        await expect(response.json()).resolves.toMatchObject({ code, status });
    });

    it("keeps the field errors of a validation failure", async () => {
        const errors = [{
            pointer: "/changes/provider1Contact",
            code: "INVALID_FORMAT" as const,
            detail: "invalid",
            location: "body" as const,
        }];
        mockPost.mockRejectedValue(upstreamError(
            400,
            createProblemDetails({ code: "VALIDATION_FAILED", requestId: "req-1", errors }),
        ));

        const response = await POST(saveRequest(), context);

        expect(response.status).toBe(400);
        const body = await response.json();
        expect(body.code).toBe("VALIDATION_FAILED");
        expect(body.errors).toEqual([
            expect.objectContaining({ pointer: "/changes/provider1Contact", code: "INVALID_FORMAT" }),
        ]);
    });

    it("does not pass an unrecognised upstream body to the browser", async () => {
        mockPost.mockRejectedValue(upstreamError(500, { message: "internal detail" }));

        const response = await POST(saveRequest(), context);

        expect(response.status).toBe(500);
        expect(JSON.stringify(await response.json())).not.toContain("internal detail");
    });

    it("url-encodes the document id in the backend path", async () => {
        mockPost.mockResolvedValue({ status: 200, data: { ok: true } });

        await POST(saveRequest(), { params: Promise.resolve({ documentId: "a/b" }) });

        expect(mockPost.mock.calls[0][0]).toBe("/eformsign-docs/a%2Fb/review-edit");
    });

    it("requires authentication before contacting the backend", async () => {
        const response = await POST(saveRequest(false), context);

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ code: "AUTH_REQUIRED" });
        expect(mockPost).not.toHaveBeenCalled();
    });
});
