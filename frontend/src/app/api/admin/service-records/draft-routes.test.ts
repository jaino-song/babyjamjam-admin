/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { createProblemDetails } from "@babyjamjam/shared";

import { serverAPIClient } from "@/lib/api/server";

import { GET as getDraft, POST as startDraft } from "./client/[clientId]/draft/route";
import { PATCH as updateDraft } from "./drafts/[draftId]/route";
import { POST as discardDraft } from "./drafts/[draftId]/discard/route";
import { POST as previewDraft } from "./drafts/[draftId]/preview/route";
import { POST as confirmDraft } from "./drafts/[draftId]/confirm/route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: {
        get: jest.fn(),
        post: jest.fn(),
        patch: jest.fn(),
    },
}));

const mockGet = serverAPIClient.get as jest.Mock;
const mockPost = serverAPIClient.post as jest.Mock;
const mockPatch = serverAPIClient.patch as jest.Mock;

function createRequest(
    path: string,
    method: string,
    body?: object | string | null,
    authenticated = true,
): NextRequest {
    const bodyValue = typeof body === "string"
        ? body
        : body === null
            ? "null"
            : body === undefined
                ? undefined
                : JSON.stringify(body);
    return new NextRequest(`http://localhost${path}`, {
        method,
        headers: {
            ...(authenticated ? { cookie: "auth_token=token-1" } : {}),
            ...(bodyValue !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(bodyValue !== undefined ? { body: bodyValue } : {}),
    });
}

describe("service-record draft proxy routes", () => {
    beforeEach(() => {
        mockGet.mockReset();
        mockPost.mockReset();
        mockPatch.mockReset();
    });

    it("requires authentication for draft reads and never calls upstream", async () => {
        const response = await getDraft(
            createRequest("/api/admin/service-records/client/17/draft", "GET", undefined, false),
            { params: Promise.resolve({ clientId: "17" }) },
        );

        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toContain("no-store");
        await expect(response.json()).resolves.toMatchObject({
            code: "AUTH_REQUIRED",
            status: 401,
        });
        expect(response.headers.get("Content-Type")).toContain("application/problem+json");
        expect(mockGet).not.toHaveBeenCalled();
    });

    it("forwards encoded client ids for bodyless reads and resumes", async () => {
        mockGet.mockResolvedValue({ status: 200, data: { draft: null } });
        mockPost.mockResolvedValue({ status: 201, data: { draft: { id: "draft-1" } } });

        const readResponse = await getDraft(
            createRequest("/api/admin/service-records/client/17%2F1/draft", "GET"),
            { params: Promise.resolve({ clientId: "17/1" }) },
        );
        const startResponse = await startDraft(
            createRequest("/api/admin/service-records/client/17%2F1/draft", "POST", { expectedSourceCaseVersion: 7 }),
            { params: Promise.resolve({ clientId: "17/1" }) },
        );

        expect(readResponse.status).toBe(200);
        expect(mockGet).toHaveBeenCalledWith(
            "/admin/service-records/client/17%2F1/draft",
            { headers: { Authorization: "Bearer token-1" } },
        );
        expect(startResponse.status).toBe(201);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/client/17%2F1/draft",
            { expectedSourceCaseVersion: 7 },
            { headers: { Authorization: "Bearer token-1" } },
        );
    });

    it("forwards CAS update and discard bodies without changing their authority", async () => {
        mockPatch.mockResolvedValue({ status: 200, data: { draft: { draftVersion: 2 } } });
        mockPost.mockResolvedValue({ status: 200, data: { draft: { status: "DISCARDED" } } });

        const updateResponse = await updateDraft(
            createRequest("/api/admin/service-records/drafts/draft%2F1", "PATCH", {
                expectedDraftVersion: 1,
                changes: { sessions: [{ sessionIndex: 1, serviceDate: "2026-07-10" }] },
            }),
            { params: Promise.resolve({ draftId: "draft/1" }) },
        );
        const discardResponse = await discardDraft(
            createRequest("/api/admin/service-records/drafts/draft%2F1/discard", "POST", { expectedDraftVersion: 2 }),
            { params: Promise.resolve({ draftId: "draft/1" }) },
        );

        expect(updateResponse.status).toBe(200);
        expect(mockPatch).toHaveBeenCalledWith(
            "/admin/service-records/drafts/draft%2F1",
            { expectedDraftVersion: 1, changes: { sessions: [{ sessionIndex: 1, serviceDate: "2026-07-10" }] } },
            { headers: { Authorization: "Bearer token-1" } },
        );
        expect(discardResponse.status).toBe(200);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/drafts/draft%2F1/discard",
            { expectedDraftVersion: 2 },
            { headers: { Authorization: "Bearer token-1" } },
        );
    });

    it("forwards read-only preview requests with the draft version", async () => {
        mockPost.mockResolvedValue({ status: 200, data: { previewId: "preview-1", blockingReasons: [] } });

        const response = await previewDraft(
            createRequest("/api/admin/service-records/drafts/draft%2F1/preview", "POST", { expectedDraftVersion: 3 }),
            { params: Promise.resolve({ draftId: "draft/1" }) },
        );

        expect(response.status).toBe(200);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/drafts/draft%2F1/preview",
            { expectedDraftVersion: 3 },
            { headers: { Authorization: "Bearer token-1" } },
        );
    });

    it("forwards the exact preview-bound confirm body and preserves upstream status", async () => {
        mockPost.mockResolvedValue({
            status: 200,
            data: {
                status: "confirmed",
                draftId: "draft/1",
            },
        });

        const body = {
            expectedDraftVersion: 3,
            previewId: "preview-1",
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        };
        const response = await confirmDraft(
            createRequest("/api/admin/service-records/drafts/draft%2F1/confirm", "POST", body),
            { params: Promise.resolve({ draftId: "draft/1" }) },
        );

        expect(response.status).toBe(200);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/drafts/draft%2F1/confirm",
            body,
            { headers: { Authorization: "Bearer token-1" } },
        );
    });

    it("requires authentication and a JSON object before confirm upstream", async () => {
        const unauthenticated = await confirmDraft(
            createRequest("/api/admin/service-records/drafts/draft-1/confirm", "POST", {
                expectedDraftVersion: 1,
                previewId: "preview-1",
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            }, false),
            { params: Promise.resolve({ draftId: "draft-1" }) },
        );
        const malformed = await confirmDraft(
            createRequest("/api/admin/service-records/drafts/draft-1/confirm", "POST", "[]"),
            { params: Promise.resolve({ draftId: "draft-1" }) },
        );

        expect(unauthenticated.status).toBe(401);
        expect(malformed.status).toBe(400);
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects unauthenticated and malformed preview requests before upstream", async () => {
        const unauthenticated = await previewDraft(
            createRequest("/api/admin/service-records/drafts/draft-1/preview", "POST", { expectedDraftVersion: 1 }, false),
            { params: Promise.resolve({ draftId: "draft-1" }) },
        );
        const malformed = await previewDraft(
            createRequest("/api/admin/service-records/drafts/draft-1/preview", "POST", "{invalid"),
            { params: Promise.resolve({ draftId: "draft-1" }) },
        );

        expect(unauthenticated.status).toBe(401);
        expect(malformed.status).toBe(400);
        expect(mockPost).not.toHaveBeenCalled();
    });

    it.each([403, 404, 409])("preserves upstream status %s for CAS operations", async (status) => {
        mockPatch.mockRejectedValue({
            isAxiosError: true,
            response: { status, data: { code: `DRAFT_${status}` } },
        });

        const response = await updateDraft(
            createRequest("/api/admin/service-records/drafts/draft-1", "PATCH", {
                expectedDraftVersion: 1,
                changes: {},
            }),
            { params: Promise.resolve({ draftId: "draft-1" }) },
        );

        expect(response.status).toBe(status);
        // errorResponse passes the legacy upstream `code` through and adds the
        // ko-KR status copy as the compatibility `error` alias.
        await expect(response.json()).resolves.toMatchObject({ code: `DRAFT_${status}` });
    });

    it.each([
        ["start", "{invalid", "start"],
        ["start", "42", "start"],
        ["start", "null", "start"],
        ["start", "[]", "start"],
        ["update", "{invalid", "update"],
        ["update", "42", "update"],
        ["update", "null", "update"],
        ["update", "[]", "update"],
        ["discard", "{invalid", "discard"],
        ["discard", "42", "discard"],
        ["discard", "null", "discard"],
        ["discard", "[]", "discard"],
    ])("rejects %s mutation body %s before any upstream mutation", async (operation, rawBody) => {
        const request = createRequest(
            operation === "start"
                ? "/api/admin/service-records/client/17/draft"
                : "/api/admin/service-records/drafts/draft-1",
            operation === "update" ? "PATCH" : "POST",
            rawBody,
        );
        const response = operation === "start"
            ? await startDraft(request, { params: Promise.resolve({ clientId: "17" }) })
            : operation === "update"
                ? await updateDraft(request, { params: Promise.resolve({ draftId: "draft-1" }) })
                : await discardDraft(
                    createRequest(
                        "/api/admin/service-records/drafts/draft-1/discard",
                        "POST",
                        rawBody,
                    ),
                    { params: Promise.resolve({ draftId: "draft-1" }) },
                );

        expect(response.status).toBe(400);
        // start/discard now speak the shared validation problem contract, like
        // update/preview.
        const body = await response.json();
        expect(body).toMatchObject({
            code: "VALIDATION_FAILED",
            outcome: "NOT_APPLIED",
            error: "Request body must be valid JSON",
        });
        expect(response.headers.get("Content-Type")).toContain("application/problem+json");
        expect(mockPost).not.toHaveBeenCalled();
        expect(mockPatch).not.toHaveBeenCalled();
    });

    it("accepts an omitted optional start body as an empty object", async () => {
        mockPost.mockResolvedValue({ status: 201, data: { draft: { id: "draft-1" } } });

        const response = await startDraft(
            createRequest("/api/admin/service-records/client/17/draft", "POST"),
            { params: Promise.resolve({ clientId: "17" }) },
        );

        expect(response.status).toBe(201);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/client/17/draft",
            {},
            { headers: { Authorization: "Bearer token-1" } },
        );
    });

    it("sanitizes an upstream draft-read failure instead of reflecting it", async () => {
        mockGet.mockRejectedValue({
            response: { status: 500, data: { message: "draft shard-9 exploded" } },
        });
        const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

        try {
            const response = await getDraft(
                createRequest("/api/admin/service-records/client/17/draft", "GET"),
                { params: Promise.resolve({ clientId: "17" }) },
            );

            expect(response.status).toBe(500);
            const body = await response.json();
            expect(typeof body.error).toBe("string");
            expect(JSON.stringify(body)).not.toContain("shard-9");
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    it.each(["SERVICE_DATE_OUT_OF_RANGE", "UNKNOWN_SCHEDULE_CODE"])(
        "sanitizes a refused date move with schedule code %s", async (scheduleCode) => {
            mockPatch.mockRejectedValue({ response: { status: 400, data: {
                ...createProblemDetails({ code: "VALIDATION_FAILED", requestId: "req-date-move", outcome: "NOT_APPLIED" }),
                message: "고를 수 있는 기간이 아니에요.",
                sessionIndex: 3,
                scheduleCode,
            } } });
            const response = await updateDraft(
                createRequest("/api/admin/service-records/drafts/draft-1", "PATCH", {
                    expectedDraftVersion: 1,
                    changes: {},
                    dateMove: { sessionIndex: 3, toDate: "2026-08-01", shiftFollowing: false },
                }),
                { params: Promise.resolve({ draftId: "draft-1" }) },
            );
            expect(response.status).toBe(400);
            const body = await response.json();
            expect(body).not.toHaveProperty("message");
            expect(JSON.stringify(body)).not.toContain("고를 수 있는 기간이 아니에요.");
            if (scheduleCode === "SERVICE_DATE_OUT_OF_RANGE") {
                expect(body).toMatchObject({ scheduleCode, sessionIndex: 3 });
            } else {
                expect(body).not.toHaveProperty("scheduleCode");
                expect(body).not.toHaveProperty("sessionIndex");
            }
        },
    );

    it("keeps an upstream confirm conflict code without its private message", async () => {
        mockPost.mockRejectedValue({
            response: {
                status: 409,
                data: { code: "DRAFT_VERSION_CONFLICT", message: "cas private internals" },
            },
        });
        const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

        try {
            const response = await confirmDraft(
                createRequest("/api/admin/service-records/drafts/draft-1/confirm", "POST", {
                    expectedDraftVersion: 1,
                    previewId: "preview-1",
                    idempotencyKey: "11111111-1111-4111-8111-111111111111",
                }),
                { params: Promise.resolve({ draftId: "draft-1" }) },
            );

            expect(response.status).toBe(409);
            const body = await response.json();
            expect(body).toMatchObject({ code: "DRAFT_VERSION_CONFLICT" });
            expect(JSON.stringify(body)).not.toContain("cas private internals");
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    describe("blockingOperation on a confirm conflict", () => {
        const confirmWithUpstream409 = async (data: unknown) => {
            mockPost.mockRejectedValue({ response: { status: 409, data } });
            const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
            try {
                return await confirmDraft(
                    createRequest("/api/admin/service-records/drafts/draft-1/confirm", "POST", {
                        expectedDraftVersion: 1,
                        previewId: "preview-1",
                        idempotencyKey: "11111111-1111-4111-8111-111111111111",
                    }),
                    { params: Promise.resolve({ draftId: "draft-1" }) },
                );
            } finally {
                consoleErrorSpy.mockRestore();
            }
        };

        it("re-attaches a validated blockingOperation to the sanitized 409", async () => {
            const response = await confirmWithUpstream409({
                code: "DRAFT_VERSION_CONFLICT",
                message: "cas private internals",
                blockingOperation: { operation: "contract_period", status: "RUNNING", lastErrorCode: "ERR_1" },
            });

            expect(response.status).toBe(409);
            const body = await response.json();
            expect(body).toMatchObject({
                code: "DRAFT_VERSION_CONFLICT",
                blockingOperation: { operation: "contract_period", status: "RUNNING", lastErrorCode: "ERR_1" },
            });
            expect(JSON.stringify(body)).not.toContain("cas private internals");
        });

        it("nulls unsafe status and lastErrorCode strings", async () => {
            const response = await confirmWithUpstream409({
                code: "DRAFT_VERSION_CONFLICT",
                blockingOperation: {
                    operation: "receipt_refresh",
                    status: "has spaces and <script>",
                    lastErrorCode: "x".repeat(81),
                },
            });

            await expect(response.json()).resolves.toMatchObject({
                blockingOperation: { operation: "receipt_refresh", status: null, lastErrorCode: null },
            });
        });

        it("omits the field for an unknown operation or a non-409 status", async () => {
            const unknownOperation = await confirmWithUpstream409({
                code: "DRAFT_VERSION_CONFLICT",
                blockingOperation: { operation: "drop_tables", status: "RUNNING" },
            });
            expect(unknownOperation.status).toBe(409);
            expect(await unknownOperation.json()).not.toHaveProperty("blockingOperation");

            mockPost.mockRejectedValue({
                response: { status: 500, data: { blockingOperation: { operation: "contract_period" } } },
            });
            const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
            try {
                const serverError = await confirmDraft(
                    createRequest("/api/admin/service-records/drafts/draft-1/confirm", "POST", {
                        expectedDraftVersion: 1,
                        previewId: "preview-1",
                        idempotencyKey: "11111111-1111-4111-8111-111111111111",
                    }),
                    { params: Promise.resolve({ draftId: "draft-1" }) },
                );
                expect(await serverError.json()).not.toHaveProperty("blockingOperation");
            } finally {
                consoleErrorSpy.mockRestore();
            }
        });
    });
});
