import { createProblemDetails, type ProblemCode } from "../errors/problem-details";
import { KR_BUILTIN_CALENDAR } from "../utils/business-days";
import {
    firstContractReviewErrorKey,
    CONTRACT_REVIEW_EDIT_COPY,
    CONTRACT_REVIEW_EDIT_FIELD_SPECS,
    CONTRACT_REVIEW_EDIT_MESSAGES,
    changedContractReviewValues,
    contractReviewEditFieldNotes,
    contractReviewEditFormState,
    contractReviewEditSuccessMessage,
    contractReviewEndDateLeavesWindow,
    contractReviewInputMaxLength,
    contractReviewInputValue,
    describeContractReviewSaveFailure,
    describeContractReviewSaveFailureAfterLeaving,
    formatContractReviewAmount,
    isContractReviewEditStep,
    isContractReviewNotEditable,
    withoutContractReviewFieldError,
} from "./contract-review-edit";

const current = {
    serviceCost: "1000000",
    governmentSupport: "600000",
    selfPayment: "400000",
    servicePeriod: "2026.12.01~2026.12.14",
    contractStartDate: "2026-12-01",
    contractEndDate: "2026-12-14",
    provider1Name: "가나다",
};
const NOW = new Date("2026-12-15T03:00:00Z");
const problem = (code: ProblemCode) => {
    const data = createProblemDetails({ code, requestId: "req-test-1" });
    return { response: { status: data.status, data } };
};

describe("contract review edit rules", () => {
    it("offers the edit only at the reviewer step", () => {
        expect(isContractReviewEditStep("070", "06")).toBe(true);
        expect(isContractReviewEditStep("70", null)).toBe(true);
        expect(isContractReviewEditStep("001", " 06 ")).toBe(true);
        expect(isContractReviewEditStep("001", "05")).toBe(false);
        expect(isContractReviewEditStep("001", null)).toBe(false);
        expect(isContractReviewEditStep("060", "05")).toBe(false);
        expect(isContractReviewEditStep("050", "06")).toBe(false);
        expect(isContractReviewEditStep(null, "06")).toBe(false);
    });

    it("keeps the display order and only reports real changes", () => {
        expect(CONTRACT_REVIEW_EDIT_FIELD_SPECS.map(({ key }) => key).slice(0, 4)).toEqual([
            "serviceCost", "governmentSupport", "selfPayment", "servicePeriod",
        ]);
        expect(changedContractReviewValues(current, {
            serviceCost: " 1000000 ",
            provider1Name: "라마바",
            provider2Name: "없는 항목",
        })).toEqual({ provider1Name: "라마바" });
    });

    it("shows format errors after a submit and cross-field errors at once", () => {
        const typed = { selfPayment: "500000", provider1Name: " " };
        const before = contractReviewEditFormState({ current, edits: typed, failure: null, submitted: false });
        expect(before.errorFor("selfPayment")).toBe(CONTRACT_REVIEW_EDIT_MESSAGES.amountSum);
        expect(before.errorFor("provider1Name")).toBeUndefined();
        expect(before.canSave).toBe(true);
        expect(before.hasErrors).toBe(true);

        const after = contractReviewEditFormState({ current, edits: typed, failure: null, submitted: true });
        expect(after.errorFor("provider1Name")).toBe(CONTRACT_REVIEW_EDIT_MESSAGES.required);
        expect(after.fields.map(({ key }) => key)).not.toContain("provider2Name");
    });

    it("blocks a save with nothing changed or with values that must be read again", () => {
        expect(contractReviewEditFormState({ current, edits: {}, failure: null, submitted: false }).canSave).toBe(false);
        expect(contractReviewEditFormState({
            current,
            edits: { provider1Name: "라마바" },
            failure: { message: "m", fieldErrors: {}, needsReload: true },
            submitted: true,
        }).canSave).toBe(false);
    });

    it("clears a server field error once that field is typed in", () => {
        const failure = { message: "m", fieldErrors: { selfPayment: "틀림" }, needsReload: false };
        expect(withoutContractReviewFieldError(failure, "selfPayment")?.fieldErrors.selfPayment).toBeUndefined();
        expect(withoutContractReviewFieldError(failure, "serviceCost")).toBe(failure);
        expect(withoutContractReviewFieldError(null, "serviceCost")).toBeNull();
    });

    it("says when a new end date leaves the review window", () => {
        expect(contractReviewEndDateLeavesWindow("2026-12-31", KR_BUILTIN_CALENDAR, NOW)).toBe(true);
        expect(contractReviewEndDateLeavesWindow("2026-12-14", KR_BUILTIN_CALENDAR, NOW)).toBe(false);
        expect(contractReviewEndDateLeavesWindow(undefined, KR_BUILTIN_CALENDAR, NOW)).toBe(false);
        expect(contractReviewEditSuccessMessage("2026-12-31", KR_BUILTIN_CALENDAR, NOW))
            .toBe(CONTRACT_REVIEW_EDIT_COPY.successOutsideWindow);
        expect(contractReviewEditSuccessMessage(undefined, KR_BUILTIN_CALENDAR, NOW))
            .toBe(CONTRACT_REVIEW_EDIT_COPY.success);
    });

    it("places the service period and completion notes on one field each", () => {
        const notes = (key: "servicePeriod" | "contractEndDate", changes: Record<string, string>, leaves = false) =>
            contractReviewEditFieldNotes(key, changes, leaves).map(({ slot }) => slot);
        expect(notes("servicePeriod", { contractStartDate: "2026-12-02" })).toEqual(["check-note"]);
        expect(notes("contractEndDate", { contractEndDate: "2026-12-31" }, true)).toEqual(["warning", "completion-note"]);
        expect(notes("servicePeriod", { servicePeriod: "x" })).toEqual(["completion-note"]);
        expect(notes("servicePeriod", { servicePeriod: "x", contractEndDate: "2026-12-31" })).toEqual([]);
    });

    it("shapes typed input by kind", () => {
        expect(contractReviewInputValue("amount", "1,234원567890123")).toBe("1234567890");
        expect(contractReviewInputValue("date", "20261231")).toBe("2026-12-31");
        expect(contractReviewInputValue("phone", "010-0000")).toBe("010-0000");
        expect(formatContractReviewAmount("1234567")).toBe("1,234,567");
        expect([contractReviewInputMaxLength("date"), contractReviewInputMaxLength("phone"), contractReviewInputMaxLength("text")])
            .toEqual([10, 20, 100]);
    });

    it("never calls an unrecognised failure unchanged", () => {
        expect(describeContractReviewSaveFailure(new Error("socket hang up"))).toEqual({
            message: CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed, fieldErrors: {}, needsReload: true,
        });
        expect(describeContractReviewSaveFailure(problem("REQUEST_STALE")).needsReload).toBe(true);
        expect(describeContractReviewSaveFailure(problem("DOCUMENT_FINALIZE_IN_PROGRESS")).message)
            .toBe(CONTRACT_REVIEW_EDIT_MESSAGES.busy);
        expect(isContractReviewNotEditable(problem("REQUEST_CONFLICT"))).toBe(true);
    });
});

