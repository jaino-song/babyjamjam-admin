import {
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
} from "application/services/service-record-lifecycle.service";
import {
    clientRecordCompletionTabWhere,
    completionOfCountableCases,
    countableServiceRecordCaseWhere,
    FINALIZED_SERVICE_RECORD_CASE_STATUSES,
    openServiceRecordCaseWhere,
    REVIEW_SERVICE_RECORD_CASE_STATUSES,
} from "domain/repositories/client-record-completion";
import { SERVICE_RECORD_COMPLETION_RULE_START_DATE } from "domain/value-objects/service-status.vo";

describe("client record completion", () => {
    it("matches the lifecycle finalized and review statuses", () => {
        expect(new Set(FINALIZED_SERVICE_RECORD_CASE_STATUSES)).toEqual(IMMUTABLE_FINALIZATION_STATUSES);
        expect(REVIEW_SERVICE_RECORD_CASE_STATUSES).toEqual([
            SERVICE_RECORD_CASE_STATUS.TERMINATED_REVIEW_REQUIRED,
            SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED,
        ]);
    });

    it("returns a fresh countable case filter", () => {
        const first = countableServiceRecordCaseWhere();
        const notIn = typeof first.status === "object" ? first.status.notIn : undefined;
        if (Array.isArray(notIn)) notIn.push("IN_PROGRESS");
        first.OR?.push({ babyId: "excluded" });
        expect(countableServiceRecordCaseWhere()).toEqual({
            status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
            OR: [{ babyId: null }, { baby: { is: { active: true } } }],
        });
    });

    it("returns a fresh open case filter", () => {
        const first = openServiceRecordCaseWhere();
        const notIn = typeof first.status === "object" ? first.status.notIn : undefined;
        if (Array.isArray(notIn)) notIn.push("IN_PROGRESS");
        first.completedAt = new Date("2026-12-05T03:00:00.000Z");
        expect(openServiceRecordCaseWhere()).toEqual({
            completedAt: null,
            status: { notIn: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] },
        });
    });
});

describe("completionOfCountableCases", () => {
    const timestamped = { completedAt: new Date("2026-12-05T03:00:00.000Z"), status: "READY_TO_FINALIZE" };
    const finalized = { completedAt: null, status: "DOCUMENTS_CREATED" };

    it("returns none for no cases", () => {
        expect(completionOfCountableCases([])).toBe("none");
    });

    it("returns incomplete for an in-progress case without a completion timestamp", () => {
        expect(completionOfCountableCases([{ completedAt: null, status: "IN_PROGRESS" }])).toBe("incomplete");
    });

    it("returns complete for a timestamped case", () => {
        expect(completionOfCountableCases([timestamped])).toBe("complete");
    });

    it.each(["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"])(
        "counts %s as closed without a completion timestamp",
        (status) => {
            expect(completionOfCountableCases([{ completedAt: null, status }])).toBe("complete");
        },
    );

    it("returns incomplete when one case is still awaiting completion", () => {
        expect(completionOfCountableCases([
            timestamped,
            { completedAt: null, status: "AWAITING_COMPLETION" },
        ])).toBe("incomplete");
    });

    it("returns complete when both cases are closed", () => {
        expect(completionOfCountableCases([timestamped, finalized])).toBe("complete");
    });
});

describe("clientRecordCompletionTabWhere", () => {
    const branchId = "branch-1";
    const todayStart = new Date("2026-12-09T00:00:00.000Z");
    const ruleStartDate = "2026-12-01";
    const ruleStart = new Date("2026-12-01T00:00:00.000Z");

    it("matches the active tab without a rule-start date", () => {
        expect(clientRecordCompletionTabWhere("active", branchId, todayStart, null)).toEqual({
            OR: [
                { serviceRecordCases: { some: { branchId, AND: [
                    {
                        status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                        OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                    },
                    { completedAt: null, status: { notIn: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] } },
                ] } } },
                { AND: [
                    { serviceRecordCases: { none: {
                        branchId,
                        status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                        OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                    } } },
                    { endDate: { gte: todayStart } },
                ] },
            ],
        });
    });

    it("matches the completed tab without a rule-start date", () => {
        expect(clientRecordCompletionTabWhere("completed", branchId, todayStart, null)).toEqual({
            OR: [
                { AND: [
                    { serviceRecordCases: { some: {
                        branchId,
                        status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                        OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                    } } },
                    { serviceRecordCases: { none: { branchId, AND: [
                        {
                            status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                            OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                        },
                        { completedAt: null, status: { notIn: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] } },
                    ] } } },
                ] },
                { AND: [
                    { serviceRecordCases: { none: {
                        branchId,
                        status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                        OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                    } } },
                    { endDate: { lt: todayStart } },
                ] },
            ],
        });
    });

    it("matches the active tab with a rule-start date", () => {
        expect(clientRecordCompletionTabWhere("active", branchId, todayStart, ruleStartDate)).toEqual({
            OR: [
                { AND: [
                    { endDate: { gte: ruleStart } },
                    { serviceRecordCases: { some: { branchId, AND: [
                        {
                            status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                            OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                        },
                        { completedAt: null, status: { notIn: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] } },
                    ] } } },
                ] },
                { AND: [
                    { endDate: { gte: todayStart } },
                    { OR: [
                        { serviceRecordCases: { none: {
                            branchId,
                            status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                            OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                        } } },
                        { endDate: { lt: ruleStart } },
                    ] },
                ] },
            ],
        });
    });

    it("matches the completed tab with a rule-start date", () => {
        expect(clientRecordCompletionTabWhere("completed", branchId, todayStart, ruleStartDate)).toEqual({
            OR: [
                { AND: [
                    { endDate: { gte: ruleStart } },
                    { AND: [
                        { serviceRecordCases: { some: {
                            branchId,
                            status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                            OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                        } } },
                        { serviceRecordCases: { none: { branchId, AND: [
                            {
                                status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                                OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                            },
                            { completedAt: null, status: { notIn: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] } },
                        ] } } },
                    ] },
                ] },
                { AND: [
                    { endDate: { lt: todayStart } },
                    { OR: [
                        { serviceRecordCases: { none: {
                            branchId,
                            status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                            OR: [{ babyId: null }, { baby: { is: { active: true } } }],
                        } } },
                        { endDate: { lt: ruleStart } },
                    ] },
                ] },
            ],
        });
    });

    it.each(["active", "completed"] as const)("defaults to the exported rule-start date for the %s tab", (tab) => {
        expect(clientRecordCompletionTabWhere(tab, branchId, todayStart)).toEqual(
            clientRecordCompletionTabWhere(tab, branchId, todayStart, SERVICE_RECORD_COMPLETION_RULE_START_DATE),
        );
    });
});
