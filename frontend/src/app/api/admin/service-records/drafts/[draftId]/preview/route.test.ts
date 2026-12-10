/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";

import { createProblemDetails } from "@babyjamjam/shared";
import {
    SERVICE_RECORD_HOUSEHOLD_HEADER,
    SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE,
} from "@/features/service-records/api/admin-service-record-edit.api";
import { serverAPIClient } from "@/lib/api/server";

import { POST } from "./route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: {
        post: jest.fn(),
    },
}));

const mockPost = serverAPIClient.post as jest.Mock;

function createPreviewRequest() {
    return new NextRequest("http://localhost/api/admin/service-records/drafts/draft-1/preview", {
        method: "POST",
        headers: { cookie: "auth_token=access-token", "content-type": "application/json" },
        body: JSON.stringify({ expectedDraftVersion: 2 }),
    });
}

describe("POST /api/admin/service-records/drafts/[draftId]/preview", () => {
    beforeEach(() => {
        mockPost.mockReset();
    });

    it("forwards the household display header", async () => {
        mockPost.mockResolvedValue({ status: 200, data: {} });
        const request = createPreviewRequest();
        const incomingValue = `${SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE}-future`;
        request.headers.set(SERVICE_RECORD_HOUSEHOLD_HEADER, incomingValue);
        request.headers.set("X-Unrelated", "ignored");

        const response = await POST(request, { params: Promise.resolve({ draftId: "draft-1" }) });

        expect(response.status).toBe(200);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/drafts/draft-1/preview",
            { expectedDraftVersion: 2 },
            { headers: { Authorization: "Bearer access-token", [SERVICE_RECORD_HOUSEHOLD_HEADER]: incomingValue } },
        );
    });

    it("does not invent the header", async () => {
        mockPost.mockResolvedValue({ status: 200, data: {} });

        const response = await POST(createPreviewRequest(), { params: Promise.resolve({ draftId: "draft-1" }) });

        expect(response.status).toBe(200);
        expect(mockPost).toHaveBeenCalledWith(
            "/admin/service-records/drafts/draft-1/preview",
            { expectedDraftVersion: 2 },
            { headers: { Authorization: "Bearer access-token" } },
        );
    });

    it("rejects an unauthenticated preview with a registered 401 problem body", async () => {
        const request = new NextRequest(
            "http://localhost/api/admin/service-records/drafts/draft-1/preview",
            { method: "POST" },
        );

        const response = await POST(request, { params: Promise.resolve({ draftId: "draft-1" }) });

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ code: "AUTH_REQUIRED" });
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects a malformed body with a registered validation problem", async () => {
        const request = new NextRequest(
            "http://localhost/api/admin/service-records/drafts/draft-1/preview",
            {
                method: "POST",
                headers: { cookie: "auth_token=access-token", "content-type": "application/json" },
                body: "[1,2,3]",
            },
        );

        const response = await POST(request, { params: Promise.resolve({ draftId: "draft-1" }) });

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
            code: "VALIDATION_FAILED",
            outcome: "NOT_APPLIED",
        });
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("propagates a registered upstream problem body with its status", async () => {
        const problem = createProblemDetails({
            code: "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE",
            requestId: "req-draft-preview",
            outcome: "NOT_APPLIED",
        });
        mockPost.mockRejectedValue({
            response: {
                status: 409,
                data: { ...problem, statusCode: problem.status, message: problem.detail, error: problem.detail },
            },
        });

        const request = new NextRequest(
            "http://localhost/api/admin/service-records/drafts/draft-1/preview",
            {
                method: "POST",
                headers: { cookie: "auth_token=access-token", "content-type": "application/json" },
                body: JSON.stringify({ plannedDate: "2026-09-18" }),
            },
        );
        const response = await POST(request, { params: Promise.resolve({ draftId: "draft-1" }) });

        expect(response.status).toBe(409);
        const body = await response.json();
        expect(body).toMatchObject({
            code: "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE",
            status: 409,
        });
    });

    it("keeps a known scheduleCode and reduced blockingReasons on a 409, dropping other members", async () => {
        const problem = createProblemDetails({
            code: "REQUEST_CONFLICT",
            requestId: "req-draft-preview-schedule",
            outcome: "NOT_APPLIED",
        });
        mockPost.mockRejectedValue({
            response: {
                status: 409,
                data: {
                    ...problem,
                    statusCode: problem.status,
                    message: problem.detail,
                    error: problem.detail,
                    scheduleCode: "UNSUPPORTED_HOLIDAY_YEAR",
                    blockingReasons: [{ code: "NON_SERVICE_DAY", sessionIndex: 4, message: "private" }],
                    stack: "Error: secret",
                },
            },
        });

        const request = new NextRequest(
            "http://localhost/api/admin/service-records/drafts/draft-1/preview",
            {
                method: "POST",
                headers: { cookie: "auth_token=access-token", "content-type": "application/json" },
                body: JSON.stringify({ expectedDraftVersion: 2 }),
            },
        );
        const response = await POST(request, { params: Promise.resolve({ draftId: "draft-1" }) });

        expect(response.status).toBe(409);
        const body = await response.json();
        expect(body).toMatchObject({ scheduleCode: "UNSUPPORTED_HOLIDAY_YEAR" });
        expect(body.blockingReasons).toEqual([{ code: "NON_SERVICE_DAY", sessionIndex: 4 }]);
        expect(body).not.toHaveProperty("stack");
    });
});
