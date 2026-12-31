import { createHash } from "node:crypto";
import type { ServiceRecordPlannedSession } from "@babyjamjam/shared/types/service-record";

import {
    assignmentWrites,
    buildServiceRecordEditPreview,
    resolveServiceRecordScheduleProjection,
    storedServiceDays,
} from "application/policies/service-record-edit-preview.policy";
import {
    planServiceRecordHouseholdEdit,
    serviceRecordHouseholdRecordFingerprint,
    type ServiceRecordHouseholdBlockingCode,
    type ServiceRecordHouseholdEditInput,
} from "application/policies/service-record-household-edit.policy";
import { classifyPeriodOwnership } from "application/policies/service-record-period-ownership.policy";
import { ServiceRecordEditConflictError } from "domain/errors/service-record-edit.error";
import type {
    ServiceRecordEditHouseholdSnapshot,
    ServiceRecordEditSource,
} from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";

jest.mock("application/policies/service-record-edit-preview.policy", () => {
    const actual = jest.requireActual<typeof import("application/policies/service-record-edit-preview.policy")>(
        "application/policies/service-record-edit-preview.policy",
    );
    return { ...actual, buildServiceRecordEditPreview: jest.fn(actual.buildServiceRecordEditPreview) };
});

const firstDay = "2026-09-07";
const lastDay = "2026-09-11";
const laterEnd = "2026-09-14";
const earlierStart = "2026-09-04";

const assignment = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    branchId: "11111111-1111-4111-8111-111111111111",
    serviceRecordCaseId: "22222222-2222-4222-8222-222222222222",
    scheduleId: 55,
    employeeId: 9,
    startDate: firstDay,
    endDate: lastDay,
    replaced: false,
    employeeName: "제공자",
    scheduleStartDate: firstDay,
    scheduleEndDate: lastDay,
    scheduleTerminatedAt: null,
    primaryEmployeeId: 9,
    secondaryEmployeeId: null,
    primaryEmployeeName: "일정 제공자",
};

type FixtureSource = ServiceRecordEditSource & {
    plannedSessions: Array<{
        sessionIndex: number;
        serviceDate: string;
        originalDate: string;
        assignmentId: string;
        scheduleId: number;
        employeeId: number;
        provenanceVersion: string;
    }>;
};

function source(overrides: Partial<FixtureSource> = {}): FixtureSource {
    const dates = [firstDay, "2026-09-08", "2026-09-09", "2026-09-10", lastDay];
    return {
        sharedHousehold: true,
        caseId: assignment.serviceRecordCaseId,
        caseVersion: 7,
        formVersion: 3,
        caseLifecycle: {
            status: "IN_PROGRESS",
            completedAt: null,
            finalizationDueAt: null,
            finalizationStartedAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
        },
        requiredSessionCount: dates.length,
        startDate: firstDay,
        endDate: lastDay,
        header: {
            momName: "산모",
            momBirth: "900101",
            babyName: "Twin A",
            babyBirth: "260901",
            deliveryType: "자연분만",
            babyWeight: "3.2",
        },
        sessions: dates.map((serviceDate, index) => ({
            id: `day-${index + 1}`,
            branchId: assignment.branchId,
            sourceRowId: `day-${index + 1}`,
            scheduleId: assignment.scheduleId,
            sessionIndex: index + 1,
            rawCaseSessionIndex: index + 1,
            rawSessionIndex: index + 1,
            ambiguous: false,
            serviceDate,
            answers: {},
            etcService: null,
            notes: null,
            paymentConfirmed: false,
            momApproval: null,
            clientSignature: null,
            clientSignedAt: null,
            locked: false,
            submittedAt: null,
            employeeId: assignment.employeeId,
            employeeNameSnapshot: assignment.employeeName,
            formVersion: 3,
        })),
        assignments: [{ ...assignment }],
        plannedSessions: dates.map((serviceDate, index) => ({
            sessionIndex: index + 1,
            serviceDate,
            originalDate: serviceDate,
            assignmentId: assignment.id,
            scheduleId: assignment.scheduleId,
            employeeId: assignment.employeeId,
            provenanceVersion: "case-7",
        })),
        client: {
            id: 101,
            branchId: assignment.branchId,
            name: "산모",
            duration: 15,
            startDate: firstDay,
            endDate: lastDay,
            serviceStatus: "in_progress",
        },
        ...overrides,
    };
}

function twinB(): FixtureSource {
    const record = source();
    const caseId = "33333333-3333-4333-8333-333333333333";
    const assignmentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    return {
        ...record,
        caseId,
        header: { ...record.header, babyName: "Twin B" },
        assignments: [{ ...assignment, id: assignmentId, serviceRecordCaseId: caseId }],
        plannedSessions: record.plannedSessions.map((entry) => ({ ...entry, assignmentId })),
    };
}

function vector(sessions: ServiceRecordPlannedSession[]) {
    return {
        startDate: sessions[0]?.serviceDate ?? null,
        endDate: sessions.at(-1)?.serviceDate ?? null,
        sessions,
    };
}

function inputFor(
    edited = source(),
    sibling: ServiceRecordEditSource = twinB(),
    move: { index: number; date: string } | null = { index: 5, date: laterEnd },
    nonParticipants: ServiceRecordEditHouseholdSnapshot["nonParticipants"] = [],
): ServiceRecordHouseholdEditInput {
    return {
        source: edited,
        preview: {
            before: vector(edited.plannedSessions),
            after: vector(edited.plannedSessions.map((entry) =>
                entry.sessionIndex === move?.index ? { ...entry, serviceDate: move.date } : entry)),
            blockingReasons: [],
        },
        household: { editedParticipates: true, participants: [{ source: sibling }], nonParticipants },
        calendar: KR_BUILTIN_CALENDAR,
    };
}

