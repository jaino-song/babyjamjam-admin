import { createHash } from "node:crypto";
import {
    buildClientEndDateChangeView,
    classifyClientEndDateChange,
    clientEndDateChangeCase,
    type ClientEndDateChangeCase,
    type ClientEndDateChangeCaseViewInput,
    type ClientEndDateChangeInput,
} from "application/policies/client-end-date-change.policy";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import { serviceRecordHouseholdRecordFingerprint } from "application/policies/service-record-household-edit.policy";
import type { ServiceRecordEditSource, ServiceRecordEditSourceAssignment } from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR, type KrBusinessDayCalendar, type ServiceDayPolicy } from "domain/utils/business-days";
import { neverCut } from "../utils/session-cut-fixture";

const weekdays: ServiceDayPolicy = { saturday: false, sunday: false, holiday: false };
const saturday = { ...weekdays, saturday: true };
const calendar = KR_BUILTIN_CALENDAR;
const baseClient = {
    startDate: "2026-04-03", endDate: "2026-04-30", duration: 20, serviceDays: weekdays,
    fullPrice: "1000000", grant: "0", actualPrice: "1000000",
    ...neverCut,
};
const shortEnd = "2026-04-28";
const longEnd = "2026-05-06";
const blocker = { code: "INCOMPLETE_VECTOR", message: "Incomplete plan" };
const finalized = { caseId: "signed", status: "DOCUMENTS_CREATED", version: 9, sessionDates: [baseClient.endDate] };
const finalizing = { ...finalized, status: "FINALIZING" };
const alignedSchedule = { scheduleId: 5, startDate: baseClient.startDate, endDate: baseClient.endDate };

function planned(start = "2026-04-03", count = 20, days: KrBusinessDayCalendar = calendar) {
    let date = start;
    return Array.from({ length: count }, (_, index) => {
        if (index > 0) date = days.nextBusinessDay(date);
        return { sessionIndex: index + 1, serviceDate: date };
    });
}

function record(overrides: Partial<ClientEndDateChangeCase> = {}): ClientEndDateChangeCase {
    return {
        caseId: "a", version: 7, requiredSessionCount: 20,
        planned: planned(), rows: [], blockingReasons: [], ...overrides,
    };
}

const submitted = planned().slice(0, 3).map((entry) => ({ ...entry, submitted: true }));

function input(overrides: Partial<ClientEndDateChangeInput> = {}): ClientEndDateChangeInput {
    return {
        clientId: 10, client: baseClient, requestedEndDate: shortEnd,
        calendar, cases: [record()], finalizedCases: [], retiredSubmittedDates: [],
        archivedSubmission: false, liveSchedule: null,
        ...overrides,
    };
}

function classify(overrides: Partial<ClientEndDateChangeInput> = {}) {
    return classifyClientEndDateChange(input(overrides));
}

