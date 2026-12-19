/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { createProblemDetails } from "@babyjamjam/shared";
import { serverAPIClient } from "@/lib/api/server";
import { POST } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { post: jest.fn() } }));

const mockPost = jest.mocked(serverAPIClient.post);
const context = { params: Promise.resolve({ id: "75" }) };

function request(authenticated = true) {
    return new NextRequest("http://localhost/api/clients/75/terminate/preview", {
        method: "POST",
        headers: authenticated ? { cookie: "auth_token=test-access-token" } : {},
    });
}

describe("POST /api/clients/[id]/terminate/preview", () => {
    beforeEach(() => mockPost.mockReset());

    it("returns the registered 401 problem without proxying an unauthenticated request", async () => {
        const response = await POST(request(false), context);

        expect(response.status).toBe(401);
        expect(response.headers.get("Content-Type")).toBe("application/problem+json");
        await expect(response.json()).resolves.toMatchObject({ code: "AUTH_REQUIRED", status: 401 });
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("forwards a bodyless POST with an encoded client id and returns the preview", async () => {
        const preview = { state: "legacy" };
        mockPost.mockResolvedValue({ data: preview });

        const response = await POST(request(), { params: Promise.resolve({ id: "75/extra" }) });

        expect(mockPost).toHaveBeenCalledWith("/clients/75%2Fextra/terminate/preview", undefined, {
            headers: { Authorization: "Bearer test-access-token" },
        });
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(preview);
    });

    it("passes through a registered 409 problem", async () => {
        const problem = createProblemDetails("REQUEST_CONFLICT", "req-termination-preview");
        mockPost.mockRejectedValue({ response: { status: 409, data: problem } });

        const response = await POST(request(), context);

        expect(response.status).toBe(409);
        expect(response.headers.get("Content-Type")).toBe("application/problem+json");
        await expect(response.json()).resolves.toMatchObject(problem);
    });
});