describe("where a refused save sends the user", () => {
    const fields = CONTRACT_REVIEW_EDIT_FIELD_SPECS;

    it("is the first field with an error in display order, however the errors were found", () => {
        const errors: Record<string, string> = { provider1Name: "x", contractStartDate: "y" };

        expect(firstContractReviewErrorKey(fields, (key) => errors[key])).toBe("contractStartDate");
        expect(firstContractReviewErrorKey(fields, () => undefined)).toBeUndefined();
    });

    it("is never a field the document does not show", () => {
        const shown = fields.filter(({ key }) => key === "provider1Name");

        expect(firstContractReviewErrorKey(shown, (key) => (key === "serviceCost" ? "x" : undefined))).toBeUndefined();
    });
});

it("does not name a button only one app has in the uncertain result", () => {
    expect(CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed).toBe(
        "저장 결과를 확인하지 못했습니다. 다시 불러와 값을 확인하거나 계약서를 열어 내용을 확인해 주세요. 입력한 내용은 남아 있습니다.",
    );
});

describe("what the server says about whether it wrote", () => {
    const stated = (code: ProblemCode, outcome: "UNKNOWN" | "NOT_APPLIED") => {
        const data = createProblemDetails({ code, requestId: "req-test-1", outcome });
        return { response: { status: data.status, data } };
    };

    it.each(["DEPENDENCY_UNAVAILABLE", "UPSTREAM_INVALID_RESPONSE", "REQUEST_CONFLICT"] as const)(
        "is uncertain for %s with outcome UNKNOWN",
        (code) => {
            expect(describeContractReviewSaveFailure(stated(code, "UNKNOWN"))).toEqual({
                message: CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed, fieldErrors: {}, needsReload: true,
            });
        },
    );

    it.each(["DEPENDENCY_UNAVAILABLE", "CLIENT_ASSIGNMENT_REQUIRED"] as const)(
        "is a plain refusal for %s with outcome NOT_APPLIED",
        (code) => {
            const failure = describeContractReviewSaveFailure(stated(code, "NOT_APPLIED"));

            expect(failure.message.startsWith(`${CONTRACT_REVIEW_EDIT_MESSAGES.notSaved} `)).toBe(true);
            expect(failure.needsReload).toBe(false);
        },
    );
});

describe("a save that fails after the form was left", () => {
    const after = (error: unknown) => describeContractReviewSaveFailureAfterLeaving(error);

    it("says an unconfirmed result is unconfirmed", () => {
        expect(after(new Error("socket hang up")))
            .toBe("문서 수정 결과를 확인하지 못했습니다. 계약서를 열어 내용을 확인해 주세요.");
        expect(after(problem("DISPATCH_UNCERTAIN"))).toBe(after(new Error("socket hang up")));
    });

    it.each([
        "REQUEST_STALE",
        "REQUEST_CONFLICT",
        "DOCUMENT_FINALIZE_IN_PROGRESS",
        "VALIDATION_FAILED",
        "DEPENDENCY_UNAVAILABLE",
    ] as const)("says a refused edit (%s) was not saved, without pointing at the form", (code) => {
        const message = after(problem(code));

        expect(message.startsWith("문서 수정 내용을 저장하지 않았습니다. ")).toBe(true);
        expect(message).not.toMatch(/남아 있습니다|다시 불러/);
    });
});
