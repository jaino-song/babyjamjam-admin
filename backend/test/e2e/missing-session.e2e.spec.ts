import { createHash, randomUUID } from "node:crypto";
import { type ExecutionContext, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AdminAuditEventWriter } from "application/services/admin-audit-event.service";
import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import { AdminServiceRecordMissingSessionService } from "application/services/admin-service-record-missing-session.service";
import { AdminServiceRecordService } from "application/services/admin-service-record.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { ServiceRecordCaseEventBus } from "application/services/service-record-case-event-bus.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import { ServiceRecordTokenService, type ServiceRecordTokenContext } from "application/services/service-record-token.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { SERVICE_RECORD_EDIT_REPOSITORY } from "domain/repositories/service-record-edit.repository.interface";
import { successfulMissingSessionAuditScope } from "domain/repositories/service-record-insertion-audit";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { AdminServiceRecordMissingSessionRepository } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import { SbHolidayCalendarRepository } from "infrastructure/database/repositories/sb.holiday-calendar.repository";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import { PrismaService } from "infrastructure/database/prisma.service";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { TenantContext, TenantGuard } from "infrastructure/tenant";
import { AdminServiceRecordController } from "interface/controllers/admin-service-record.controller";
import type { UpsertSessionDto } from "interface/dto/service-record-entry.dto";
import {
    assertApprovedServiceRecordConfirmDatabaseTarget,
    createApprovedServiceRecordConfirmClient,
    createServiceRecordConfirmFixture,
    serviceRecordConfirmBarrier,
} from "./helpers/service-record-confirm.helper";

const describeE2E = process.env["SERVICE_RECORD_EDIT_HTTP_E2E"] === "1" ? describe : describe.skip;
const dates = [
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
    "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
];
const startDate = new Date("2026-12-07");
const endDate = new Date("2027-01-25");
const targetDate = "2026-12-15";
const originalVersion = 5;
const moves = dates.slice(6).map((serviceDate, index) => ({ serviceDate, from: index + 7, to: index + 8 }));
const syntheticSignature = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

// Keep the standalone admin unit type-checkable against the public service in
// the base checkout. Marker assertions are required on the combined candidate.
interface GuardedEntryWrites {
    upsertSession(
        ctx: ServiceRecordTokenContext, index: number, body: UpsertSessionDto, lock: boolean, insertionMarker?: string,
    ): ReturnType<ServiceRecordEntryService["upsertSession"]>;
    deleteSession(ctx: ServiceRecordTokenContext, index: number, insertionMarker?: string): Promise<unknown>;
}

describe("missing-session disposable PostgreSQL target", () => {
    it("requires both explicit allowlisted URLs", () => {
        expect(() => assertApprovedServiceRecordConfirmDatabaseTarget("", "")).toThrow(/exact disposable task-4 database/);
    });
});

