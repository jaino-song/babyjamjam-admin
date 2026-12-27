/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";

import { createProblemDetails } from "@babyjamjam/shared";
import { serverAPIClient } from "@/lib/api/server";

import { POST } from "./route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: {
        post: jest.fn(),
    },
}));

const mockPost = serverAPIClient.post as jest.Mock;

describe("POST /api/admin/service-records/schedules/[scheduleId]/reset-link", () => {
    beforeEach(() => {
        mockPost.mockReset();
    });

    it("rejects an unauthenticated reset with a registered 401 problem body", async () => {
        const request = new NextRequest(
            "http://localhost/api/admin/service-records/schedules/sch-1/reset-link",
            { method: "POST" },
        );

        const response = await POST(request, { params: Promise.resolve({ scheduleId: "sch-1" }) });

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ code: "AUTH_REQUIRED" });
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("propagates a registered upstream problem body with its status", async () => {
        const problem = createProblemDetails({
            code: "SCHEDULE_RETENTION_BLOCKED",
            requestId: "req-reset-link",
            outcome: "NOT_APPLIED",
        });
        mockPost.mockRejectedValue({
            response: {
                status: 409,
                data: { ...problem, statusCode: problem.status, message: problem.detail, error: problem.detail },
            },
        });

        const request = new NextRequest(
            "http://localhost/api/admin/service-records/schedules/sch-1/reset-link",
            {
                method: "POST",
                headers: { cookie: "auth_token=access-token", "content-type": "application/json" },
                body: "{}",
            },
        );
        const response = await POST(request, { params: Promise.resolve({ scheduleId: "sch-1" }) });

        expect(response.status).toBe(409);
        const body = await response.json();
        expect(body).toMatchObject({ code: "SCHEDULE_RETENTION_BLOCKED", status: 409 });
    });

    it("sanitizes a transport failure without reflecting internal details", async () => {
        const url = `https://example.test/service-record/efl_bundle__${"A".repeat(35)}`;
        const log = jest.spyOn(console, "error").mockImplementation(() => {});
        mockPost.mockRejectedValue(new Error(`upstream socket closed ${url}`));

        const request = new NextRequest(
            "http://localhost/api/admin/service-records/schedules/sch-1/reset-link",
            {
                method: "POST",
                headers: { cookie: "auth_token=access-token" },
            },
        );
        const response = await POST(request, { params: Promise.resolve({ scheduleId: "sch-1" }) });

        expect(response.status).toBe(500);
        const body = await response.json();
        expect(typeof body.error).toBe("string");
        expect(body.error).not.toContain("socket");
        expect(JSON.stringify(log.mock.calls)).not.toContain(url);
        log.mockRestore();
    });
    const idempotencyKey = "fdcb5822-745b-4ceb-981b-33287aeafb12";
    const body = {
        employeeId: 31,
        members: [1, 2].map((assignmentVersion) => ({
            caseId: `10000000-0000-4000-8000-00000000000${assignmentVersion}`,
            assignmentVersion,
        })),
    };
    const url = "http://localhost/api/admin/service-records/schedules/11/reset-link";

    it("forwards a valid idempotency key without modifying the reset body", async () => {
        mockPost.mockResolvedValue({ data: {}, status: 201 });
        const response = await POST(new NextRequest(url, {
            method: "POST",
            headers: { cookie: "auth_token=access-token", "Idempotency-Key": idempotencyKey },
            body: JSON.stringify(body),
        }), { params: Promise.resolve({ scheduleId: "11" }) });

        expect(response.status).toBe(201);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(mockPost).toHaveBeenCalledWith("/admin/service-records/schedules/11/reset-link", body, {
            headers: { Authorization: "Bearer access-token", "Idempotency-Key": idempotencyKey },
        });
    });

    it.each(["", "invalid", `${idempotencyKey}, ${idempotencyKey}`])("rejects malformed supplied idempotency headers", async (value) => {
        const response = await POST(new NextRequest(url, {
            method: "POST",
            headers: { cookie: "auth_token=access-token", "Idempotency-Key": value },
            body: JSON.stringify(body),
        }), { params: Promise.resolve({ scheduleId: "11" }) });

        expect(response.status).toBe(400);
        expect(mockPost).not.toHaveBeenCalled();
    });

});
