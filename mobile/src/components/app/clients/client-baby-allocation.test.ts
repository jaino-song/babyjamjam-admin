import { resolveBabyRecordAllocation } from "@babyjamjam/shared";
import type { ProblemError } from "@babyjamjam/shared/errors/problem-details";

import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import type { ClientAllocationWrite } from "@/lib/client/types";

import {
    allocationFieldForPointer,
    getVoucherTypeProviderCapacity,
    isClientAllocationBodyTooLarge,
    MAX_CLIENT_BABY_COUNT,
    resolveClientBabyDraft,
} from "./client-baby-allocation";

describe("getVoucherTypeProviderCapacity", () => {
    const year = 2026;
    const dCodes = ["D가1형", "D통합1형", "D라1형", "D가2형", "D통합2형", "D라2형"];
    const catalog = { [year]: [...Object.values(voucherOptions.voucherOptions).flatMap(Object.keys), ...dCodes] };

    it.each(catalog[year])("matches the full-catalog capacity for %s", (code) => {
        const { rules } = resolveBabyRecordAllocation({
            service: "voucher", mode: "submission", code, issuanceYear: year, catalog,
        });
        if (!rules) throw new Error(`Expected catalog rules for ${code}`);
        expect(getVoucherTypeProviderCapacity(code)).toBe(rules.providerCapacity);
    });

    it.each(["", "자부담", "B가3형", "invalid"])("returns no capacity for %j", (code) => {
        expect(getVoucherTypeProviderCapacity(code)).toBeUndefined();
    });
});

const JSON_PARSER_LIMIT = 1024 * 1024;

function resolveDAllocation(babyCount: number) {
    return resolveClientBabyDraft({
        type: "D가2형",
        year: 2026,
        catalogCodes: ["D가2형"],
        draft: { fetalType: "QUADRUPLETS_PLUS", count: String(babyCount), extraProviders: { 2: null, 3: null }, owners: {} },
        ids: { 0: 11, 1: null, 2: null, 3: null },
        babies: [],
        historicalMaxOrdinal: undefined,
    });
}

describe("isClientAllocationBodyTooLarge", () => {
    it("rejects a real 32,000-baby allocation even though the expansion guard admits it", () => {
        const count = 32_000;
        expect(count).toBeLessThan(MAX_CLIENT_BABY_COUNT);
        const { exceedsRequestLimit, payload } = resolveDAllocation(count);
        expect(exceedsRequestLimit).toBe(false);
        if (!payload) throw new Error("Expected a resolved allocation");
        expect(payload.babyAssignments).toHaveLength(count);
        const body = { ...payload, name: "테스트 고객" };
        expect(Buffer.byteLength(JSON.stringify(body), "utf8")).toBeGreaterThan(JSON_PARSER_LIMIT);
        expect(isClientAllocationBodyTooLarge(body)).toBe(true);
    });

    it("allows an ordinary draft and counts UTF-8 bytes across the full body's exact limit", () => {
        const { payload } = resolveDAllocation(4);
        if (!payload) throw new Error("Expected a resolved allocation");
        const body = { ...payload, name: "테스트 고객", address: "" };
        expect(isClientAllocationBodyTooLarge(body)).toBe(false);

        const remaining = JSON_PARSER_LIMIT - Buffer.byteLength(JSON.stringify(body), "utf8");
        const atLimit = { ...body, address: "가".repeat(Math.floor(remaining / 3)) + "a".repeat(remaining % 3) };
        expect(Buffer.byteLength(JSON.stringify(atLimit), "utf8")).toBe(JSON_PARSER_LIMIT);
        expect(isClientAllocationBodyTooLarge(atLimit)).toBe(false);

        const aboveLimit = { ...atLimit, address: atLimit.address + "가" };
        expect(JSON.stringify(aboveLimit).length).toBeLessThan(JSON_PARSER_LIMIT);
        expect(isClientAllocationBodyTooLarge(aboveLimit)).toBe(true);
    });
});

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
