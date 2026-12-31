import {
    buildClientUpdatePayload,
    hasServicePeriodChange,
    serializeClientUpdateFields,
    splitEmployeeChangeFromStartDateChange,
    type BuildClientUpdatePayloadInput,
    type ClientUpdateFormFields,
} from "../client-update-payload";

const stored: ClientUpdateFormFields = {
    name: "홍길동",
    birthday: "1990-01-01",
    dueDate: "2026-10-20",
    birthDate: "",
    address: "인천시 남동구",
    phone: "01012345678",
    primaryEmployeeId: 3,
    secondaryEmployeeId: null,
    type: "A가1",
    duration: 10,
    fullPrice: "1000000",
    grant: "800000",
    actualPrice: "200000",
    startDate: "2026-11-02",
    endDate: "2026-11-13",
    careCenter: false,
    voucherClient: true,
    breastPump: false,
    serviceStatus: "pre_booking",
    areaId: "",
};

describe("mobile client update payload", () => {
    it.each([
        ["sends only the changed date with no service period guard", "2026-11-10", "2026-11-09", { copaymentReceivedDate: "2026-11-09" }],
        ["sends null when cleared", "2026-11-10", "", { copaymentReceivedDate: null }],
        ["omits an unchanged date", "2026-11-10", "2026-11-10", {}],
        ["treats empty as equal to null", null, "", {}],
    ])("co-payment received date: %s", (_name, before, after, expected) => {
        expect(buildClientUpdatePayload({
            baseline: { ...stored, copaymentReceivedDate: before },
            current: { ...stored, copaymentReceivedDate: after },
        })).toEqual(expected);
    });

    it("sends nothing when nothing changed", () => {
        expect(buildClientUpdatePayload({ baseline: stored, current: { ...stored } })).toEqual({});
    });

    it("sends only the changed field for a non-period edit", () => {
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, address: "인천시 연수구" },
        })).toEqual({ address: "인천시 연수구" });
    });

    it("sends the whole period and the opening end date for any period change", () => {
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, startDate: "2026-11-03", endDate: "2026-11-16" },
        })).toEqual({
            startDate: "2026-11-03",
            endDate: "2026-11-16",
            duration: 10,
            expectedEndDate: "2026-11-13",
        });
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, duration: 15 },
        })).toEqual({
            startDate: "2026-11-02",
            endDate: "2026-11-13",
            duration: 15,
            expectedEndDate: "2026-11-13",
        });
    });

    it("guards against an end date that was empty when the form opened", () => {
        expect(buildClientUpdatePayload({
            baseline: { ...stored, startDate: "", endDate: "", duration: null },
            current: { ...stored },
        }).expectedEndDate).toBeNull();
    });

    it("carries the business-day confirmation only with a period change", () => {
        const periodEdit = { ...stored, endDate: "2026-11-16" };
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: periodEdit,
            allowBusinessDayMismatch: true,
        })).toEqual(expect.objectContaining({ allowBusinessDayMismatch: true }));
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, address: "인천시 연수구" },
            allowBusinessDayMismatch: true,
        })).toEqual({ address: "인천시 연수구" });
    });

    it("does not send employee ids that are unset, and sends one that was assigned", () => {
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, primaryEmployeeId: null },
        })).toEqual({});
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, secondaryEmployeeId: 9 },
        })).toEqual({ secondaryEmployeeId: 9 });
    });

    it("removes the secondary employee with an explicit null, and does not resend an unchanged null", () => {
        const withSecondary: ClientUpdateFormFields = { ...stored, secondaryEmployeeId: 4 };
        expect(buildClientUpdatePayload({
            baseline: withSecondary,
            current: { ...withSecondary, secondaryEmployeeId: null },
        })).toEqual({ secondaryEmployeeId: null });
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, secondaryEmployeeId: null },
        })).toEqual({});
        expect(buildClientUpdatePayload({
            baseline: withSecondary,
            current: { ...withSecondary },
        })).toEqual({});
    });

    it("sends a re-priced client's new prices", () => {
        expect(buildClientUpdatePayload({
            baseline: stored,
            current: { ...stored, fullPrice: "1100000", actualPrice: "300000" },
        })).toEqual({ fullPrice: "1100000", actualPrice: "300000" });
    });

    it("never sends a field the form does not hold", () => {
        const withoutOptional: ClientUpdateFormFields = { ...stored, birthDate: undefined, areaId: undefined };
        const fields = serializeClientUpdateFields(withoutOptional);
        expect(fields).not.toHaveProperty("birthDate");
        expect(fields).not.toHaveProperty("areaId");
    });

    it("reports a period change only when a period field differs", () => {
        expect(hasServicePeriodChange(stored, { ...stored, address: "인천시 연수구" })).toBe(false);
        expect(hasServicePeriodChange(stored, { ...stored, endDate: "2026-11-16" })).toBe(true);
        expect(hasServicePeriodChange(stored, { ...stored, duration: 15 })).toBe(true);
    });
});