describe("classifyClientEndDateChange", () => {
    it("slides a case with no rows and a case with an unsubmitted row in different modes", () => {
        expect(classify()).toMatchObject({
            kind: "SLIDE", sessionCount: 20, period: { after: { startDate: "2026-04-01", endDate: shortEnd } },
            slide: { startDate: "2026-04-01", cases: [{ caseId: "a", mode: "CONFIRM_STARTED" }] },
        });
        const rows = [{ sessionIndex: 1, serviceDate: "2026-04-03", submitted: false }];
        expect(classify({ cases: [record({ rows })] }).slide?.cases).toEqual([{ caseId: "a", mode: "MOVE" }]);
    });

    it("uses Saturdays, and can replan even when the start does not move", () => {
        const satCalendar = calendar.withServiceDays(saturday);
        const satInput = {
            client: { ...baseClient, serviceDays: saturday },
            calendar: satCalendar, requestedEndDate: "2026-04-25",
        };
        expect(classify({ ...satInput, client: { ...satInput.client, startDate: "2026-04-06" } }))
            .toMatchObject({ kind: "SLIDE", slide: { startDate: "2026-04-03" } });
        expect(classify({ ...satInput, cases: [record({ planned: planned("2026-04-03", 20, satCalendar) })] }).kind)
            .toBe("NONE");
        expect(classify(satInput)).toMatchObject({
            kind: "SLIDE", period: { after: { startDate: "2026-04-03", endDate: "2026-04-25" } },
        });
    });

    it("falls back to the client's duration when there are no cases", () => {
        expect(classify({ cases: [] })).toMatchObject({
            kind: "SLIDE", slide: { startDate: "2026-04-01", cases: [] }, sessionCount: 20,
        });
    });

    it("refuses a slide when no start fits", () => {
        expect(classify({
            client: { ...baseClient, startDate: "2027-01-04", endDate: "2027-12-29", duration: 250 },
            cases: [record({ requiredSessionCount: 250, planned: [] })], requestedEndDate: "2027-12-30",
        })).toMatchObject({ kind: "REFUSED", refusalCode: "CLIENT_SERVICE_PERIOD_UNCOMPUTABLE" });
    });

    it.each([[false, "2026-05-04"], [true, "2026-05-05"]])("uses the holiday flag %s", (holiday, startDate) => {
        const serviceDays = { ...weekdays, holiday };
        expect(classify({
            client: { ...baseClient, startDate: "2026-05-06", endDate: "2026-05-13", duration: 6, serviceDays },
            cases: [], calendar: calendar.withServiceDays(serviceDays), requestedEndDate: "2026-05-12",
        })).toMatchObject({ kind: "SLIDE", slide: { startDate } });
    });

    it("refuses a Saturday under the weekday policy", () => {
        expect(classify({ requestedEndDate: "2026-04-25" }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "CLIENT_END_DATE_NOT_SERVICE_DAY" });
    });

    it("trims only the unsubmitted suffix and preserves the classification's original count", () => {
        expect(classify({ cases: [record({ rows: submitted })] })).toMatchObject({
            kind: "TRIM", trim: [{ caseId: "a", before: 20, after: 18, removedSessionIndexes: [19, 20] }],
            sessionCount: 20, period: { after: { startDate: "2026-04-03", endDate: shortEnd } },
        });
    });

    it("refuses a trim that would end before the live schedule starts", () => {
        expect(classify({
            requestedEndDate: "2026-04-07",
            cases: [record({ rows: submitted.slice(0, 1) })],
            liveSchedule: { ...alignedSchedule, startDate: "2026-04-08" },
        })).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT", decisionKey: null });
    });

    it("allows an end on the live schedule's start day", () => {
        const requestedEndDate = "2026-04-08";
        const cases = [record({ rows: submitted.slice(0, 1) })];
        expect(classify({
            requestedEndDate, cases, liveSchedule: { ...alignedSchedule, startDate: requestedEndDate },
        })).toMatchObject({ kind: "TRIM", decisionKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
    });

    it("refuses an extend that would end before the live schedule starts", () => {
        expect(classify({
            requestedEndDate: longEnd,
            cases: [record({ rows: submitted }), record({ caseId: "b" })],
            liveSchedule: { ...alignedSchedule, startDate: "2026-05-07", endDate: "2026-05-08" },
        })).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT", decisionKey: null });
    });

    it("a slide is not judged by the live schedule", () => {
        expect(classify({ liveSchedule: { ...alignedSchedule, startDate: baseClient.endDate } })).toMatchObject({
            kind: "SLIDE", period: { after: { startDate: "2026-04-01", endDate: shortEnd } },
        });
    });

    it("refuses with no open record when the live schedule starts later", () => {
        expect(classify({
            requestedEndDate: "2026-04-07", cases: [], retiredSubmittedDates: [baseClient.startDate],
            liveSchedule: { ...alignedSchedule, startDate: "2026-04-08" },
        })).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT", decisionKey: null });
    });

    it("refuses a trim before the client's own start", () => {
        expect(classify({
            requestedEndDate: "2026-04-02", cases: [], retiredSubmittedDates: ["2026-04-01"],
        })).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT", decisionKey: null });
    });

    it("keeps the submitted-date refusal ahead of the live schedule guard", () => {
        expect(classify({
            requestedEndDate: "2026-04-06",
            cases: [record({ rows: submitted })],
            liveSchedule: { ...alignedSchedule, startDate: "2026-04-08" },
        })).toMatchObject({ kind: "REFUSED", refusalCode: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", decisionKey: null });
    });

    it("still classifies an empty removal as TRIM", () => {
        expect(classify({
            client: { ...baseClient, endDate: longEnd }, cases: [record({ rows: submitted })], requestedEndDate: "2026-04-30",
        })).toMatchObject({ kind: "TRIM", trim: [{ before: 20, after: 20, removedSessionIndexes: [] }] });
    });

    it.each([
        ["new end before a submitted row", "2026-04-06", submitted],
        ["submitted index above the new count", shortEnd, [...submitted, { sessionIndex: 20, serviceDate: "2026-04-27", submitted: true }]],
        ["an extension still before a submitted row", longEnd, [...submitted, { sessionIndex: 20, serviceDate: "2026-05-08", submitted: true }]],
    ] as const)("refuses %s", (_reason, requestedEndDate, rows) => {
        expect(classify({ requestedEndDate, cases: [record({ rows: [...rows] })] }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" });
    });

    it("refuses removal outside the suffix", () => {
        const dates = planned().map((entry) => entry.sessionIndex === 19 ? { ...entry, serviceDate: "2026-04-30" }
            : entry.sessionIndex === 20 ? { ...entry, serviceDate: "2026-04-28" } : entry);
        expect(classify({ requestedEndDate: "2026-04-29", cases: [record({ planned: dates, rows: submitted })] }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT" });
    });

    it("refuses if a sibling would have no sessions", () => {
        expect(classify({
            cases: [record({ rows: submitted.slice(0, 1) }), record({ caseId: "b", planned: planned("2026-04-06") })],
            requestedEndDate: "2026-04-03",
        })).toMatchObject({ kind: "REFUSED", refusalCode: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" });
    });

    it("refuses if the new session counts would differ, otherwise trims both cases", () => {
        const primary = record({ rows: submitted });
        expect(classify({ cases: [primary, record({ caseId: "b", planned: planned("2026-04-02") })] }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "CLIENT_END_DATE_SESSION_COUNT_MISMATCH" });
        expect(classify({ cases: [primary, record({ caseId: "b" })] })).toMatchObject({
            kind: "TRIM",
            trim: [
                { caseId: "a", after: 18, removedSessionIndexes: [19, 20] },
                { caseId: "b", after: 18, removedSessionIndexes: [19, 20] },
            ],
        });
    });

    it("counts retired submissions for both trim and the locked-date guard", () => {
        expect(classify({ retiredSubmittedDates: ["2026-04-10"] }).kind).toBe("TRIM");
        expect(classify({ retiredSubmittedDates: ["2026-04-29"] }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" });
    });

    it("refuses a trim with a blocking projection", () => {
        expect(classify({ cases: [record({ rows: submitted, blockingReasons: [blocker] })] }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT" });
    });

    it("extends only the period, even with a blocking projection", () => {
        expect(classify({ requestedEndDate: longEnd, cases: [record({ rows: submitted, blockingReasons: [blocker] })] }))
            .toMatchObject({ kind: "EXTEND", trim: null, sessionCount: 20, period: { after: { endDate: longEnd } } });
    });

    it("extends instead of sliding after an archived submission", () => {
        const overrides = { archivedSubmission: true, requestedEndDate: longEnd };
        expect(classify(overrides)).toMatchObject({
            kind: "EXTEND", sessionCount: 20, slide: null, period: { after: { startDate: baseClient.startDate, endDate: longEnd } },
        });
    });

    it("trims after an archived submission when at least one session remains", () => {
        const overrides = { archivedSubmission: true, requestedEndDate: shortEnd };
        expect(classify(overrides)).toMatchObject({
            kind: "TRIM", refusalCode: null, trim: [{ caseId: "a", before: 20, after: 18, removedSessionIndexes: [19, 20] }],
        });
    });

    it("the decision key does not depend on the archived fact for the same kind", () => {
        const base = { requestedEndDate: longEnd, cases: [record({ rows: [submitted[0]!] })], archivedSubmission: false };
        const withoutArchive = classify(base);
        const withArchive = { ...base, archivedSubmission: true };
        expect(withoutArchive.kind).toBe("EXTEND");
        expect(withoutArchive.decisionKey).toMatch(/^[0-9a-f]{64}$/);
        expect(classify(withArchive)).toMatchObject({ kind: "EXTEND", decisionKey: withoutArchive.decisionKey });
    });

    it("refuses unequal stored session counts in open cases even with a finalized sibling", () => {
        expect(classify({
            cases: [record(), record({ caseId: "b", requiredSessionCount: 18 })], finalizedCases: [finalized],
        })).toMatchObject({ kind: "REFUSED", refusalCode: "CLIENT_END_DATE_SESSION_COUNT_MISMATCH" });
    });

    it("allows an admin end-date extension on a finalized client", () => {
        expect(classify({ requestedEndDate: longEnd, finalizedCases: [finalized] })).toMatchObject({
            kind: "EXTEND", refusalCode: null, sessionCount: 20,
            period: { before: { endDate: baseClient.endDate }, after: { startDate: baseClient.startDate, endDate: longEnd } },
        });
    });

    it("refuses an end date before a finalized session with SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", () => {
        expect(classify({ cases: [], finalizedCases: [finalized] })).toMatchObject({
            kind: "REFUSED", refusalCode: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", decisionKey: null, trim: null,
        });
    });

    it("refuses a FINALIZING case with SERVICE_RECORD_FINALIZED", () => {
        expect(classify({ requestedEndDate: longEnd, cases: [], finalizedCases: [finalizing] })).toMatchObject({
            kind: "REFUSED", refusalCode: "SERVICE_RECORD_FINALIZED", decisionKey: null,
        });
    });

    it.each([
        { label: "only finalized", cases: [] },
        { label: "with an open case without submitted sessions", cases: [record()] },
    ])("does not slide the start of a client whose only submitted sessions are finalized ($label)", ({ cases }) => {
        expect(classify({ cases, finalizedCases: [finalized], requestedEndDate: longEnd })).toMatchObject({
            kind: "EXTEND", slide: null, period: { after: { startDate: baseClient.startDate, endDate: longEnd } },
        });
    });

    it("does not slide a legacy finalized case with no session rows", () => {
        expect(classify({
            cases: [], finalizedCases: [{ ...finalized, sessionDates: [] }], requestedEndDate: longEnd,
        })).toMatchObject({ kind: "EXTEND", slide: null });
    });

    it("does not trim finalized sessions when an open sibling is trimmed", () => {
        const classification = classify({
            cases: [record()], finalizedCases: [{ ...finalized, sessionDates: [shortEnd] }],
        });
        expect(classification).toMatchObject({
            kind: "TRIM", trim: [{ caseId: "a", before: 20, after: 18, removedSessionIndexes: [19, 20] }],
        });
        expect(classification.trim).toHaveLength(1);
    });

    it("fails closed for an unsupported year or an impossible date", () => {
        expect(classify({ requestedEndDate: "2028-04-03" }))
            .toMatchObject({ kind: "REFUSED", refusalCode: "CLIENT_SERVICE_PERIOD_UNCOMPUTABLE" });
        expect(classify({ requestedEndDate: "2026-02-30" }).kind).toBe("REFUSED");
        expect(classify({
            calendar: { ...calendar, isBusinessDay: () => { throw new RangeError("impossible date"); } },
        })).toMatchObject({ kind: "REFUSED", refusalCode: "CLIENT_SERVICE_PERIOD_UNCOMPUTABLE" });
    });

    it.each([
        { requestedEndDate: baseClient.endDate },
        { cases: [record({ requiredSessionCount: null })] },
        { cases: [record(), record({ caseId: "b", requiredSessionCount: null })] },
        { client: { ...baseClient, startDate: null } },
    ])("returns NONE without a key for missing facts or an unchanged end", (overrides) => {
        expect(classify(overrides)).toMatchObject({ kind: "NONE", decisionKey: null });
    });

    it("hashes the exact decision tuple, using sorted case, index and retired-date lists", () => {
        const a = record({ rows: [
            { sessionIndex: 10, serviceDate: "2026-04-16", submitted: false },
            submitted[1]!, submitted[0]!,
            { sessionIndex: 4, serviceDate: "2026-04-08", submitted: false },
        ] });
        const b = record({ caseId: "b" });
        const retired = ["2026-04-10", "2026-04-08"];
        const base = { cases: [b, a], retiredSubmittedDates: retired };
        const expected = createHash("sha256").update(JSON.stringify([
            2, 10, "2026-04-03", "2026-04-30", 20, "1000000", "0", "1000000", 0, 0, 0, "2026-04-28", "TRIM", null,
            [["a", 7, 20, 18, [1, 2], [4, 10]], ["b", 7, 20, 18, [], []]],
            ["2026-04-08", "2026-04-10"],
        ])).digest("hex");
        expect(classify(base).decisionKey).toBe(expected);
        expect(classify({ ...base, cases: [a, b], retiredSubmittedDates: [...retired].reverse() }).decisionKey).toBe(expected);

        for (const change of [
            { cases: [b, { ...a, version: 8 }] },
            { cases: [b, { ...a, rows: [...a.rows, submitted[2]!] }] },
            { cases: [b, { ...a, rows: [...a.rows, { sessionIndex: 5, serviceDate: "2026-04-09", submitted: false }] }] },
            { requestedEndDate: "2026-04-29" },
            { client: { ...baseClient, serviceDays: saturday }, calendar: calendar.withServiceDays(saturday) },
            { retiredSubmittedDates: ["2026-04-10"] },
        ]) {
            const key = classify({ ...base, ...change }).decisionKey;
            expect(key).toMatch(/^[0-9a-f]{64}$/);
            expect(key).not.toBe(expected);
        }

        expect(classify().decisionKey).toMatch(/^[0-9a-f]{64}$/);
        expect(classify({ requestedEndDate: longEnd, cases: [a] }).decisionKey).toMatch(/^[0-9a-f]{64}$/);
        expect(classify({ finalizedCases: [finalizing] }).decisionKey).toBeNull();
    });

    it.each(["fullPrice", "grant", "actualPrice"] as const)("invalidates only the TRIM key when stored %s changes", (field) => {
        const options = { cases: [record({ rows: submitted })] };
        const client = { ...baseClient, [field]: "123" };
        const trim = classify(options);
        const updatedTrim = classify({ ...options, client });
        expect(trim.kind).toBe("TRIM");
        expect(updatedTrim.kind).toBe("TRIM");
        expect(updatedTrim.decisionKey).not.toBe(trim.decisionKey);

        const expected = createHash("sha256").update(JSON.stringify([
            1, 10, "2026-04-03", "2026-04-30", 20, 0, 0, 0, "2026-05-06", "EXTEND", null,
            [["a", 7, 20, 20, [1, 2, 3], []]], [],
        ])).digest("hex");
        expect(classify({ ...options, requestedEndDate: longEnd })).toMatchObject({ kind: "EXTEND", decisionKey: expected });
        expect(classify({ ...options, client, requestedEndDate: longEnd }).decisionKey).toBe(expected);
    });

    it("the decision key does not depend on the live schedule", () => {
        const cases = [record({ rows: submitted })];
        const original = classify({ cases, liveSchedule: alignedSchedule });
        const changed = classify({
            cases, liveSchedule: { scheduleId: 6, startDate: "2026-04-08", endDate: "2026-05-07" },
        });
        expect(original).toMatchObject({ kind: "TRIM", decisionKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(changed).toMatchObject({ kind: "TRIM", decisionKey: original.decisionKey });
    });
});

const assignment: ServiceRecordEditSourceAssignment = {
    id: "live", scheduleId: alignedSchedule.scheduleId, employeeId: 20, employeeName: "Caregiver",
    branchId: "branch", serviceRecordCaseId: "a",
    startDate: baseClient.startDate, endDate: baseClient.endDate,
    scheduleStartDate: baseClient.startDate, scheduleEndDate: baseClient.endDate,
    replaced: false, scheduleTerminatedAt: null,
    primaryEmployeeId: 20, secondaryEmployeeId: null, primaryEmployeeName: "Caregiver",
};

function caseView(caseId: string, assignments: ServiceRecordEditSourceAssignment[] = [assignment]): ClientEndDateChangeCaseViewInput {
    const source: ServiceRecordEditSource = {
        caseId, caseVersion: 7, formVersion: 1, requiredSessionCount: 20,
        startDate: baseClient.startDate, endDate: baseClient.endDate,
        header: { momName: null, momBirth: null, babyName: caseId, babyBirth: null, deliveryType: null, babyWeight: null },
        caseLifecycle: {
            status: "IN_PROGRESS", completedAt: null, finalizationDueAt: null,
            finalizationStartedAt: null, finalizedAt: null, documentsCompletedAt: null,
        },
        sessions: [], assignments,
        plannedSessions: planned().map(({ sessionIndex, serviceDate }) => ({
            sessionIndex, serviceDate, originalDate: serviceDate,
            assignmentId: assignment.id, scheduleId: assignment.scheduleId, employeeId: assignment.employeeId,
            provenanceVersion: "case-7",
        })),
        client: { id: 10, branchId: "branch", name: "Customer", ...baseClient, serviceStatus: null },
    };
    return { source, projection: resolveServiceRecordScheduleProjection(source, calendar) };
}

function build(
    classification: ReturnType<typeof classify>,
    cases = [caseView("a")],
    requestedEndDate = shortEnd,
    { fetalConfirmation = "CONFIRMED", liveSchedule = null, startDate = baseClient.startDate }: {
        fetalConfirmation?: string | null;
        liveSchedule?: ClientEndDateChangeInput["liveSchedule"];
        startDate?: string;
    } = {},
) {
    return buildClientEndDateChangeView({
        classification, requestedEndDate, client: { ...baseClient, startDate, fetalConfirmation }, liveSchedule, cases,
    });
}

describe("classifyClientEndDateChange trim eligibility", () => {
    it("refuses a trim when a case cannot be trimmed", () => {
        expect(classify({ cases: [record({ rows: submitted, trimBlocked: true })] })).toMatchObject({
            kind: "REFUSED", refusalCode: "REQUEST_CONFLICT", decisionKey: null,
        });
        expect(classify({ cases: [record({ rows: submitted })] }).kind).toBe("TRIM");
    });

    it("ignores the flag when nothing is trimmed", () => {
        const cases = [
            { kind: "EXTEND", overrides: { requestedEndDate: longEnd }, rows: submitted },
            { kind: "SLIDE", overrides: {}, rows: [] },
            { kind: "TRIM", overrides: { client: { ...baseClient, endDate: longEnd }, requestedEndDate: baseClient.endDate }, rows: submitted },
        ];
        for (const { kind, overrides, rows } of cases) {
            const withoutFlag = classify({ ...overrides, cases: [record({ rows })] });
            const withFlag = classify({ ...overrides, cases: [record({ rows, trimBlocked: true })] });
            expect(withFlag).toMatchObject({ kind, decisionKey: withoutFlag.decisionKey });
            expect(withFlag.decisionKey).not.toBeNull();
            if (kind === "TRIM") expect(withFlag.trim).toEqual([{ caseId: "a", before: 20, after: 20, removedSessionIndexes: [] }]);
        }
    });

    it("keeps the more specific refusal", () => {
        const rows = [...submitted, { sessionIndex: 20, serviceDate: "2026-04-27", submitted: true }];
        expect(classify({ cases: [record({ rows, trimBlocked: true })] })).toMatchObject({
            kind: "REFUSED", refusalCode: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", decisionKey: null,
        });
    });
});

describe("buildClientEndDateChangeView", () => {
    const trim = classify({ cases: [record({ rows: submitted })] });
    const extend = classify({ cases: [record({ rows: submitted })], requestedEndDate: longEnd });

    it("shows the period change for a client whose only case is finalized", () => {
        const finalizedCase = caseView(finalized.caseId);
        const classification = classify({ cases: [], finalizedCases: [finalized], requestedEndDate: longEnd });
        const view = buildClientEndDateChangeView({
            classification, requestedEndDate: longEnd, client: { ...baseClient, fetalConfirmation: null },
            liveSchedule: null, cases: [], finalizedCase,
        });

        expect(view?.period).toEqual({
            before: { startDate: baseClient.startDate, endDate: baseClient.endDate },
            after: { startDate: baseClient.startDate, endDate: longEnd },
        });
        expect(view?.before.sessions).toHaveLength(20);
        expect(view?.after).toEqual(view?.before);
    });

    it("gives no view when the end precedes the live schedule start, even with a blocked projection", () => {
        const fixture = caseView("a");
        fixture.projection.blockingReasons = [blocker];
        const liveSchedule = { ...alignedSchedule, startDate: "2026-04-29" };
        const classification = classify({ liveSchedule, archivedSubmission: true, cases: [clientEndDateChangeCase(fixture)] });

        expect(classification).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT" });
        expect(build(classification, [fixture], shortEnd, { liveSchedule })).toBeNull();
    });

    it("gives that refusal no view even with an open record whose projection is blocked", () => {
        const fixture = caseView("a");
        fixture.projection.blockingReasons = [blocker];
        const startDate = "2026-04-29";
        const classification = classify({
            client: { ...baseClient, startDate }, retiredSubmittedDates: ["2026-04-01"],
            cases: [clientEndDateChangeCase(fixture)],
        });

        expect(classification).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT" });
        expect(build(classification, [fixture], shortEnd, { startDate })).toBeNull();
    });

    it("keeps the blocked-projection view when the live schedule starts on or before the requested end", () => {
        const fixture = caseView("a");
        fixture.projection.blockingReasons = [blocker];
        const liveSchedule = { ...alignedSchedule, startDate: shortEnd };
        const classification = classify({ liveSchedule, archivedSubmission: true, cases: [clientEndDateChangeCase(fixture)] });

        expect(classification).toMatchObject({ kind: "REFUSED", refusalCode: "REQUEST_CONFLICT" });
        expect(build(classification, [fixture], shortEnd, { liveSchedule })).toMatchObject({ blockingReasons: [blocker] });
    });

    it("renders removed sessions and the trimmed vector", () => {
        const view = build(trim);
        expect(view?.before.sessions).toHaveLength(20);
        expect(view?.after.sessions).toHaveLength(18);
        expect(view).toMatchObject({
            removedSessionIndexes: [19, 20], sessionCount: { before: 20, after: 18 }, requiredSessionCount: 20,
            period: { after: { endDate: shortEnd } }, blockingReasons: [],
            contentChanges: { headerChanged: false, changedSessionIndexes: [] }, impactedAssignments: [],
        });
        expect(view).not.toHaveProperty("serviceDays");
        expect(view).not.toHaveProperty("impactedAssignmentDetails");
    });

    it("keeps the vector and omits count metadata when extending", () => {
        const view = build(extend, undefined, longEnd);
        expect(view?.before.sessions).toHaveLength(20);
        expect(view?.after).toEqual(view?.before);
        expect(view).not.toHaveProperty("removedSessionIndexes");
        expect(view).not.toHaveProperty("sessionCount");
    });

    it("shows the row of the aligned schedule, not the newest row of the source", () => {
        const fixture = caseView("a", [
            { ...assignment, id: "newer", scheduleId: 6 }, assignment,
        ]);
        const options = { liveSchedule: alignedSchedule };
        expect(build(extend, [fixture], longEnd, options)?.assignmentPeriods).toEqual([{
            assignmentId: "live", employeeName: "Caregiver",
            before: { startDate: baseClient.startDate, endDate: baseClient.endDate },
            after: { startDate: baseClient.startDate, endDate: longEnd },
        }]);
        expect(build(extend, [fixture], longEnd, { ...options, fetalConfirmation: null })?.assignmentPeriods).toEqual([]);
        const liveSchedule = { ...alignedSchedule, endDate: longEnd };
        expect(build(extend, [fixture], longEnd, { liveSchedule })?.assignmentPeriods).toEqual([]);
    });

    it("takes the displayed period from the aligned schedule, not from the record's assignment row", () => {
        const liveSchedule = { ...alignedSchedule, startDate: "2026-04-08", endDate: "2026-05-01" };
        const fixture = caseView("a", [{
            ...assignment, scheduleStartDate: "2026-04-06", scheduleEndDate: "2026-05-04",
        }]);

        expect(build(extend, [fixture], longEnd, { liveSchedule })?.assignmentPeriods).toEqual([{
            assignmentId: assignment.id, employeeName: assignment.employeeName,
            before: { startDate: "2026-04-08", endDate: "2026-05-01" },
            after: { startDate: "2026-04-08", endDate: longEnd },
        }]);
    });

    it("shows the row when only the record's assignment row already ends on the requested day", () => {
        const fixture = caseView("a", [{ ...assignment, endDate: longEnd }]);

        expect(build(extend, [fixture], longEnd, { liveSchedule: alignedSchedule })?.assignmentPeriods).toEqual([{
            assignmentId: assignment.id, employeeName: assignment.employeeName,
            before: { startDate: alignedSchedule.startDate, endDate: alignedSchedule.endDate },
            after: { startDate: alignedSchedule.startDate, endDate: longEnd },
        }]);
    });

    it("shows no row when the aligned schedule already ends on the requested day, whatever the row says", () => {
        const liveSchedule = { ...alignedSchedule, endDate: longEnd };

        expect(build(extend, [caseView("a")], longEnd, { liveSchedule })?.assignmentPeriods).toEqual([]);
    });

    it("shows no assignment when the aligned schedule has none for the case", () => {
        const fixture = caseView("a", [assignment, { ...assignment, id: null, scheduleId: 8 }]);
        const liveSchedule = { ...alignedSchedule, scheduleId: 8 };
        expect(build(extend, [fixture], longEnd, { liveSchedule })?.assignmentPeriods).toEqual([]);
    });

    it("shows no assignment row when the aligned schedule is not in the source", () => {
        const liveSchedule = { ...alignedSchedule, scheduleId: 8 };
        expect(build(extend, [caseView("a")], longEnd, { liveSchedule })?.assignmentPeriods).toEqual([]);
    });

    it("describes primary and sibling trims and fingerprints in rank order", () => {
        const primary = caseView("a");
        const sibling = caseView("b");
        const view = build(classify({ cases: [record({ rows: submitted }), record({ caseId: "b" })] }), [primary, sibling]);
        expect(view?.household).toMatchObject({
            client: { before: { startDate: baseClient.startDate, endDate: baseClient.endDate }, after: { endDate: shortEnd } },
            schedules: [],
            records: [
                { edited: true, record: { caseId: "a", babyName: "a" }, fingerprint: serviceRecordHouseholdRecordFingerprint(primary.source) },
                {
                    edited: false, record: { caseId: "b", babyName: "b" }, fingerprint: serviceRecordHouseholdRecordFingerprint(sibling.source),
                    storesPlan: false, removedSessionIndexes: [19, 20], sessionCount: { before: 20, after: 18 },
                },
            ],
        });
    });

    it("gives each sibling record its own period and assignment", () => {
        const primary = caseView("a");
        const siblingStart = "2026-04-06";
        const siblingAssignment = {
            ...assignment, id: "sibling-live", serviceRecordCaseId: "b", startDate: siblingStart,
        };
        const sibling = caseView("b", [siblingAssignment]);
        sibling.source.startDate = siblingStart;
        const classification = classify({ cases: [record({ rows: submitted }), record({ caseId: "b" })] });
        expect(classification.kind).toBe("TRIM");
        const records = build(classification, [primary, sibling], shortEnd, { liveSchedule: alignedSchedule })?.household?.records;

        expect(records?.[1]?.period.before).toEqual({ startDate: siblingStart, endDate: baseClient.endDate });
        expect(records?.[1]?.assignmentPeriods?.map(({ assignmentId }) => assignmentId)).toEqual([siblingAssignment.id]);
    });
});
