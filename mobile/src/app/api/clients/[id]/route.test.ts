/** @jest-environment node */
import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";

import { PATCH } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { patch: jest.fn() } }));

it("forwards legacyRecordBinding unchanged with the allocation PATCH", async () => {
    const patch = jest.mocked(serverAPIClient.patch);
    patch.mockResolvedValueOnce({ status: 200, data: { id: 75 } });
    const body = {
        fetalType: "TWINS",
        babyCount: 2,
        voucherIssuanceYear: 2026,
        providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
        babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }],
        expectedAllocationVersion: "fixture-version",
        legacyRecordBinding: { caseId: "18c2f310-a2db-4b42-a681-3f6f26969880", babyOrdinal: 2 },
    };
    const request = new NextRequest("http://localhost/api/clients/75", {
        method: "PATCH",
        headers: { cookie: "auth_token=fixture-token", "content-type": "application/json" },
        body: JSON.stringify(body),
    });

    const response = await PATCH(request, { params: Promise.resolve({ id: "75" }) });

    expect(response.status).toBe(200);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("/clients/75", body, {
        headers: expect.objectContaining({ Authorization: "Bearer fixture-token" }),
    });
});
