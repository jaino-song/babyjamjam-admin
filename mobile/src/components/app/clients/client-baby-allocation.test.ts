import type { ProblemError } from "@babyjamjam/shared/errors/problem-details";
import type { ClientAllocationWrite } from "@/lib/client/types";
import { allocationFieldForPointer } from "./client-baby-allocation";

it("maps a required empty team to the primary provider, not other team errors", () => {
    const problem: ProblemError = {
        pointer: "/providers",
        code: "REQUIRED",
        detail: "배정을 만들려면 주 담당 인력이 필요해요.",
        location: "body",
    };
    const submitted: ClientAllocationWrite = {
        fetalType: "SINGLETON",
        babyCount: 1,
        providers: [],
        voucherIssuanceYear: 2026,
        babyAssignments: [{ ordinal: 1, providerSlot: null }],
    };

    expect(allocationFieldForPointer(problem, submitted)).toBe("primaryEmployeeId");
    expect(allocationFieldForPointer({ ...problem, code: "INVALID_VALUE" }, submitted)).toBeUndefined();
    expect(allocationFieldForPointer(problem, { ...submitted, providers: [{ slot: 0, employeeId: 11 }] })).toBeUndefined();
});
