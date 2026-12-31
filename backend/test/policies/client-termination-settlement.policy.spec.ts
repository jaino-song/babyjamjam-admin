import { clientEndDateChangeCase } from "application/policies/client-end-date-change.policy";
import {
    planTerminationSettlement,
    type TerminationSettlementCase,
    type TerminationSettlementInput,
} from "application/policies/client-termination-settlement.policy";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import type {
    ServiceRecordEditSource,
    ServiceRecordEditSourceAssignment,
    ServiceRecordEditSourceDay,
} from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";

const client = { startDate: "2026-12-01", endDate: "2026-12-14", duration: 10 };
const calendar = KR_BUILTIN_CALENDAR.withServiceDays({ saturday: false, sunday: false, holiday: false });
const dates = [
    "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07",
    "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15",
];
const planned = dates.map((serviceDate, index) => ({ sessionIndex: index + 1, serviceDate }));

type Row = TerminationSettlementCase["rows"][number];
const sixRows: Row[] = planned.slice(0, 6).map((entry) => ({ ...entry, submitted: true }));
const fullWeekdayRows: Row[] = [
    "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07",
    "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
].map((serviceDate, index) => ({ sessionIndex: index + 1, serviceDate, submitted: true }));

type FixtureOptions = Partial<Pick<TerminationSettlementCase,
    "requiredSessionCount" | "statusBeforePress" | "retired" | "finalizing" | "finalized" |
    "documentsBlockTrim" | "hasCurrentRevision"
>> & {
    withAssignment?: boolean;
    endDate?: string;
    revisionPlan?: TerminationSettlementCase["planned"];
};

function projectCase(caseId: string, rows: Row[] = sixRows, {
    requiredSessionCount = 10,
    statusBeforePress = "IN_PROGRESS",
    retired = false,
    finalizing = false,
    finalized = false,
    documentsBlockTrim = false,
    hasCurrentRevision = false,
    withAssignment = true,
    endDate = client.endDate,
    revisionPlan = planned,
}: FixtureOptions = {}): TerminationSettlementCase {
    const assignment = {
        id: `assignment-${caseId}`,
        scheduleId: 5,
        employeeId: 20,
        employeeName: "Caregiver",
        branchId: "branch",
        serviceRecordCaseId: caseId,
        startDate: client.startDate,
        endDate,
        scheduleStartDate: client.startDate,
        scheduleEndDate: endDate,
        replaced: false,
        scheduleTerminatedAt: null,
        primaryEmployeeId: 20,
        secondaryEmployeeId: null,
        primaryEmployeeName: "Caregiver",
    } satisfies ServiceRecordEditSourceAssignment;
    const sessions: ServiceRecordEditSourceDay[] = rows.map(({ sessionIndex, serviceDate, submitted }) => ({
        id: `${caseId}-${sessionIndex}`,
        branchId: assignment.branchId,
        sourceRowId: `${caseId}-${sessionIndex}`,
        scheduleId: assignment.scheduleId,
        sessionIndex,
        rawCaseSessionIndex: sessionIndex,
        rawSessionIndex: sessionIndex,
        ambiguous: false,
        serviceDate,
        answers: {},
        etcService: null,
        notes: null,
        paymentConfirmed: false,
        momApproval: null,
        clientSignature: null,
        clientSignedAt: null,
        locked: submitted,
        submittedAt: submitted ? `${serviceDate}T09:00:00.000Z` : null,
        employeeId: assignment.employeeId,
        employeeNameSnapshot: assignment.employeeName,
        formVersion: 1,
    }));
    const source: ServiceRecordEditSource = {
        caseId, caseVersion: 7, formVersion: 1, requiredSessionCount,
        startDate: client.startDate, endDate,
        header: { momName: null, momBirth: null, babyName: caseId, babyBirth: null, deliveryType: null, babyWeight: null },
        caseLifecycle: {
            status: statusBeforePress, completedAt: null, finalizationDueAt: null,
            finalizationStartedAt: null, finalizedAt: null, documentsCompletedAt: null,
        },
        sessions,
        assignments: withAssignment ? [assignment] : [],
        plannedSessions: hasCurrentRevision ? revisionPlan.map(({ sessionIndex, serviceDate }) => ({
            sessionIndex, serviceDate, originalDate: serviceDate,
            assignmentId: assignment.id, scheduleId: assignment.scheduleId, employeeId: assignment.employeeId,
            provenanceVersion: "case-7",
        })) : null,
        client: { id: 10, branchId: "branch", name: "Customer", ...client, endDate, serviceStatus: null },
    };
    const projection = resolveServiceRecordScheduleProjection(source, calendar);
    const projectedCase = clientEndDateChangeCase({ source, projection });
    return {
        caseId: projectedCase.caseId,
        requiredSessionCount: projectedCase.requiredSessionCount,
        planned: projectedCase.planned,
        blockingReasons: projectedCase.blockingReasons,
        rows: projectedCase.rows,
        statusBeforePress, retired, finalizing, finalized, documentsBlockTrim, hasCurrentRevision,
    };
}

