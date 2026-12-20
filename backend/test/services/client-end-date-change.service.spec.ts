import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import { buildTerminationSnapshot } from "application/policies/client-termination-snapshot.policy";
import { reconcileClientSessionCut } from "application/services/client-session-cut";
import type { PrismaService } from "infrastructure/database/prisma.service";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION, CLIENT_TERMINATION_SETTLED_ACTION,
} from "infrastructure/database/utils/client-termination-latch";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import type { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type {
    ClientEndDateChangeFacts, ClientTerminationFacts, ClientTerminationPreviewMarker,
    IServiceRecordEditRepository, ServiceRecordEditSource, ServiceRecordEditSourceDay,
} from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";

const branchId = "branch";
const clientId = 12;
const dates = ["2026-04-03", "2026-04-06", "2026-04-07", "2026-04-08"];
const startDate = "2026-04-03";
const endDate = "2026-04-08";
const trimDate = "2026-04-07";
const primary = { caseId: "z-primary", status: "IN_PROGRESS", version: 3, babyId: "first", documentsBlockTrim: false, submittedDates: [startDate], sessionDates: [startDate] };
const sibling = { caseId: "a-sibling", status: "IN_PROGRESS", version: 3, babyId: "second", documentsBlockTrim: false, submittedDates: [], sessionDates: [] };
const retired = { caseId: "retired", status: "IN_PROGRESS", version: 3, babyId: "retired-baby", documentsBlockTrim: false, submittedDates: ["2026-04-08"], sessionDates: ["2026-04-08"] };
const storedClient: ClientEndDateChangeFacts["client"] = {
    startDate, endDate, duration: 4, fetalConfirmation: "CONFIRMED",
    allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
    fullPrice: null, grant: null, actualPrice: null,
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
};

function fixture(caseId: string, overrides: Partial<ServiceRecordEditSource> = {}): ServiceRecordEditSource {
    const id = `assignment-${caseId}`;
    const sessions: ServiceRecordEditSourceDay[] = caseId !== primary.caseId ? [] : [{
        id: "day-1", branchId, sourceRowId: "day-1", scheduleId: 21,
        sessionIndex: 1, rawCaseSessionIndex: 1, rawSessionIndex: 1,
        ambiguous: false, serviceDate: startDate,
        answers: {}, etcService: null, notes: null, paymentConfirmed: false,
        momApproval: null, clientSignature: null, clientSignedAt: null, locked: true,
        submittedAt: null, employeeId: 31, employeeNameSnapshot: null, formVersion: 1,
    }];
    return {
        caseId, caseVersion: 3, formVersion: 1, requiredSessionCount: 4, startDate, endDate, sessions,
        header: { momName: null, momBirth: null, babyName: caseId, babyBirth: null, deliveryType: null, babyWeight: null },
        caseLifecycle: {
            status: "IN_PROGRESS", completedAt: null, finalizationDueAt: null,
            finalizationStartedAt: null, finalizedAt: null, documentsCompletedAt: null,
        },
        client: { ...storedClient, id: clientId, branchId, name: "Customer", serviceStatus: null },
        assignments: [{
            id, branchId, serviceRecordCaseId: caseId, scheduleId: 21, employeeId: 31, startDate, endDate,
            replaced: false, employeeName: "Caregiver", scheduleStartDate: startDate, scheduleEndDate: endDate,
            scheduleTerminatedAt: null, primaryEmployeeId: 31, secondaryEmployeeId: null, primaryEmployeeName: "Caregiver",
        }],
        plannedSessions: dates.map((serviceDate, index) => ({
            sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: id,
            scheduleId: 21, employeeId: 31, provenanceVersion: "case-3",
        })),
        ...overrides,
    };
}

function harness(facts: Partial<ClientEndDateChangeFacts> | null = {}, sources = [fixture(primary.caseId), fixture(sibling.caseId)]) {
    const repository = {
        loadClientEndDateChangeFacts: jest.fn().mockResolvedValue(facts === null ? null : {
            client: storedClient,
            liveSchedule: null,
            // Creation/id order differs from baby rank.
            cases: [sibling, primary],
            babies: [{ id: "first", active: true }, { id: "retired-baby", active: false }, { id: "second", active: true }],
            hasArchivedSubmission: false,
            ...facts,
        }),
        loadSource: jest.fn(async (_branch: string, { caseId }: { caseId: string }) =>
            sources.find((source) => source.caseId === caseId) ?? null),
        loadSourceInTransaction: jest.fn(),
        loadSessionCutRule: jest.fn(),
    };
    const holidayCalendar = { forBranch: jest.fn().mockResolvedValue(KR_BUILTIN_CALENDAR) };
    const service = new ClientEndDateChangeService(
        holidayCalendar as unknown as HolidayCalendarService, repository as unknown as IServiceRecordEditRepository,
    );
    return { service, repository, holidayCalendar };
}

function terminationPreviewHarness({
    snapshotEnd = "2026-12-14", status = "terminated", settled = false,
}: { snapshotEnd?: string; status?: string; settled?: boolean } = {}) {
    const client = {
        ...storedClient, startDate: "2026-12-01", endDate: "2026-12-14", duration: 10,
        fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
    };
    const before = fixture(primary.caseId);
    const { startDate, endDate } = client;
    const assignment = { ...before.assignments[0]!, startDate, scheduleStartDate: startDate, endDate, scheduleEndDate: endDate };
    const requiredSessionCount = settled ? 8 : 10;
    let nextDate = startDate;
    const source = {
        ...before, startDate, endDate, requiredSessionCount, client: { ...before.client, ...client, serviceStatus: status },
        sessions: [{ ...before.sessions[0]!, serviceDate: startDate }],
        assignments: [assignment],
        plannedSessions: Array.from({ length: requiredSessionCount }, (_, index) => {
            const serviceDate = nextDate;
            nextDate = KR_BUILTIN_CALENDAR.nextBusinessDay(serviceDate);
            return {
                sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: assignment.id,
                scheduleId: 21, employeeId: 31, provenanceVersion: "case-3",
            };
        }),
    };
    const openCase = { ...primary, submittedDates: [startDate], sessionDates: [startDate] };
    const finalized = { ...sibling, status: "COMPLETED", submittedDates: [startDate], sessionDates: [startDate] };
    const { service, repository } = harness({ client, cases: settled ? [finalized, openCase] : [openCase] }, [source]);
    const clientRow = { ...client, startDate: new Date(startDate), endDate: new Date(endDate), serviceStatus: status };
    const requested = {
        id: "request-1", createdAt: new Date("2026-12-10T07:00:00Z"), actorUserId: null,
        beforePayload: {
            snapshot: buildTerminationSnapshot({ ...clientRow, endDate: new Date(snapshotEnd) }, []), cases: [],
        },
        afterPayload: {
            terminatedAt: "2026-12-10T07:00:00.000Z", closesAt: "2026-12-10T15:00:00.000Z",
            window: null, stampedScheduleIds: [],
        },
    };
    const counts = new Map([[primary.caseId, requiredSessionCount]]);
    if (settled) counts.set(sibling.caseId, 10);
    const prisma = {
        admin_audit_event: {
            findFirst: jest.fn(async ({ where }: Prisma.admin_audit_eventFindFirstArgs) =>
                where?.action === CLIENT_TERMINATION_REQUESTED_ACTION ? requested : settled ? {
                    id: "resolution-1", action: CLIENT_TERMINATION_SETTLED_ACTION, reason: "TRIMMED",
                    createdAt: new Date(requested.afterPayload.closesAt), beforePayload: null, afterPayload: null,
                } : null),
        },
        client: {
            findFirst: jest.fn().mockResolvedValue(clientRow),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
        service_record_case: {
            findMany: jest.fn(async ({ select }: Prisma.service_record_caseFindManyArgs) =>
                [...counts].map(([id, requiredSessionCount]) => select?.requiredSessionCount ? { id, requiredSessionCount } : { id })),
        },
    };
    const editRepository = new ServiceRecordEditRepository(prisma as unknown as PrismaService);
    repository.loadSessionCutRule.mockImplementation(editRepository.loadSessionCutRule.bind(editRepository));
    return { service, repository, prisma, counts, clientRow };
}

function errorOf(type: typeof ConflictException | typeof NotFoundException, code: string) {
    return expect.objectContaining({
        name: type.name,
        response: expect.objectContaining({ code }),
    });
}

describe("ClientEndDateChangeService", () => {
    const sevenSessionCut = {
        duration: { before: 10, after: 7 },
        fullPrice: { before: "2848000", after: "1993600" },
        grant: { before: "2614000", after: "1829800" },
        actualPrice: { before: "234000", after: "163800" },
    };

    it("P1 previews the seven-session cut when the requested end date changes the open snapshot", async () => {
        const { service, repository } = terminationPreviewHarness();
        await expect(service.preview(branchId, clientId, { endDate: "2026-12-09" })).resolves.toMatchObject({
            kind: "TRIM", preview: { sessionCount: { before: 10, after: 7 } }, sessionCut: sevenSessionCut,
        });
        expect(repository.loadSessionCutRule).toHaveBeenCalledWith(branchId, clientId, { requestedEndDate: "2026-12-09" });
    });

    it("P2 preview and reconcile preserve the ten sessions on the finalized recorded case", async () => {
        const { service, prisma, counts, clientRow } = terminationPreviewHarness({ settled: true });
        const requestedEndDate = "2026-12-08";
        const classify = jest.spyOn(service, "classify");
        const preview = await service.preview(branchId, clientId, { endDate: requestedEndDate });
        expect(preview.kind).toBe("TRIM");
        await expect(classify.mock.results[0]?.value).resolves.toMatchObject({
            classification: { trim: [{ caseId: primary.caseId, before: 8, after: 6 }] },
        });
        expect(preview.sessionCut).toBeNull();

        const before = new Map(counts);
        counts.set(primary.caseId, 6);
        clientRow.endDate = new Date(requestedEndDate);
        await expect(reconcileClientSessionCut(prisma as unknown as Prisma.TransactionClient, { branchId, clientId }, before))
            .resolves.toBe(false);
        expect(prisma.client.updateMany).not.toHaveBeenCalled();
    });

    it("P3 previews the ordinary cut without loading a rule for an active client", async () => {
        const { service, repository } = terminationPreviewHarness({ status: "active" });
        await expect(service.preview(branchId, clientId, { endDate: "2026-12-09" })).resolves.toMatchObject({
            kind: "TRIM", sessionCut: sevenSessionCut,
        });
        expect(repository.loadSessionCutRule).not.toHaveBeenCalled();
    });

    it("P4 holds the preview cut when the requested end date restores the open snapshot", async () => {
        const { service, repository } = terminationPreviewHarness({ snapshotEnd: "2026-12-09" });
        await expect(service.preview(branchId, clientId, { endDate: "2026-12-09" })).resolves.toMatchObject({
            kind: "TRIM", preview: { sessionCount: { before: 10, after: 7 } }, sessionCut: null,
        });
        expect(repository.loadSessionCutRule).toHaveBeenCalledWith(branchId, clientId, { requestedEndDate: "2026-12-09" });
    });

    it.each([
        [20, "2026-04-30", "2026-04-28", "1000000", "0", "1000000", {
            duration: { before: 20, after: 18 },
            fullPrice: { before: "1000000", after: "900000" },
            grant: { before: "0", after: "0" },
            actualPrice: { before: "1000000", after: "900000" },
        }],
        [15, "2026-04-23", "2026-04-22", "2196000", "1303000", "893000", {
            duration: { before: 15, after: 14 },
            fullPrice: { before: "2196000", after: "2049600" },
            grant: { before: "1303000", after: "1216133" },
            actualPrice: { before: "893000", after: "833467" },
        }],
    ])("previews the proposed session cut for a %i-day client", async (duration, endDate, end, fullPrice, grant, actualPrice, sessionCut) => {
        const client = { ...storedClient, duration, endDate, fullPrice, grant, actualPrice };
        const source = fixture(primary.caseId);
        const assignment = { ...source.assignments[0]!, endDate, scheduleEndDate: endDate };
        let serviceDate = startDate;
        const plannedSessions = Array.from({ length: duration }, (_, index) => {
            const date = serviceDate;
            serviceDate = KR_BUILTIN_CALENDAR.nextBusinessDay(date);
            return {
                sessionIndex: index + 1, serviceDate: date, originalDate: date, assignmentId: assignment.id,
                scheduleId: 21, employeeId: 31, provenanceVersion: "case-3",
            };
        });
        const { service } = harness({ client, cases: [primary] }, [{
            ...source, endDate, client: { ...source.client, ...client },
            requiredSessionCount: duration, assignments: [assignment], plannedSessions,
        }]);
        await expect(service.preview(branchId, clientId, { endDate: end }))
            .resolves.toMatchObject({ kind: "TRIM", sessionCut });
    });

    it.each(["EXTEND", "SLIDE"] as const)("returns no session cut for %s", async (kind) => {
        const cases = kind === "EXTEND" ? [primary] : [sibling];
        const { service } = harness({ cases });
        await expect(service.preview(branchId, clientId, { endDate: "2026-04-09" }))
            .resolves.toMatchObject({ kind, sessionCut: null });
    });

    it("previews a twin trim in baby rank order and passes null to the facts reader", async () => {
        const { service, repository, holidayCalendar } = harness();
        const preview = await service.preview(branchId, clientId, { endDate: trimDate, expectedEndDate: endDate });
        expect(preview).toMatchObject({
            kind: "TRIM", sessionCount: 4, refusal: null,
            preview: {
                removedSessionIndexes: [4],
                sessionCount: { before: 4, after: 3 },
                household: { records: [
                    { record: { caseId: primary.caseId }, edited: true },
                    { record: { caseId: sibling.caseId }, edited: false, removedSessionIndexes: [4] },
                ] },
            },
        });
        expect(preview.decisionKey).toMatch(/^[0-9a-f]{64}$/);
        expect(preview.preview?.before.sessions[0]?.assignmentId).toBe(`assignment-${primary.caseId}`);
        expect(repository.loadClientEndDateChangeFacts).toHaveBeenCalledWith(null, branchId, clientId);
        expect(repository.loadSource.mock.calls).toEqual([
            [branchId, { clientId, caseId: primary.caseId }],
            [branchId, { clientId, caseId: sibling.caseId }],
        ]);
        expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
    });

    it("previews a refusal after a handover when the end precedes the successor's start", async () => {
        const handoverDate = "2026-04-08";
        const originalEndDate = "2026-04-09";
        const client = { ...storedClient, endDate: originalEndDate, duration: 5 };
        const source = fixture(primary.caseId);
        const outgoing = { ...source.assignments[0]!, endDate: trimDate, scheduleEndDate: trimDate, replaced: true };
        const successor = {
            ...outgoing, id: "successor", scheduleId: 22, employeeId: 32, primaryEmployeeId: 32,
            startDate: handoverDate, scheduleStartDate: handoverDate,
            endDate: originalEndDate, scheduleEndDate: originalEndDate, replaced: false,
        };
        const liveSchedule = { scheduleId: successor.scheduleId, startDate: handoverDate, endDate: originalEndDate };
        const { service } = harness({ client, cases: [primary], liveSchedule }, [{
            ...source,
            endDate: originalEndDate,
            client: { ...source.client, ...client },
            requiredSessionCount: client.duration,
            assignments: [outgoing, successor],
            plannedSessions: [...dates, originalEndDate].map((serviceDate, index) => {
                const owner = serviceDate < handoverDate ? outgoing : successor;
                return {
                    sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: owner.id,
                    scheduleId: owner.scheduleId, employeeId: owner.employeeId, provenanceVersion: "case-3",
                };
            }),
        }]);

        expect(await service.preview(branchId, clientId, { endDate: trimDate })).toMatchObject({
            kind: "REFUSED", decisionKey: null, refusal: { code: "REQUEST_CONFLICT" }, preview: null,
        });
        expect(await service.preview(branchId, clientId, { endDate: handoverDate })).toMatchObject({
            kind: "TRIM", refusal: null,
            preview: {
                removedSessionIndexes: [5],
                assignmentPeriods: [{ assignmentId: successor.id, after: { startDate: handoverDate, endDate: handoverDate } }],
            },
        });
    });

    it("previews the handover refusal without a view when a projection is blocked", async () => {
        const assignment = fixture(primary.caseId).assignments[0]!;
        const source = fixture(primary.caseId, {
            assignments: [
                { ...assignment, endDate: trimDate, scheduleEndDate: trimDate, replaced: true },
                { ...assignment, id: "successor", scheduleId: 22, startDate: endDate, scheduleStartDate: endDate },
            ],
            plannedSessions: [{}],
        });
        const liveSchedule = { scheduleId: 22, startDate: endDate, endDate };
        const { service } = harness({ cases: [primary], liveSchedule }, [source]);

        expect(resolveServiceRecordScheduleProjection(source, KR_BUILTIN_CALENDAR).blockingReasons).not.toHaveLength(0);
        expect(await service.preview(branchId, clientId, { endDate: trimDate })).toMatchObject({
            kind: "REFUSED", decisionKey: null, refusal: { code: "REQUEST_CONFLICT" }, preview: null,
        });
    });

    it.each(["2026-04-08", "2026-04-07"])(
        "previews the schedule's own dates after an extend that the record's assignment row did not follow (row starts %s)",
        async (assignmentStart) => {
            const requestedEndDate = "2026-04-09";
            const liveSchedule = { scheduleId: 22, startDate: "2026-04-08", endDate: "2026-04-10" };
            const client = { ...storedClient, endDate: liveSchedule.endDate, duration: 5 };
            const source = fixture(primary.caseId);
            const outgoing = { ...source.assignments[0]!, endDate: trimDate, scheduleEndDate: trimDate, replaced: true };
            const successor = {
                ...outgoing, id: "successor", scheduleId: liveSchedule.scheduleId, employeeId: 32, primaryEmployeeId: 32,
                startDate: assignmentStart, endDate: requestedEndDate,
                scheduleStartDate: liveSchedule.startDate, scheduleEndDate: liveSchedule.endDate, replaced: false,
            };
            const migrationReview = { ...primary, status: "MIGRATION_REVIEW_REQUIRED" } as const;
            const { service } = harness({ client, cases: [migrationReview], liveSchedule }, [{
                ...source,
                endDate: requestedEndDate,
                client: { ...source.client, ...client },
                caseLifecycle: { ...source.caseLifecycle, status: migrationReview.status },
                requiredSessionCount: client.duration,
                assignments: [outgoing, successor],
                plannedSessions: [...dates, requestedEndDate].map((serviceDate, index) => {
                    const owner = serviceDate < liveSchedule.startDate ? outgoing : successor;
                    return {
                        sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: owner.id,
                        scheduleId: owner.scheduleId, employeeId: owner.employeeId, provenanceVersion: "case-3",
                    };
                }),
            }]);

            const result = await service.preview(branchId, clientId, { endDate: requestedEndDate });

            expect(result.kind).toBe("TRIM");
            expect(result.preview?.assignmentPeriods).toEqual([{
                assignmentId: successor.id, employeeName: successor.employeeName,
                before: { startDate: "2026-04-08", endDate: "2026-04-10" },
                after: { startDate: "2026-04-08", endDate: "2026-04-09" },
            }]);
        },
    );

    it("judges a live schedule that the record source does not list", async () => {
        const liveSchedule = { scheduleId: 22, startDate: "2026-04-08", endDate: "2026-04-09" };
        for (const [originalEndDate, allowedKind, serviceDates] of [
            ["2026-04-09", "TRIM", [...dates, "2026-04-09"]],
            ["2026-04-06", "EXTEND", dates.slice(0, 2)],
        ] as const) {
            const source = fixture(primary.caseId);
            const assignment = { ...source.assignments[0]!, endDate: originalEndDate, scheduleEndDate: originalEndDate };
            const client = { ...storedClient, endDate: originalEndDate, duration: serviceDates.length };
            const { service } = harness({ client, cases: [primary], liveSchedule }, [{
                ...source,
                endDate: originalEndDate,
                client: { ...source.client, ...client },
                requiredSessionCount: client.duration,
                assignments: [assignment],
                plannedSessions: serviceDates.map((serviceDate, index) => ({
                    sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: assignment.id,
                    scheduleId: assignment.scheduleId, employeeId: assignment.employeeId, provenanceVersion: "case-3",
                })),
            }]);

            expect(await service.preview(branchId, clientId, { endDate: trimDate })).toMatchObject({
                kind: "REFUSED", decisionKey: null, refusal: { code: "REQUEST_CONFLICT" }, preview: null,
            });
            expect(await service.preview(branchId, clientId, { endDate: liveSchedule.startDate })).toMatchObject({
                kind: allowedKind, refusal: null, preview: { assignmentPeriods: [] },
            });
        }
    });

    it("does not load retired cases but refuses an end before their submitted dates", async () => {
        const { service, repository } = harness({ cases: [retired, sibling] });
        const preview = await service.preview(branchId, clientId, { endDate: trimDate });
        expect(preview).toMatchObject({
            kind: "REFUSED", refusal: { code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" }, preview: null,
        });
        expect(repository.loadSource.mock.calls).toEqual([[branchId, { clientId, caseId: sibling.caseId }]]);
    });

    it("passes the archived fact to the classifier", async () => {
        const facts = { cases: [sibling], hasArchivedSubmission: true };
        const { service } = harness(facts);

        const preview = await service.preview(branchId, clientId, { endDate: "2026-04-09" });

        expect(preview).toMatchObject({ kind: "EXTEND", period: { after: { startDate, endDate: "2026-04-09" } } });
    });

    it.each([retired, primary])("counts finalized session dates even when retired ($caseId)", async (record) => {
        const finalized = { ...record, status: "DOCUMENTS_CREATED", submittedDates: [], sessionDates: [endDate] };
        const { service, repository } = harness({ cases: [finalized] });
        const entry = PROBLEM_CATALOG.SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION;
        expect(await service.preview(branchId, clientId, { endDate: trimDate })).toMatchObject({
            kind: "REFUSED", decisionKey: null, preview: null,
            refusal: { code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", title: entry.title["ko-KR"], detail: entry.detail["ko-KR"] },
        });
        expect(repository.loadSource).not.toHaveBeenCalled();
    });

    it("shows the period change for a client whose only case is finalized", async () => {
        const finalized = { ...retired, status: "DOCUMENTS_CREATED", sessionDates: dates };
        const { service } = harness({ cases: [finalized] }, [fixture(finalized.caseId, {
            caseLifecycle: { ...fixture(finalized.caseId).caseLifecycle, status: finalized.status },
        })]);
        const requestedEndDate = "2026-04-09";

        const result = await service.preview(branchId, clientId, { endDate: requestedEndDate });

        expect(result).toMatchObject({
            kind: "EXTEND",
            preview: {
                period: { before: { startDate, endDate }, after: { startDate, endDate: requestedEndDate } },
                contentChanges: { headerChanged: false, changedSessionIndexes: [] },
            },
        });
        expect(result.preview?.after).toEqual(result.preview?.before);
    });

    it("shows every projection blocker in rank order for a blocked trim", async () => {
        const a = fixture(primary.caseId, { plannedSessions: [{}] });
        const b = fixture(sibling.caseId, { plannedSessions: [{ sessionIndex: 2 }] });
        const { service } = harness({}, [b, a]);
        const preview = await service.preview(branchId, clientId, { endDate: trimDate });
        const blockingReasons = [a, b].flatMap((source) => resolveServiceRecordScheduleProjection(source, KR_BUILTIN_CALENDAR).blockingReasons);
        expect(blockingReasons).toHaveLength(2);
        expect(preview).toMatchObject({
            kind: "REFUSED", refusal: { code: "REQUEST_CONFLICT" },
            preview: { blockingReasons, assignmentPeriods: [], period: { before: { startDate, endDate }, after: { startDate, endDate } } },
        });
        expect(preview.preview?.after).toEqual(preview.preview?.before);
        expect(preview.preview?.signatureMetadata.treatment).toBe("manual_review");
    });

    it("wraps a supplied plain calendar with the client's Saturday policy", async () => {
        const { service, holidayCalendar } = harness({ client: { ...storedClient, allowSaturdayService: true }, cases: [] });
        const result = await service.classify(null, jest.fn(), {
            branchId, clientId, endDate: "2026-04-11", calendar: KR_BUILTIN_CALENDAR,
        });
        expect(result.classification).toMatchObject({
            kind: "SLIDE", slide: { startDate: "2026-04-08", cases: [] },
        });
        expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
    });

    it("classifies a legacy source without a stored plan", async () => {
        const { service } = harness({ cases: [primary] }, [fixture(primary.caseId, { plannedSessions: null })]);
        const preview = await service.preview(branchId, clientId, { endDate: trimDate });
        expect(preview).toMatchObject({ kind: "TRIM", preview: { removedSessionIndexes: [4] } });
        expect(preview.preview?.before.sessions).toHaveLength(4);
    });

    it("rejects a missing client, a stale expected end (including explicit null), and a missing source", async () => {
        const { service: missing, holidayCalendar } = harness(null);
        await expect(missing.preview(branchId, clientId, { endDate: trimDate }))
            .rejects.toEqual(errorOf(NotFoundException, "RESOURCE_NOT_FOUND"));
        expect(holidayCalendar.forBranch).not.toHaveBeenCalled();

        const { service, repository } = harness({ cases: [primary] }, []);
        const stale = errorOf(ConflictException, "SERVICE_RECORD_WRITE_TARGET_CHANGED");
        await expect(service.preview(branchId, clientId, { endDate: trimDate, expectedEndDate: "2026-04-09" })).rejects.toEqual(stale);
        await expect(service.preview(branchId, clientId, { endDate: trimDate, expectedEndDate: null })).rejects.toEqual(stale);
        expect(repository.loadSource).not.toHaveBeenCalled();
        await expect(service.preview(branchId, clientId, { endDate: trimDate, expectedEndDate: endDate })).rejects.toEqual(stale);
    });

    it("passes the supplied transaction to facts and uses the supplied source loader only", async () => {
        const { service, repository } = harness({ cases: [primary] });
        const tx = { tag: "transaction" } as never;
        const loadCase = jest.fn().mockResolvedValue(fixture(primary.caseId));
        const { classification, facts, cases } = await service.classify(tx, loadCase, { branchId, clientId, endDate: trimDate });
        expect(classification.kind).toBe("TRIM");
        expect(facts.client).toBe(storedClient);
        expect(cases[0]?.projection.source).toBe("planned");
        expect(repository.loadClientEndDateChangeFacts).toHaveBeenCalledWith(tx, branchId, clientId);
        expect(loadCase).toHaveBeenCalledWith(primary.caseId);
        expect(repository.loadSource).not.toHaveBeenCalled();
        expect(repository.loadSourceInTransaction).not.toHaveBeenCalled();
    });

    it("blocks a trim of a case with a document blocker or under migration review", async () => {
        for (const cases of [
            [{ ...primary, documentsBlockTrim: true }],
            [{ ...primary, status: "MIGRATION_REVIEW_REQUIRED" }],
            [primary, { ...sibling, documentsBlockTrim: true }],
        ]) {
            const { service } = harness({ cases });
            expect(await service.preview(branchId, clientId, { endDate: trimDate })).toMatchObject({
                kind: "REFUSED", decisionKey: null, refusal: { code: "REQUEST_CONFLICT" },
            });
        }
        for (const cases of [[primary], [primary, sibling]]) {
            const { service } = harness({ cases });
            expect(await service.preview(branchId, clientId, { endDate: trimDate })).toMatchObject({
                kind: "TRIM", refusal: null,
            });
        }
    });

    it.each([false, true])("previews a confirmed revision using its document blocker (%s)", async (documentsBlockTrim) => {
        const revisedSource = { ...fixture(primary.caseId), currentRevisionId: "r1" };
        const { service } = harness({ cases: [{ ...primary, documentsBlockTrim }] }, [revisedSource]);
        const preview = await service.preview(branchId, clientId, { endDate: trimDate });
        expect(preview).toMatchObject(documentsBlockTrim
            ? { kind: "REFUSED", refusal: { code: "REQUEST_CONFLICT" } }
            : { kind: "TRIM", refusal: null });
    });
});

const terminationClient = {
    startDate: "2026-12-01", endDate: "2026-12-14", duration: 10, serviceStatus: "active",
    fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
    allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
} satisfies ClientTerminationFacts["client"];
const terminationDates = [
    "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07",
    "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15",
];
const terminationActor = "11111111-1111-4111-8111-111111111111";
const terminationNow = new Date("2026-12-10T06:00:00.000Z");
const terminationClosesAt = new Date("2026-12-10T15:00:00.000Z");
const terminationOptions = { now: terminationNow, actorUserId: terminationActor };
type TerminationCaseFacts = ClientTerminationFacts["cases"][number];

function terminationCase(
    caseId: string,
    submittedCount = 6,
    overrides: Partial<TerminationCaseFacts> = {},
    serviceDates = terminationDates,
) {
    const entry: TerminationCaseFacts = {
        caseId, status: "IN_PROGRESS", version: 7, babyId: null,
        requiredSessionCount: 10, finalizedAt: null, documentsBlockTrim: false, hasCurrentRevision: false,
        rows: [],
        ...overrides,
    };
    const { startDate, endDate } = terminationClient;
    const sourceFixture = fixture(caseId);
    const assignment = {
        ...sourceFixture.assignments[0]!, startDate, endDate,
        scheduleStartDate: startDate, scheduleEndDate: endDate,
    };
    const sessions = serviceDates.slice(0, submittedCount).flatMap((serviceDate, index) => {
        if (!serviceDate) return [];
        const sessionIndex = index + 1;
        const id = caseId + "-" + sessionIndex;
        return [{
            id, branchId, sourceRowId: id, scheduleId: assignment.scheduleId, sessionIndex,
            rawCaseSessionIndex: sessionIndex, rawSessionIndex: sessionIndex, ambiguous: false, serviceDate,
            answers: {}, etcService: null, notes: null, paymentConfirmed: false, momApproval: null,
            clientSignature: null, clientSignedAt: null, locked: true, submittedAt: null,
            employeeId: assignment.employeeId, employeeNameSnapshot: null, formVersion: 1,
        }];
    });
    const source: ServiceRecordEditSource = {
        ...sourceFixture, startDate, endDate, caseVersion: entry.version, requiredSessionCount: entry.requiredSessionCount,
        caseLifecycle: { ...sourceFixture.caseLifecycle, status: entry.status, finalizedAt: entry.finalizedAt },
        client: { ...sourceFixture.client, ...terminationClient },
        assignments: [assignment],
        sessions,
        plannedSessions: entry.hasCurrentRevision ? serviceDates.map((serviceDate, index) => ({
            sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: assignment.id,
            scheduleId: assignment.scheduleId, employeeId: assignment.employeeId, provenanceVersion: "case-7",
        })) : null,
    };
    const rows = overrides.rows ?? sessions.map(({ sessionIndex, serviceDate, locked }) =>
        ({ sessionIndex, serviceDate, submitted: locked }));
    return { source, entry: { ...entry, rows } };
}

function terminationHarness(
    cases = [terminationCase("a")],
    overrides: Partial<ClientTerminationFacts> = {},
    marker: ClientTerminationPreviewMarker | null = null,
) {
    const facts: ClientTerminationFacts = {
        client: terminationClient,
        cases: cases.map(({ entry }) => entry),
        babies: [],
        hasLiveSchedule: true,
        ...overrides,
    };
    const loadSource = jest.fn(async (_branchId: string, { caseId }: { caseId: string }) =>
        cases.find(({ source }) => source.caseId === caseId)?.source ?? null);
    const repository = {
        loadClientTerminationFacts: jest.fn().mockResolvedValue(facts),
        loadClientTerminationPreviewMarker: jest.fn().mockResolvedValue(marker),
        loadSource,
        loadSourceInTransaction: jest.fn((_tx: Prisma.TransactionClient, _branchId: string, { caseId }: { caseId: string }) =>
            Promise.resolve(cases.find(({ source }) => source.caseId === caseId)?.source ?? null)),
    };
    const holidayCalendar = { forBranch: jest.fn().mockResolvedValue(KR_BUILTIN_CALENDAR) };
    const service = new ClientEndDateChangeService(
        holidayCalendar as unknown as HolidayCalendarService, repository as unknown as IServiceRecordEditRepository,
    );
    return { service, repository, holidayCalendar };
}

function terminationCut(count: number, fullPrice: string, grant: string, actualPrice: string) {
    return {
        duration: { before: 10, after: count },
        fullPrice: { before: "2848000", after: fullPrice },
        grant: { before: "2614000", after: grant },
        actualPrice: { before: "234000", after: actualPrice },
    };
}

const pendingMarker = {
    kind: "pending",
    actorUserId: terminationActor,
    cases: [{ id: "a", status: "IN_PROGRESS" }],
    terminatedAt: terminationNow,
    recordWindowClosesAt: terminationClosesAt,
    snapshotComparison: { changed: false, differences: [] },
} satisfies ClientTerminationPreviewMarker;
const terminatedClient = { ...terminationClient, serviceStatus: "terminated" };

describe("ClientEndDateChangeService termination", () => {
    it("S1 estimates the last submitted date, six sessions and the KST window", async () => {
        const { service, repository, holidayCalendar } = terminationHarness();
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toEqual({
            state: "estimate",
            terminatedOn: "2026-12-10",
            recordWindowClosesAt: "2026-12-10T15:00:00.000Z",
            endDate: { before: "2026-12-14", estimate: "2026-12-09", basis: "SETTLE" },
            sessionCount: { before: 10, estimate: 6 },
            sessionCut: terminationCut(6, "1708800", "1568400", "140400"),
            cases: [{ caseId: "a", result: "TRIMMED", before: 10, after: 6, reason: null }],
        });
        expect(repository.loadClientTerminationFacts).toHaveBeenCalledWith(null, branchId, clientId);
        expect(repository.loadClientTerminationPreviewMarker).not.toHaveBeenCalled();
        expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
    });

    it("S2 bills the larger twin count and returns both estimates", async () => {
        const { service } = terminationHarness([
            terminationCase("a", 8, { babyId: "baby-a" }),
            terminationCase("b", 6, { babyId: "baby-b" }),
        ], { babies: [{ id: "baby-a", active: true }, { id: "baby-b", active: true }] });
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            endDate: { before: "2026-12-14", estimate: "2026-12-11", basis: "SETTLE" },
            sessionCount: { before: 10, estimate: 8 },
            sessionCut: terminationCut(8, "2278400", "2091200", "187200"),
            cases: [
                { caseId: "a", result: "TRIMMED", before: 10, after: 8, reason: null },
                { caseId: "b", result: "TRIMMED", before: 10, after: 6, reason: null },
            ],
        });
    });

    it("S3 shows the stored date and count without a submitted record", async () => {
        const { service } = terminationHarness([terminationCase("a", 0)]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            endDate: { before: "2026-12-14", estimate: "2026-12-14", basis: "NO_RECORD" },
            sessionCount: { before: 10, estimate: 10 }, sessionCut: null, cases: [],
        });
    });

    it("S13 excludes the recordless twin from billing", async () => {
        const { service } = terminationHarness([terminationCase("a"), terminationCase("b", 0)]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            sessionCount: { before: 10, estimate: 6 },
            cases: [
                { caseId: "a", result: "TRIMMED", before: 10, after: 6, reason: null },
                { caseId: "b", result: "NOT_COUNTED", before: 10, after: null, reason: null },
            ],
        });
    });

    it("S11 keeps the contract count of a twin with a usable signed document", async () => {
        const { service } = terminationHarness([
            terminationCase("a", 6, { documentsBlockTrim: true }), terminationCase("b"),
        ]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            sessionCount: { before: 10, estimate: 10 }, sessionCut: null,
            cases: [
                { caseId: "a", result: "KEPT", before: 10, after: 10, reason: "SIGNED_DOCUMENT" },
                { caseId: "b", result: "TRIMMED", before: 10, after: 6, reason: null },
            ],
        });
    });

    it.each([
        [terminationActor, 6, "TRIMMED", null],
        ["system", 10, "KEPT", "NO_ACTOR"],
    ])("S12 previews the revision-backed case with actor %s", async (actorUserId, count, result, reason) => {
        const { service } = terminationHarness([terminationCase("a", 6, { hasCurrentRevision: true })]);
        await expect(service.previewTermination(branchId, clientId, { ...terminationOptions, actorUserId })).resolves.toMatchObject({
            sessionCount: { before: 10, estimate: count },
            sessionCut: count === 6 ? terminationCut(6, "1708800", "1568400", "140400") : null,
            cases: [{ caseId: "a", result, before: 10, after: count, reason }],
        });
    });

    it("shows no closing time without a live schedule", async () => {
        const { service } = terminationHarness(undefined, { hasLiveSchedule: false });
        await expect(service.previewTermination(branchId, clientId, terminationOptions))
            .resolves.toMatchObject({ state: "estimate", recordWindowClosesAt: null });
    });

    it("projects a missing Saturday session using the client's Saturday service flag", async () => {
        const saturdayDates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "", "2026-12-07"];
        const { service } = terminationHarness([terminationCase("a", 6, {}, saturdayDates)], {
            client: { ...terminationClient, allowSaturdayService: true },
        });
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            sessionCount: { before: 10, estimate: 6 },
            cases: [{ caseId: "a", result: "TRIMMED", before: 10, after: 6, reason: null }],
        });
    });

    it("takes open-case rows from the source instead of the facts reader", async () => {
        const { service } = terminationHarness([terminationCase("a", 6, {
            rows: [{ sessionIndex: 9, serviceDate: "2026-12-14", submitted: true }],
        })]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            endDate: { estimate: "2026-12-09" },
            sessionCount: { estimate: 6 },
            cases: [{ result: "TRIMMED" }],
        });
    });

    it("rejects termination preview when the source version differs from the facts", async () => {
        const { entry, source } = terminationCase("a");
        source.caseVersion = entry.version + 1;
        const { service } = terminationHarness([{ entry, source }]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions))
            .rejects.toEqual(errorOf(ConflictException, "SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    });

    it("rejects termination preview when the source status differs from the facts", async () => {
        const { entry, source } = terminationCase("a");
        source.caseLifecycle.status = "FINALIZING";
        const { service } = terminationHarness([{ entry, source }]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions))
            .rejects.toEqual(errorOf(ConflictException, "SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    });

    it("rejects termination preview when the case source is missing", async () => {
        const { service, repository } = terminationHarness();
        repository.loadSource.mockResolvedValueOnce(null);
        await expect(service.previewTermination(branchId, clientId, terminationOptions))
            .rejects.toEqual(errorOf(ConflictException, "SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    });

    it("uses unlocked live rows of a date-editable finalized case and skips its source read", async () => {
        const { service, repository } = terminationHarness([terminationCase("a", 0, {
            status: "DOCUMENTS_CREATED",
            finalizedAt: null,
            rows: [{ sessionIndex: 6, serviceDate: "2026-12-09", submitted: false }],
        })]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            endDate: { estimate: "2026-12-09", basis: "SETTLE" },
            sessionCount: { estimate: 10 }, sessionCut: null,
            cases: [{ result: "KEPT", before: 10, after: 10, reason: "FINALIZED" }],
        });
        expect(repository.loadSource).not.toHaveBeenCalled();
    });

    it("reports stored values while a case is finalizing", async () => {
        const { service } = terminationHarness([terminationCase("a", 6, { status: "FINALIZING" })]);
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            endDate: { before: "2026-12-14", estimate: "2026-12-14", basis: "RETRY_FINALIZING" },
            sessionCount: { before: 10, estimate: 10 }, sessionCut: null, cases: [],
        });
    });

    it("uses the pending marker's KST date, window and pre-press case status", async () => {
        const { service, repository } = terminationHarness(
            [terminationCase("a", 6, { status: "TERMINATED_REVIEW_REQUIRED" })],
            { client: terminatedClient, hasLiveSchedule: false },
            {
                ...pendingMarker,
                terminatedAt: new Date("2026-12-09T15:10:00.000Z"),
                cases: [{ id: "a", status: "MIGRATION_REVIEW_REQUIRED" }],
            },
        );
        await expect(service.previewTermination(branchId, clientId, {
            ...terminationOptions, now: new Date("2026-12-11T01:00:00.000Z"),
        })).resolves.toMatchObject({
            state: "pending", terminatedOn: "2026-12-10", recordWindowClosesAt: "2026-12-10T15:00:00.000Z",
            editedAfterPress: false, differences: [],
            cases: [{ caseId: "a", result: "KEPT", before: 10, after: 10, reason: "MIGRATION_REVIEW" }],
        });
        expect(repository.loadClientTerminationPreviewMarker).toHaveBeenCalledWith(branchId, clientId);
    });

    it("reports pending edits and uses the marker's actor even when the viewer has a UUID", async () => {
        const { service } = terminationHarness(
            [terminationCase("a", 6, { status: "TERMINATED_REVIEW_REQUIRED", hasCurrentRevision: true })],
            { client: { ...terminatedClient, fullPrice: "2500000" } },
            {
                ...pendingMarker,
                actorUserId: null,
                recordWindowClosesAt: null,
                snapshotComparison: { changed: true, differences: ["client.fullPrice"] },
            },
        );
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toMatchObject({
            state: "pending", recordWindowClosesAt: null, editedAfterPress: true, differences: ["client.fullPrice"],
            cases: [{ caseId: "a", result: "KEPT", before: 10, after: 10, reason: "NO_ACTOR" }],
        });
    });

    it("returns the existing not-found problem when a pending marker has no snapshot comparison", async () => {
        const { service } = terminationHarness(undefined, { client: terminatedClient }, {
            ...pendingMarker,
            snapshotComparison: null,
        });
        await expect(service.previewTermination(branchId, clientId, terminationOptions))
            .rejects.toEqual(errorOf(NotFoundException, "RESOURCE_NOT_FOUND"));
    });

    it.each(["settled", "skipped"] as const)("passes through the %s marker result without projecting", async (kind) => {
        const resolvedAt = terminationClosesAt;
        const beforePayload = { count: 10 };
        const afterPayload = { count: 6 };
        const reason = "edited_after_press";
        const { service, repository, holidayCalendar } = terminationHarness([], { client: terminatedClient }, {
            kind, resolvedAt, beforePayload, afterPayload, reason,
        });
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toEqual({
            state: kind, resolvedAt: resolvedAt.toISOString(), details: { beforePayload, afterPayload },
            ...(kind === "skipped" ? { reason } : {}),
        });
        expect(repository.loadSource).not.toHaveBeenCalled();
        expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
    });

    it("returns legacy when the terminated client has no readable marker", async () => {
        const { service, repository } = terminationHarness(undefined, { client: terminatedClient });
        await expect(service.previewTermination(branchId, clientId, terminationOptions)).resolves.toEqual({ state: "legacy" });
        expect(repository.loadSource).not.toHaveBeenCalled();
    });

    it("returns the existing not-found problem for a missing or deleted client", async () => {
        const { service, repository } = terminationHarness();
        repository.loadClientTerminationFacts.mockResolvedValue(null);
        await expect(service.previewTermination(branchId, clientId, terminationOptions))
            .rejects.toEqual(errorOf(NotFoundException, "RESOURCE_NOT_FOUND"));
        expect(repository.loadClientTerminationPreviewMarker).not.toHaveBeenCalled();
    });

    it("projects every non-finalized case using the supplied transaction and calendar", async () => {
        const { service, repository, holidayCalendar } = terminationHarness([
            terminationCase("a"),
            terminationCase("b", 6, { babyId: "retired-baby" }),
        ], { babies: [{ id: "retired-baby", active: false }] });
        const tx = {} as Prisma.TransactionClient;
        const loaded = await service.loadTerminationSettlementInput(tx, branchId, clientId, {
            calendar: KR_BUILTIN_CALENDAR,
            actorUserId: terminationActor,
        });
        expect(repository.loadClientTerminationFacts).toHaveBeenCalledWith(tx, branchId, clientId);
        expect(repository.loadSourceInTransaction.mock.calls).toEqual([
            [tx, branchId, { clientId, caseId: "a" }],
            [tx, branchId, { clientId, caseId: "b" }],
        ]);
        expect(repository.loadSource).not.toHaveBeenCalled();
        expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
        expect(loaded).toMatchObject({
            client: terminationClient, hasLiveSchedule: true,
            input: { actorIsUuid: true, cases: [{ caseId: "a", retired: false }, { caseId: "b", retired: true }] },
        });
    });

    it("rejects settlement input when the transaction source version differs from the facts", async () => {
        const { entry, source } = terminationCase("a");
        source.caseVersion = entry.version + 1;
        const { service } = terminationHarness([{ entry, source }]);
        const tx = {} as Prisma.TransactionClient;
        await expect(service.loadTerminationSettlementInput(tx, branchId, clientId, {
            calendar: KR_BUILTIN_CALENDAR,
            actorUserId: terminationActor,
        })).rejects.toEqual(errorOf(ConflictException, "SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    });
});
