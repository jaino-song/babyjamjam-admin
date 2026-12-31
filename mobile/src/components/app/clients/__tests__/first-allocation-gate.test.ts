import { createProblemDetails, normalizeApiError } from "@babyjamjam/shared";
import type { NormalizedApiError } from "@babyjamjam/shared/errors/problem-details";

import {
    hasLegacyLinkPeriodChange,
    isDefiniteLegacyBindingRejection,
    LEGACY_PERIOD_UNCHANGED_MESSAGE,
    LEGACY_RECORD_CHANGED_MESSAGE,
    LEGACY_RECORD_FIELD_ID,
    LEGACY_RECORD_FIELD_LABEL,
    LEGACY_RECORD_OPT_OUT,
    LEGACY_RECORD_VALIDATION_MESSAGE,
    resolveFirstAllocationGate,
    type FirstAllocationAuthority,
    type FirstAllocationGateInput,
} from "../first-allocation-gate";
import type { ClientUpdateFormFields } from "../client-update-payload";

const authority: FirstAllocationAuthority = {
    branchId: "branch-1", userId: "user-1", managerRole: '["staff","manager"]', revision: 1,
};
const caseId = "18c2f310-a2db-4b42-a681-3f6f26969880";
const record = { caseId, currentPrimary: { scheduleId: 31, employeeId: 11 } };

const managerDraft: FirstAllocationGateInput = {
    isFirstAllocation: true,
    clientId: 523,
    auth: { status: "success", fetchStatus: "idle", authority },
    check: { status: "success", result: record },
    allocationVersion: "version-1",
    voucherType: "A가1",
    providerIds: { 0: 11, 1: 12 },
    openingSecondaryProviderId: 12,
    periodChanged: false,
    rows: [{ ordinal: 1, providerSlot: 0, employeeId: 11 }, { ordinal: 2, providerSlot: 0, employeeId: 11 }],
    allocationPayload: {
        fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: 2026,
        providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
        babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }],
    },
    choice: null,
    optOut: null,
};
const options = [
    { value: "1", label: "첫째 기록지 · 주 제공인력" },
    { value: "2", label: "둘째 기록지 · 주 제공인력" },
];
const inactive = { view: { kind: "none" }, hold: null, optsOut: false, draftKey: null, saveKey: null };

function gate(overrides: Partial<FirstAllocationGateInput> = {}) {
    return resolveFirstAllocationGate({ ...managerDraft, ...overrides });
}

function keyedDraft(overrides: Partial<FirstAllocationGateInput> = {}): string {
    const { draftKey } = gate(overrides);
    if (draftKey === null) throw new Error("Expected a manager draft key");
    return draftKey;
}

