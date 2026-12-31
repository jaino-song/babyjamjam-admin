import {
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
} from "application/services/service-record-lifecycle.service";
import {
    clientRecordCompletionTabWhere,
    clientRecordIncompleteWhere,
    completionOfCountableCases,
    countableServiceRecordCaseWhere,
    FINALIZED_SERVICE_RECORD_CASE_STATUSES,
    openServiceRecordCaseWhere,
    REVIEW_SERVICE_RECORD_CASE_STATUSES,
} from "domain/repositories/client-record-completion";
import { clientListTabWhere } from "domain/repositories/client.repository.interface";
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

    function recordFacts(startDate: string | null) {
        const countable = countableServiceRecordCaseWhere();
        const completedByRecords = {
            ...(startDate === null ? {} : { endDate: { gte: new Date(`${startDate}T00:00:00.000Z`) } }),
            AND: [
                { serviceRecordCases: { some: { ...countable, branchId } } },
                { serviceRecordCases: { none: { branchId, AND: [countable, openServiceRecordCaseWhere()] } } },
            ],
        };
        // Past end (on or after the rule start, when there is one) with a countable case still open.
        const recordIncomplete = {
            endDate: { lt: todayStart, ...(startDate === null ? {} : { gte: new Date(`${startDate}T00:00:00.000Z`) }) },
            serviceRecordCases: { some: { branchId, AND: [countable, openServiceRecordCaseWhere()] } },
        };
        return { completedByRecords, recordIncomplete };
    }

    it.each([null, ruleStartDate] as const)("combines date and record completion for rule start %s", (startDate) => {
        const { completedByRecords, recordIncomplete } = recordFacts(startDate);
        expect(clientRecordCompletionTabWhere("active", branchId, todayStart, startDate)).toEqual({
            endDate: { gte: todayStart }, NOT: completedByRecords,
        });
        // The completed tab leaves out a past-end client whose countable record is still open.
        expect(clientRecordCompletionTabWhere("completed", branchId, todayStart, startDate)).toEqual({
            OR: [{ endDate: { lt: todayStart } }, completedByRecords],
            NOT: recordIncomplete,
        });
    });

    it.each([null, ruleStartDate] as const)("pins the record_incomplete where clause for rule start %s", (startDate) => {
        const { recordIncomplete } = recordFacts(startDate);
        expect(clientRecordIncompleteWhere(branchId, todayStart, startDate)).toEqual(recordIncomplete);
        expect(clientListTabWhere("record_incomplete", branchId, todayStart, startDate)).toEqual({
            AND: [
                expect.anything(),
                { bookingConfirmedAt: { not: null } },
                { startDate: { lte: todayStart } },
                recordIncomplete,
            ],
        });
    });

    it.each([null, ruleStartDate] as const)("makes completed and record_incomplete complements for rule start %s", (startDate) => {
        const incomplete = clientRecordIncompleteWhere(branchId, todayStart, startDate);
        // The same condition is negated in the completed clause and positive in the record_incomplete tab.
        expect(clientRecordCompletionTabWhere("completed", branchId, todayStart, startDate).NOT).toEqual(incomplete);
        expect(clientListTabWhere("record_incomplete", branchId, todayStart, startDate).AND).toContainEqual(incomplete);
    });

    it.each(["active", "completed"] as const)("defaults to the exported rule-start date for the %s tab", (tab) => {
        expect(clientRecordCompletionTabWhere(tab, branchId, todayStart)).toEqual(
            clientRecordCompletionTabWhere(tab, branchId, todayStart, SERVICE_RECORD_COMPLETION_RULE_START_DATE),
        );
    });
});
