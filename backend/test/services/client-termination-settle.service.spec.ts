import { ConflictException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import { buildTerminationSnapshot } from "application/policies/client-termination-snapshot.policy";
import { recordContractInfoChangeInTransaction } from "application/services/client-contract-info-change";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import type { ClientNoteService } from "application/services/client-note.service";
import { ClientTerminationSettleService, type TerminationSettledBeforePayload } from "application/services/client-termination-settle.service";
import type { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import type { ServiceRecordEndDateChangeService } from "application/services/service-record-end-date-change.service";
import type { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import type { ServiceRecordLinkService } from "application/services/service-record-link.service";
import type { ClientTerminationFacts, IServiceRecordEditRepository, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import type { PrismaService } from "infrastructure/database/prisma.service";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION,
    CLIENT_TERMINATION_SETTLED_ACTION,
    CLIENT_TERMINATION_SETTLE_FAILED_ACTION,
    CLIENT_TERMINATION_SKIPPED_ACTION,
} from "infrastructure/database/utils/client-termination-latch";
import { ClientTerminationSettleStore } from "infrastructure/database/utils/client-termination-settle.store";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";

jest.mock("application/services/client-contract-info-change");
jest.mock("infrastructure/observability/service-record-sentry");

const note = jest.mocked(recordContractInfoChangeInTransaction);
const capture = jest.mocked(captureBackendError);
const branchId = "00000000-0000-4000-8000-000000000001";
const clientId = 12;
const scope = { branchId, clientId };
const terminationClient = {
    startDate: "2026-12-01", endDate: "2026-12-14", duration: 10, serviceStatus: "terminated",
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
type TerminationCaseFacts = ClientTerminationFacts["cases"][number];

function terminationCase(
    caseId: string,
    submittedCount = 6,
    overrides: Partial<TerminationCaseFacts> = {},
    serviceDates = terminationDates,
) {
    const entry: TerminationCaseFacts = {
        caseId, status: "TERMINATED_REVIEW_REQUIRED", version: 7, babyId: null,
        requiredSessionCount: 10, finalizedAt: null, documentsBlockTrim: false, hasCurrentRevision: false,
        rows: [],
        ...overrides,
    };
    const { startDate, endDate } = terminationClient;
    const assignment = {
        id: "assignment-" + caseId, branchId, serviceRecordCaseId: caseId, scheduleId: 21, employeeId: 31,
        startDate, endDate, scheduleStartDate: startDate, scheduleEndDate: endDate,
        scheduleTerminatedAt: terminationNow.toISOString(), replaced: false,
        employeeName: "Caregiver", primaryEmployeeId: 31, secondaryEmployeeId: null, primaryEmployeeName: "Caregiver",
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
        caseId, formVersion: 1, startDate, endDate, caseVersion: entry.version, requiredSessionCount: entry.requiredSessionCount,
        header: { momName: null, momBirth: null, babyName: caseId, babyBirth: null, deliveryType: null, babyWeight: null },
        caseLifecycle: {
            status: entry.status, finalizedAt: entry.finalizedAt, completedAt: null, documentsCompletedAt: null,
            finalizationStartedAt: null, finalizationDueAt: null,
        },
        client: { ...terminationClient, id: clientId, branchId, name: "Customer" },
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

const writeTargetChanged = new ConflictException({ code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" });

function storedClient() {
    return {
        ...terminationClient, id: clientId, branchId,
        startDate: new Date(terminationClient.startDate), endDate: new Date(terminationClient.endDate),
        name: "Customer", phone: null, address: null, birthday: null, deletedAt: null as Date | null,
    };
}

function stampedSchedule(id: number, activeOwner = true) {
    return {
        id, primaryEmployeeId: 31, secondaryEmployeeId: null, terminatedAt: terminationNow,
        replaced: false, recordTeamSlots: [{ employeeId: 31 }],
        recordBabyAssignments: activeOwner ? [{ babyId: "baby-a", employeeId: 31 }] : [],
    };
}

type AuditRow = {
    id: string; action: string; createdAt: Date; actorUserId: string | null;
    correlationId?: string; reason?: string; beforePayload?: unknown; afterPayload?: unknown;
};

function requestMarker(
    id: string, client: ReturnType<typeof storedClient>, schedules: ReturnType<typeof stampedSchedule>[],
    cases: Array<ReturnType<typeof terminationCase>>,
    {
        stamped = [21], actorUserId = terminationActor as string | null, statusBeforePress = "IN_PROGRESS",
        createdAt = terminationNow, closesAt = terminationClosesAt,
    } = {},
): AuditRow {
    return {
        id, action: CLIENT_TERMINATION_REQUESTED_ACTION, actorUserId, createdAt,
        beforePayload: {
            snapshot: buildTerminationSnapshot(client, schedules),
            cases: cases.map(({ entry }) =>
                ({ id: entry.caseId, status: statusBeforePress, count: entry.requiredSessionCount, version: entry.version - 1 })),
        },
        afterPayload: {
            terminatedAt: createdAt.toISOString(), closesAt: closesAt.toISOString(),
            window: { scheduleId: stamped[0], employeeIds: [31] }, stampedScheduleIds: stamped,
        },
    };
}

function terminationHarness(
    cases = [terminationCase("a")],
    options: {
        facts?: Partial<ClientTerminationFacts> | null;
        marker?: Parameters<typeof requestMarker>[4];
        schedules?: ReturnType<typeof stampedSchedule>[];
        refusedClientWrite?: "end date" | "cut";
    } = {},
) {
    const events: string[] = [];
    const committedWrites: string[] = [];
    let writes: string[] = [];
    const trackWrite = (action: string) => {
        events.push(action);
        writes.push(action);
    };
    const pressed = storedClient();
    const data = { client: { ...pressed } as ReturnType<typeof storedClient> | null };
    const schedules = options.schedules ?? [stampedSchedule(21)];
    const requests = [requestMarker("latest", pressed, schedules, cases, options.marker)];
    const resolutions: AuditRow[] = [];
    const records = new Map(cases.map(({ entry }) => [entry.caseId, {
        count: entry.requiredSessionCount, endDate: pressed.endDate,
    }]));
    const audit = {
        findFirst: jest.fn(({ where }: { where: { action: string | { in: string[] }; correlationId?: string } }) => {
            const { action, correlationId } = where;
            const rows = typeof action === "string" ? [...requests, ...resolutions].filter((row) => row.action === action)
                : resolutions.filter((row) => action.in.includes(row.action));
            return Promise.resolve(rows.filter((row) => !correlationId || row.correlationId === correlationId).at(-1) ?? null);
        }),
        findMany: jest.fn(({ where }: { where: { action: string | { in: string[] }; correlationId?: { in: string[] } } }) =>
            Promise.resolve(typeof where.action === "string" ? requests :
                resolutions.filter((row) => row.correlationId && where.correlationId?.in.includes(row.correlationId)
                    && typeof where.action !== "string" && where.action.in.includes(row.action)))),
        create: jest.fn(({ data: row }: { data: Omit<AuditRow, "id"> }) => {
            const saved = { id: `resolution-${resolutions.length + 1}`, ...row };
            resolutions.push(saved);
            trackWrite(`marker:${row.reason}:${row.correlationId}`);
            return Promise.resolve(saved);
        }),
    };
    const tx = {
        $queryRaw: jest.fn((sql: Prisma.Sql) => {
            if (sql.sql.includes('FROM "client"')) {
                events.push("client lock");
                return Promise.resolve(data.client ? [{ id: clientId }] : []);
            }
            return Promise.resolve([{ id: "locked" }]);
        }),
        $executeRaw: jest.fn().mockResolvedValue(1),
        eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
        admin_audit_event: audit,
        client: {
            findFirst: jest.fn(({ where, select }: { where: Prisma.clientWhereInput; select: Prisma.clientSelect }) => {
                if (select.id) events.push("client existence");
                if (where.deletedAt === null && data.client?.deletedAt) return Promise.resolve(null);
                return Promise.resolve(data.client && { ...data.client });
            }),
            updateMany: jest.fn(({ data: fields }: { data: Partial<ReturnType<typeof storedClient>> }) => {
                const write = fields.endDate !== undefined ? "end date" : "cut";
                trackWrite(write);
                if (write === options.refusedClientWrite) return Promise.resolve({ count: 0 });
                Object.assign(data.client!, fields);
                return Promise.resolve({ count: 1 });
            }),
        },
        employee_schedule: {
            findMany: jest.fn(({ where }: { where: { replaced?: boolean } }) => {
                if (where.replaced === false) events.push("compare schedules");
                return Promise.resolve(schedules.map((schedule) => ({ ...schedule })));
            }),
        },
        service_record_case: {
            findMany: jest.fn().mockResolvedValue(cases.map(({ entry }) => ({ id: entry.caseId }))),
            update: jest.fn(({ where, data: fields }: { where: { id: string }; data: { requiredSessionCount: number | null } }) => {
                trackWrite(`count:${where.id}:${fields.requiredSessionCount}`);
                records.get(where.id)!.count = fields.requiredSessionCount;
            }),
        },
        service_record_baby_assignment: {
            updateMany: jest.fn(({ where }: { where: { scheduleId: number } }) => {
                trackWrite(`close:${where.scheduleId}`);
                const schedule = schedules.find(({ id }) => id === where.scheduleId);
                if (schedule) schedule.recordBabyAssignments = [];
            }),
        },
        service_record_token: {
            updateMany: jest.fn(({ where }: { where: { scheduleId: number } }) => trackWrite(`token:${where.scheduleId}`)),
        },
    };
    const facts: ClientTerminationFacts | null = options.facts === null ? null : {
        client: terminationClient,
        cases: cases.map(({ entry }) => entry),
        babies: cases.flatMap(({ entry: { babyId } }) => babyId ? [{ id: babyId, active: true }] : []),
        hasLiveSchedule: false, ...options.facts,
    };
    const repository = {
        loadClientTerminationFacts: jest.fn().mockResolvedValue(facts),
        loadSourceInTransaction: jest.fn((_tx: Prisma.TransactionClient, _branchId: string, { caseId }: { caseId: string }) =>
            Promise.resolve(cases.find(({ source }) => source.caseId === caseId)?.source ?? null)),
    };
    const holidayCalendar = { forBranch: jest.fn(async () => {
        events.push("calendar");
        return KR_BUILTIN_CALENDAR;
    }) };
    const loader = new ClientEndDateChangeService(
        holidayCalendar as unknown as HolidayCalendarService, repository as unknown as IServiceRecordEditRepository,
    );
    const trim = { applyTrimInTransaction: jest.fn(async () => { trackWrite("trim"); }) };
    const lifecycle = {
        ensureAllForClient: jest.fn(async () => {
            trackWrite("ensure");
            for (const record of records.values()) {
                record.endDate = data.client!.endDate;
                record.count = 7;
            }
            return [...records].map(([id, record]) => ({ id, requiredSessionCount: record.count }));
        }),
        recompute: jest.fn(async () => { trackWrite("recompute"); }),
        syncFinalizedPeriods: jest.fn(async () => { trackWrite("sync periods"); }),
    };
    const runTransaction = async <T>(work: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
        const beforeClient = data.client && { ...data.client };
        const beforeRecords = [...records].map(([id, record]) => [id, { ...record }] as const);
        const beforeOwners = schedules.map((schedule) => schedule.recordBabyAssignments);
        const resolutionCount = resolutions.length;
        writes = [];
        events.push("begin");
        try {
            const result = await work(tx as unknown as Prisma.TransactionClient);
            committedWrites.push(...writes);
            events.push("commit");
            return result;
        } catch (error) {
            data.client = beforeClient;
            for (const [id, record] of beforeRecords) records.set(id, record);
            schedules.forEach((schedule, index) => { schedule.recordBabyAssignments = beforeOwners[index]!; });
            resolutions.length = resolutionCount;
            events.push("rollback");
            throw error;
        }
    };
    const lock = { runExclusive: jest.fn((_branchId: string, work: (db: Prisma.TransactionClient) => Promise<unknown>) =>
        runTransaction(work)) };
    const links = { revoke: jest.fn(async (scheduleId: number) => { events.push(`cleanup:${scheduleId}`); }) };
    const prisma = { $transaction: runTransaction };
    const store = new ClientTerminationSettleStore(prisma as unknown as PrismaService);
    const due = { ...scope, requestedId: "latest", closesAt: terminationClosesAt };
    const findDue = jest.spyOn(store, "findDueTerminationClients").mockResolvedValue([due]);
    const appendFailure = jest.spyOn(store, "appendSettleFailedOnce");
    const clientNoteService = {} as ClientNoteService;
    const configService = new ConfigService();
    note.mockImplementation(async () => { trackWrite("note"); });
    const service = new ClientTerminationSettleService(
        store,
        loader,
        holidayCalendar as unknown as HolidayCalendarService,
        trim as unknown as ServiceRecordEndDateChangeService,
        lifecycle as unknown as ServiceRecordLifecycleService,
        lock as unknown as MessageAutomationBranchLockService,
        links as unknown as ServiceRecordLinkService,
        clientNoteService,
        configService,
    );
    return {
        service, pressed, data, tx, records, requests, resolutions, schedules, repository, holidayCalendar,
        lifecycle, trim, lock, links, due, findDue, appendFailure, events, committedWrites, clientNoteService, configService,
    };
}

type Harness = ReturnType<typeof terminationHarness>;

const beforePayload = {
    endDate: "2026-12-14", duration: 10, fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
};
const originals = { originalDuration: 10, originalFullPrice: "2848000", originalGrant: "2614000", originalActualPrice: "234000" };
const s1 = { endDate: "2026-12-09", duration: 6, fullPrice: "1708800", grant: "1568400", actualPrice: "140400", ...originals };

function expectSettlement(h: Harness, expected: TerminationSettledBeforePayload["client"] & { endDate: string } = s1) {
    expect(h.data.client).toMatchObject({ ...expected, endDate: new Date(expected.endDate) });
    expect(h.resolutions.at(-1)).toMatchObject({
        action: CLIENT_TERMINATION_SETTLED_ACTION, reason: "SETTLE", correlationId: "latest",
        beforePayload: { client: beforePayload },
        afterPayload: {
            basis: "SETTLE", lastRecordDate: expected.endDate, endDate: expected.endDate,
            clientCount: expected.duration, client: expected, cases: expect.any(Array),
        },
    });
}

function expectOnlyClose(h: Harness, reason: string, markerId = "latest") {
    expect([...h.committedWrites].sort()).toEqual(["close:21", `marker:${reason}:${markerId}`, "token:21"]);
    expect(h.data.client?.duration).toBe(10);
    expect(h.data.client?.endDate).toEqual(h.pressed.endDate);
    expect(h.trim.applyTrimInTransaction).not.toHaveBeenCalled();
    expect(h.lifecycle.ensureAllForClient).not.toHaveBeenCalled();
    expect(h.lifecycle.syncFinalizedPeriods).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
}

function expectSettlementRollback(h: Harness) {
    expect(h.events.at(-1)).toBe("rollback");
    expect(h.committedWrites).toEqual([]);
    expect(h.resolutions).toEqual([]);
    expect(h.data.client).toEqual(h.pressed);
    expect(h.records.get("a")).toEqual({ count: 10, endDate: h.pressed.endDate });
    expect(h.tx.service_record_baby_assignment.updateMany).not.toHaveBeenCalled();
    expect(h.links.revoke).not.toHaveBeenCalled();
}

function expectCountRestoredAfterEnsure(h: Harness, caseId: string, count: number) {
    expect(h.records.get(caseId)?.count).toBe(count);
    const ensureIndex = h.committedWrites.indexOf("ensure");
    expect(ensureIndex).toBeGreaterThanOrEqual(0);
    expect(h.committedWrites.indexOf(`count:${caseId}:${count}`)).toBeGreaterThan(ensureIndex);
}

function olderOpen(h: Harness, stamped = [20]) {
    h.schedules.unshift(stampedSchedule(20));
    h.requests[0] = requestMarker("latest", h.pressed, h.schedules, [terminationCase("a")]);
    h.requests.unshift(requestMarker("older", h.pressed, h.schedules, [terminationCase("a")], {
        stamped, createdAt: new Date("2026-12-09T06:00:00Z"), closesAt: new Date("2026-12-09T15:00:00Z"),
    }));
}

function resolveRequest(h: Harness, id: string, kind: "settled" | "reverted") {
    h.resolutions.push({
        id: `final-${id}`, action: kind === "settled" ? CLIENT_TERMINATION_SETTLED_ACTION : CLIENT_TERMINATION_SKIPPED_ACTION,
        reason: kind, correlationId: id, actorUserId: null, createdAt: terminationNow,
    });
}

const minute = 60_000;
const settleAt = (minutes: number) => new Date(terminationClosesAt.getTime() + minutes * minute);
const result = (overrides: Partial<Awaited<ReturnType<ClientTerminationSettleService["settleDue"]>>>) =>
    ({ settled: 0, skipped: 0, waiting: 0, retried: 0, failed: 0, ...overrides });

beforeEach(() => jest.clearAllMocks());

describe("ClientTerminationSettleService", () => {
    it("S1 trims six records, keeps originals and closes links after the writes", async () => {
        const h = terminationHarness();
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "settled", basis: "SETTLE" });
        expectSettlement(h);
        expect(h.trim.applyTrimInTransaction).toHaveBeenCalledWith(h.tx, {
            ...scope, actorUserId: terminationActor, endDate: "2026-12-09", previousEndDate: "2026-12-14",
            trim: [expect.objectContaining({ caseId: "a", before: 10, after: 6, removedSessionIndexes: [7, 8, 9, 10] })],
            calendar: KR_BUILTIN_CALENDAR,
        });
        expect(h.tx.client.updateMany).toHaveBeenNthCalledWith(1, {
            where: { id: clientId, branchId, deletedAt: null, endDate: h.pressed.endDate, serviceStatus: "terminated" },
            data: { endDate: new Date(s1.endDate) },
        });
        expect(h.lifecycle.ensureAllForClient).toHaveBeenCalledWith(
            clientId, h.tx, KR_BUILTIN_CALENDAR, undefined, expect.any(Function), { deferSessionCut: true, terminationGuard: false },
        );
        expect(h.holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
        expect(h.committedWrites).toEqual([
            "trim", "end date", "ensure", "count:a:6", "recompute", "sync periods",
            "cut", "note", "close:21", "token:21", "marker:SETTLE:latest",
        ]);
        expect(h.events.slice(0, 4)).toEqual(["calendar", "begin", "client existence", "client lock"]);
        expect(h.events.slice(-2)).toEqual(["commit", "cleanup:21"]);
        expect(h.resolutions[0]).toMatchObject({
            actorUserId: terminationActor, createdAt: terminationClosesAt,
            afterPayload: { cases: [expect.objectContaining({ caseId: "a", result: "TRIMMED", after: 6 })] },
        });
    });

    it("S2 keeps the larger of the two billed twin counts", async () => {
        const h = terminationHarness([terminationCase("a", 8, { babyId: "baby-a" }), terminationCase("b", 6, { babyId: "baby-b" })], {
            marker: { createdAt: new Date("2026-12-11T06:00:00Z"), closesAt: new Date("2026-12-11T15:00:00Z") },
        });
        await h.service.settleClient(scope, new Date("2026-12-11T15:00:00Z"));
        expectSettlement(h, { ...s1, endDate: "2026-12-11", duration: 8, fullPrice: "2278400", grant: "2091200", actualPrice: "187200" });
        expect([...h.records.values()].map(({ count }) => count)).toEqual([8, 6]);
    });

    it("S3 settles without changing the contract when no record was submitted", async () => {
        const h = terminationHarness([terminationCase("a", 0)]);
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "settled", basis: "NO_RECORD" });
        expectOnlyClose(h, "NO_RECORD");
        expect(h.resolutions[0]).toMatchObject({
            action: CLIENT_TERMINATION_SETTLED_ACTION,
            beforePayload: { client: beforePayload },
            afterPayload: { basis: "NO_RECORD", lastRecordDate: null, endDate: null, clientCount: null, client: beforePayload, cases: [] },
        });
    });

    it("S5 includes a record submitted on the termination day", async () => {
        const entry = terminationCase("a", 7);
        entry.source.sessions[6]!.submittedAt = "2026-12-10T13:00:00Z";
        const h = terminationHarness([entry]);
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h, { ...s1, endDate: "2026-12-10", duration: 7, fullPrice: "1993600", grant: "1829800", actualPrice: "163800" });
    });

    it("S8 leaves an already reverted request alone", async () => {
        const h = terminationHarness();
        resolveRequest(h, "latest", "reverted");
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "none" });
        expect(h.committedWrites).toEqual([]);
        expect(h.links.revoke).not.toHaveBeenCalled();
    });

    it("S9 settles each request once", async () => {
        const h = terminationHarness();
        await h.service.settleClient(scope, terminationClosesAt);
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "none" });
        expect(h.resolutions).toHaveLength(1);
        expect(h.trim.applyTrimInTransaction).toHaveBeenCalledTimes(1);
        expect(h.links.revoke).toHaveBeenCalledTimes(1);
    });

    it("keeps the settlement committed and logs a link cleanup failure", async () => {
        const h = terminationHarness();
        h.links.revoke.mockImplementationOnce(async (scheduleId) => {
            h.events.push(`cleanup:${scheduleId}`);
            throw new Error("revoke failed");
        });
        const logError = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        try {
            await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "settled", basis: "SETTLE" });
            expect(h.events.slice(-2)).toEqual(["commit", "cleanup:21"]);
            expectSettlement(h);
            expect(logError).toHaveBeenCalledWith("Failed to clean up service-record link jobs for schedule 21");
        } finally {
            logError.mockRestore();
        }
    });

    it("S11 keeps the count of a twin with a usable signed document", async () => {
        const h = terminationHarness([
            terminationCase("a", 6, { babyId: "baby-a", documentsBlockTrim: true }),
            terminationCase("b", 6, { babyId: "baby-b" }),
        ]);
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h, { ...beforePayload, endDate: "2026-12-09" });
        expect(h.resolutions[0]).toMatchObject({ afterPayload: { cases: [
            { caseId: "a", before: 10, result: "KEPT", reason: "SIGNED_DOCUMENT" },
            expect.objectContaining({ caseId: "b", result: "TRIMMED" }),
        ] } });
        expect(h.trim.applyTrimInTransaction).toHaveBeenCalledWith(h.tx, expect.objectContaining({
            trim: [expect.objectContaining({ caseId: "b" })],
        }));
        expectCountRestoredAfterEnsure(h, "a", 10);
    });

    it.each([terminationActor, null])("S12 acts on a revision-backed case with actor %s", async (actorUserId) => {
        const h = terminationHarness([terminationCase("a", 6, { hasCurrentRevision: true })], { marker: { actorUserId } });
        await h.service.settleClient(scope, terminationClosesAt);
        if (actorUserId) {
            expectSettlement(h);
            expect(h.trim.applyTrimInTransaction).toHaveBeenCalledWith(h.tx, expect.objectContaining({
                actorUserId, trim: [expect.objectContaining({ caseId: "a", after: 6 })],
            }));
        } else {
            expect(h.trim.applyTrimInTransaction).not.toHaveBeenCalled();
            expect(h.resolutions[0]).toMatchObject({ afterPayload: {
                clientCount: 10, cases: [{ caseId: "a", before: 10, result: "KEPT", reason: "NO_ACTOR" }],
            } });
            expectCountRestoredAfterEnsure(h, "a", 10);
        }
    });

    it("S13 restores the recordless twin's count after the period sync lowers it", async () => {
        const h = terminationHarness([terminationCase("a", 6, { babyId: "baby-a" }), terminationCase("b", 0, { babyId: "baby-b" })]);
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h);
        expect(h.records.get("b")).toEqual({ count: 10, endDate: new Date("2026-12-09") });
        expect(h.committedWrites.indexOf("count:b:10")).toBeGreaterThan(h.committedWrites.indexOf("count:a:6"));
        expect(h.resolutions[0]).toMatchObject({ afterPayload: { cases: [
            expect.objectContaining({ caseId: "a", result: "TRIMMED" }),
            { caseId: "b", before: 10, result: "NOT_COUNTED" },
        ] } });
    });

    it("W6 skips settlement after an amount edit and records the difference", async () => {
        const h = terminationHarness();
        Object.assign(h.data.client!, { fullPrice: "2500000", grant: "2300000", actualPrice: "200000" });
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "skipped", reason: "edited_after_press" });
        expectOnlyClose(h, "edited_after_press");
        expect(h.data.client).toMatchObject({ fullPrice: "2500000", grant: "2300000", actualPrice: "200000" });
        expect(h.resolutions[0]).toMatchObject({
            action: CLIENT_TERMINATION_SKIPPED_ACTION,
            afterPayload: { differences: ["client.fullPrice", "client.grant", "client.actualPrice"] },
        });
    });

    it("W7 settles after a name edit", async () => {
        const h = terminationHarness();
        h.data.client!.name = "Edited customer";
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h);
        expect(h.data.client!.name).toBe("Edited customer");
    });

    it("W8 settles the second request when the previously closed schedule is still unreplaced", async () => {
        const h = terminationHarness(undefined, { schedules: [stampedSchedule(20, false), stampedSchedule(21)] });
        h.requests.unshift(requestMarker("older", h.pressed, [h.schedules[0]!], [terminationCase("a")], {
            stamped: [20], createdAt: new Date("2026-12-09T06:00:00Z"), closesAt: new Date("2026-12-09T15:00:00Z"),
        }));
        resolveRequest(h, "older", "reverted");
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h);
        expect(h.links.revoke).toHaveBeenCalledTimes(1);
        expect(h.links.revoke).toHaveBeenCalledWith(21);
    });

    it("supersedes the older open request and closes it after snapshot comparison and lifecycle sync", async () => {
        const h = terminationHarness();
        olderOpen(h);
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h);
        expect(h.resolutions[0]).toMatchObject({ action: CLIENT_TERMINATION_SKIPPED_ACTION, reason: "superseded", correlationId: "older", actorUserId: null });
        expect(h.events.indexOf("close:20")).toBeGreaterThan(h.events.indexOf("compare schedules"));
        expect(h.events.indexOf("close:20")).toBeGreaterThan(h.events.indexOf("ensure"));
        expect(h.links.revoke.mock.calls).toEqual([[20], [21]]);
    });

    it("supersedes the older open request when the newest has already reverted", async () => {
        const h = terminationHarness();
        olderOpen(h, [21]);
        resolveRequest(h, "latest", "reverted");
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "skipped", reason: "superseded" });
        expectOnlyClose(h, "superseded", "older");
        expect(h.resolutions.at(-1)).toMatchObject({ action: CLIENT_TERMINATION_SKIPPED_ACTION, reason: "superseded", correlationId: "older" });
    });

    it("waits for the newest request to be due even when an older one is due", async () => {
        const h = terminationHarness();
        olderOpen(h);
        await expect(h.service.settleClient(scope, settleAt(-1))).resolves.toEqual({ kind: "waiting" });
        expect(h.committedWrites).toEqual([]);
        expect(h.links.revoke).not.toHaveBeenCalled();
    });

    it("W8b settles a new request after an old-code termination was reopened", async () => {
        const h = terminationHarness(undefined, { schedules: [stampedSchedule(20, false), stampedSchedule(21)] });
        const [newRequest] = h.requests.splice(0, 1);
        const newSchedule = h.schedules.pop()!;
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "none" });
        h.data.client!.serviceStatus = "active";
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "none" });
        h.data.client!.serviceStatus = "terminated";
        h.schedules.push(newSchedule);
        h.requests.push(newRequest!);
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h);
        expect(h.links.revoke.mock.calls).toEqual([[21]]);
    });

    it("keeps contract values when the last record is before the client's start date", async () => {
        const h = terminationHarness([terminationCase("a", 1, {}, ["2026-11-30"])]);
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "settled", basis: "BEFORE_START" });
        expectOnlyClose(h, "BEFORE_START");
        expect(h.resolutions[0]).toMatchObject({ afterPayload: { lastRecordDate: "2026-11-30", client: beforePayload } });
    });

    it("keeps a case that needed migration review at the press", async () => {
        const h = terminationHarness(undefined, { marker: { statusBeforePress: "MIGRATION_REVIEW_REQUIRED" } });
        await h.service.settleClient(scope, terminationClosesAt);
        expect(h.trim.applyTrimInTransaction).not.toHaveBeenCalled();
        expect(h.resolutions[0]).toMatchObject({ afterPayload: {
            clientCount: 10, cases: [{ caseId: "a", before: 10, result: "KEPT", reason: "MIGRATION_REVIEW" }],
        } });
        expectCountRestoredAfterEnsure(h, "a", 10);
    });

    it("uses a retired twin's last date but excludes it from the billed count", async () => {
        const h = terminationHarness([terminationCase("a", 6, { babyId: "baby-a" }), terminationCase("b", 8, { babyId: "baby-b" })], {
            facts: { babies: [{ id: "baby-a", active: true }, { id: "baby-b", active: false }] },
        });
        await h.service.settleClient(scope, terminationClosesAt);
        expectSettlement(h, { ...s1, endDate: "2026-12-11" });
        expect(h.resolutions[0]).toMatchObject({ afterPayload: { cases: [
            expect.objectContaining({ caseId: "a", result: "TRIMMED" }),
            { caseId: "b", before: 10, result: "NOT_COUNTED" },
        ] } });
    });

    it("closes the stamped schedule when the client is no longer terminated", async () => {
        const h = terminationHarness();
        h.data.client!.serviceStatus = "active";
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "skipped", reason: "client_not_terminated" });
        expectOnlyClose(h, "client_not_terminated");
    });

    it("closes the stamped schedule when the facts loader returns null", async () => {
        const h = terminationHarness(undefined, { facts: null });
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "skipped", reason: "client_deleted" });
        expectOnlyClose(h, "client_deleted");
    });

    it("resolves a hard-deleted client's open requests without a row lock or a schedule close", async () => {
        const h = terminationHarness();
        olderOpen(h);
        h.data.client = null;
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "skipped", reason: "client_deleted" });
        expect(h.tx.$queryRaw).not.toHaveBeenCalled();
        expect(h.committedWrites).toEqual(["marker:superseded:older", "marker:client_deleted:latest"]);
        expect(h.links.revoke).not.toHaveBeenCalled();
    });

    it("locks a soft-deleted client and closes the stamped schedule", async () => {
        const h = terminationHarness();
        h.data.client!.deletedAt = terminationNow;
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "skipped", reason: "client_deleted" });
        expect(h.events.indexOf("client lock")).toBeLessThan(h.events.indexOf("close:21"));
        expectOnlyClose(h, "client_deleted");
    });

    it("retries FINALIZING with an older open request and alerts at one hour without any write", async () => {
        const h = terminationHarness([terminationCase("a", 6, { status: "FINALIZING" })]);
        olderOpen(h);
        await expect(h.service.settleClient(scope, terminationClosesAt)).resolves.toEqual({ kind: "retry_finalizing" });
        await expect(h.service.settleDue(settleAt(59))).resolves.toEqual(result({ retried: 1 }));
        expect(capture).not.toHaveBeenCalled();
        await expect(h.service.settleDue(settleAt(60))).resolves.toEqual(result({ retried: 1 }));
        await expect(h.service.settleDue(settleAt(61))).resolves.toEqual(result({ retried: 1 }));
        expect(capture).toHaveBeenCalledTimes(1);
        expect(h.tx.admin_audit_event.create).not.toHaveBeenCalled();
        expect(h.committedWrites).toEqual([]);
        expect(h.links.revoke).not.toHaveBeenCalled();
    });

    it("rolls back a trim failure, writes one failure marker and waits fifteen minutes before trying again", async () => {
        const h = terminationHarness();
        olderOpen(h);
        const error = new Error("trim failed");
        h.trim.applyTrimInTransaction.mockRejectedValue(error);
        await expect(h.service.settleDue(terminationClosesAt)).resolves.toEqual(result({ failed: 1 }));
        expect(h.events).toContain("rollback");
        expect(h.committedWrites).toEqual(["marker:settlement_error:latest"]);
        expect(h.resolutions).toEqual([expect.objectContaining({
            action: CLIENT_TERMINATION_SETTLE_FAILED_ACTION, correlationId: "latest",
        })]);
        expect(h.data.client).toEqual(h.pressed);
        expect(capture).toHaveBeenCalledWith(error, {
            handled: true, operation: "client-termination-settle",
            requestId: `branchId=${branchId},clientId=${clientId},requestedId=latest`,
        });
        await expect(h.service.settleDue(settleAt(5))).resolves.toEqual(result({ waiting: 1 }));
        expect(h.trim.applyTrimInTransaction).toHaveBeenCalledTimes(1);
        await expect(h.service.settleDue(settleAt(16))).resolves.toEqual(result({ failed: 1 }));
        expect(h.trim.applyTrimInTransaction).toHaveBeenCalledTimes(2);
        expect(h.resolutions).toHaveLength(1);
        expect(capture).toHaveBeenCalledTimes(1);
    });

    describe.each([
        { refusedClientWrite: "end date", countWriteAttempts: 0 },
        { refusedClientWrite: "cut", countWriteAttempts: 1 },
    ] as const)("when the $refusedClientWrite write matches no client", ({ refusedClientWrite, countWriteAttempts }) => {
        it("rejects with a 409 and rolls back the settlement", async () => {
            const h = terminationHarness(undefined, { refusedClientWrite });
            await expect(h.service.settleClient(scope, terminationClosesAt)).rejects.toMatchObject({
                status: 409,
                response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
            });
            expect(h.events.slice(-2)).toEqual([refusedClientWrite, "rollback"]);
            expect(h.tx.service_record_case.update).toHaveBeenCalledTimes(countWriteAttempts);
            expectSettlementRollback(h);
        });

        it("reports a retry without capturing the error or writing a failure marker", async () => {
            const h = terminationHarness(undefined, { refusedClientWrite });
            await expect(h.service.settleDue(terminationClosesAt)).resolves.toEqual(result({ retried: 1 }));
            expectSettlementRollback(h);
            expect(capture).not.toHaveBeenCalled();
            expect(h.appendFailure).not.toHaveBeenCalled();
        });
    });

    it("retries a stale write next run and alerts only once if it persists for an hour", async () => {
        const h = terminationHarness();
        h.trim.applyTrimInTransaction.mockRejectedValue(writeTargetChanged);
        await expect(h.service.settleDue(terminationClosesAt)).resolves.toEqual(result({ retried: 1 }));
        await expect(h.service.settleDue(settleAt(1))).resolves.toEqual(result({ retried: 1 }));
        expect(capture).not.toHaveBeenCalled();
        expect(h.trim.applyTrimInTransaction).toHaveBeenCalledTimes(2);
        await expect(h.service.settleDue(settleAt(60))).resolves.toEqual(result({ retried: 1 }));
        await expect(h.service.settleDue(settleAt(61))).resolves.toEqual(result({ retried: 1 }));
        expect(capture).toHaveBeenCalledTimes(1);
        expect(h.resolutions).toEqual([]);
        expect(h.appendFailure).not.toHaveBeenCalled();
    });

    it("G2 retries immediately when a client returns after being absent from a complete page", async () => {
        const h = terminationHarness();
        const settleClient = jest.spyOn(h.service, "settleClient")
            .mockRejectedValueOnce(new Error("settlement failed")).mockResolvedValue({ kind: "none" });

        await expect(h.service.settleDue(terminationClosesAt)).resolves.toEqual(result({ failed: 1 }));
        h.findDue.mockResolvedValueOnce([]);
        await expect(h.service.settleDue(settleAt(1))).resolves.toEqual(result({}));
        await expect(h.service.settleDue(settleAt(2))).resolves.toEqual(result({}));
        expect(settleClient.mock.calls).toEqual([[scope, terminationClosesAt], [scope, settleAt(2)]]);
    });

    it("G3 retains backoff when an absent client could be on the next page", async () => {
        const h = terminationHarness();
        const settleClient = jest.spyOn(h.service, "settleClient")
            .mockRejectedValueOnce(new Error("settlement failed")).mockResolvedValue({ kind: "none" });

        await expect(h.service.settleDue(terminationClosesAt)).resolves.toEqual(result({ failed: 1 }));
        const page = Array.from({ length: 100 }, (_, index) => ({
            ...h.due, clientId: clientId + index + 1, requestedId: `marker-${index}`,
        }));
        h.findDue.mockResolvedValueOnce(page);
        await expect(h.service.settleDue(settleAt(1))).resolves.toEqual(result({}));
        expect(h.findDue).toHaveBeenLastCalledWith(settleAt(1), page.length);
        settleClient.mockClear();
        await expect(h.service.settleDue(settleAt(2))).resolves.toEqual(result({ waiting: 1 }));
        expect(settleClient).not.toHaveBeenCalled();
    });

    it("records the contract note with the locked values and the marker actor", async () => {
        const h = terminationHarness();
        h.data.client!.name = "Name at settlement";
        await h.service.settleClient(scope, terminationClosesAt);
        expect(note).toHaveBeenCalledWith(
            h.tx, h.clientNoteService, h.configService, branchId, clientId,
            expect.objectContaining({
                name: "Name at settlement", endDate: h.pressed.endDate, duration: 10,
                fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
            }),
            terminationActor,
        );
    });

    it("continues to the next client after a settlement and its failure marker both fail", async () => {
        const h = terminationHarness();
        h.findDue.mockResolvedValue([h.due, { ...h.due, clientId: clientId + 1, requestedId: "another-marker" }]);
        const settleClient = jest.spyOn(h.service, "settleClient").mockRejectedValueOnce(new Error("trim failed"));
        h.appendFailure.mockRejectedValueOnce(new Error("could not append"));
        await expect(h.service.settleDue(terminationClosesAt)).resolves.toEqual(result({ failed: 1, settled: 1 }));
        expect(settleClient.mock.calls).toEqual([[scope, terminationClosesAt], [{ ...scope, clientId: clientId + 1 }, terminationClosesAt]]);
        expect(capture).not.toHaveBeenCalled();
    });
});