describe("resolveFirstAllocationGate", () => {
    it("S0 leaves a non-first-allocation edit alone even when auth and the record check are not ready", () => {
        expect(gate({
            isFirstAllocation: false, auth: { status: "pending", fetchStatus: "fetching", authority: null },
            check: { status: "failed" },
        })).toStrictEqual(inactive);
    });

    it("S1 ignores record state for a settled non-manager and does not key or hold the save", () => {
        expect(gate({
            auth: { status: "success", fetchStatus: "idle", authority: null }, periodChanged: true,
        })).toStrictEqual(inactive);
    });

    it.each<FirstAllocationGateInput["auth"]>([
        { status: "pending", fetchStatus: "fetching", authority: null },
        { status: "success", fetchStatus: "fetching", authority },
        { status: "success", fetchStatus: "paused", authority: null },
        { status: "success", fetchStatus: "paused", authority },
        { status: "error", fetchStatus: "fetching", authority },
        { status: "error", fetchStatus: "paused", authority },
    ])("S2 waits for unsettled auth ($status/$fetchStatus, authority $authority)", (auth) => {
        expect(gate({ auth })).toStrictEqual({
            ...inactive, view: { kind: "loading" }, hold: "attention",
        });
    });

    it("S2 holds a manager until the record check completes", () => {
        const result = gate({ check: { status: "loading" } });

        expect(result).toStrictEqual({
            view: { kind: "loading" }, hold: "attention", optsOut: false,
            draftKey: expect.any(String), saveKey: `${result.draftKey}:`,
        });
    });

    it("S3 holds on a settled auth error without using stale authority", () => {
        expect(gate({
            auth: { status: "error", fetchStatus: "idle", authority },
        })).toStrictEqual({ ...inactive, view: { kind: "failed" }, hold: "attention" });
    });

    it("S3 holds a manager whose record check ended in error", () => {
        const result = gate({ check: { status: "failed" } });

        expect(result).toStrictEqual({
            view: { kind: "failed" }, hold: "attention", optsOut: false,
            draftKey: expect.any(String), saveKey: `${result.draftKey}:`,
        });
    });

    it("S4 can save an allocation without binding when no record was found", () => {
        const result = gate({ check: { status: "success", result: null }, periodChanged: true });

        expect(result).toStrictEqual({
            view: { kind: "none" }, hold: null, optsOut: false,
            draftKey: expect.any(String), saveKey: `${result.draftKey}:`,
        });
    });

    it("S5 can save an allocation without binding when the record has no eligible primary", () => {
        const result = gate({
            check: { status: "success", result: { caseId, currentPrimary: null } }, periodChanged: true,
        });

        expect(result).toStrictEqual({
            view: { kind: "unlinked" }, hold: null, optsOut: false,
            draftKey: expect.any(String), saveKey: `${result.draftKey}:`,
        });
    });

    it.each<Partial<FirstAllocationGateInput>>([
        { providerIds: { 0: 99, 1: 12 }, rows: [{ ordinal: 1, providerSlot: 0, employeeId: 99 }] },
        { rows: [{ ordinal: 1, providerSlot: 1, employeeId: 12 }] },
        { rows: [{ ordinal: 1, providerSlot: 0, employeeId: 99 }] },
    ])("S6a requires the current primary to own an eligible baby (%o)", (overrides) => {
        expect(gate(overrides)).toMatchObject({
            view: { kind: "no-option", reason: "primary-required" }, hold: "attention", optsOut: false,
        });
        expect(gate(overrides)).not.toHaveProperty("binding");
    });

    it("S6b reports the secondary change even when the primary also cannot bind", () => {
        expect(gate({ openingSecondaryProviderId: null, providerIds: { 0: 99, 1: 12 } })).toMatchObject({
            view: { kind: "no-option", reason: "secondary-unchanged" }, hold: "attention",
        });
    });

    it("S7 requires a choice and lists both primary-owned rows in order", () => {
        const result = gate();

        expect(result).toStrictEqual({
            view: { kind: "choice", options, value: "", canOptOut: false },
            hold: "attention", optsOut: false, draftKey: expect.any(String), saveKey: `${result.draftKey}:`,
        });
    });

    it("S8 binds the selected baby and keys the save by that ordinal", () => {
        const key = keyedDraft();
        expect(gate({ choice: { key, ordinal: 2 } })).toStrictEqual({
            view: { kind: "choice", options, value: "2", canOptOut: false },
            hold: null, optsOut: false, binding: { caseId, babyOrdinal: 2 },
            draftKey: key, saveKey: `${key}:2`,
        });
    });

    it("S9 shows the choice or no-option state and holds on period ahead of attention", () => {
        const periodChanged = true;
        const key = keyedDraft({ periodChanged });
        expect(gate({ periodChanged })).toMatchObject({
            view: { kind: "choice", options, value: "", canOptOut: false }, hold: "period",
        });
        expect(gate({ periodChanged, choice: { key, ordinal: 1 } })).toMatchObject({
            view: { kind: "choice", options, value: "1", canOptOut: false }, hold: "period",
        });
        expect(gate({ periodChanged, openingSecondaryProviderId: null })).toMatchObject({
            view: { kind: "no-option", reason: "secondary-unchanged" }, hold: "period",
        });
    });

    it.each(["loading", "failed"] as const)("holds for %s before a period change even with a cached record", (status) => {
        const result = gate({ periodChanged: true, check: { status, result: record } });

        expect(result).toMatchObject({ view: { kind: status }, hold: "attention", draftKey: keyedDraft({ periodChanged: true }) });
    });

    it("S10 allows opt-out after refusal but choosing the same baby again still binds it", () => {
        const key = keyedDraft();
        const choice = { key, ordinal: 1 };
        const offered = gate({ choice, optOut: { ...choice, selected: false } });

        expect(offered).toStrictEqual({
            view: { kind: "choice", options, value: "1", canOptOut: true },
            hold: null, optsOut: false, binding: { caseId, babyOrdinal: 1 },
            draftKey: key, saveKey: `${key}:1`,
        });
    });

    it("S11 sends no binding on opt-out and has a distinct save key", () => {
        const key = keyedDraft();
        const choice = { key, ordinal: 1 };
        const optedOut = gate({ choice, optOut: { ...choice, selected: true } });

        expect(optedOut).toStrictEqual({
            view: { kind: "choice", options, value: LEGACY_RECORD_OPT_OUT, canOptOut: true },
            hold: null, optsOut: true, draftKey: key, saveKey: `${key}:${LEGACY_RECORD_OPT_OUT}`,
        });
        expect(new Set([
            gate({ choice }).saveKey,
            gate({ choice: { key, ordinal: 2 } }).saveKey,
            optedOut.saveKey,
        ]).size).toBe(3);
    });

    it("ignores an opt-out offered on a different draft or rejected ordinal", () => {
        const key = keyedDraft();
        const choice = { key, ordinal: 1 };
        for (const optOut of [{ key: "previous", ordinal: 1, selected: true }, { key, ordinal: 2, selected: true }]) {
            expect(gate({ choice, optOut })).toStrictEqual(gate({ choice }));
        }
    });

    it("filters non-primary slots and uses full row rank for labels but the baby's ordinal for values", () => {
        const rows: FirstAllocationGateInput["rows"] = [
            { ordinal: 3, providerSlot: 1, employeeId: 11 },
            { ordinal: 7, providerSlot: 0, employeeId: 11 },
            { ordinal: 8, providerSlot: 0, employeeId: 99 },
        ];

        expect(gate({ rows }).view).toStrictEqual({
            kind: "choice", options: [{ value: "7", label: "둘째 기록지 · 주 제공인력" }],
            value: "", canOptOut: false,
        });
    });

    it("rejects a keyed ordinal that does not own a primary row", () => {
        const key = keyedDraft();
        expect(gate({ choice: { key, ordinal: 8 } })).toStrictEqual(gate());
    });

    it.each<[string, Partial<FirstAllocationGateInput>]>([
        ["client", { clientId: 524 }],
        ["authority branch", { auth: { ...managerDraft.auth, authority: { ...authority, branchId: "branch-2" } } }],
        ["authority user", { auth: { ...managerDraft.auth, authority: { ...authority, userId: "user-2" } } }],
        ["authority role", { auth: { ...managerDraft.auth, authority: { ...authority, managerRole: "owner" } } }],
        ["authority revision", { auth: { ...managerDraft.auth, authority: { ...authority, revision: 2 } } }],
        ["allocation version", { allocationVersion: "version-2" }],
        ["voucher type", { voucherType: "B가1" }],
        ["period-changed flag", { periodChanged: true }],
        ["check result", { check: { status: "success", result: { ...record, currentPrimary: { ...record.currentPrimary, scheduleId: 32 } } } }],
        ["allocation payload", { allocationPayload: managerDraft.allocationPayload && { ...managerDraft.allocationPayload, voucherIssuanceYear: 2027 } }],
    ])("changes the draft key and rejects old consent after a change to %s", (_label, overrides) => {
        const key = keyedDraft();
        const choice = { key, ordinal: 1 };
        const changed = gate({ ...overrides, choice, optOut: { ...choice, selected: true } });

        expect(changed.draftKey).not.toBe(key);
        expect(changed.view).toStrictEqual({ kind: "choice", options, value: "", canOptOut: false });
        expect(changed).not.toHaveProperty("binding");
    });
});

