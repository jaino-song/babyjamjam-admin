import {
    getContractInfoChangeKey,
    getContractInfoChanges,
    getServiceRecordDocumentChanges,
    isContractLocked,
    normalizeContractInfoValue,
    type ContractInfoField,
} from "./contract-info-changes";

describe("normalizeContractInfoValue", () => {
    it.each<[ContractInfoField, unknown, string | null]>([
        ["name", "  테스트 고객  ", "테스트 고객"],
        ["address", "   ", null],
        ["phone", null, null],
        ["birthday", undefined, null],
        ["startDate", " 2026-11-02T00:00:00.000Z ", "2026-11-02"],
        ["duration", 10, "10"],
        ["fullPrice", "01,200,000원", "1200000"],
        ["grant", "0원", "0"],
        ["actualPrice", "-", null],
    ])("normalizes %s with input %p to %p", (field, value, expected) => {
        expect(normalizeContractInfoValue(field, value)).toBe(expected);
    });
});

describe("getContractInfoChanges", () => {
    it("formats changed values in contract order and shows missing values as a dash", () => {
        expect(getContractInfoChanges(
            { actualPrice: "100000", duration: 10, startDate: "2026-11-02", phone: "01000000000" },
            { phone: "+82 10 0000 0001", startDate: "2026-11-03", duration: 15, actualPrice: null },
        )).toEqual([
            { field: "phone", labelKey: "clients.form.phone", previous: "010-0000-0000", next: "010-0000-0001" },
            { field: "startDate", labelKey: "clients.form.start-date", previous: "2026.11.02", next: "2026.11.03" },
            { field: "duration", labelKey: "clients.form.duration", previous: "10일", next: "15일" },
            { field: "actualPrice", labelKey: "clients.form.actual-price", previous: "100,000원", next: "-" },
        ]);
    });

    it("ignores edits that serialize to the same normalized values", () => {
        expect(getContractInfoChanges(
            { name: " 테스트 고객 ", birthday: "1990-01-01T00:00:00.000Z", fullPrice: "1000000", address: null },
            { name: "테스트 고객", birthday: "1990-01-01", fullPrice: "1,000,000원", address: " " },
        )).toEqual([]);
    });
});

describe("getServiceRecordDocumentChanges", () => {
    it("includes name and both service dates in form order", () => {
        const after = {
            endDate: "2026-11-20",
            name: "테스트 고객",
            address: "테스트 주소",
            startDate: "2026-11-02",
            birthday: "1990-01-01",
            duration: 15,
        };

        expect(getServiceRecordDocumentChanges({}, after)).toEqual([
            { field: "name", labelKey: "clients.form.name", previous: "-", next: "테스트 고객" },
            { field: "startDate", labelKey: "clients.form.start-date", previous: "-", next: "2026.11.02" },
            { field: "endDate", labelKey: "clients.form.end-date", previous: "-", next: "2026.11.20" },
        ]);
        expect(getServiceRecordDocumentChanges({}, { address: "테스트 주소" })).toEqual([]);
    });
});

describe("getContractInfoChangeKey", () => {
    it("binds confirmation to the ordered fields and their next values", () => {
        const after = { endDate: "2026-11-20", duration: 15 };
        const key = getContractInfoChangeKey(getContractInfoChanges({}, after));

        expect(key).toBe('[["endDate","2026.11.20"],["duration","15일"]]');
        expect(getContractInfoChangeKey(getContractInfoChanges({ duration: 10 }, after))).toBe(key);
        expect(getContractInfoChangeKey(getContractInfoChanges({}, { ...after, duration: 20 }))).not.toBe(key);
        expect(getContractInfoChangeKey([])).toBe("[]");
    });
});

describe("isContractLocked", () => {
    it("locks a completed contract", () => {
        expect(isContractLocked("completed")).toBe(true);
    });

    it.each(["created", "opened", "revoked", "COMPLETED", "", null, undefined])(
        "allows edits with document status %p",
        (status) => {
            expect(isContractLocked(status)).toBe(false);
        },
    );
});
