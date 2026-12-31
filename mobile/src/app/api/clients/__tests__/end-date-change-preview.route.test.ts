/** @jest-environment node */
import { createProblemDetails } from "@babyjamjam/shared";
import type { ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";
import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import { POST as previewEndDateChange } from "../[id]/end-date-change/preview/route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { post: jest.fn() } }));

const mockPost = jest.mocked(serverAPIClient.post);
const body = { endDate: "2026-04-28", expectedEndDate: "2026-04-30" };

function send(id: string, data: unknown, auth = true) {
    const request = new NextRequest(`http://localhost/api/clients/${id}/end-date-change/preview`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(auth && { cookie: "auth_token=test-token" }),
        },
        body: JSON.stringify(data),
    });
    return previewEndDateChange(request, { params: Promise.resolve({ id }) });
}

describe("POST /api/clients/[id]/end-date-change/preview", () => {
    beforeEach(() => mockPost.mockReset());

    it.each([body, { endDate: body.endDate, expectedEndDate: null }, { endDate: body.endDate }])(
        "forwards %o with the bearer token and passes the preview through",
        async (input) => {
            const answer: ClientEndDateChangePreview = {
                kind: "SLIDE", decisionKey: "preview-key", sessionCount: 20, preview: null, refusal: null,
                period: {
                    before: { startDate: "2026-04-03", endDate: "2026-04-30" },
                    after: { startDate: "2026-04-01", endDate: "2026-04-28" },
                },
            };
            mockPost.mockResolvedValue({ status: 200, data: answer });

            const response = await send("7", input);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(answer);
            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(mockPost).toHaveBeenCalledWith("/clients/7/end-date-change/preview", input, {
                headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
            });
        },
    );

    it.each([
        ["7", { endDate: "2026-4-28" }],
        ["7", { ...body, expectedEndDate: "2026-4-30" }],
        ["not-an-id", body],
    ])("answers 400 for id %s and body %o", async (id, input) => {
        const response = await send(id, input);

        expect(response.status).toBe(400);
        expect(mockPost).not.toHaveBeenCalled();
    });

    it("passes through the status and code of a 409 problem", async () => {
        const problem = createProblemDetails("SERVICE_RECORD_WRITE_TARGET_CHANGED", "req-end-date-preview");
        mockPost.mockRejectedValue({ response: { status: 409, data: problem } });
        const log = jest.spyOn(console, "error").mockImplementation(() => {});
        try {
            const response = await send("7", body);

            expect(response.status).toBe(409);
            expect(response.headers.get("Content-Type")).toBe("application/problem+json");
            expect(await response.json()).toMatchObject({ status: 409, code: problem.code });
        } finally {
            log.mockRestore();
        }
    });

    it("answers 401 without the token", async () => {
        const response = await send("7", body, false);

        expect(response.status).toBe(401);
        expect(mockPost).not.toHaveBeenCalled();
    });
});
