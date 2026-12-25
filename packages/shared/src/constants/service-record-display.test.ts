import { getSignatureStatusMeta, serviceRecordBabyLabel, serviceRecordCaseLabel } from "./service-record-display";

describe("serviceRecordBabyLabel", () => {
    it.each([
        [1, 2, " 이아기 ", "첫째(이아기)"],
        [2, 2, "이애기", "둘째(이애기)"],
        [3, 3, "김별", "셋째(김별)"],
        [11, 11, "김별", "11번째(김별)"],
        [11, 11, null, "11번째 아기"],
        [1, 2, "  ", "첫째 아기"],
        [1, 2, 42, "첫째 아기"],
    ])("formats rank %s of %s with saved name %s as %s", (rank, babyCount, babyName, expected) => {
        expect(serviceRecordBabyLabel({ rank, babyCount, babyName })).toBe(expected);
    });

    it.each([
        [1, 1], [1, null], [1, undefined], [null, 2], [0, 2], [1.5, 2], [3, 2], [1, 2.5], [1, Infinity],
    ])("returns no label for rank %s of %s", (rank, babyCount) => {
        expect(serviceRecordBabyLabel({ rank, babyCount, babyName: "이아기" })).toBeNull();
    });
});

describe("serviceRecordCaseLabel", () => {
    it("shows the saved name for a valid multiple birth and keeps an unnamed rank bare", () => {
        expect(serviceRecordCaseLabel({ rank: 1, legacyName: null, babyCount: 2, babyName: " 이아기 " })).toBe("첫째(이아기)");
        expect(serviceRecordCaseLabel({ rank: 1, legacyName: null, babyCount: 2 })).toBe("첫째");
        expect(serviceRecordCaseLabel({ rank: 11, legacyName: null, babyCount: 11 })).toBe("11번째");
    });

    it("preserves legacy, retired and single-birth labels", () => {
        expect(serviceRecordCaseLabel({ rank: null, legacyName: " 기존 이름 " })).toBe("기존 이름");
        expect(serviceRecordCaseLabel({ rank: null, legacyName: null })).toBe("기존 제공기록지");
        expect(serviceRecordCaseLabel({ rank: null, legacyName: null, babyCount: 2, babyName: "보관 이름", retired: true }))
            .toBe("기존 제공기록지");
        expect(serviceRecordCaseLabel({ rank: 1, legacyName: null, babyCount: 1, babyName: "이아기" })).toBe("첫째");
        expect(serviceRecordCaseLabel({ rank: 11, legacyName: null })).toBe("11번째 아기");
    });
});

describe("getSignatureStatusMeta", () => {
    it("derives tone and label from the status code, not from English keywords in the Korean detail", () => {
        // The backend stores Korean statusDetail ("거부", "완료", step names); the old
        // keyword check looked for "reject"/"complete" and never matched.
        expect(getSignatureStatusMeta({ statusType: "061", statusDetail: "거부" })).toEqual({
            label: "거부",
            variant: "danger",
        });
        expect(getSignatureStatusMeta({ statusType: "050", statusDetail: "완료" })).toEqual({
            label: "서명 완료",
            variant: "success",
        });
        expect(getSignatureStatusMeta({ statusType: "080", statusDetail: "만료" })).toEqual({
            label: "만료",
            variant: "danger",
        });
    });

    it("uses the detail as display text for in-progress documents", () => {
        expect(getSignatureStatusMeta({ statusType: "070", statusDetail: "검토 요청" })).toEqual({
            label: "검토 요청",
            variant: "primary",
        });
        expect(getSignatureStatusMeta({ statusType: "060", statusDetail: "" })).toEqual({
            label: "진행 중",
            variant: "primary",
        });
    });

    it("keeps deleted documents neutral and falls back to a code-derived label", () => {
        expect(getSignatureStatusMeta({ statusType: "049", statusDetail: "삭제" })).toEqual({
            label: "삭제",
            variant: "neutral",
        });
        expect(getSignatureStatusMeta({ statusType: "061", statusDetail: " " })).toEqual({
            label: "거부·만료",
            variant: "danger",
        });
    });

    it("accepts provider status names and stays neutral for unknown or missing codes", () => {
        expect(getSignatureStatusMeta({ statusType: "doc_complete", statusDetail: "완료" }).variant).toBe("success");
        expect(getSignatureStatusMeta({ statusType: "zzz", statusDetail: "진행중" })).toEqual({
            label: "진행중",
            variant: "neutral",
        });
        expect(getSignatureStatusMeta({ statusDetail: "" })).toEqual({
            label: "상태 확인",
            variant: "neutral",
        });
        expect(getSignatureStatusMeta({ statusType: null, statusDetail: "COMPLETED" })).toEqual({
            label: "COMPLETED",
            variant: "neutral",
        });
    });
});

describe("getSignatureStatusMeta revoke request (040)", () => {
    it("shows a requested revoke as a non-terminal warning, ignoring a misleading stored detail", () => {
        for (const statusDetail of ["거부", "", null, "철회", "문서 취소 요청"]) {
            expect(getSignatureStatusMeta({ statusType: "040", statusDetail })).toEqual({
                label: "철회 요청됨",
                variant: "warning",
            });
        }
        expect(getSignatureStatusMeta({ statusType: "doc_request_revoke", statusDetail: "거부" })).toEqual({
            label: "철회 요청됨",
            variant: "warning",
        });
    });

    it("treats 045 (doc_request_reject) exactly like 040", () => {
        for (const statusType of ["045", "doc_request_reject"]) {
            expect(getSignatureStatusMeta({ statusType, statusDetail: "거부" })).toEqual({
                label: "철회 요청됨",
                variant: "warning",
            });
        }
    });

    it("shows 041 (a refused revoke) like 060: the live in-progress document", () => {
        expect(getSignatureStatusMeta({ statusType: "041", statusDetail: "" })).toEqual(
            getSignatureStatusMeta({ statusType: "060", statusDetail: "" }),
        );
        expect(getSignatureStatusMeta({ statusType: "041", statusDetail: "" })).toEqual({
            label: "진행 중",
            variant: "primary",
        });
    });

    it("keeps the actual terminal negatives danger", () => {
        for (const statusType of ["011", "042", "061", "071", "080", "090"]) {
            expect(getSignatureStatusMeta({ statusType, statusDetail: "" }).variant).toBe("danger");
        }
    });
});
