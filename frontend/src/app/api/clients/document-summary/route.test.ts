/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";

import { GET as getClients } from "@/app/api/clients/route";
import { GET as getDocuments } from "@/app/api/eformsign/documents/route";
import { serverAPIClient } from "@/lib/api/server";
import { GET } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { get: jest.fn(), post: jest.fn() } }));

const mockGet = serverAPIClient.get as jest.Mock;
const request = (path: string, cookie = "auth_token=access-token") =>
    new NextRequest(`http://localhost${path}`, { headers: { cookie } });

beforeEach(() => mockGet.mockReset());

it("returns the document states with the user's own token", async () => {
    const summary = { counts: { review: 1, pending: 0, expired: 0 }, clients: [] };
    mockGet.mockResolvedValue({ status: 200, data: summary });

    const response = await GET(request("/api/clients/document-summary"));

    expect(await response.json()).toEqual(summary);
    expect(mockGet).toHaveBeenCalledWith("/clients/document-summary", {
        headers: { Authorization: "Bearer access-token" },
    });
});

it("asks for a login without a token", async () => {
    expect((await GET(request("/api/clients/document-summary", ""))).status).toBe(401);
    expect(mockGet).not.toHaveBeenCalled();
});

it("passes the document filter on to the client list", async () => {
    mockGet.mockResolvedValue({ status: 200, data: { data: [], total: 0 } });
    await getClients(request("/api/clients?page=1&documentFilter=review"));
    expect(JSON.stringify(mockGet.mock.calls[0])).toContain("review");
});

it("passes the unlinked scope on to the document list", async () => {
    mockGet.mockResolvedValue({ status: 200, data: { documents: [], total_rows: 0 } });
    await getDocuments(request("/api/eformsign/documents?unlinked=open"));
    expect(JSON.stringify(mockGet.mock.calls)).toContain("unlinked");
});
