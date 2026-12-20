import { isClientEndDateChangeDecisionKind } from "./service-record";

describe("isClientEndDateChangeDecisionKind", () => {
    it.each(["SLIDE", "TRIM", "EXTEND"])("accepts %j", (value) => {
        expect(isClientEndDateChangeDecisionKind(value)).toBe(true);
    });

    it.each(["NONE", "REFUSED", "slide", 1])("rejects %j", (value) => {
        expect(isClientEndDateChangeDecisionKind(value)).toBe(false);
    });
});