describeE2E("missing-session admin API and PostgreSQL writes", () => {
    let app: INestApplication;
    let prisma: ReturnType<typeof createApprovedServiceRecordConfirmClient>;
    let db: PrismaService;
    let calendar: HolidayCalendarService;
    let repo: AdminServiceRecordMissingSessionRepository;
    let audit: AdminAuditEventWriter;
    let tokenService: ServiceRecordTokenService;
    let entry: ServiceRecordEntryService & GuardedEntryWrites;
    let editRepo: ServiceRecordEditRepository;
    const principals = new Map<string, { userId: string; branchId: string; role: string }>();

    beforeAll(async () => {
        assertApprovedServiceRecordConfirmDatabaseTarget();
        prisma = createApprovedServiceRecordConfirmClient();
        db = prisma as unknown as PrismaService;
        calendar = new HolidayCalendarService(new SbHolidayCalendarRepository(db));
        audit = new AdminAuditEventWriter(db);
        repo = new AdminServiceRecordMissingSessionRepository(db);
        const lifecycle = new ServiceRecordLifecycleService(db, calendar);
        const bus = new ServiceRecordCaseEventBus();
        tokenService = new ServiceRecordTokenService(db);
        editRepo = new ServiceRecordEditRepository(db);
        const module = await Test.createTestingModule({
            controllers: [AdminServiceRecordController],
            providers: [
                { provide: PrismaService, useValue: db },
                { provide: HolidayCalendarService, useValue: calendar },
                { provide: AdminServiceRecordMissingSessionRepository, useValue: repo },
                { provide: AdminAuditEventWriter, useValue: audit },
                { provide: ServiceRecordLifecycleService, useValue: lifecycle },
                { provide: ServiceRecordCaseEventBus, useValue: bus },
                { provide: SERVICE_RECORD_EDIT_REPOSITORY, useValue: editRepo },
                { provide: ServiceRecordLinkService, useValue: {} },
                { provide: MessageTriggerService, useValue: {} },
                AdminServiceRecordMissingSessionService, AdminServiceRecordService, AdminServiceRecordEditService,
                TenantGuard, TenantContext,
            ],
        }).overrideGuard(JwtGuard).useValue({
            canActivate(context: ExecutionContext) {
                const req = context.switchToHttp().getRequest();
                req.user = principals.get(req.headers.authorization);
                return Boolean(req.user);
            },
        }).compile();
        entry = new ServiceRecordEntryService(db, tokenService, lifecycle, calendar, undefined, undefined, editRepo,
            module.get(AdminServiceRecordMissingSessionService));
        app = module.createNestApplication();
        app.useGlobalPipes(new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        await app.init();
    });

    beforeEach(() => jest.useFakeTimers({
        now: new Date("2026-12-24T03:00:00Z"),
        doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout",
            "setInterval", "clearInterval", "performance", "hrtime"],
    }));

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
        principals.clear();
    });

    afterAll(async () => {
        await app?.close();
        await prisma?.$disconnect();
    });

    async function fixture(explicitPlan = false) {
        const base = await createServiceRecordConfirmFixture(prisma);
        const { branch, client, record, employee, schedule, assignment, actorUserId } = base;
        const scope = { branchId: branch.id, clientId: client.id };
        const caseScope = { branchId: branch.id, serviceRecordCaseId: record.id };
        const baby = await prisma.client_baby.create({ data: { ...scope, ordinal: 1 } });
        await prisma.client.update({ where: { id: client.id }, data: {
            startDate, endDate, duration: 40, fetalType: "SINGLETON", fetalConfirmation: "CONFIRMED",
            allowSaturdayService: true, allowSundayService: true, allowHolidayService: false,
        } });
        await prisma.employee_schedule.update({ where: { id: schedule.id }, data: { startDate, endDate } });
        await prisma.service_record_assignment.update({ where: { id: assignment.id }, data: { startDate, endDate } });
        const slot = await prisma.service_record_team_slot.create({
            data: { ...scope, scheduleId: schedule.id, employeeId: employee.id, slot: 0 },
        });
        await prisma.service_record_baby_assignment.create({
            data: { ...scope, scheduleId: schedule.id, babyId: baby.id, employeeId: employee.id, teamSlotId: slot.id,
                effectiveFrom: startDate },
        });
        const plannedDates = [
            ...dates, "2026-12-24", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
            ...Array.from({ length: 21 }, (_, index) => `2027-01-${String(index + 2).padStart(2, "0")}`),
        ];
        const plannedSessions = explicitPlan ? plannedDates.map((serviceDate, index) => ({
            serviceDate, originalDate: serviceDate, sessionIndex: index + 1, assignmentId: assignment.id,
            scheduleId: schedule.id, employeeId: employee.id, provenanceVersion: "1",
        })) : undefined;
        await prisma.service_record_case.update({ where: { id: record.id }, data: {
            babyId: baby.id, requiredSessionCount: 40, startDate, endDate, version: originalVersion,
            momName: client.name, momBirth: "1991-01-01", babyName: "Fixture baby", babyBirth: "2026-12-01",
            deliveryType: "자연분만", babyWeight: "3.0", plannedSessions,
        } });
        await prisma.service_record_day.deleteMany({ where: caseScope });
        await prisma.service_record_day.createMany({ data: dates.map((date, index) => ({
            ...caseScope, scheduleId: schedule.id, employeeId: employee.id, employeeNameSnapshot: employee.name,
            caseSessionIndex: index + 1, sessionIndex: index + 1, serviceDate: new Date(date),
            locked: true, momApproval: "approved", submittedAt: new Date(`${date}T08:00:00Z`),
            clientSignedAt: new Date(`${date}T07:59:00Z`), clientSignature: syntheticSignature,
            notes: `original-${index + 1}`, answers: {}, paymentConfirmed: index % 2 === 0,
        })) });
        const accessToken = randomUUID();
        const token = await prisma.service_record_token.create({ data: {
            ...caseScope, scheduleId: schedule.id, employeeId: employee.id, linkTokenHash: randomUUID(),
            accessTokenHash: sha256(accessToken), expectedPhoneHash: sha256(employee.phone!),
            verifiedAt: new Date("2026-12-23T09:00:00Z"), expiresAt: new Date("2027-01-26T00:00:00Z"),
        } });
        const auth = randomUUID();
        principals.set(auth, { userId: actorUserId, branchId: branch.id, role: "admin" });
        const prefix = `/admin/service-records/client/${client.id}`;
        return {
            ...base, scope, caseScope, auth, accessToken, token, plannedDates,
            path: `${prefix}/cases/${record.id}/missing-session`,
            draftPath: `${prefix}/draft?caseId=${record.id}`,
            editorPath: `${prefix}/editor?caseId=${record.id}`,
        };
    }

    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const body = (confirm: boolean, fingerprint?: string) => ({
        serviceDate: targetDate, expectedVersion: originalVersion, confirm, fingerprint,
    });
    const post = (f: Fixture, data: object) => request(app.getHttpServer()).post(f.path).set("authorization", f.auth).send(data);
    const options = (f: Fixture, auth = f.auth) => request(app.getHttpServer()).get(f.path).set("authorization", auth);
    const startDraft = (f: Fixture, data: object) =>
        request(app.getHttpServer()).post(f.draftPath).set("authorization", f.auth).send(data);
    const readDays = (f: Fixture) => prisma.service_record_day.findMany({
        where: f.caseScope, orderBy: { caseSessionIndex: "asc" },
    });
    const lockedEdit = (day: Awaited<ReturnType<typeof readDays>>[number], notes: string): UpsertSessionDto => ({
        serviceDate: day.serviceDate.toISOString().slice(0, 10),
        momApproval: "approved",
        paymentConfirmed: day.paymentConfirmed,
        notes,
    });
    const readRecord = (f: Fixture) => prisma.service_record_case.findUniqueOrThrow({ where: { id: f.record.id } });
    const readAudit = (f: Fixture) => prisma.admin_audit_event.findMany({
        where: successfulMissingSessionAuditScope(f.branch.id, f.record.id),
    });
    const activeDrafts = (f: Fixture) => prisma.service_record_edit_draft.count({ where: { ...f.caseScope, status: "ACTIVE" } });

    const laterDraftDates = ["2026-12-24", "2026-12-26"];
    const movesWithLaterDrafts = [...moves, ...laterDraftDates.map((serviceDate, offset) => ({
        serviceDate, from: 13 + offset, to: 14 + offset,
    }))];

    async function addLaterDrafts(f: Fixture, firstKey: number) {
        await prisma.service_record_day.createMany({ data: laterDraftDates.map((serviceDate, offset) => ({
            ...f.caseScope, scheduleId: f.schedule.id, employeeId: f.employee.id, employeeNameSnapshot: f.employee.name,
            caseSessionIndex: 13 + offset, sessionIndex: offset === 0 ? firstKey : 30,
            serviceDate: new Date(serviceDate), locked: false, notes: `later-draft-${offset + 1}`, answers: {},
        })) });
    }

    async function preview(f: Fixture, expectedMoves = moves): Promise<string> {
        const response = await post(f, body(false)).expect(200);
        expect(response.body).toEqual({
            caseId: f.record.id, serviceDate: targetDate, sessionIndex: 7, moves: expectedMoves, fingerprint: expect.any(String),
        });
        return response.body.fingerprint;
    }

    async function caregiver(f: Fixture): Promise<ServiceRecordTokenContext> {
        const ctx = await tokenService.resolveAccess(f.accessToken);
        expect(ctx).toMatchObject({ tokenId: f.token.id, serviceRecordCaseId: f.record.id, employeeId: f.employee.id });
        return ctx!;
    }

    it.each([false, true])("caregiver inserts then removes a blank under one token (explicit plan: %s)", async (explicitPlan) => {
        const f = await fixture(explicitPlan);
        const before = await readDays(f);
        const planned = (await readRecord(f))?.plannedSessions;
        const ctx = await caregiver(f);
        const insert = { action: "insert", serviceDate: targetDate, confirm: false } as const;
        const preview = await entry.missingSession(ctx, insert);
        expect(preview).toMatchObject({ sessionIndex: 7, moves, requiresHolidayConfirmation: false });
        expect(await readDays(f)).toEqual(before);
        const commit = { ...insert, confirm: true, fingerprint: preview.fingerprint };
        await expect(entry.missingSession(ctx, commit)).resolves.toMatchObject({ insertionMarker: "1" });
        await expect(entry.missingSession(ctx, commit)).rejects.toMatchObject({ status: 409 });
        const context = await entry.getContext(ctx);
        expect(context.sessions[6]).toMatchObject({ insertedBlank: true, canRemoveBlank: true });
        const version = context.sessions[6]!.rowVersion;
        await expect(entry.deleteSession(ctx, 7, "1", version)).rejects.toMatchObject({ status: 409 });
        const undo = { ...insert, action: "undo" } as const;
        const removal = await entry.missingSession(ctx, undo, "1", version);
        expect(removal.moves).toEqual(moves.map(({ from, to, serviceDate }) => ({ from: to, to: from, serviceDate })));
        await expect(entry.missingSession(ctx, { ...undo, confirm: true, fingerprint: removal.fingerprint }, "1", version))
            .resolves.toMatchObject({ insertionMarker: "2" });
        const stable = (day: typeof before[number]) => ({ ...day, updatedAt: undefined });
        expect((await readDays(f)).map(stable)).toEqual(before.map(stable));
        expect((await readRecord(f))?.plannedSessions).toEqual(planned);
        expect(await readAudit(f)).toHaveLength(2);
    });

    it.each([false, true])("preserves rows, keys, signatures and the original link (explicit plan: %s)", async (explicitPlan) => {
        const f = await fixture(explicitPlan);
        const before = await readDays(f);
        const beforeCase = await readRecord(f);
        const editHistory = await prisma.service_record_day_edit_log.create({
            data: {
                ...f.caseScope, serviceRecordDayId: before[6]!.id, caseSessionIndex: 7,
                employeeId: f.employee.id, employeeNameSnapshot: f.employee.name,
                before: { serviceDate: dates[6]!, notes: "Before edit" },
                after: { serviceDate: dates[6]!, notes: before[6]!.notes },
            },
        });
        const originalContext = await caregiver(f);
        const offered = await options(f).expect(200);
        expect(offered.body).toMatchObject({
            caseId: f.record.id, expectedVersion: originalVersion, totalSessions: 40, history: [],
        });
        expect(offered.body.eligibleDates).toContain(targetDate);
        expect(offered.body.sessions).toHaveLength(12);
        const fingerprint = await preview(f);
        expect(await readDays(f)).toEqual(before);
        expect(await readRecord(f)).toEqual(beforeCase);
        expect(await readAudit(f)).toEqual([]);
        await post(f, body(true, fingerprint)).expect(200, {
            caseId: f.record.id, serviceDate: targetDate, sessionIndex: 7, moves, fingerprint,
        });
        const rows = await readDays(f);
        expect(rows).toHaveLength(13);
        expect(rows.slice(0, 6)).toEqual(before.slice(0, 6));
        for (let index = 6; index < before.length; index++) {
            const previous = before[index]!;
            expect(rows[index + 1]).toEqual({
                ...previous, updatedAt: expect.any(Date), caseSessionIndex: index + 2, sessionIndex: index + 2,
            });
        }
        const inserted = rows[6]!;
        expect(inserted).toMatchObject({
            caseSessionIndex: 7, sessionIndex: 7, serviceDate: new Date(targetDate), answers: {},
            locked: false, momApproval: null, clientSignature: null, clientSignedAt: null,
            submittedAt: null, notes: null, etcService: null, paymentConfirmed: false,
            scheduleId: f.schedule.id, employeeId: f.employee.id,
        });
        const record = await readRecord(f);
        expect(record).toMatchObject({ version: originalVersion + 1, requiredSessionCount: 40, startDate, endDate });
        if (explicitPlan) {
            expect(record.plannedSessions).toMatchObject([
                ...f.plannedDates.slice(0, 6).map((serviceDate) => ({ serviceDate })), { serviceDate: targetDate },
                ...f.plannedDates.slice(6, -1).map((serviceDate) => ({ serviceDate })),
            ]);
        } else expect(record.plannedSessions).toBeNull();
        expect(await prisma.service_record_day_edit_log.findUnique({ where: { id: editHistory.id } })).toEqual(editHistory);
        expect(await prisma.service_record_token.findUnique({ where: { id: f.token.id } })).toEqual(f.token);
        expect(await caregiver(f)).toEqual(originalContext);
        const [event] = await readAudit(f);
        expect(event).toMatchObject({
            actorUserId: f.actorUserId, outcome: "success", afterPayload: { serviceDate: targetDate, sessionIndex: 7, moves },
        });
        const history = await options(f).expect(200);
        expect(history.body.history).toEqual([{
            id: event!.id, createdAt: event!.createdAt.toISOString(), actorName: "Task 4 Test Admin",
            serviceDate: targetDate, sessionIndex: 7, moves,
        }]);
        expect(history.body.eligibleDates).not.toContain(targetDate);
        expect(history.body.sessions[6]).toEqual({ sessionIndex: 7, serviceDate: targetDate, locked: false });
        await post(f, body(true, fingerprint)).expect(409);
        await post(f, { ...body(false), expectedVersion: originalVersion + 1 }).expect(409);
        expect(await readAudit(f)).toHaveLength(1);

        await entry.upsertSession(originalContext, 7, {
            serviceDate: targetDate, momApproval: "approved", clientSignature: syntheticSignature,
        }, true, "1");
        const seventh = (await readDays(f))[6];
        expect(seventh).toMatchObject({ id: inserted.id, locked: true, clientSignature: syntheticSignature, submittedAt: expect.any(Date) });
        await entry.upsertSession(originalContext, 14, { serviceDate: "2026-12-24" }, false, "1");
        expect((await readDays(f))[13]).toMatchObject({ caseSessionIndex: 14, locked: false, serviceDate: new Date("2026-12-24") });
    }, 30_000);

    it("rejects malformed, cross-branch and non-manager requests", async () => {
        const f = await fixture();
        const foreign = await fixture();
        await options(f, foreign.auth).expect(404);
        await request(app.getHttpServer()).post(f.path).set("authorization", foreign.auth).send(body(false)).expect(404);
        await prisma.user_branch.updateMany({
            where: { branchId: foreign.branch.id, userId: foreign.actorUserId }, data: { role: "user" },
        });
        await options(foreign).expect(403);
        await post(foreign, body(false)).expect(403);
        await post(f, { ...body(false), serviceDate: "2026-02-30" }).expect(400);
        await post(f, { ...body(false), actorUserId: foreign.actorUserId }).expect(400);
        await post(f, body(true)).expect(400);
        expect(await readAudit(f)).toEqual([]);
    });

    it("blocks case #6 occupying schedule key #7 while preserving that prefix", async () => {
        const f = await fixture();
        await prisma.$transaction(async (tx) => {
            for (const [index, sessionIndex] of [[7, 41], [6, 7], [7, 6]]) {
                await tx.service_record_day.update({
                    where: { serviceRecordCaseId_caseSessionIndex: { serviceRecordCaseId: f.record.id, caseSessionIndex: index! } },
                    data: { sessionIndex },
                });
            }
        });
        const before = await readDays(f);
        const response = await options(f).expect(200);
        expect(response.body.eligibleDates).not.toContain(targetDate);
        await post(f, body(false)).expect(409);
        await post(f, body(true, "a".repeat(64))).expect(409);
        expect(await readDays(f)).toEqual(before);
        expect(await readAudit(f)).toEqual([]);
    });

    it("blocks an insertion that would make an existing caregiver draft unsavable", async () => {
        const f = await fixture();
        const ctx = await caregiver(f);
        const fingerprint = await preview(f);
        const original = await readDays(f);
        await prisma.$transaction(async (tx) => {
            await tx.service_record_day.update({ where: { id: original[7]!.id }, data: { sessionIndex: 30 } });
            await tx.service_record_day.update({ where: { id: original[5]!.id }, data: { sessionIndex: 8 } });
            await tx.service_record_day.update({ where: { id: original[6]!.id }, data: {
                sessionIndex: 20, locked: false, submittedAt: null, momApproval: null,
                clientSignature: null, clientSignedAt: null,
            } });
        });
        const before = await readDays(f);
        const record = await readRecord(f);
        const response = await options(f).expect(200);
        expect(response.body.eligibleDates).not.toContain(targetDate);
        await post(f, body(false)).expect(409);
        await post(f, body(true, fingerprint)).expect(409);
        expect(await readDays(f)).toEqual(before);
        expect(await readRecord(f)).toEqual(record);
        expect(await readAudit(f)).toEqual([]);

        const notes = "Still editable on the original caregiver link";
        await entry.upsertSession(ctx, 7, { serviceDate: dates[6]!, notes }, false);
        expect((await readDays(f))[6]).toMatchObject({
            id: before[6]!.id, caseSessionIndex: 7, sessionIndex: 7, locked: false, notes,
        });
    });

    it("blocks a prefix key collision when the second moved draft later opens", async () => {
        const f = await fixture();
        await addLaterDrafts(f, 13);
        const fingerprint = await preview(f, movesWithLaterDrafts);
        const prefix = (await readDays(f))[5]!;
        await prisma.service_record_day.update({ where: { id: prefix.id }, data: { sessionIndex: 15 } });
        const before = await readDays(f);
        const record = await readRecord(f);

        expect((await options(f).expect(200)).body.eligibleDates).not.toContain(targetDate);
        await post(f, body(false)).expect(409);
        await post(f, body(true, fingerprint)).expect(409);
        expect(await readDays(f)).toEqual(before);
        expect(await readRecord(f)).toEqual(record);
        expect(await readAudit(f)).toEqual([]);

        const ctx = await caregiver(f);
        await entry.upsertSession(ctx, 13, { ...lockedEdit(before[12]!, before[12]!.notes!), clientSignature: syntheticSignature }, true);
        await entry.upsertSession(ctx, 14, { serviceDate: laterDraftDates[1]!, notes: "Still editable" }, false);
        expect((await readDays(f)).slice(-2)).toMatchObject([
            { id: before[12]!.id, caseSessionIndex: 13, sessionIndex: 13, locked: true },
            { id: before[13]!.id, caseSessionIndex: 14, sessionIndex: 14, locked: false, notes: "Still editable" },
        ]);
    });

    it("lets the first moved draft release the second moved draft's write key", async () => {
        const f = await fixture();
        await addLaterDrafts(f, 14);
        const ctx = await caregiver(f);
        const before = await readDays(f);
        expect((await options(f).expect(200)).body.eligibleDates).toContain(targetDate);
        await post(f, body(true, await preview(f, movesWithLaterDrafts))).expect(200);
        const moved = (await readDays(f)).slice(-2);
        expect(moved).toMatchObject([
            { id: before[12]!.id, caseSessionIndex: 14, sessionIndex: 15, serviceDate: before[12]!.serviceDate, locked: false },
            { id: before[13]!.id, caseSessionIndex: 15, sessionIndex: 31, serviceDate: before[13]!.serviceDate, locked: false },
        ]);

        await entry.upsertSession(ctx, 14, { ...lockedEdit(moved[0]!, moved[0]!.notes!), clientSignature: syntheticSignature }, true, "1");
        await entry.upsertSession(ctx, 15, { serviceDate: laterDraftDates[1]!, notes: "Opened after #14" }, false, "1");
        expect((await readDays(f)).slice(-2)).toMatchObject([
            { id: moved[0]!.id, caseSessionIndex: 14, sessionIndex: 14, locked: true, clientSignature: syntheticSignature },
            { id: moved[1]!.id, caseSessionIndex: 15, sessionIndex: 15, locked: false, notes: "Opened after #14" },
        ]);
    });

    it("rejects transient collisions for legacy schedule keys 10, 9, 8 at case indices 7, 8, 9", async () => {
        const f = await fixture();
        const fingerprint = await preview(f);
        await prisma.$transaction(async (tx) => {
            for (const [index, sessionIndex] of [[10, 41], [7, 10], [9, 42], [8, 9], [9, 8], [10, 7]]) {
                await tx.service_record_day.update({
                    where: { serviceRecordCaseId_caseSessionIndex: { serviceRecordCaseId: f.record.id, caseSessionIndex: index! } },
                    data: { sessionIndex },
                });
            }
        });
        const before = await readDays(f);
        expect(before.slice(6, 9).map(({ sessionIndex }) => sessionIndex)).toEqual([10, 9, 8]);
        const finalKeys = [...before.slice(0, 6).map(({ sessionIndex }) => sessionIndex),
            7, ...before.slice(6).map(({ sessionIndex }) => sessionIndex + 1)];
        expect(new Set(finalKeys).size).toBe(13);
        const response = await options(f).expect(200);
        expect(response.body.eligibleDates).toEqual([]);
        await post(f, body(false)).expect(409);
        await post(f, body(true, fingerprint)).expect(409);
        expect(await readDays(f)).toEqual(before);
        expect((await readRecord(f)).version).toBe(originalVersion);
        expect(await readAudit(f)).toEqual([]);
    });

    it("rolls back earlier row moves when PostgreSQL rejects a unique key", async () => {
        const f = await fixture(true);
        const before = await readDays(f);
        const record = await readRecord(f);
        const fingerprint = await preview(f);
        const persist = repo.writeDaysAndPlan.bind(repo);
        jest.spyOn(repo, "writeDaysAndPlan").mockImplementationOnce((tx, scope, plan, formVersion) => {
            const updates = [...plan.updates];
            updates[1] = { ...updates[1]!, sessionIndex: updates[0]!.sessionIndex };
            return persist(tx, scope, { ...plan, updates }, formVersion);
        });
        const result = await post(f, body(true, fingerprint)).expect(409);
        expect(result.body).toMatchObject({ code: "REQUEST_CONFLICT" });
        expect(await readDays(f)).toEqual(before);
        expect(await readRecord(f)).toEqual(record);
        expect(await readAudit(f)).toEqual([]);
    });

    it("rolls back days, case changes and audit on a late failure", async () => {
        const f = await fixture(true);
        const before = await readDays(f);
        const record = await readRecord(f);
        const fingerprint = await preview(f);
        const append = audit.appendInTransaction.bind(audit);
        jest.spyOn(audit, "appendInTransaction").mockImplementationOnce(async (...args) => {
            await append(...args);
            throw new Error("synthetic rollback after audit write");
        });
        await post(f, body(true, fingerprint)).expect(500, { statusCode: 500, message: "Internal server error" });
        expect(await readDays(f)).toEqual(before);
        expect(await readRecord(f)).toEqual(record);
        expect(await readAudit(f)).toEqual([]);
    });

    it("rejects the preview if a caregiver content-only write wins first", async () => {
        const f = await fixture();
        const ctx = await caregiver(f);
        const fingerprint = await preview(f);
        const before = await readDays(f);
        const original = before[6]!;
        const edit = lockedEdit(original, "Caregiver saved first");
        await entry.upsertSession(ctx, 7, edit, true);
        const afterEdit = await readDays(f);
        expect(afterEdit).toEqual([
            ...before.slice(0, 6),
            { ...original, notes: edit.notes, updatedAt: expect.any(Date) },
            ...before.slice(7),
        ]);
        expect((await readRecord(f)).version).toBe(originalVersion);
        expect(await preview(f)).not.toBe(fingerprint);
        const staleConfirm = await post(f, body(true, fingerprint)).expect(409);
        expect(staleConfirm.body).toMatchObject({ code: "REQUEST_CONFLICT" });
        expect(await readDays(f)).toEqual(afterEdit);
        expect(await readAudit(f)).toEqual([]);
    });

    it("rejects a stale caregiver save and delete when insertion wins first", async () => {
        const f = await fixture();
        const ctx = await caregiver(f);
        const original = (await readDays(f))[6]!;
        const edit = lockedEdit(original, "Stale edit");
        const fingerprint = await preview(f);
        await post(f, body(true, fingerprint)).expect(200);
        const after = await readDays(f);
        const record = await readRecord(f);
        await expect(entry.upsertSession(ctx, 7, edit, true)).rejects.toMatchObject({ status: 409 });
        await expect(entry.deleteSession(ctx, 7)).rejects.toMatchObject({ status: 409 });
        expect(await readDays(f)).toEqual(after);
        expect(await readRecord(f)).toEqual(record);
        expect(await readAudit(f)).toHaveLength(1);
    });

    it("respects both admin draft start orders, including empty and versionless starts", async () => {
        const firstDraft = await fixture();
        const beforeDraft = await readDays(firstDraft);
        const previewBeforeDraft = await preview(firstDraft);
        await startDraft(firstDraft, { changes: {} }).expect(201);
        await post(firstDraft, body(true, previewBeforeDraft)).expect(409);
        expect(await activeDrafts(firstDraft)).toBe(1);
        expect(await readDays(firstDraft)).toEqual(beforeDraft);
        expect(await readAudit(firstDraft)).toEqual([]);

        const firstInsert = await fixture();
        const fingerprint = await preview(firstInsert);
        const locked = serviceRecordConfirmBarrier();
        const release = serviceRecordConfirmBarrier();
        const persist = repo.writeDaysAndPlan.bind(repo);
        jest.spyOn(repo, "writeDaysAndPlan").mockImplementationOnce(async (...args) => {
            locked.release();
            await release.entered;
            return persist(...args);
        });
        const inserting = post(firstInsert, body(true, fingerprint)).expect(200).then((value) => value);
        await Promise.race([locked.entered, inserting.then(() => { throw new Error("Expected insertion to hold the case lock"); })]);
        const staleStart = startDraft(firstInsert, { expectedSourceCaseVersion: originalVersion, changes: {} })
            .expect(409).then((value) => value);
        release.release();
        await Promise.all([inserting, staleStart]);
        expect(await activeDrafts(firstInsert)).toBe(0);
        await startDraft(firstInsert, { changes: {} }).expect(409);
        await startDraft(firstInsert, {}).expect(409);
        expect(await activeDrafts(firstInsert)).toBe(0);
        expect(await readAudit(firstInsert)).toHaveLength(1);
        await startDraft(firstInsert, { expectedSourceCaseVersion: originalVersion + 1, changes: {} }).expect(201);
        const fresh = await prisma.service_record_edit_draft.findFirstOrThrow({
            where: { ...firstInsert.caseScope, status: "ACTIVE" },
        });
        await startDraft(firstInsert, { expectedSourceCaseVersion: originalVersion, changes: {} }).expect(409);
        await startDraft(firstInsert, {}).expect(409);
        expect(await prisma.service_record_edit_draft.findUnique({ where: { id: fresh.id } })).toEqual(fresh);
    }, 30_000);

    it("keeps history newest first when two insertions use the same clock instant", async () => {
        const f = await fixture();
        await post(f, body(true, await preview(f))).expect(200);
        const second = { serviceDate: "2026-12-13", expectedVersion: originalVersion + 1, confirm: false };
        const next = await post(f, second).expect(200);
        await post(f, { ...second, confirm: true, fingerprint: next.body.fingerprint }).expect(200);
        const history = (await options(f).expect(200)).body.history;
        expect(history.map(({ serviceDate }: { serviceDate: string }) => serviceDate)).toEqual(["2026-12-13", targetDate]);
        expect(history[0].createdAt > history[1].createdAt).toBe(true);
        expect((await readRecord(f)).version).toBe(originalVersion + 2);
        expect(await readAudit(f)).toHaveLength(2);
    });

    it("refetches the admin badge at the moved index and keeps the prior edit history immutable", async () => {
        const f = await fixture(true);
        const row = { sessionIndex: 7, serviceDate: dates[6]!, notes: "previous note", answers: {} };
        const revision = await prisma.service_record_revision.create({
            data: {
                ...f.caseScope, revisionNumber: 1, confirmedByUserId: f.actorUserId, confirmedAt: new Date("2026-12-23T12:00:00Z"),
                payload: { sessions: [{ ...row, notes: "admin-edited note" }] }, beforeSnapshot: { sessions: [row] },
                plannedSessions: [], provenance: { sourceCaseVersion: 4 }, formVersionAtConfirm: 1,
            },
        });
        const readEditor = () => request(app.getHttpServer()).get(f.editorPath).set("authorization", f.auth);
        expect((await readEditor().expect(200)).body.adminEditConfirmedAtBySession)
            .toEqual([{ sessionIndex: 7, confirmedAt: revision.confirmedAt.toISOString() }]);
        await post(f, body(true, await preview(f))).expect(200);
        expect((await readEditor().expect(200)).body.adminEditConfirmedAtBySession)
            .toEqual([{ sessionIndex: 8, confirmedAt: revision.confirmedAt.toISOString() }]);
        expect(await prisma.service_record_revision.findUnique({ where: { id: revision.id } })).toEqual(revision);

        await prisma.service_record_case.update({
            where: { id: f.record.id }, data: { status: "DOCUMENTS_CREATED", finalizedAt: new Date() },
        });
        const closed = await options(f).expect(200);
        expect(closed.body.eligibleDates).toEqual([]);
        expect(closed.body.history).toHaveLength(1);
    }, 30_000);
});
