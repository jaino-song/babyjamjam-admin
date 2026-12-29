import {
    isReviewerTempSave,
    resolveReviewStageStatusCode,
    reviewerTempSaveStorageFilter,
} from "./eformsign-status-code";

describe("reviewer-step temporary save (001 at step type 06)", () => {
    it.each([
        ["001", "06"],
        ["1", "6"],
        ["doc_tempsave", "06"],
    ])("treats status %s at step %s as the reviewer turn", (statusType, stepType) => {
        expect(isReviewerTempSave(statusType, stepType)).toBe(true);
        expect(resolveReviewStageStatusCode(statusType, stepType)).toBe("070");
    });

    it.each([
        ["001", "00"],
        ["001", "05"],
        ["001", ""],
        ["001", null],
        ["001", undefined],
        ["060", "06"],
    ])("keeps the present meaning of status %s at step %s", (statusType, stepType) => {
        expect(isReviewerTempSave(statusType, stepType)).toBe(false);
        expect(resolveReviewStageStatusCode(statusType, stepType)).toBe(statusType);
    });

    it("filters stored rows by the temporary-save aliases at the reviewer step only", () => {
        const filter = reviewerTempSaveStorageFilter();
        expect(filter.statusType.in).toEqual(expect.arrayContaining(["001", "01", "1", "doc_tempsave"]));
        expect(filter.stepType.in).toEqual(["06", "6"]);
    });
});