function settle(cases: TerminationSettlementCase[], overrides: Partial<Omit<TerminationSettlementInput, "cases">> = {}) {
    return planTerminationSettlement({ client, actorIsUuid: true, cases, ...overrides });
}

function trimmed(caseId: string, after: number, date: string, removedSessionIndexes: number[]) {
    return { caseId, result: "TRIMMED", before: 10, after, date, removedSessionIndexes };
}

describe("planTerminationSettlement", () => {
    it("S1 trims a legacy case to the last submitted service date", () => {
        expect(settle([projectCase("a")])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-09", endDate: "2026-12-09", clientCount: 6,
            cases: [trimmed("a", 6, "2026-12-09", [7, 8, 9, 10])],
        });
    });

    it("S2 trims each twin at its own date and bills the larger count", () => {
        const eightRows = [...sixRows,
            { sessionIndex: 7, serviceDate: "2026-12-10", submitted: true },
            { sessionIndex: 8, serviceDate: "2026-12-11", submitted: true },
        ];
        expect(settle([projectCase("a", eightRows), projectCase("b")])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-11", endDate: "2026-12-11", clientCount: 8,
            cases: [trimmed("a", 8, "2026-12-11", [9, 10]), trimmed("b", 6, "2026-12-09", [7, 8, 9, 10])],
        });
    });

    it("S3 leaves the client alone when all rows are unsubmitted", () => {
        const rows = sixRows.map((row) => ({ ...row, submitted: false }));
        expect(settle([projectCase("a", rows), projectCase("b", [])])).toEqual({
            outcome: "NO_RECORD", lastRecordDate: null, endDate: null, cases: [], clientCount: null,
        });
    });

    it("S5 includes the seventh submission even if the rows are out of order", () => {
        const rows = [{ sessionIndex: 7, serviceDate: "2026-12-10", submitted: true }, ...sixRows];
        expect(settle([projectCase("a", rows)])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-10", endDate: "2026-12-10", clientCount: 7,
            cases: [trimmed("a", 7, "2026-12-10", [8, 9, 10])],
        });
    });

    it("S10 extends the end date to the last submission when all contracted sessions were used", () => {
        const rows = [...sixRows, { sessionIndex: 7, serviceDate: "2026-12-10", submitted: true }];
        const endDate = "2026-12-09";
        const sevenSessions = projectCase("a", rows, { requiredSessionCount: 7, endDate });
        expect(settle([sevenSessions], { client: { ...client, duration: 7, endDate } })).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-10", endDate: "2026-12-10", clientCount: 7,
            cases: [{
                caseId: "a", result: "UNCHANGED", before: 7, after: 7, removedSessionIndexes: [], date: "2026-12-10",
            }],
        });
    });

    it("S11 keeps and bills a twin with a signed document while trimming its sibling", () => {
        const signed = projectCase("a", sixRows, { documentsBlockTrim: true });
        expect(settle([signed, projectCase("b")])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-09", clientCount: 10,
            cases: [
                { caseId: "a", result: "KEPT", reason: "SIGNED_DOCUMENT", before: 10 },
                trimmed("b", 6, "2026-12-09", [7, 8, 9, 10]),
            ],
        });
    });

    it("S12 requires a UUID actor to trim a case with a current revision", () => {
        const revision = projectCase("a", sixRows, { hasCurrentRevision: true });
        expect(settle([revision])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-09", clientCount: 6,
            cases: [trimmed("a", 6, "2026-12-09", [7, 8, 9, 10])],
        });
        expect(settle([revision], { actorIsUuid: false })).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-09", clientCount: 10,
            cases: [{ caseId: "a", result: "KEPT", reason: "NO_ACTOR", before: 10 }],
        });
    });

    it("leaves all ten submitted sessions unchanged when signed documents block trimming", () => {
        const signed = projectCase("a", fullWeekdayRows, { documentsBlockTrim: true });
        expect(settle([signed])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-14", endDate: "2026-12-14", clientCount: 10,
            cases: [{
                caseId: "a", result: "UNCHANGED", before: 10, after: 10, date: "2026-12-14", removedSessionIndexes: [],
            }],
        });
    });

    it("leaves all ten submitted sessions unchanged for a current revision without a UUID actor", () => {
        const revision = projectCase("a", fullWeekdayRows, {
            hasCurrentRevision: true, revisionPlan: fullWeekdayRows,
        });
        expect(settle([revision], { actorIsUuid: false })).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-14", endDate: "2026-12-14", clientCount: 10,
            cases: [{
                caseId: "a", result: "UNCHANGED", before: 10, after: 10, date: "2026-12-14", removedSessionIndexes: [],
            }],
        });
    });

    it.each([
        { statusBeforePress: "MIGRATION_REVIEW_REQUIRED", documentsBlockTrim: true, reason: "MIGRATION_REVIEW" },
        { statusBeforePress: "IN_PROGRESS", documentsBlockTrim: true, reason: "SIGNED_DOCUMENT" },
        { statusBeforePress: "IN_PROGRESS", documentsBlockTrim: false, reason: "NO_ACTOR" },
    ])("keeps a case that would lose sessions with reason $reason", ({ statusBeforePress, documentsBlockTrim, reason }) => {
        const revision = projectCase("a", sixRows, { statusBeforePress, documentsBlockTrim, hasCurrentRevision: true });
        expect(settle([revision], { actorIsUuid: false })).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-09", endDate: "2026-12-09", clientCount: 10,
            cases: [{ caseId: "a", result: "KEPT", before: 10, reason }],
        });
    });

    it("S13 excludes the twin with no records from the client count", () => {
        expect(settle([projectCase("a"), projectCase("b", [])])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-09", clientCount: 6,
            cases: [trimmed("a", 6, "2026-12-09", [7, 8, 9, 10]), { caseId: "b", result: "NOT_COUNTED", before: 10 }],
        });
    });

    it("retries while any case is finalizing, with or without submitted records", () => {
        const finalizing = projectCase("a", [], { statusBeforePress: "FINALIZING", finalizing: true });
        const expected = { outcome: "RETRY_FINALIZING", lastRecordDate: null, endDate: null, cases: [], clientCount: null };
        expect(settle([finalizing])).toEqual(expected);
        expect(settle([projectCase("b"), finalizing])).toEqual(expected);
    });

    it("uses a retired case's submitted date while excluding its count", () => {
        const retired = projectCase("retired", [{ sessionIndex: 8, serviceDate: "2026-12-11", submitted: true }], { retired: true });
        expect(settle([retired, projectCase("a")])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-11", endDate: "2026-12-11", clientCount: 6,
            cases: [
                { caseId: "retired", result: "NOT_COUNTED", before: 10 },
                trimmed("a", 6, "2026-12-09", [7, 8, 9, 10]),
            ],
        });
    });

    it("excludes a retired finalized twin with submitted rows from the client count", () => {
        const retired = projectCase("retired", sixRows, {
            statusBeforePress: "COMPLETED", retired: true, finalized: true,
        });
        expect(settle([retired, projectCase("a")])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-09", endDate: "2026-12-09", clientCount: 6,
            cases: [
                { caseId: "retired", result: "NOT_COUNTED", before: 10 },
                trimmed("a", 6, "2026-12-09", [7, 8, 9, 10]),
            ],
        });
    });

    it("uses every finalized row for the date and keeps that twin's contracted count", () => {
        const rows = planned.slice(0, 8).map((entry) => ({ ...entry, submitted: false }));
        const finalized = projectCase("finalized", rows, {
            requiredSessionCount: 8, statusBeforePress: "COMPLETED", finalized: true,
        });
        expect(settle([finalized, projectCase("a")])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-11", endDate: "2026-12-11", clientCount: 8,
            cases: [
                { caseId: "finalized", result: "KEPT", before: 8, reason: "FINALIZED" },
                trimmed("a", 6, "2026-12-09", [7, 8, 9, 10]),
            ],
        });
    });

    it("excludes a finalized twin that has no rows", () => {
        const finalized = projectCase("finalized", [], { statusBeforePress: "COMPLETED", finalized: true });
        expect(settle([finalized, projectCase("a")])).toMatchObject({
            outcome: "SETTLE", clientCount: 6,
            cases: [
                { caseId: "finalized", result: "NOT_COUNTED", before: 10 },
                trimmed("a", 6, "2026-12-09", [7, 8, 9, 10]),
            ],
        });
    });

    it("keeps a case in migration review only when sessions would be removed", () => {
        const options = { statusBeforePress: "MIGRATION_REVIEW_REQUIRED" };
        expect(settle([projectCase("a", sixRows, options)])).toMatchObject({
            outcome: "SETTLE", clientCount: 10,
            cases: [{ caseId: "a", result: "KEPT", before: 10, reason: "MIGRATION_REVIEW" }],
        });
        const rows = planned.map((entry) => ({ ...entry, submitted: true }));
        expect(settle([projectCase("a", rows, options)])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-15", clientCount: 10,
            cases: [{ caseId: "a", result: "UNCHANGED", before: 10, after: 10, removedSessionIndexes: [] }],
        });
    });

    it("keeps a case when the projection has no assignment provenance", () => {
        const blocked = projectCase("a", sixRows, { withAssignment: false });
        expect(blocked.blockingReasons).toContainEqual(expect.objectContaining({ code: "MISSING_ASSIGNMENT_PROVENANCE" }));
        expect(settle([blocked])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-09", clientCount: 10,
            cases: [{ caseId: "a", result: "KEPT", before: 10, reason: "BLOCKED_PROJECTION" }],
        });
    });

    it("keeps a trim conflict and the projection blocker on the same conflicting rows", () => {
        const rows = [
            { sessionIndex: 1, serviceDate: "2026-12-01", submitted: true },
            { sessionIndex: 5, serviceDate: "2026-12-03", submitted: true },
        ];
        const direct: TerminationSettlementCase = {
            caseId: "a", requiredSessionCount: 10, planned, blockingReasons: [], rows,
            statusBeforePress: "IN_PROGRESS", retired: false, finalizing: false, finalized: false,
            documentsBlockTrim: false, hasCurrentRevision: false,
        };
        expect(settle([direct])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-03", clientCount: 10,
            cases: [{ caseId: "a", result: "KEPT", before: 10, reason: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" }],
        });

        const projected = projectCase("a", rows);
        expect(projected.blockingReasons).toContainEqual(expect.objectContaining({ code: "DUPLICATE_SERVICE_DATE" }));
        expect(settle([projected])).toMatchObject({
            outcome: "SETTLE", endDate: "2026-12-03", clientCount: 10,
            cases: [{ caseId: "a", result: "KEPT", before: 10, reason: "BLOCKED_PROJECTION" }],
        });
    });

    it("reports a last-record date before the client start without settling", () => {
        expect(settle([projectCase("a", sixRows.slice(0, 1))], {
            client: { ...client, startDate: "2026-12-03" },
        })).toEqual({
            outcome: "BEFORE_START", lastRecordDate: "2026-12-01", endDate: null, cases: [], clientCount: null,
        });
    });

    it("settles to one session when the only submission falls on the client start date", () => {
        expect(settle([projectCase("a", sixRows.slice(0, 1))])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-01", endDate: "2026-12-01", clientCount: 1,
            cases: [trimmed("a", 1, "2026-12-01", [2, 3, 4, 5, 6, 7, 8, 9, 10])],
        });
    });

    it("sets the end date but leaves the client count null when the case has no contracted count", () => {
        expect(settle([projectCase("a", sixRows, { requiredSessionCount: null })])).toEqual({
            outcome: "SETTLE", lastRecordDate: "2026-12-09", endDate: "2026-12-09", clientCount: null,
            cases: [{ caseId: "a", result: "KEPT", before: null, reason: "NO_COUNT" }],
        });
    });
});
