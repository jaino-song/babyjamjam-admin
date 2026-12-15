import { ConflictException, NotFoundException } from "@nestjs/common";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import type { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type {
    ClientEndDateChangeFacts, IServiceRecordEditRepository, ServiceRecordEditSource, ServiceRecordEditSourceDay,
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
    };
    const holidayCalendar = { forBranch: jest.fn().mockResolvedValue(KR_BUILTIN_CALENDAR) };
    const service = new ClientEndDateChangeService(
        holidayCalendar as unknown as HolidayCalendarService, repository as unknown as IServiceRecordEditRepository,
    );
    return { service, repository, holidayCalendar };
}

function errorOf(type: typeof ConflictException | typeof NotFoundException, code: string) {
    return expect.objectContaining({
        name: type.name,
        response: expect.objectContaining({ code }),
    });
}

describe("ClientEndDateChangeService", () => {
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