function plannedResult(input: ServiceRecordHouseholdEditInput) {
    const { plan, preview, blockingReasons } = planServiceRecordHouseholdEdit(input);
    expect(blockingReasons).toEqual([]);
    if (!plan || !preview) throw new Error("Expected a household plan and preview");
    return { plan, preview };
}

function recordRef(record: ServiceRecordEditSource) {
    return { caseId: record.caseId, babyName: record.header.babyName };
}

function excluded(reason: ServiceRecordEditHouseholdSnapshot["nonParticipants"][number]["reason"]) {
    return { caseId: "44444444-4444-4444-8444-444444444444", babyName: "Twin C", reason };
}

function withStoredDate(record: FixtureSource, index: number, serviceDate: string): FixtureSource {
    return {
        ...record,
        sessions: record.sessions.map((entry) => entry.sessionIndex === index ? { ...entry, serviceDate } : entry),
        plannedSessions: record.plannedSessions.map((entry) =>
            entry.sessionIndex === index ? { ...entry, serviceDate } : entry),
    };
}

function withLaterEnd(record: FixtureSource): FixtureSource {
    return {
        ...withStoredDate(record, 5, laterEnd),
        endDate: laterEnd,
        client: { ...record.client, endDate: laterEnd },
        assignments: record.assignments.map((entry) => ({ ...entry, endDate: laterEnd, scheduleEndDate: laterEnd })),
    };
}

// Five consecutive dates leave no room for a valid move inside the vector.
const withGap = (record: FixtureSource) => withStoredDate(withLaterEnd(record), 4, lastDay);

function middleMoveInput() {
    return inputFor(withGap(source()), withGap(twinB()), { index: 3, date: "2026-09-10" });
}

const siblingSignatureTime = "2026-09-11T04:00:00.000Z";

function signedTwinB(): FixtureSource {
    const sibling = twinB();
    return {
        ...sibling,
        sessions: sibling.sessions.map((row) => row.sessionIndex === 5 ? {
            ...row, locked: true, submittedAt: siblingSignatureTime,
            clientSignature: "test-signature", clientSignedAt: siblingSignatureTime,
        } : row),
    };
}

function missingPlanInput() {
    return inputFor(source(), { ...twinB(), plannedSessions: null }, { index: 1, date: earlierStart });
}

function differentCountInput() {
    const sibling = twinB();
    return inputFor(source(), {
        ...sibling,
        requiredSessionCount: 4,
        sessions: sibling.sessions.slice(0, 4),
        plannedSessions: sibling.plannedSessions.slice(0, 4),
    });
}

function withOverlaps(record: FixtureSource, startDate: string, twoUnwritten = false): FixtureSource {
    const unwritten = {
        ...assignment,
        id: null,
        serviceRecordCaseId: null,
        scheduleId: 56,
        startDate,
        endDate: "2026-09-18",
        scheduleStartDate: startDate,
        scheduleEndDate: "2026-09-18",
    };
    return {
        ...record,
        assignments: [...record.assignments, unwritten, ...(twoUnwritten ? [{ ...unwritten, scheduleId: 57 }] : [])],
    };
}

function overlapInput() {
    return inputFor(withOverlaps(source(), laterEnd), withOverlaps(twinB(), laterEnd));
}

const lastOfFirstSchedule = "2026-09-09";
const firstOfSecondSchedule = "2026-09-10";

function withHandover(record: FixtureSource, hasFirstAssignment = true): FixtureSource {
    const first = {
        ...assignment, id: record.plannedSessions[0]?.assignmentId ?? assignment.id, serviceRecordCaseId: record.caseId,
        replaced: true, endDate: lastOfFirstSchedule, scheduleEndDate: lastOfFirstSchedule,
    };
    const second = {
        ...first, id: `${first.id}-second`, scheduleId: 56, employeeId: 10, primaryEmployeeId: 10,
        replaced: false, startDate: hasFirstAssignment ? firstOfSecondSchedule : firstDay,
        scheduleStartDate: firstOfSecondSchedule, endDate: lastDay, scheduleEndDate: lastDay,
    };
    const ownsSecond = (sessionIndex: number) => !hasFirstAssignment || sessionIndex >= 4;
    return {
        ...record,
        assignments: [second, hasFirstAssignment ? first : { ...first, id: null, serviceRecordCaseId: null }],
        sessions: record.sessions.map((row) => ownsSecond(row.sessionIndex) ? {
            ...row, scheduleId: second.scheduleId, employeeId: second.employeeId,
        } : row),
        plannedSessions: record.plannedSessions.map((row) => ownsSecond(row.sessionIndex) ? {
            ...row, assignmentId: second.id, scheduleId: second.scheduleId, employeeId: second.employeeId,
        } : row),
    };
}

