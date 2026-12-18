import { readStandaloneReceiptRefusal } from "./standalone-receipt";

describe("readStandaloneReceiptRefusal", () => {
    it.each([
        ["INVALID_RECEIVED_DATE", "본인부담금 납부일이 올바른 날짜인지 확인해 주세요."],
        ["MISSING_RECEIPT_FIELDS", "서비스가 중단된 고객에게는 영수증을 보낼 수 없어요."],
        ["MISSING_RECEIPT_FIELDS", "지점 이름이 비어 있어 영수증을 만들 수 없어요. 지점 정보를 확인해 주세요."],
        ["MISSING_RECEIPT_FIELDS", "영수증에 필요한 고객 정보가 비어 있거나 올바르지 않아요. 확인할 항목: 생년월일, 총 서비스 금액, 본인부담금"],
        ["MISSING_RECEIPT_FIELDS", "영수증에 필요한 고객 정보가 비어 있거나 올바르지 않아요. 확인할 항목: 서비스 기간"],
    ])("preserves the %s detail unchanged (%s)", (code, detail) => {
        expect(readStandaloneReceiptRefusal(400, { code, detail })).toEqual({ code, message: detail });
    });

    it("uses the generic text for a code-only refusal", () => {
        const code = "MISSING_RECEIPT_FIELDS";
        expect(readStandaloneReceiptRefusal(400, { code })).toEqual({ code, message: "영수증 발송 요청을 접수하지 못했어요." });
    });

    it("does not treat another 400 code as a receipt refusal", () => {
        expect(readStandaloneReceiptRefusal(400, { code: "OTHER_REFUSAL", detail: "본인부담금 납부일이 올바른 날짜인지 확인해 주세요." })).toBeNull();
    });
});
