/**
 * @jest-environment node
 */
import { SERVICE_RECORD_CASE_ID_HEADER, SERVICE_RECORD_LINK_HEADER } from "@babyjamjam/shared/types/service-record";
import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";

import { GET as getHolidays } from "../holidays/route";

jest.mock("@/lib/api/server", () => ({
    serverAPIClient: { get: jest.fn() },
}));

const mockGet = jest.mocked(serverAPIClient.get);
const BUNDLE_LINK = `efl_bundle__${"A".repeat(35)}`;
const LEGACY_LINK = "legacy-link-fixture";

describe("service-record holidays route", () => {
    beforeEach(() => mockGet.mockReset());

    it.each([LEGACY_LINK, BUNDLE_LINK])("relays the cookie, route link and year without a case or branch selector", async (token) => {
        const payload = { year: 2026, revision: 2, supported: true, holidays: [{ date: "2026-08-12", name: "지점 휴무" }] };
        mockGet.mockResolvedValue({ status: 200, data: payload });
        const request = new NextRequest(`http://localhost/api/service-record/${token}/holidays?year=2026&branchId=spoof`, {
            headers: {
                cookie: "service_record_access=test-access-credential",
                [SERVICE_RECORD_CASE_ID_HEADER]: "ignored-case-header",
            },
        });
        const response = await getHolidays(request, { params: Promise.resolve({ token }) });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(payload);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(mockGet).toHaveBeenCalledWith("/service-record/holidays", {
            maxRedirects: 0,
            validateStatus: expect.any(Function),
            headers: {
                "Cache-Control": "no-store, no-cache",
                Authorization: "Bearer test-access-credential",
                [SERVICE_RECORD_LINK_HEADER]: token,
            },
            params: { year: "2026" },
        });
    });

    it("passes the backend rejection through instead of inventing a calendar", async () => {
        mockGet.mockRejectedValue({ response: { status: 401, data: { code: "AUTH_REQUIRED" } } });
        const request = new NextRequest(`http://localhost/api/service-record/${BUNDLE_LINK}/holidays?year=2026`, {
            headers: { cookie: "service_record_access=test-access-credential" },
        });
        const response = await getHolidays(request, { params: Promise.resolve({ token: BUNDLE_LINK }) });

        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toContain("no-store");
    });

    it("rejects ambiguous years before asking the backend", async () => {
        const request = new NextRequest(`http://localhost/api/service-record/${BUNDLE_LINK}/holidays?year=2026&year=2027`, {
            headers: { cookie: "service_record_access=test-access-credential" },
        });
        const response = await getHolidays(request, { params: Promise.resolve({ token: BUNDLE_LINK }) });

        expect(response.status).toBe(400);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(mockGet).not.toHaveBeenCalled();
    });
});
