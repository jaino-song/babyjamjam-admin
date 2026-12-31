/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { createProblemDetails } from "@babyjamjam/shared";
import { serverAPIClient } from "@/lib/api/server";
import { POST } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { post: jest.fn() } }));

const mockPost = jest.mocked(serverAPIClient.post);
const body = { endDate: "2026-04-28", expectedEndDate: "2026-04-30" };
const context = { params: Promise.resolve({ id: "7" }) };

function request(authenticated = true) {
    return new NextRequest("http://localhost/api/clients/7/end-date-change/preview", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            ...(authenticated ? { cookie: "auth_token=access-token" } : {}),
        },
        body: JSON.stringify(body),
    });
}

describe("POST /api/clients/[id]/end-date-change/preview", () => {
    beforeEach(() => { mockPost.mockReset(); });

    it("forwards the body and bearer token and returns the preview", async () => {
        const preview = { kind: "NONE", decisionKey: null };
        mockPost.mockResolvedValue({ data: preview });

        const response = await POST(request(), context);

        expect(mockPost).toHaveBeenCalledWith("/clients/7/end-date-change/preview", body, {
            headers: { Authorization: "Bearer access-token" },
        });
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(preview);
    });

    it("passes a 409 problem through with its status and code", async () => {
        const problem = createProblemDetails({
            code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
            status: 409,
            requestId: "req-end-date-change",
        });
        mockPost.mockRejectedValue({ response: { status: problem.status, data: problem } });

        const response = await POST(request(), context);

        expect(response.status).toBe(409);
        expect(response.headers.get("Content-Type")).toBe("application/problem+json");
        await expect(response.json()).resolves.toEqual(expect.objectContaining(problem));
    });

    it("returns 401 without the cookie and does not proxy", async () => {
        const response = await POST(request(false), context);

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
        expect(mockPost).not.toHaveBeenCalled();
    });
});