// The desktop helper is the original; the mobile one mirrors it. Both must give the same body for
// the same edit, or the two apps would write a client differently.
describe("parity with the desktop client update payload", () => {
    type Helper = {
        buildClientUpdatePayload: typeof buildClientUpdatePayload;
        hasServicePeriodChange: typeof hasServicePeriodChange;
        splitEmployeeChangeFromStartDateChange: typeof splitEmployeeChangeFromStartDateChange;
    };
    const desktop = jest.requireActual(
        "../../../../../../frontend/src/components/app/clients/client-update-payload",
    ) as Helper;

    const edits: Array<[string, Partial<ClientUpdateFormFields>]> = [
        ["no change", {}],
        ["address only", { address: "인천시 연수구" }],
        ["name and phone", { name: "김길동", phone: "01099998888" }],
        ["start date", { startDate: "2026-11-03", endDate: "2026-11-16" }],
        ["end date only", { endDate: "2026-11-20" }],
        ["duration only", { duration: 15 }],
        ["period cleared", { startDate: "", endDate: "", duration: null }],
        ["reprice", { fullPrice: "1100000", grant: "900000", actualPrice: "200000" }],
        ["out-of-pocket switch", { voucherClient: false, type: "", fullPrice: "900000" }],
        ["employees", { primaryEmployeeId: null, secondaryEmployeeId: 9 }],
        ["care center and status", { careCenter: true, serviceStatus: "active" }],
        ["due date cleared", { dueDate: "" }],
        ["co-payment received date only", { copaymentReceivedDate: "2026-11-09" }],
    ];

    it.each(edits)("builds the same body as desktop for: %s", (_label, change) => {
        const current = { ...stored, ...change } as ClientUpdateFormFields;
        for (const allowBusinessDayMismatch of [false, true]) {
            const input = { baseline: stored, current, allowBusinessDayMismatch };
            expect(buildClientUpdatePayload(input)).toEqual(
                // The desktop form type is wider than the mobile one; the fields compared are the same.
                desktop.buildClientUpdatePayload(input as never),
            );
        }
        expect(hasServicePeriodChange(stored, current)).toBe(
            desktop.hasServicePeriodChange(stored as never, current as never),
        );
    });

    it("builds the same body as desktop when an assigned secondary employee is cleared, and when a null is left alone", () => {
        const withSecondary = { ...stored, secondaryEmployeeId: 4 } as ClientUpdateFormFields;
        const cleared = { ...withSecondary, secondaryEmployeeId: null };
        const input = { baseline: withSecondary, current: cleared };
        expect(buildClientUpdatePayload(input)).toEqual({ secondaryEmployeeId: null });
        expect(desktop.buildClientUpdatePayload(input as never)).toEqual({ secondaryEmployeeId: null });

        const unchanged = { baseline: stored, current: { ...stored, secondaryEmployeeId: null } };
        expect(buildClientUpdatePayload(unchanged)).toEqual({});
        expect(desktop.buildClientUpdatePayload(unchanged as never)).toEqual({});
    });

    const allocation: NonNullable<BuildClientUpdatePayloadInput["allocation"]> = {
        fetalType: "TWINS",
        babyCount: 2,
        providers: [{ slot: 0, employeeId: 8 }],
        voucherIssuanceYear: 2026,
        babyAssignments: [{ babyId: "saved", providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }],
        expectedAllocationVersion: "v1",
    };

    it("matches the desktop allocation PATCH and omits both legacy employee keys", () => {
        const baseline = { ...stored, secondaryEmployeeId: 4 };
        const current = { ...baseline, primaryEmployeeId: 8, secondaryEmployeeId: null, address: "인천시 연수구" };
        const input = { baseline, current, allocation };
        const result = buildClientUpdatePayload(input);
        expect(result).toStrictEqual({ address: current.address, ...allocation });
        expect(result).toStrictEqual(desktop.buildClientUpdatePayload(input as never));
        expect(result).not.toHaveProperty("primaryEmployeeId");
        expect(result).not.toHaveProperty("secondaryEmployeeId");

        const { address, primaryEmployeeId, secondaryEmployeeId } = current;
        expect(JSON.stringify(buildClientUpdatePayload({ baseline, current })))
            .toBe(JSON.stringify({ address, primaryEmployeeId, secondaryEmployeeId }));
    });

    it("does not serialize legacy keys from a structurally wider allocation input, even if null", () => {
        const widerAllocation = { ...allocation, primaryEmployeeId: null, secondaryEmployeeId: null };
        const result = buildClientUpdatePayload({ baseline: stored, current: stored, allocation: widerAllocation });
        expect(result).toStrictEqual(allocation);
    });

    it.each([
        { label: "empty providers", providers: [] },
        { label: "staffed providers", providers: allocation.providers },
    ])("keeps a body with $label whole on the start-date retry", ({ providers }) => {
        const input = {
            baseline: stored,
            current: { ...stored, startDate: "2026-11-03", endDate: "2026-11-16", primaryEmployeeId: 8 },
            allocation: { ...allocation, providers },
            allowBusinessDayMismatch: true,
        };
        const dto = Object.freeze(buildClientUpdatePayload(input));
        expect(dto).toStrictEqual(desktop.buildClientUpdatePayload(input as never));
        expect(dto).toMatchObject({
            startDate: "2026-11-03", endDate: "2026-11-16", duration: 10,
            expectedEndDate: "2026-11-13", allowBusinessDayMismatch: true, providers,
        });
        const result = splitEmployeeChangeFromStartDateChange(dto);
        expect(result.startDateDto).toBe(dto);
        expect(result.employeeDto).toBeNull();
        expect(result).toEqual(desktop.splitEmployeeChangeFromStartDateChange(dto));
    });
});