describe("hasLegacyLinkPeriodChange", () => {
    const opening: ClientUpdateFormFields = {
        name: "테스트 고객", primaryEmployeeId: 11, startDate: "2026-08-03", endDate: "2026-08-14",
        duration: 10, careCenter: false, voucherClient: true, breastPump: false, serviceStatus: "active",
        allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
    };

    it.each<Partial<ClientUpdateFormFields>>([
        { startDate: "2026-08-04" }, { endDate: "2026-08-17" }, { duration: 11 }, { serviceStatus: "completed" },
        { allowSaturdayService: true }, { allowSundayService: true }, { allowHolidayService: true },
    ])("detects the independent change %o", (change) => {
        expect(hasLegacyLinkPeriodChange(opening, { ...opening, ...change })).toBe(true);
    });

    it("ignores unrelated fields and uses the same serialized period as the PATCH builder", () => {
        expect(hasLegacyLinkPeriodChange(opening, { ...opening, name: "QA-테스트 고객" })).toBe(false);
        expect(hasLegacyLinkPeriodChange(
            { ...opening, startDate: null }, { ...opening, startDate: "" },
        )).toBe(false);
    });
});

describe("isDefiniteLegacyBindingRejection", () => {
    const bindingPointer = "/legacyRecordBinding";
    const versionPointer = "/expectedAllocationVersion";

    function normalize(outcome?: NormalizedApiError["outcome"], pointers = [bindingPointer], code: "REQUEST_CONFLICT" | "RESOURCE_NOT_FOUND" = "REQUEST_CONFLICT") {
        const data = createProblemDetails({
            code, requestId: "req-allocation", outcome,
            errors: pointers.map((pointer) => ({ pointer, code: "INVALID_VALUE", detail: "Fixture", location: "body" })),
        });

        return normalizeApiError({ response: { status: data.status, data } }, { operation: "mutation" });
    }

    const refusal = normalize("NOT_APPLIED");
    const unknown = normalize("UNKNOWN");
    const partial = normalize("PARTIALLY_APPLIED");
    const nonConflict = normalize("NOT_APPLIED", [bindingPointer], "RESOURCE_NOT_FOUND");

    it("accepts a structured 409 for the binding with no recovery", () => {
        expect(refusal).toMatchObject({ status: 409, outcome: "NOT_APPLIED", canceled: false });
        expect(refusal).not.toHaveProperty("recovery");
        expect(isDefiniteLegacyBindingRejection(refusal)).toBe(true);
    });

    it("accepts a structured 409 for the binding with no outcome", () => {
        const noOutcome = normalize();

        expect(noOutcome).not.toHaveProperty("outcome");
        expect(isDefiniteLegacyBindingRejection(noOutcome)).toBe(true);
    });

    // Project one real field at a time when the normalizer couples two rejection conditions.
    it.each<[string, NormalizedApiError]>([
        ["UNKNOWN outcome", { ...refusal, outcome: unknown.outcome }],
        ["PARTIALLY_APPLIED outcome", partial],
        ["canceled flag", { ...refusal, canceled: true }],
        ["CHECK_STATUS recovery", { ...refusal, recovery: unknown.recovery }],
        ["non-409 problem status", nonConflict],
        ["co-present allocation version pointer", normalize("NOT_APPLIED", [bindingPointer, versionPointer])],
        ["no legacy binding pointer", normalize("NOT_APPLIED", ["/other"])],
    ])("does not offer opt-out for %s alone", (_label, normalized) => {
        expect(isDefiniteLegacyBindingRejection(normalized)).toBe(false);
    });
});

it("pins the field identifiers and mobile copy to the desktop contract", () => {
    const locale = jest.requireActual<typeof import("../../../../../../frontend/src/texts/ko.json")>(
        "../../../../../../frontend/src/texts/ko.json",
    );
    const copy = locale.clients.form["baby-record"];
    expect(LEGACY_RECORD_FIELD_ID).toBe("legacy-record-baby");
    expect(LEGACY_RECORD_OPT_OUT).toBe("leave-unlinked");
    expect(LEGACY_RECORD_FIELD_LABEL).toBe(copy["legacy-baby-label"]);
    expect(LEGACY_RECORD_VALIDATION_MESSAGE).toBe(copy["legacy-select-baby"]);
    expect(LEGACY_PERIOD_UNCHANGED_MESSAGE).toBe(copy["legacy-period-unchanged"]);
    expect(LEGACY_RECORD_CHANGED_MESSAGE).toBe(copy["legacy-changed"]);
});
