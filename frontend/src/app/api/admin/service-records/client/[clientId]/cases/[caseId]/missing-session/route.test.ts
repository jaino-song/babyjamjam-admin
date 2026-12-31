/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { createProblemDetails } from "@babyjamjam/shared";

import { serverAPIClient } from "@/lib/api/server";

import { GET, POST } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { get: jest.fn(), post: jest.fn() } }));

const context = { params: Promise.resolve({ clientId: "42", caseId: "case/december" }) };
const upstream = "/admin/service-records/client/42/cases/case%2Fdecember/missing-session";
const auth = { headers: { Authorization: "Bearer fixture-token" } };
const move = { serviceDate: "2026-12-16", from: 7, to: 8 };
const preview = { caseId: "case/december", serviceDate: "2026-12-15", sessionIndex: 7, moves: [move], fingerprint: "fixture-plan" };

function request(method: "GET" | "POST", body?: string, authenticated = true) {
    return new NextRequest(`http://localhost/api${upstream}`, {
        method, body,
        headers: authenticated ? { cookie: "auth_token=fixture-token", "Content-Type": "application/json" } : {},
    });
}

beforeEach(() => jest.resetAllMocks());

it("proxies current eligibility and history with no-store and authenticated explicit case scope", async () => {
    const details = {
        caseId: "case/december", expectedVersion: 5, eligibleDates: ["2026-12-15"], totalSessions: 40,
        sessions: [{ serviceDate: move.serviceDate, sessionIndex: move.from, locked: true }], history: [],
    };
    jest.mocked(serverAPIClient.get).mockResolvedValue({ status: 200, data: details });

    const response = await GET(request("GET"), context);

    expect(serverAPIClient.get).toHaveBeenCalledWith(upstream, auth);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual(details);
});

it.each([{ confirm: false }, { confirm: true, fingerprint: "fixture-plan" }])("forwards the frozen POST contract ($confirm)", async (mode) => {
    jest.mocked(serverAPIClient.post).mockResolvedValue({ status: 200, data: preview });
    const body = { serviceDate: preview.serviceDate, expectedVersion: 5, ...mode };

    const response = await POST(request("POST", JSON.stringify(body)), context);

    expect(serverAPIClient.post).toHaveBeenCalledWith(upstream, body, auth);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual(preview);
});

it("rejects unauthenticated reads, writes and malformed JSON locally", async () => {
    expect((await GET(request("GET", undefined, false), context)).status).toBe(401);
    expect((await POST(request("POST", "{}", false), context)).status).toBe(401);
    expect((await POST(request("POST", "{"), context)).status).toBe(400);
    expect(serverAPIClient.get).not.toHaveBeenCalled();
    expect(serverAPIClient.post).not.toHaveBeenCalled();
});

it("preserves the upstream request-conflict status and problem code", async () => {
    jest.spyOn(console, "error").mockImplementationOnce(() => undefined);
    jest.mocked(serverAPIClient.post).mockRejectedValue({
        response: { status: 409, data: createProblemDetails({ status: 409, code: "REQUEST_CONFLICT", requestId: "fixture-request-1" }) },
    });

    const response = await POST(request("POST", JSON.stringify({ serviceDate: preview.serviceDate, expectedVersion: 5, confirm: false })), context);

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ status: 409, code: "REQUEST_CONFLICT" });
});