describe("mobile client update payload: service days", () => {
    const withDays: ClientUpdateFormFields = {
        ...stored,
        allowSaturdayService: false,
        allowSundayService: true,
        allowHolidayService: false,
    };

    it("sends nothing when the flags are unchanged", () => {
        expect(buildClientUpdatePayload({ baseline: withDays, current: { ...withDays } })).toEqual({});
    });

    it("sends only the flags that changed, and not as a period change", () => {
        const current = { ...withDays, allowSaturdayService: true, allowSundayService: false };
        expect(buildClientUpdatePayload({ baseline: withDays, current })).toEqual({
            allowSaturdayService: true,
            allowSundayService: false,
        });
        expect(hasServicePeriodChange(withDays, current)).toBe(false);
    });

    it("sends the whole period together with a flag when the end date moved with it", () => {
        const current = { ...withDays, allowSaturdayService: true, endDate: "2026-11-12" };
        expect(buildClientUpdatePayload({ baseline: withDays, current })).toEqual({
            allowSaturdayService: true,
            startDate: "2026-11-02",
            endDate: "2026-11-12",
            duration: 10,
            expectedEndDate: "2026-11-13",
        });
    });

    it("leaves the flags out when the form does not own them", () => {
        const fields = serializeClientUpdateFields(stored);
        expect(fields).not.toHaveProperty("allowSaturdayService");
        expect(fields).not.toHaveProperty("allowSundayService");
        expect(fields).not.toHaveProperty("allowHolidayService");
    });
});

describe("mobile client update payload: legacy record binding", () => {
    const allocation: NonNullable<BuildClientUpdatePayloadInput["allocation"]> = {
        fetalType: "TWINS",
        babyCount: 2,
        providers: [{ slot: 0, employeeId: 3 }],
        voucherIssuanceYear: 2026,
        babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }],
        expectedAllocationVersion: "opening-version",
    };

    it("emits the legacy record binding alongside the expected allocation version", () => {
        const legacyRecordBinding = { caseId: "18c2f310-a2db-4b42-a681-3f6f26969880", babyOrdinal: 2 };
        const result = buildClientUpdatePayload({
            baseline: stored, current: stored, allocation: { ...allocation, legacyRecordBinding },
        });

        expect(result).toStrictEqual({ ...allocation, legacyRecordBinding });
    });

    it("omits the legacy record binding key when absent or undefined", () => {
        for (const input of [allocation, { ...allocation, legacyRecordBinding: undefined }]) {
            const result = buildClientUpdatePayload({ baseline: stored, current: stored, allocation: input });

            expect(result).not.toHaveProperty("legacyRecordBinding");
            expect(result).toStrictEqual(allocation);
        }
    });

    it("omits the legacy record binding key when null", () => {
        const input = { ...allocation, legacyRecordBinding: null } as unknown as typeof allocation;
        const result = buildClientUpdatePayload({ baseline: stored, current: stored, allocation: input });

        expect(result).not.toHaveProperty("legacyRecordBinding");
    });
});
