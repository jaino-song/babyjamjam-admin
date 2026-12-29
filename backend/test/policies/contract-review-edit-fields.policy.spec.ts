import {
    contractReviewEditWasApplied,
    planContractReviewEdit,
    readContractReviewEditValues,
} from "application/policies/contract-review-edit-fields.policy";

const DOCUMENT: Record<string, string> = {
    "이용자 성명": "홍길동",
    "이용자 연락처": "010-0000-0000",
    "서비스 비용": "1,000,000",
    "서비스 가격": "1000000",
    "정부지원금": "600000",
    "본인부담금": "400000",
    "서비스 기간": "10",
    "계약 시작 년도": "26",
    "계약 시작 월": "12",
    "계약 시작 일": "01",
    "계약 종료 년도": "26",
    "계약 종료 월": "12",
    "계약 종료 일": "29",
    "본인부담금 수령 년도": "",
    "본인부담금 수령 월": "",
    "본인부담금 수령 일": "",
    "제공인력 1 성명": "김제공",
    "제공인력 1 연락처": "010-1111-2222",
};

const fieldsOf = (values: Record<string, string> = DOCUMENT) =>
    Object.entries(values).map(([id, value]) => ({ id, value }));

const errorsOf = (changes: Record<string, unknown>, values: Record<string, string> = DOCUMENT) => {
    const plan = planContractReviewEdit(fieldsOf(values), changes);
    return plan.ok ? [] : plan.errors.map(({ pointer, code }) => `${pointer}:${code}`);
};

const writesOf = (changes: Record<string, unknown>, values: Record<string, string> = DOCUMENT) => {
    const plan = planContractReviewEdit(fieldsOf(values), changes);
    if (!plan.ok) throw new Error(`rejected: ${JSON.stringify(plan.errors)}`);
    return plan.writes;
};

describe("contract review edit fields", () => {
    it("reads only the allowlisted fields the document carries", () => {
        expect(readContractReviewEditValues(fieldsOf())).toEqual({
            serviceCost: "1000000",
            governmentSupport: "600000",
            selfPayment: "400000",
            servicePeriod: "10",
            contractStartDate: "2026-12-01",
            contractEndDate: "2026-12-29",
            selfPaymentReceiptDate: "",
            provider1Name: "김제공",
            provider1Contact: "010-1111-2222",
        });
    });

    it.each([
        "customerName", "이용자 성명", "customerContact", "address", "birthday", "signature", "__proto__",
    ])("never accepts %s", (key) => {
        expect(errorsOf(JSON.parse(`{${JSON.stringify(key)}:"x"}`))).toEqual([
            `/changes/${key}:UNEXPECTED_FIELD`,
        ]);
    });

    it("refuses a field the document does not carry", () => {
        expect(errorsOf({ provider2Name: "이제공" })).toEqual(["/changes/provider2Name:UNEXPECTED_FIELD"]);
    });

    it("writes the total to both 서비스 비용 and 서비스 가격", () => {
        expect(writesOf({ serviceCost: "1100000", governmentSupport: "700000" })).toEqual([
            { id: "서비스 비용", value: "1100000" },
            { id: "서비스 가격", value: "1100000" },
            { id: "정부지원금", value: "700000" },
        ]);
    });

    it.each(["-1", "1.5", "1,000", "abc", ""])("refuses the amount %j", (amount) => {
        expect(errorsOf({ serviceCost: amount })).toEqual([
            `/changes/serviceCost:${amount === "" ? "REQUIRED" : "INVALID_FORMAT"}`,
        ]);
    });

    it("refuses amounts that do not add up, without recomputing the others", () => {
        expect(errorsOf({ serviceCost: "1100000" })).toEqual(["/changes/serviceCost:INVALID_VALUE"]);
        expect(errorsOf({ selfPayment: "1" })).toEqual(["/changes/selfPayment:INVALID_VALUE"]);
    });

    it("does not block an unrelated change on amounts the document already mismatches", () => {
        expect(writesOf({ provider1Name: "박제공" }, { ...DOCUMENT, "본인부담금": "1" })).toEqual([
            { id: "제공인력 1 성명", value: "박제공" },
        ]);
    });

    it("splits a date into a two-digit year, month and day", () => {
        expect(writesOf({ contractEndDate: "2027-01-05" })).toEqual([
            { id: "계약 종료 년도", value: "27" },
            { id: "계약 종료 월", value: "01" },
            { id: "계약 종료 일", value: "05" },
        ]);
    });

    it.each([
        ["2026-02-30", "INVALID_VALUE"],
        ["26-12-01", "INVALID_FORMAT"],
        ["1999-12-31", "OUT_OF_RANGE"],
    ])("refuses the date %s", (date, code) => {
        expect(errorsOf({ selfPaymentReceiptDate: date })).toEqual([`/changes/selfPaymentReceiptDate:${code}`]);
    });

    it("refuses an end date before the start date, and accepts the same day", () => {
        expect(errorsOf({ contractEndDate: "2026-11-30" })).toEqual(["/changes/contractEndDate:INVALID_VALUE"]);
        expect(errorsOf({ contractStartDate: "2026-12-30" })).toEqual(["/changes/contractStartDate:INVALID_VALUE"]);
        expect(errorsOf({ contractEndDate: "2026-12-01" })).toEqual([]);
    });

    it("drops values equal to the current ones", () => {
        expect(writesOf({ serviceCost: "1000000", provider1Name: "김제공" })).toEqual([]);
    });

    it("confirms a save only when every written field reads back", () => {
        const writes = [{ id: "서비스 비용", value: "1100000" }, { id: "제공인력 1 성명", value: "박제공" }];
        const saved = { ...DOCUMENT, "서비스 비용": "1,100,000", "제공인력 1 성명": "박제공" };

        expect(contractReviewEditWasApplied(fieldsOf(saved), writes)).toBe(true);
        expect(contractReviewEditWasApplied(fieldsOf({ ...saved, "제공인력 1 성명": "김제공" }), writes)).toBe(false);
        expect(contractReviewEditWasApplied([], writes)).toBe(false);
    });
});
