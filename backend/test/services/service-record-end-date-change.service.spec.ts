import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import type { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { isEndDateOnlyChange, ServiceRecordEndDateChangeService } from "application/services/service-record-end-date-change.service";
import type { IServiceRecordEditRepository, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";

type ResolveInput = Parameters<ServiceRecordEndDateChangeService["resolveInTransaction"]>[1];
type ClassificationResult = Awaited<ReturnType<ClientEndDateChangeService["classify"]>>;
type Classification = ClassificationResult["classification"];

const branchId = "branch";
const clientId = 10;
const decisionKey = "a".repeat(64);
const storedStart = new Date("2026-04-03");
const storedEnd = new Date("2026-04-30");
const shortEnd = new Date("2026-04-28");
const longEnd = new Date("2026-05-06");
const slideStart = "2026-04-01";

function sourceFor(caseId: string, startDate: string | null = "2026-04-03", hasDay = false) {
    return {
        caseId,
        caseVersion: 3,
        startDate,
        requiredSessionCount: 20,
        sessions: hasDay ? [{ sessionIndex: 1, serviceDate: startDate, locked: false }] : [],
    } as ServiceRecordEditSource;
}

describe("ServiceRecordEndDateChangeService", () => {
    const tx = {} as Prisma.TransactionClient;
    const classify = jest.fn<ReturnType<ClientEndDateChangeService["classify"]>, Parameters<ClientEndDateChangeService["classify"]>>();
    const loadSourceInTransaction = jest.fn();
    type AppendTrim = IServiceRecordEditRepository["appendEndDateTrimRevisionInTransaction"];
    const appendEndDateTrimRevisionInTransaction = jest.fn<ReturnType<AppendTrim>, Parameters<AppendTrim>>();
    const service = new ServiceRecordEndDateChangeService(
        { classify } as unknown as ClientEndDateChangeService,
        { loadSourceInTransaction, appendEndDateTrimRevisionInTransaction } as unknown as IServiceRecordEditRepository,
    );
    const input: ResolveInput = {
        branchId, clientId, calendar: KR_BUILTIN_CALENDAR,
        currentClient: { startDate: storedStart, endDate: storedEnd, duration: 20, allowSaturdayService: false, allowSundayService: null },
        requested: { endDate: shortEnd, hasAllocationInput: false },
        decision: { kind: "SLIDE", decisionKey },
    };

    function classifyAs(kind: Classification["kind"], sources = [sourceFor("a")], key: string | null = decisionKey) {
        const before = { startDate: "2026-04-03", endDate: "2026-04-30" };
        const decided = kind !== "NONE" && kind !== "REFUSED";
        const classification: Classification = {
            kind, decisionKey: decided ? key : null, sessionCount: decided ? 20 : null,
            refusalCode: kind === "REFUSED" ? "SERVICE_RECORD_FINALIZED" : null,
            period: { before, after: decided ? {
                startDate: kind === "SLIDE" ? slideStart : before.startDate,
                endDate: kind === "EXTEND" ? "2026-05-06" : "2026-04-28",
            } : before },
            trim: kind === "TRIM" ? [{ caseId: "a", before: 20, after: 18, removedSessionIndexes: [19, 20] }] : null,
            slide: kind === "SLIDE" ? {
                startDate: slideStart,
                cases: sources.map(({ caseId, sessions }) => ({ caseId, mode: sessions.length ? "MOVE" : "CONFIRM_STARTED" })),
            } : null,
        };
        classify.mockResolvedValue({
            classification,
            facts: {
                client: {
                    ...before, duration: 20, allowSaturdayService: false, allowSundayService: false,
                    allowHolidayService: false, fetalConfirmation: null,
                    fullPrice: "1000000", grant: "0", actualPrice: "1000000",
                    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                },
                liveSchedule: null,
                babies: [],
                cases: sources.map(({ caseId, caseVersion }) => ({
                    caseId, status: "IN_PROGRESS", version: caseVersion, babyId: null, documentsBlockTrim: false,
                    submittedDates: [], sessionDates: [],
                })),
                hasArchivedSubmission: false,
            },
            cases: sources.map((source) => ({ source, projection: { entries: [], blockingReasons: [], source: "legacy" } })),
            finalizedCases: [],
            calendar: KR_BUILTIN_CALENDAR,
        });
        return classification;
    }

    async function expectConflict(attempt: Promise<unknown>, code: string) {
        await expect(attempt).rejects.toBeInstanceOf(ConflictException);
        await expect(attempt).rejects.toMatchObject({ response: { code }, status: 409 });
    }

    beforeEach(() => {
        classify.mockReset();
        classifyAs("SLIDE");
        loadSourceInTransaction.mockReset();
        appendEndDateTrimRevisionInTransaction.mockReset();
    });

    it("confirms a started case without day rows and preserves its count", async () => {
        const result = await service.resolveInTransaction(tx, input);
        expect(result).toMatchObject({
            kind: "SLIDE", startDate: new Date(slideStart), sessionCounts: new Map([["a", 20]]),
            startDateChangeDecision: {
                mode: "CONFIRM_STARTED", previousStartDate: storedStart, recordedSessionCount: 0,
                cases: [{ caseId: "a", previousStartDate: storedStart, recordedSessionCount: 0 }],
            },
        });
    });

    it("moves a case with an unsubmitted day", async () => {
        const classification = classifyAs("SLIDE", [sourceFor("a", "2026-04-06", true)]);
        const result = await service.resolveInTransaction(tx, input);
        expect(result.classification).toBe(classification);
        expect(result.startDateChangeDecision).toEqual({
            mode: "MOVE", previousStartDate: storedStart, recordedSessionCount: 1,
            cases: [{ caseId: "a", previousStartDate: new Date("2026-04-06"), recordedSessionCount: 1 }],
        });
    });

    it("uses one MOVE decision for both cases when only one has a row", async () => {
        classifyAs("SLIDE", [sourceFor("a", null), sourceFor("b", "2026-04-06", true)]);
        const result = await service.resolveInTransaction(tx, input);
        expect(result.startDateChangeDecision).toEqual({
            mode: "MOVE", previousStartDate: storedStart, recordedSessionCount: 1,
            cases: [
                { caseId: "a", previousStartDate: storedStart, recordedSessionCount: 0 },
                { caseId: "b", previousStartDate: new Date("2026-04-06"), recordedSessionCount: 1 },
            ],
        });
        expect(result.sessionCounts).toEqual(new Map([["a", 20], ["b", 20]]));
    });

    it("resolves the slid start without a start-date decision when there are no cases", async () => {
        classifyAs("SLIDE", []);
        expect(await service.resolveInTransaction(tx, input)).toMatchObject({
            kind: "SLIDE", startDate: new Date(slideStart), startDateChangeDecision: null, sessionCounts: new Map(),
        });
    });

    it("extends without moving the start and preserves the case count", async () => {
        classifyAs("EXTEND");
        expect(await service.resolveInTransaction(tx, {
            ...input, requested: { ...input.requested, endDate: longEnd }, decision: { kind: "EXTEND", decisionKey },
        })).toMatchObject({
            kind: "EXTEND", startDate: null, startDateChangeDecision: null, sessionCounts: new Map([["a", 20]]),
        });
    });

    it("resolves a trim with the new counts", async () => {
        const classification = classifyAs("TRIM", [sourceFor("c1"), sourceFor("c2")]);
        classification.trim = [
            { caseId: "c1", before: 20, after: 18, removedSessionIndexes: [19, 20] },
            { caseId: "c2", before: 20, after: 20, removedSessionIndexes: [] },
        ];
        const result = await service.resolveInTransaction(tx, {
            ...input, decision: { kind: "TRIM", decisionKey },
        });
        expect(result).toEqual({
            kind: "TRIM", startDate: null, startDateChangeDecision: null,
            sessionCounts: new Map([["c1", 18], ["c2", 20]]), classification,
        });
    });

    it.each([
        ["SLIDE", "b".repeat(64)], ["NONE", null], ["REFUSED", null], ["EXTEND", decisionKey],
    ] as const)("refuses a stale SLIDE classified as %s with key %s", async (kind, key) => {
        classifyAs(kind, undefined, key);
        await expectConflict(service.resolveInTransaction(tx, input), "CLIENT_END_DATE_CHANGE_STALE");
    });

    it.each<Partial<ResolveInput["requested"]>>([
        { startDate: new Date("2026-04-06") },
        { duration: 19 },
        { allowSaturdayService: true },
        { allowSundayService: true },
        { allowHolidayService: true },
        { startDateChangeMode: "MOVE" },
        { hasAllocationInput: true },
        { endDate: storedEnd },
        { endDate: undefined },
        { endDate: null },
    ])("rejects a non-end-date-only request before classifying %j", async (requested) => {
        await expectConflict(service.resolveInTransaction(tx, {
            ...input, requested: { ...input.requested, ...requested },
        }), "CLIENT_END_DATE_CHANGE_STALE");
        expect(classify).not.toHaveBeenCalled();
    });

    it("refuses a decided save that carries a mode with STALE, before classifying", async () => {
        await expectConflict(service.resolveInTransaction(tx, {
            ...input, requested: { ...input.requested, startDate: storedStart, startDateChangeMode: "MOVE" },
        }), "CLIENT_END_DATE_CHANGE_STALE");
        expect(classify).not.toHaveBeenCalled();
    });

    it("accepts unchanged start, duration and service-day flags", async () => {
        await expect(service.resolveInTransaction(tx, {
            ...input, requested: {
                ...input.requested, startDate: new Date("2026-04-03"), duration: 20,
                allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
            },
        })).resolves.toMatchObject({ kind: "SLIDE" });
        expect(classify).toHaveBeenCalledTimes(1);
    });

    it("classifies on the given transaction and loads branch- and client-scoped cases on it", async () => {
        const source = sourceFor("a");
        loadSourceInTransaction.mockResolvedValue(source);
        await service.resolveInTransaction(tx, input);
        expect(classify).toHaveBeenCalledTimes(1);
        const [classifyTx, loadCase, params] = classify.mock.calls[0]!;
        expect(classifyTx).toBe(tx);
        expect(params).toEqual({ branchId, clientId, endDate: "2026-04-28", calendar: input.calendar });
        await expect(loadCase("a")).resolves.toBe(source);
        expect(loadSourceInTransaction).toHaveBeenCalledWith(tx, branchId, { clientId, caseId: "a" });
    });

    it("refuses a matching trim without case details", async () => {
        classifyAs("TRIM").trim = null;
        await expectConflict(service.resolveInTransaction(tx, {
            ...input, decision: { kind: "TRIM", decisionKey },
        }), "CLIENT_END_DATE_CHANGE_STALE");
    });

    describe("requiresDecisionInTransaction", () => {
        const { branchId, clientId, currentClient, requested, calendar } = input;
        const undecided = { branchId, clientId, currentClient, requested, calendar };
        const startDateMetadata = { startDate: storedStart, startDateChangeMode: "MOVE" } as const;

        const nonEndDateOnlyOverrides: Partial<ResolveInput["requested"]>[] = [
            { endDate: undefined },
            { endDate: null },
            { endDate: new Date(storedEnd) },
            { startDate: new Date("2026-04-06") },
            { duration: 19 },
            { allowSaturdayService: true },
            { allowSundayService: true },
            { allowHolidayService: true },
            { hasAllocationInput: true },
        ];
        it.each(nonEndDateOnlyOverrides)("does not classify a non-end-date-only request %j", async (override) => {
            await expect(service.requiresDecisionInTransaction(tx, {
                ...undecided, requested: { ...requested, ...override },
            })).resolves.toBe(false);
            expect(classify).not.toHaveBeenCalled();
        });

        it("requires a decision when only start-date metadata accompanies the end", async () => {
            classifyAs("SLIDE");
            await expect(service.requiresDecisionInTransaction(tx, {
                ...undecided, requested: { ...requested, ...startDateMetadata },
            })).resolves.toBe(true);
            expect(classify).toHaveBeenCalledTimes(1);
        });

        it("a changed start with a mode is still not end-date-only", async () => {
            await expect(service.requiresDecisionInTransaction(tx, {
                ...undecided, requested: { ...requested, ...startDateMetadata, startDate: new Date("2026-04-06") },
            })).resolves.toBe(false);
            expect(classify).not.toHaveBeenCalled();
        });

        it("isEndDateOnlyChange follows the same rule", () => {
            expect(isEndDateOnlyChange({ currentClient, requested })).toBe(true);
            expect(isEndDateOnlyChange({ currentClient, requested: { ...requested, ...startDateMetadata } })).toBe(true);
            for (const override of nonEndDateOnlyOverrides) {
                expect(isEndDateOnlyChange({ currentClient, requested: { ...requested, ...override } })).toBe(false);
            }
        });

        it.each([
            ["SLIDE", true], ["TRIM", true], ["EXTEND", true], ["REFUSED", true], ["NONE", false],
        ] as const)("answers %s with %s", async (kind, expected) => {
            classifyAs(kind);
            await expect(service.requiresDecisionInTransaction(tx, undecided)).resolves.toBe(expected);
            expect(classify).toHaveBeenCalledTimes(1);
        });

        it("classifies and loads the scoped cases on the given transaction", async () => {
            const source = sourceFor("a");
            loadSourceInTransaction.mockResolvedValue(source);

            await service.requiresDecisionInTransaction(tx, undecided);

            const [classifyTx, loadCase, params] = classify.mock.calls[0]!;
            expect(classifyTx).toBe(tx);
            expect(params).toEqual({ branchId, clientId, endDate: "2026-04-28", calendar });
            expect(params.calendar).toBe(calendar);
            await expect(loadCase("a")).resolves.toBe(source);
            expect(loadSourceInTransaction).toHaveBeenCalledWith(tx, branchId, { clientId, caseId: "a" });
        });
    });

    describe("applyTrimInTransaction", () => {
        const entry = { caseId: "c1", before: 20, after: 18, removedSessionIndexes: [19, 20] };
        const actorUserId = "actor";
        const endDate = "2026-04-28";
        const previousEndDate = "2026-04-30";
        const trimParams = { branchId, clientId, trim: [entry], actorUserId, calendar: KR_BUILTIN_CALENDAR, endDate, previousEndDate };
        const caseWhere = { id: "c1", branchId, clientId };
        const dayWhere = { branchId, serviceRecordCaseId: "c1" };

        const storedCase = {
            status: "IN_PROGRESS",
            requiredSessionCount: 20,
            currentRevisionId: null,
            currentUsableRevisionId: null,
            currentUsableDocumentVersion: null,
            plannedSessions: null,
            startDate: storedStart,
        };
        const day = (index: number, locked = false, overrides: {
            id?: string; caseSessionIndex?: number | null; sessionIndex?: number;
        } = {}) => ({
            ...dayWhere,
            id: `day-${index}`,
            caseSessionIndex: index,
            sessionIndex: index,
            locked,
            serviceDate: new Date(`${KR_BUILTIN_CALENDAR.calcEndDateBusinessDays("2026-04-03", index)}T00:00:00Z`),
            answers: { notes: "preserved in archive" },
            ...overrides,
        });
        const createTx = () => ({
            service_record_case: { findFirst: jest.fn().mockResolvedValue(storedCase), update: jest.fn() },
            service_record_day: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
            service_record_day_archive: { createMany: jest.fn() },
        });

        it("archives and deletes only the unsubmitted rows above the new count", async () => {
            const tx = createTx();
            const dropped = [day(19, false, { sessionIndex: 2 }), day(20, false, { caseSessionIndex: null })];
            tx.service_record_day.findMany.mockResolvedValue([
                day(1, true), day(2, true), day(3, true), day(5),
                day(5, false, { id: "day-case-5", sessionIndex: 20 }), ...dropped,
            ]);

            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams);

            expect(tx.service_record_case.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: caseWhere }));
            expect(tx.service_record_day.findMany).toHaveBeenCalledWith({ where: dayWhere });
            expect(tx.service_record_day_archive.createMany).toHaveBeenCalledTimes(1);
            const [{ data }] = tx.service_record_day_archive.createMany.mock.calls[0]!;
            const batchId = data[0]?.batchId;
            expect(batchId).toMatch(/^[0-9a-f-]{36}$/);
            expect(data).toEqual(dropped.map((row) => ({
                ...dayWhere, clientId, batchId, reason: "END_DATE_TRIM", originalDayId: row.id,
                caseSessionIndex: row.caseSessionIndex, serviceDate: row.serviceDate,
                previousStartDate: storedStart, newStartDate: storedStart, archivedByUserId: actorUserId,
                payload: JSON.parse(JSON.stringify(row)),
            })));
            expect(tx.service_record_day.deleteMany).toHaveBeenCalledTimes(1);
            expect(tx.service_record_day.deleteMany).toHaveBeenCalledWith({
                where: { ...dayWhere, locked: false, id: { in: dropped.map(({ id }) => id) } },
            });
            expect(tx.service_record_day_archive.createMany.mock.invocationCallOrder[0])
                .toBeLessThan(tx.service_record_day.deleteMany.mock.invocationCallOrder[0]!);
        });

        it("uses the archived row's service date when the case has no start date", async () => {
            const tx = createTx();
            const row = day(19);
            tx.service_record_case.findFirst.mockResolvedValue({ ...storedCase, startDate: null });
            tx.service_record_day.findMany.mockResolvedValue([row]);

            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, { ...trimParams, actorUserId: undefined });

            expect(tx.service_record_day_archive.createMany).toHaveBeenCalledWith({
                data: [{
                    ...dayWhere, clientId, batchId: expect.any(String), reason: "END_DATE_TRIM", originalDayId: row.id,
                    caseSessionIndex: row.caseSessionIndex, serviceDate: row.serviceDate,
                    previousStartDate: null, newStartDate: row.serviceDate, archivedByUserId: null,
                    payload: JSON.parse(JSON.stringify(row)),
                }],
            });
        });

        it("lowers the count and bumps the version", async () => {
            const tx = createTx();
            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams);
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(1);
            expect(tx.service_record_case.update).toHaveBeenCalledWith({
                where: caseWhere, data: { requiredSessionCount: 18, version: { increment: 1 } },
            });
        });

        it("shortens a stored plan", async () => {
            const tx = createTx();
            const plannedSessions = Array.from({ length: 20 }, (_, index) => {
                const sessionIndex = index + 1;
                const serviceDate = day(sessionIndex).serviceDate.toISOString().slice(0, 10);
                return {
                    sessionIndex, serviceDate, originalDate: serviceDate, assignmentId: "assignment",
                    scheduleId: 1, employeeId: 2, provenanceVersion: "scheduled-1",
                };
            });
            tx.service_record_case.findFirst.mockResolvedValue({ ...storedCase, plannedSessions });

            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams);

            expect(tx.service_record_case.update).toHaveBeenCalledWith({
                where: caseWhere, data: {
                    requiredSessionCount: 18, plannedSessions: plannedSessions.slice(0, 18), version: { increment: 1 },
                },
            });
        });

        it("refuses an unreadable stored plan", async () => {
            const tx = createTx();
            tx.service_record_case.findFirst.mockResolvedValue({ ...storedCase, plannedSessions: [{}] });
            await expectConflict(service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams),
                "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE");
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
        });

        it("writes nothing for a case that removes nothing", async () => {
            const tx = createTx();
            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, {
                ...trimParams, trim: [{ ...entry, after: 20, removedSessionIndexes: [] }],
            });
            expect(tx.service_record_case.findFirst).not.toHaveBeenCalled();
            expect(tx.service_record_day.findMany).not.toHaveBeenCalled();
            expect(tx.service_record_day_archive.createMany).not.toHaveBeenCalled();
            expect(tx.service_record_day.deleteMany).not.toHaveBeenCalled();
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
        });

        it("skips the archive when no row exists above the new count", async () => {
            const tx = createTx();
            tx.service_record_day.findMany.mockResolvedValue([day(1, true), day(18)]);
            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams);
            expect(tx.service_record_day_archive.createMany).not.toHaveBeenCalled();
            expect(tx.service_record_day.deleteMany).not.toHaveBeenCalled();
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["missing case", null, []],
            ["migration review", { ...storedCase, status: "MIGRATION_REVIEW_REQUIRED" }, []],
            ["current usable revision", { ...storedCase, currentUsableRevisionId: "rev" }, []],
            ["current usable document version", { ...storedCase, currentUsableDocumentVersion: 1 }, []],
            ["changed stored count", { ...storedCase, requiredSessionCount: 19 }, []],
            ["locked row beyond the new count", storedCase, [day(19, true)]],
        ])("refuses when the case moved under it (%s)", async (_reason, record, days) => {
            const tx = createTx();
            tx.service_record_case.findFirst.mockResolvedValue(record);
            tx.service_record_day.findMany.mockResolvedValue(days);
            await expectConflict(service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams),
                "CLIENT_END_DATE_CHANGE_STALE");
            expect(tx.service_record_day_archive.createMany).not.toHaveBeenCalled();
            expect(tx.service_record_day.deleteMany).not.toHaveBeenCalled();
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
        });

        it("trims both records of twins", async () => {
            const tx = createTx();
            tx.service_record_day.findMany
                .mockResolvedValueOnce([day(19)])
                .mockResolvedValueOnce([{ ...day(20), serviceRecordCaseId: "c2" }]);

            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, {
                ...trimParams, trim: [entry, { ...entry, caseId: "c2" }],
            });

            expect(tx.service_record_day_archive.createMany).toHaveBeenCalledTimes(2);
            const [first, second] = tx.service_record_day_archive.createMany.mock.calls;
            expect(first?.[0].data[0].serviceRecordCaseId).toBe("c1");
            expect(second?.[0].data[0].serviceRecordCaseId).toBe("c2");
            expect(first?.[0].data[0].batchId).not.toBe(second?.[0].data[0].batchId);
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(2);
            const data = { requiredSessionCount: 18, version: { increment: 1 } };
            expect(tx.service_record_case.update).toHaveBeenNthCalledWith(1, { where: caseWhere, data });
            expect(tx.service_record_case.update).toHaveBeenNthCalledWith(2, { where: { ...caseWhere, id: "c2" }, data });
        });

        const expectedAppend = {
            branchId, clientId, serviceRecordCaseId: "c1", expectedRevisionId: "r1", requiredSessionCount: 18, actorUserId,
            endDate, previousEndDate,
        };
        const revisedCase = { ...storedCase, currentRevisionId: "r1" };
        const createRevisedTx = () => {
            const tx = createTx();
            tx.service_record_case.findFirst.mockResolvedValue(revisedCase);
            tx.service_record_day.findMany.mockResolvedValue([day(1, true), day(2, true), day(3, true), day(19)]);
            return tx;
        };

        it("appends a trimmed revision for a record with a revision", async () => {
            const tx = createRevisedTx();
            const plannedSessions = Array.from({ length: 20 }, (_, index) => {
                const sessionIndex = index + 1;
                const serviceDate = day(sessionIndex).serviceDate.toISOString().slice(0, 10);
                return { sessionIndex, serviceDate, originalDate: serviceDate, assignmentId: "assignment",
                    scheduleId: 1, employeeId: 2, provenanceVersion: "scheduled-1" };
            });
            tx.service_record_case.findFirst.mockResolvedValue({ ...revisedCase, plannedSessions });
            appendEndDateTrimRevisionInTransaction.mockResolvedValue({ status: "appended", revisionId: "r2", revisionNumber: 2 });

            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams);

            expect(tx.service_record_day.deleteMany).toHaveBeenCalledWith({ where: { ...dayWhere, locked: false, id: { in: ["day-19"] } } });
            expect(appendEndDateTrimRevisionInTransaction).toHaveBeenCalledTimes(1);
            expect(appendEndDateTrimRevisionInTransaction).toHaveBeenCalledWith(tx, expectedAppend);
            expect(tx.service_record_day.deleteMany.mock.invocationCallOrder[0])
                .toBeLessThan(appendEndDateTrimRevisionInTransaction.mock.invocationCallOrder[0]!);
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(1);
            expect(tx.service_record_case.update).toHaveBeenCalledWith({ where: caseWhere, data: {
                requiredSessionCount: 18, plannedSessions: plannedSessions.slice(0, 18), currentRevisionId: "r2", version: { increment: 1 },
            } });
        });

        it("refuses when a document operation is unresolved", async () => {
            const tx = createRevisedTx();
            appendEndDateTrimRevisionInTransaction.mockResolvedValue({ status: "blocked" });
            await expectConflict(service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams),
                "CLIENT_END_DATE_CHANGE_STALE");
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
        });

        it("refuses an unreadable revision", async () => {
            const tx = createRevisedTx();
            appendEndDateTrimRevisionInTransaction.mockResolvedValue({ status: "unreadable" });
            await expectConflict(service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams), "REQUEST_CONFLICT");
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
        });

        it("needs the acting user for a record with a revision", async () => {
            const tx = createRevisedTx();
            await expectConflict(service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, {
                ...trimParams, actorUserId: undefined,
            }), "REQUEST_CONFLICT");
            expect(tx.service_record_day_archive.createMany).not.toHaveBeenCalled();
            expect(tx.service_record_day.deleteMany).not.toHaveBeenCalled();
            expect(appendEndDateTrimRevisionInTransaction).not.toHaveBeenCalled();
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
        });

        it("does not append for a record without a revision", async () => {
            const tx = createTx();
            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, trimParams);
            expect(appendEndDateTrimRevisionInTransaction).not.toHaveBeenCalled();
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(1);
            expect(tx.service_record_case.update).toHaveBeenCalledWith({ where: caseWhere, data: {
                requiredSessionCount: 18, version: { increment: 1 },
            } });
        });

        it("appends for each twin", async () => {
            const tx = createRevisedTx();
            tx.service_record_case.findFirst.mockResolvedValueOnce(revisedCase).mockResolvedValueOnce({ ...revisedCase, currentRevisionId: "other-r1" });
            tx.service_record_day.findMany.mockResolvedValueOnce([day(19)]).mockResolvedValueOnce([{ ...day(19), serviceRecordCaseId: "c2" }]);
            appendEndDateTrimRevisionInTransaction
                .mockResolvedValueOnce({ status: "appended", revisionId: "r2", revisionNumber: 2 })
                .mockResolvedValueOnce({ status: "appended", revisionId: "other-r2", revisionNumber: 2 });

            await service.applyTrimInTransaction(tx as unknown as Prisma.TransactionClient, { ...trimParams, trim: [entry, { ...entry, caseId: "c2" }] });

            expect(appendEndDateTrimRevisionInTransaction).toHaveBeenCalledTimes(2);
            expect(appendEndDateTrimRevisionInTransaction).toHaveBeenNthCalledWith(1, tx, expectedAppend);
            expect(appendEndDateTrimRevisionInTransaction).toHaveBeenNthCalledWith(2, tx, {
                ...expectedAppend, serviceRecordCaseId: "c2", expectedRevisionId: "other-r1",
            });
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(2);
            const data = { requiredSessionCount: 18, version: { increment: 1 } };
            expect(tx.service_record_case.update).toHaveBeenNthCalledWith(1, { where: caseWhere, data: { ...data, currentRevisionId: "r2" } });
            expect(tx.service_record_case.update).toHaveBeenNthCalledWith(2, {
                where: { ...caseWhere, id: "c2" }, data: { ...data, currentRevisionId: "other-r2" },
            });
        });
    });
});