describe("planServiceRecordHouseholdEdit", () => {
    it("1. extends both twins, their assignments and the shared schedule when the last session moves later", () => {
        const edited = source();
        const sibling = twinB();
        const { plan, preview } = plannedResult(inputFor(edited, sibling));
        const before = { startDate: firstDay, endDate: lastDay };
        const after = { startDate: firstDay, endDate: laterEnd };
        expect(plan).toMatchObject({ ...after, clientDatesChanged: true });
        expect(plan.schedules).toEqual([{ scheduleId: 55, ...after, datesChanged: true }]);
        expect(plan.participants).toHaveLength(2);
        expect(preview.client).toEqual({ before, after });
        expect(preview.schedules).toEqual([{ scheduleId: 55, employeeName: assignment.primaryEmployeeName, before, after }]);
        expect(preview.records.map((row) => row.record)).toEqual([recordRef(edited), recordRef(sibling)]);
        for (const [index, twin] of [edited, sibling].entries()) {
            const assignmentId = twin.plannedSessions[0]?.assignmentId;
            expect(plan.participants[index]).toEqual({
                caseId: twin.caseId,
                fingerprint: serviceRecordHouseholdRecordFingerprint(twin),
                ...after,
                finalizationDueAt: "2026-09-14T11:00:00.000Z",
                assignments: [{ assignmentId, scheduleId: 55, ...after, datesChanged: true }],
            });
            expect(preview.records[index]).toEqual({
                record: recordRef(twin),
                edited: index === 0,
                fingerprint: serviceRecordHouseholdRecordFingerprint(twin),
                period: { before, after },
                assignmentPeriods: [{ assignmentId, employeeName: assignment.employeeName, before, after }],
                storesPlan: false,
                ...(index === 1 ? { sessions: [{ sessionIndex: 5, before: lastDay, after: laterEnd }] } : {}),
            });
        }
    });

    it("moved index moves in the sibling, unmoved suffix does not", () => {
        const { preview } = plannedResult(middleMoveInput());
        expect(preview.records[0]).not.toHaveProperty("sessions");
        expect(preview.records[1]?.sessions).toEqual([{ sessionIndex: 3, before: "2026-09-09", after: "2026-09-10" }]);
    });

    it("a differing sibling date is set to the same target", () => {
        const sibling = { ...withStoredDate(twinB(), 5, "2026-09-15"), endDate: "2026-09-15" };
        const { plan, preview } = plannedResult(inputFor(source(), sibling));
        expect(preview.records[1]?.sessions).toEqual([{ sessionIndex: 5, before: "2026-09-15", after: laterEnd }]);
        expect(plan.endDate).toBe(laterEnd);
    });

    it("signed sibling session moves and is listed", () => {
        const { preview } = plannedResult(inputFor(source(), signedTwinB()));
        expect(preview.records[1]?.sessions).toEqual([{ sessionIndex: 5, before: lastDay, after: laterEnd }]);
        expect(preview.records[1]?.signedSessions).toEqual([{
            sessionIndex: 5, hasSignature: true, signedAt: siblingSignatureTime, submittedAt: siblingSignatureTime,
        }]);
    });

    it.each([
        {
            kind: "submitted-only",
            evidence: { submittedAt: siblingSignatureTime },
            expected: { hasSignature: false, signedAt: null, submittedAt: siblingSignatureTime },
        },
        {
            kind: "signed-only",
            evidence: { clientSignature: "test-signature", clientSignedAt: siblingSignatureTime },
            expected: { hasSignature: true, signedAt: siblingSignatureTime, submittedAt: null },
        },
    ])("lists the moved $kind sibling session but not an unmoved signed session", ({ evidence, expected }) => {
        const twin = withGap(signedTwinB());
        const sibling = {
            ...twin,
            sessions: twin.sessions.map((row) => row.sessionIndex === 3 ? { ...row, ...evidence } : row),
        };
        const { preview } = plannedResult(inputFor(withGap(source()), sibling, { index: 3, date: "2026-09-10" }));
        expect(preview.records[1]?.signedSessions).toEqual([{ sessionIndex: 3, ...expected }]);
    });

    it("a written sibling session outside the window blocks", () => {
        const sibling = signedTwinB();
        expect(planServiceRecordHouseholdEdit(inputFor(source(), sibling, { index: 5, date: "2026-09-21" }))).toEqual({
            blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED",
                message: "A record of this household cannot follow this change",
                record: recordRef(sibling),
                sessionIndex: 5,
            }],
        });
    });

    it("a mirror that breaks the sibling's order blocks", () => {
        const sibling = twinB();
        expect(planServiceRecordHouseholdEdit(inputFor(withGap(source()), sibling, { index: 3, date: "2026-09-10" }))).toEqual({
            blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED",
                message: "A record of this household cannot follow this change",
                record: recordRef(sibling),
                sessionIndex: 4,
            }],
        });
    });

    it("names the first underlying reason that has a session index", () => {
        const sibling = twinB();
        const builder = jest.mocked(buildServiceRecordEditPreview);
        const realBuilder = builder.getMockImplementation();
        if (!realBuilder) throw new Error("Expected a pass-through preview builder");
        builder.mockImplementationOnce((mirrorInput) => {
            expect(mirrorInput.source.caseId).toBe(sibling.caseId);
            return {
                ...realBuilder(mirrorInput),
                blockingReasons: [
                    { code: "ASSIGNMENT_RANGE_OVERLAP", message: "x" },
                    { code: "SERVICE_DATE_OUT_OF_RANGE", sessionIndex: 5, message: "y" },
                ],
            };
        });

        expect(planServiceRecordHouseholdEdit(inputFor(source(), sibling))).toEqual({
            blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED",
                message: "A record of this household cannot follow this change",
                record: recordRef(sibling),
                sessionIndex: 5,
            }],
        });
    });

    it("blocks a sibling whose mirrored dates do not match the request", () => {
        const sibling = twinB();
        const builder = jest.mocked(buildServiceRecordEditPreview);
        const realBuilder = builder.getMockImplementation();
        if (!realBuilder) throw new Error("Expected a pass-through preview builder");
        builder.mockImplementationOnce((mirrorInput) => {
            const preview = realBuilder(mirrorInput);
            if (mirrorInput.source.caseId !== sibling.caseId) return preview;
            return {
                ...preview,
                after: {
                    ...preview.after,
                    sessions: preview.after.sessions.map((session, index) =>
                        index === 4 ? { ...session, serviceDate: "2026-09-15" } : session),
                },
            };
        });

        expect(planServiceRecordHouseholdEdit(inputFor(source(), sibling))).toEqual({
            blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED",
                message: "A record of this household cannot follow this change",
                record: recordRef(sibling),
                sessionIndex: 5,
            }],
        });
    });

    it("names the first indexed reason when several have an index", () => {
        const sibling = twinB();
        const builder = jest.mocked(buildServiceRecordEditPreview);
        const realBuilder = builder.getMockImplementation();
        if (!realBuilder) throw new Error("Expected a pass-through preview builder");
        builder.mockImplementationOnce((mirrorInput) => {
            const preview = realBuilder(mirrorInput);
            if (mirrorInput.source.caseId !== sibling.caseId) return preview;
            return {
                ...preview,
                blockingReasons: [
                    { code: "ASSIGNMENT_RANGE_OVERLAP", message: "x" },
                    { code: "SERVICE_DATE_OUT_OF_RANGE", sessionIndex: 2, message: "y" },
                    { code: "SERVICE_DATE_OUT_OF_RANGE", sessionIndex: 4, message: "z" },
                ],
            };
        });

        expect(planServiceRecordHouseholdEdit(inputFor(source(), sibling))).toEqual({
            blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED",
                message: "A record of this household cannot follow this change",
                record: recordRef(sibling),
                sessionIndex: 2,
            }],
        });
    });

    it("sibling without a day row still lists the session", () => {
        const twin = twinB();
        const sibling = { ...twin, sessions: twin.sessions.filter(({ sessionIndex }) => sessionIndex !== 5) };
        const { preview } = plannedResult(inputFor(source(), sibling));
        expect(preview.records[1]?.sessions).toEqual([{ sessionIndex: 5, before: lastDay, after: laterEnd }]);
        expect(preview.records[1]).not.toHaveProperty("signedSessions");
    });

    it("2. ignores a diverged sibling when no session moves", () => {
        expect(planServiceRecordHouseholdEdit(inputFor(source(), withLaterEnd(twinB()), null)))
            .toEqual({ blockingReasons: [] });
    });

    it("3. keeps a diverged sibling's later end when the edited middle session moves", () => {
        const edited = withStoredDate(withStoredDate(source({ startDate: earlierStart }), 1, earlierStart), 2, firstDay);
        const withGap = withStoredDate(edited, 3, "2026-09-08");
        const sibling = { ...withStoredDate(twinB(), 5, laterEnd), endDate: laterEnd };
        const { plan } = plannedResult(inputFor(withGap, sibling, { index: 3, date: "2026-09-09" }));
        expect(plan.endDate).toBe(laterEnd);
        expect(plan.participants.map((row) => row.endDate)).toEqual([laterEnd, laterEnd]);
    });

    it("4. makes participant and assignment periods a fixed point of the household and schedule periods", () => {
        const { plan } = plannedResult(inputFor());
        for (const participant of plan.participants) {
            expect(participant).toMatchObject({ startDate: plan.startDate, endDate: plan.endDate });
            for (const row of participant.assignments) {
                const schedule = plan.schedules.find(({ scheduleId }) => scheduleId === row.scheduleId);
                expect({ startDate: row.startDate, endDate: row.endDate })
                    .toEqual({ startDate: schedule?.startDate, endDate: schedule?.endDate });
            }
        }
    });

    it("5. does not materialize a plan when a legacy sibling's session moves", () => {
        const { plan, preview } = plannedResult(missingPlanInput());
        expect(plan.startDate).toBe(earlierStart);
        expect(plan.participants[0]).not.toHaveProperty("materializedPlannedSessions");
        expect(plan.participants[1]).not.toHaveProperty("materializedPlannedSessions");
        expect(preview.records.map(({ storesPlan }) => storesPlan)).toEqual([false, false]);
        expect(preview.records[1]?.sessions).toEqual([{ sessionIndex: 1, before: firstDay, after: earlierStart }]);
    });

    it("materializes the legacy sibling's plan when the moved session is already at the target", () => {
        const sibling = { ...withStoredDate(twinB(), 1, earlierStart), plannedSessions: null };
        const expected = resolveServiceRecordScheduleProjection(sibling, KR_BUILTIN_CALENDAR.withServiceDays(storedServiceDays(sibling)));
        expect(expected.blockingReasons).toEqual([]);
        const { plan, preview } = plannedResult(inputFor(source(), sibling, { index: 1, date: earlierStart }));
        expect(plan.startDate).toBe(earlierStart);
        expect(plan.participants[0]).not.toHaveProperty("materializedPlannedSessions");
        expect(plan.participants[1]?.materializedPlannedSessions).toEqual(expected.entries);
        expect(preview.records.map(({ storesPlan }) => storesPlan)).toEqual([false, true]);
        expect(preview.records[1]).not.toHaveProperty("sessions");
    });

    it("stores an unmoved legacy sibling's vector when only the household end changes", () => {
        const sibling = { ...withLaterEnd(twinB()), plannedSessions: null };
        const expected = resolveServiceRecordScheduleProjection(sibling, KR_BUILTIN_CALENDAR.withServiceDays(storedServiceDays(sibling)));
        expect(expected.blockingReasons).toEqual([]);

        const { plan, preview } = plannedResult(inputFor(source(), sibling));
        expect(preview.client).toEqual({
            before: { startDate: firstDay, endDate: lastDay },
            after: { startDate: firstDay, endDate: laterEnd },
        });
        expect(preview.records.map(({ storesPlan }) => storesPlan)).toEqual([false, true]);
        expect(plan.participants[1]?.materializedPlannedSessions).toEqual(expected.entries);
        expect(preview.records[1]).not.toHaveProperty("sessions");
    });

    it("stores an unmoved legacy sibling's vector when no boundary changes", () => {
        const move = { index: 3, date: "2026-09-10" };
        const sibling = { ...withStoredDate(withGap(twinB()), move.index, move.date), plannedSessions: null };
        const expected = resolveServiceRecordScheduleProjection(sibling, KR_BUILTIN_CALENDAR.withServiceDays(storedServiceDays(sibling)));
        expect(expected.blockingReasons).toEqual([]);

        const { plan, preview } = plannedResult(inputFor(withGap(source()), sibling, move));
        expect(plan.clientDatesChanged).toBe(false);
        expect(preview.records.map(({ storesPlan }) => storesPlan)).toEqual([false, true]);
        expect(plan.participants[1]?.materializedPlannedSessions).toEqual(expected.entries);
    });

    it.each([
        {
            scenario: "the legacy sibling's session moves",
            makeInput: () => inputFor(source(), { ...twinB(), plannedSessions: null }),
            startDate: firstDay,
        },
        {
            scenario: "the sibling already has a stored plan",
            makeInput: () => inputFor(source(), twinB(), { index: 1, date: earlierStart }),
            startDate: earlierStart,
        },
        {
            scenario: "only the edited record lacks a stored plan",
            makeInput: () => {
                const input = inputFor(source(), twinB(), { index: 1, date: earlierStart });
                return { ...input, source: { ...input.source, plannedSessions: null } };
            },
            startDate: earlierStart,
        },
    ])("does not materialize a plan when $scenario", ({ makeInput, startDate }) => {
        const { plan, preview } = plannedResult(makeInput());
        expect(plan.startDate).toBe(startDate);
        expect(preview.records.map(({ storesPlan }) => storesPlan)).toEqual([false, false]);
        for (const participant of plan.participants) expect(participant).not.toHaveProperty("materializedPlannedSessions");
    });

    it("6. names a finalized non-participant only when a session moves", () => {
        const { caseId, babyName } = excluded("finalized");
        const nonParticipants = [excluded("finalized")];
        const result = planServiceRecordHouseholdEdit(inputFor(source(), twinB(), undefined, nonParticipants));
        expect(result).toEqual({ blockingReasons: [expect.objectContaining({
            code: "HOUSEHOLD_SIBLING_FINALIZED", record: { caseId, babyName },
        })] });
        expect(planServiceRecordHouseholdEdit(inputFor(source(), twinB(), null, nonParticipants)))
            .toEqual({ blockingReasons: [] });
    });

    it("7. names the sibling with a different session count", () => {
        expect(planServiceRecordHouseholdEdit(differentCountInput())).toEqual({
            blockingReasons: [expect.objectContaining({
                code: "HOUSEHOLD_SESSION_COUNT_MISMATCH", record: recordRef(twinB()),
            })],
        });
    });

    it("8. blocks when the changed schedule overlaps an active schedule with no assignment row", () => {
        const result = planServiceRecordHouseholdEdit(overlapInput());
        expect(result).toEqual({ blockingReasons: [expect.objectContaining({ code: "HOUSEHOLD_SCHEDULE_OVERLAP" })] });
        expect(result.blockingReasons[0]).not.toHaveProperty("record");
        expect(result.blockingReasons[0]).not.toHaveProperty("assignmentId");
    });

    it("11. allows a changed replaced schedule to overlap another active schedule", () => {
        const withReplacedWrite = (record: FixtureSource): FixtureSource => {
            const overlapping = withOverlaps(record, laterEnd);
            return {
                ...overlapping,
                assignments: overlapping.assignments.map((row) =>
                    row.scheduleId === assignment.scheduleId ? { ...row, replaced: true } : row),
            };
        };
        const { plan } = plannedResult(inputFor(withReplacedWrite(source()), withReplacedWrite(twinB())));
        expect(plan.schedules).toEqual([
            { scheduleId: 55, startDate: firstDay, endDate: laterEnd, datesChanged: true },
        ]);
    });

    it("11. ignores an overlapping terminated schedule with no assignment row", () => {
        const withTerminatedOverlap = (record: FixtureSource): FixtureSource => {
            const overlapping = withOverlaps(record, laterEnd);
            return {
                ...overlapping,
                assignments: overlapping.assignments.map((row) =>
                    row.id === null ? { ...row, scheduleTerminatedAt: "2026-09-14T00:00:00.000Z" } : row),
            };
        };
        const { plan } = plannedResult(inputFor(withTerminatedOverlap(source()), withTerminatedOverlap(twinB())));
        expect(plan.schedules).toEqual([
            { scheduleId: 55, startDate: firstDay, endDate: laterEnd, datesChanged: true },
        ]);
    });

    it("9. does not block on pre-existing overlaps between unwritten schedules or create their assignment rows", () => {
        const start = "2026-09-15";
        const { plan } = plannedResult(inputFor(withOverlaps(source(), start, true), withOverlaps(twinB(), start, true)));
        expect(plan.schedules.map(({ scheduleId }) => scheduleId)).toEqual([55]);
        expect(plan.participants.map(({ assignments }) => assignments.map(({ scheduleId }) => scheduleId))).toEqual([[55], [55]]);
    });

    it("10. reports an unavailable household snapshot without naming a record", () => {
        const result = planServiceRecordHouseholdEdit({ ...inputFor(), household: undefined });
        expect(result).toEqual({ blockingReasons: [expect.objectContaining({ code: "HOUSEHOLD_SOURCE_UNAVAILABLE" })] });
        expect(result.blockingReasons[0]).not.toHaveProperty("record");
    });

    it("11. ignores an excluded edit, resume warnings, a non-household source, and a blocked preview", () => {
        const input = inputFor();
        const variants: ServiceRecordHouseholdEditInput[] = [
            { ...input, household: { editedParticipates: false, participants: [], nonParticipants: [] } },
            { ...input, preview: { ...input.preview, warnings: [] }, household: undefined },
            { ...input, source: { ...input.source, sharedHousehold: undefined }, household: undefined },
            { ...input, preview: { ...input.preview, blockingReasons: [{ code: "OTHER", message: "Blocked" }] }, household: undefined },
        ];
        for (const variant of variants) expect(planServiceRecordHouseholdEdit(variant)).toEqual({ blockingReasons: [] });
    });

    it("12. fingerprints relevant session changes but ignores notes, open-status transitions and row order", () => {
        const edited = source();
        const fingerprint = serviceRecordHouseholdRecordFingerprint(edited);
        expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, caseLifecycle: { ...edited.caseLifecycle, status: "AWAITING_COMPLETION" },
        })).toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) => ({ ...row, notes: "Changed notes" })),
        })).toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({ ...edited, sessions: [...edited.sessions].reverse() })).toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) => row.sessionIndex === 5 ? { ...row, serviceDate: laterEnd } : row),
        })).not.toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) => row.sessionIndex === 5 ? { ...row, locked: true } : row),
        })).not.toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) => row.sessionIndex === 5 ? { ...row, employeeId: 10 } : row),
        })).not.toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) => row.sessionIndex === 5 ? { ...row, scheduleId: 56 } : row),
        })).not.toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) =>
                row.sessionIndex === 5 ? { ...row, submittedAt: "2026-09-11T00:00:00.000Z" } : row),
        })).not.toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({
            ...edited, sessions: edited.sessions.map((row) =>
                row.sessionIndex === 5 ? { ...row, clientSignedAt: "2026-09-11T00:00:00.000Z" } : row),
        })).not.toBe(fingerprint);
        expect(serviceRecordHouseholdRecordFingerprint({ ...edited, caseVersion: edited.caseVersion + 1 })).not.toBe(fingerprint);
    });

    it("13. skips inactive and superseded records but blocks migration review", () => {
        const ignored = [excluded("inactive_baby"), { ...excluded("superseded_by_unbound"), caseId: "other-case" }];
        plannedResult(inputFor(source(), twinB(), undefined, ignored));
        const { caseId, babyName } = excluded("migration_review");
        expect(planServiceRecordHouseholdEdit(inputFor(source(), twinB(), undefined, [excluded("migration_review")]))).toEqual({
            blockingReasons: [expect.objectContaining({ code: "HOUSEHOLD_SIBLING_BLOCKED", record: { caseId, babyName } })],
        });
    });

    it("14. returns a plan for an aligned household's middle move without changing any periods", () => {
        const { plan, preview } = plannedResult(middleMoveInput());
        expect(plan.clientDatesChanged).toBe(false);
        expect(plan.schedules).toEqual([{ scheduleId: 55, startDate: firstDay, endDate: laterEnd, datesChanged: false }]);
        expect(plan.participants.map((row) => row.assignments.map(({ datesChanged }) => datesChanged))).toEqual([[false], [false]]);
        expect(preview.schedules).toEqual([]);
        expect(preview.records.map(({ assignmentPeriods }) => assignmentPeriods)).toEqual([[], []]);
    });

    it("15. sorts exclusions, participant plans and record previews by case id even when the edited record is last", () => {
        const high = { ...excluded("finalized"), caseId: "z" };
        const low = { ...excluded("finalized"), caseId: "Z" };
        const blocked = planServiceRecordHouseholdEdit(inputFor(source(), twinB(), undefined, [high, low]));
        expect(blocked.blockingReasons.map((row) => row.record?.caseId)).toEqual([low.caseId, high.caseId]);
        const a = source();
        const b = twinB();
        for (const [edited, sibling] of [[a, b], [b, a]] as const) {
            const { plan, preview } = plannedResult(inputFor(edited, sibling));
            expect(plan.participants.map((row) => row.caseId)).toEqual([a.caseId, b.caseId]);
            expect(preview.records.map((row) => [row.record.caseId, row.edited]))
                .toEqual([[a.caseId, edited === a], [b.caseId, edited === b]]);
        }
    });

    it("16. names a sibling whose stored plan contradicts its day row", () => {
        const sibling = twinB();
        const contradictory = { ...sibling, plannedSessions: withStoredDate(sibling, 5, laterEnd).plannedSessions };
        expect(planServiceRecordHouseholdEdit(inputFor(source(), contradictory))).toEqual({
            blockingReasons: [expect.objectContaining({ code: "HOUSEHOLD_SIBLING_BLOCKED", record: recordRef(sibling) })],
        });
    });

    it.each(["sibling", "edited"] as const)("17. reports a refused %s assignment write with the right record attribution", (which) => {
        const malformed = {
            ...assignment,
            id: "invalid-assignment",
            scheduleId: 59,
            startDate: "2026-09-18",
            endDate: "2026-09-17",
            scheduleStartDate: "2026-09-17",
            scheduleEndDate: "2026-09-18",
            scheduleTerminatedAt: "2026-09-18T00:00:00.000Z",
        };
        const withMalformed = (record: FixtureSource) => ({
            ...record, assignments: [...record.assignments, { ...malformed, serviceRecordCaseId: record.caseId }],
        });
        const a = source();
        const b = twinB();
        const invalid = withMalformed(which === "sibling" ? b : a);
        const projection = resolveServiceRecordScheduleProjection(invalid, KR_BUILTIN_CALENDAR);
        expect(projection.blockingReasons).toEqual([]);
        expect(() => assignmentWrites(invalid, firstDay, laterEnd, new Set(projection.entries.map((row) => row.assignmentId))))
            .toThrow(ServiceRecordEditConflictError);
        const input = which === "sibling" ? inputFor(a, invalid) : inputFor(invalid, b);
        const result = planServiceRecordHouseholdEdit(input);
        expect(result).toEqual({ blockingReasons: [expect.objectContaining({ code: "HOUSEHOLD_SIBLING_BLOCKED" })] });
        if (which === "sibling") expect(result.blockingReasons[0]?.record).toEqual(recordRef(b));
        else expect(result.blockingReasons[0]).not.toHaveProperty("record");
    });

    it("18. omits the finalization deadline when only the start or a middle session changes", () => {
        for (const input of [missingPlanInput(), middleMoveInput()]) {
            const { plan } = plannedResult(input);
            for (const row of plan.participants) expect(row).not.toHaveProperty("finalizationDueAt");
        }
    });

    it("19. preserves the replaced handover schedule and only extends the active schedule", () => {
        const { plan } = plannedResult(inputFor(withHandover(source()), withHandover(twinB())));
        expect(plan.schedules).toEqual([
            { scheduleId: 55, startDate: firstDay, endDate: lastOfFirstSchedule, datesChanged: false },
            { scheduleId: 56, startDate: firstOfSecondSchedule, endDate: laterEnd, datesChanged: true },
        ]);
        expect(plan.participants.map(({ assignments }) => assignments.map(({ scheduleId }) => scheduleId))).toEqual([[55, 56], [55, 56]]);
    });

    it("blocks both records when diverged handover rows would newly overlap", () => {
        const edited = withHandover(source());
        const handover = withHandover(twinB());
        const firstOwner = handover.plannedSessions[0];
        if (!firstOwner) throw new Error("Expected a session owned by the first caregiver");
        const { assignmentId, scheduleId, employeeId } = firstOwner;
        const sibling = {
            ...handover,
            assignments: handover.assignments.map((row) => row.scheduleId === scheduleId
                ? { ...row, endDate: firstOfSecondSchedule }
                : { ...row, startDate: lastDay }),
            sessions: handover.sessions.map((row) => row.sessionIndex === 4 ? { ...row, scheduleId, employeeId } : row),
            plannedSessions: handover.plannedSessions.map((row) => row.sessionIndex === 4
                ? { ...row, assignmentId, scheduleId, employeeId }
                : row),
        };
        const projection = resolveServiceRecordScheduleProjection(
            sibling, KR_BUILTIN_CALENDAR.withServiceDays(storedServiceDays(sibling)),
        );
        expect(projection.blockingReasons).toEqual([]);

        const result = planServiceRecordHouseholdEdit(inputFor(edited, sibling));
        expect(result).toEqual({ blockingReasons: [
            expect.objectContaining({ code: "HOUSEHOLD_SIBLING_BLOCKED" }),
            expect.objectContaining({ code: "HOUSEHOLD_SIBLING_BLOCKED", record: recordRef(sibling) }),
        ] });
        expect(result.blockingReasons[0]).not.toHaveProperty("record");
    });

    it("keeps planning a shared-day handover", () => {
        const withSharedDay = (record: FixtureSource): FixtureSource => {
            const handover = withHandover(record);
            return {
                ...handover,
                assignments: handover.assignments.map((row) => row.scheduleId === assignment.scheduleId
                    ? { ...row, endDate: firstOfSecondSchedule, scheduleEndDate: firstOfSecondSchedule }
                    : row),
            };
        };
        const { plan } = plannedResult(inputFor(withSharedDay(source()), withSharedDay(twinB())));
        expect(plan.schedules).toEqual([
            { scheduleId: 55, startDate: firstDay, endDate: firstOfSecondSchedule, datesChanged: false },
            { scheduleId: 56, startDate: firstOfSecondSchedule, endDate: laterEnd, datesChanged: true },
        ]);
    });

    it("keeps planning when only the stored assignment rows share the handover day", () => {
        const withRowOnlySharedDay = (record: FixtureSource): FixtureSource => {
            const handover = withHandover(record);
            return {
                ...handover,
                assignments: handover.assignments.map((row) => row.scheduleId === assignment.scheduleId
                    ? { ...row, endDate: firstOfSecondSchedule }
                    : row),
            };
        };
        const { plan } = plannedResult(inputFor(withRowOnlySharedDay(source()), withRowOnlySharedDay(twinB())));
        expect(plan.schedules).toEqual([
            { scheduleId: 55, startDate: firstDay, endDate: firstOfSecondSchedule, datesChanged: true },
            { scheduleId: 56, startDate: firstOfSecondSchedule, endDate: laterEnd, datesChanged: true },
        ]);
    });

    it("11. uses the other schedule's planned union even when its stored dates overlap", () => {
        const withStaleScheduleEnd = (record: FixtureSource): FixtureSource => {
            const handover = withHandover(record);
            return {
                ...handover,
                assignments: handover.assignments.map((row) => row.scheduleId === assignment.scheduleId
                    ? { ...row, replaced: false, scheduleEndDate: firstOfSecondSchedule }
                    : row),
            };
        };
        const { plan } = plannedResult(inputFor(withStaleScheduleEnd(source()), withStaleScheduleEnd(twinB())));
        expect(plan.schedules).toEqual([
            { scheduleId: 55, startDate: firstDay, endDate: lastOfFirstSchedule, datesChanged: true },
            { scheduleId: 56, startDate: firstOfSecondSchedule, endDate: laterEnd, datesChanged: true },
        ]);
    });

    it("20. shrinks the household end when the last session moves earlier for both records", () => {
        const { plan, preview } = plannedResult(inputFor(withLaterEnd(source()), withLaterEnd(twinB()), { index: 5, date: lastDay }));
        expect(plan.endDate).toBe(lastDay);
        expect(plan.clientDatesChanged).toBe(true);
        for (const participant of plan.participants) {
            expect(participant.endDate).toBe(lastDay);
            expect(participant.assignments[0]).toMatchObject({ endDate: lastDay, datesChanged: true });
        }
        expect(preview.records[1]?.sessions).toEqual([{ sessionIndex: 5, before: laterEnd, after: lastDay }]);
    });

    it("21. agrees with the single-record assignment writer on the edited record's aligned extension", () => {
        const input = inputFor();
        const { plan } = plannedResult(input);
        const vector = input.preview.after.sessions;
        const { historicalOnly } = classifyPeriodOwnership(input.source, vector);
        const edges = vector.filter((row) => !historicalOnly.has(row.assignmentId));
        const singleWrites = assignmentWrites(
            input.source, edges[0]?.serviceDate ?? null, edges.at(-1)?.serviceDate ?? null,
            new Set(vector.map((row) => row.assignmentId)), historicalOnly,
        );
        expect(plan.participants[0]?.assignments).toEqual(singleWrites);
    });

    const messages: [ServiceRecordHouseholdBlockingCode, string, () => ServiceRecordHouseholdEditInput][] = [
        ["HOUSEHOLD_SOURCE_UNAVAILABLE", "The other records of this household could not be read", () => ({ ...inputFor(), household: undefined })],
        ["HOUSEHOLD_SIBLING_FINALIZED", "Another record of this household is already finalized", () => inputFor(source(), twinB(), undefined, [excluded("finalized")])],
        ["HOUSEHOLD_SESSION_COUNT_MISMATCH", "Another record of this household has a different number of sessions", differentCountInput],
        ["HOUSEHOLD_SIBLING_BLOCKED", "A record of this household cannot follow this change", () => inputFor(source(), twinB(), undefined, [excluded("migration_review")])],
        ["HOUSEHOLD_SCHEDULE_OVERLAP", "The household period would overlap another schedule of this client", overlapInput],
    ];

    it.each(messages)("22. uses the fixed message for %s", (code, message, makeInput) => {
        expect(planServiceRecordHouseholdEdit(makeInput()).blockingReasons).toEqual([expect.objectContaining({ code, message })]);
    });

    it("blocks the edited record when the sibling's missing assignment would create a new overlap", () => {
        const edited = withHandover(withStoredDate(source({ endDate: laterEnd }), 5, laterEnd));
        const sibling = withHandover(twinB(), false);
        const result = planServiceRecordHouseholdEdit(inputFor(edited, sibling, { index: 5, date: lastDay }));
        expect(result).toEqual({ blockingReasons: [expect.objectContaining({ code: "HOUSEHOLD_SIBLING_BLOCKED" })] });
        expect(result.blockingReasons[0]).not.toHaveProperty("record");
    });

    it("compares each row with its own stored dates", () => {
        const twin = twinB();
        const sibling = { ...twin, assignments: twin.assignments.map((row) => ({ ...row, endDate: laterEnd })) };
        const { plan, preview } = plannedResult(inputFor(source(), sibling));
        const period = { startDate: firstDay, endDate: laterEnd };
        expect(plan.schedules[0]).toEqual({ scheduleId: 55, ...period, datesChanged: true });
        expect(plan.participants[0]?.assignments[0]).toMatchObject({ scheduleId: 55, ...period, datesChanged: true });
        expect(plan.participants[1]?.assignments).toEqual([{
            assignmentId: sibling.plannedSessions[0]?.assignmentId, scheduleId: 55, ...period, datesChanged: false,
        }]);
        expect(preview.schedules[0]?.after).toEqual(period);
        expect(preview.records[1]?.assignmentPeriods).toEqual([]);
    });

    it("falls back to the household period when all edited sessions are historical writer slots", () => {
        const edited = withStoredDate(source({ endDate: laterEnd, assignments: [{
            ...assignment, replaced: true, startDate: "2026-08-24", endDate: "2026-08-28",
        }] }), 5, laterEnd);
        const { plan } = plannedResult(inputFor(edited, twinB(), { index: 1, date: earlierStart }));
        expect(plan.schedules[0]?.endDate).toBe(laterEnd);
        expect(plan.participants[1]?.assignments[0]).toMatchObject({ endDate: laterEnd, datesChanged: true });
    });

    it("hashes the canonical payload with code-unit object order and unchanged array order", () => {
        const edited: ServiceRecordEditSource = {
            ...source(), caseId: "canonical-case", requiredSessionCount: null,
            startDate: null, endDate: null, sessions: [], assignments: [],
            plannedSessions: { "2": { a: false, A: true }, "10": [2, 1] },
        };
        const canonical = '{"assignments":[],"caseId":"canonical-case","caseVersion":7,"endDate":null,"plannedSessions":{"10":[2,1],"2":{"A":true,"a":false}},'
            + '"requiredSessionCount":null,"sessions":[],"startDate":null,"statusClass":"open"}';
        expect(serviceRecordHouseholdRecordFingerprint(edited))
            .toBe(createHash("sha256").update(canonical).digest("hex"));
    });
});
