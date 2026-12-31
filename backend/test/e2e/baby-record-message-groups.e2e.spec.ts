import { createHash, randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { inspect, isDeepStrictEqual } from "node:util";

import { ExecutionContext, INestApplication, Logger } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { Prisma } from "@prisma/client";
import request from "supertest";

import { lockClientForScheduleWrite } from "application/policies/employee-schedule-invariants.policy";
import { AdminAuditEventWriter } from "application/services/admin-audit-event.service";
import { ClientService } from "application/services/client.service";
import { persistClientAllocation } from "application/services/client-allocation.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ServiceRecordLinkGroupService } from "application/services/service-record-link-group.service";
import { RECORD_LINK_GROUP_CHANGED } from "application/services/service-record-link-group-source";
import { ServiceRecordLinkBundleService } from "application/services/service-record-link-bundle.service";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { ServiceRecordTokenService } from "application/services/service-record-token.service";
import { SchedulerLeaseService } from "application/services/scheduler-lease.service";
import { SmsCarrierCheckService } from "application/services/sms-carrier-check.service";
import { SystemTemplateService } from "application/services/system-template.service";
import { SmsRetryService } from "application/services/sms-retry.service";
import { SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { SERVICE_RECORD_LINK_RULE_ID, SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY, getServiceRecordLinkScheduledFor, getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { SYSTEM_TEMPLATE_REGISTRY, SystemTemplateKey } from "domain/constants/system-template-registry";
import type { MessageTriggerJobPayload } from "domain/entities/message-trigger-job.entity";
import { defaultMessageAutomationPolicy } from "domain/entities/system-setting.entity";
import { MESSAGE_LOG_REPOSITORY, type IMessageLogRepository } from "domain/repositories/message-log.repository.interface";
import { ALIGO_SMS_API_PORT } from "domain/ports/aligo-sms-api.port";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { PrismaService } from "infrastructure/database/prisma.service";
import { PrismaExceptionFilter } from "infrastructure/filters/prisma-exception.filter";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { TenantAlsMiddleware } from "infrastructure/tenant/tenant-als.middleware";
import { TenantModule } from "infrastructure/tenant/tenant.module";
import { ClientModule } from "module/client.module";
import { EmployeeModule } from "module/employee.module";
import { EmployeeScheduleModule } from "module/employee-schedule.module";
import { MessageDeliveryModule } from "module/message-delivery.module";
import { SchedulerLeaseModule } from "module/scheduler-lease.module";

import { ScriptedAligoStub } from "./helpers/scripted-aligo.stub";

function assertTestTarget() {
    const boundExpiryDatabase = "postgresql://bjj_revision_test@127.0.0.1:62295/throwaway_baby_bound_expiry";
    const urls = ["throwaway_baby_send_work", "throwaway_baby_send_verify", "throwaway_baby_signed_binding"]
        .map(name => `postgresql://bjj_revision_test@127.0.0.1:62295/${name}`);
    const url = process.env["DATABASE_URL"];
    const allowed = url === boundExpiryDatabase
        ? process.env["SCHEDULERS_ENABLED"] === "false" && process.env["DOCUMENT_JOBS_WORKER"] === "false"
        : url !== undefined && urls.includes(url);
    if (!allowed || process.env["DIRECT_URL"] !== url
        || process.env["NODE_ENV"] !== "test" || process.env["E2E_VENDOR_STUBS"] !== "1") {
        throw new Error("Message-group fixtures require equal URLs for the approved loopback PostgreSQL work or verify clone and vendor stubs");
    }
}

function dateAt(days: number) {
    return new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

const key = SystemTemplateKey.SERVICE_RECORD_LINK;
const defaultTemplate = SYSTEM_TEMPLATE_REGISTRY[key].defaultContent;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const rawLinks = (message: string): string[] => message.match(/https?:\/\/[^\s]+\/service-record\/efl_[A-Za-z0-9_-]+/g) ?? [];

interface Member {
    caseId: string;
    babyId: string;
    assignmentVersion: number;
    activeRank: number;
    preparedLinkToken: string;
    serviceRecordUrl: string;
}

describe("baby record message groups over real Nest and PostgreSQL", () => {
    jest.setTimeout(45_000);
    const stub = new ScriptedAligoStub();
    let app: INestApplication;
    let db: PrismaService;
    let branchId: string;
    let ownerId: string;
    let staff: number[];
    let trigger: MessageTriggerService;
    let linkService: ServiceRecordLinkService;
    let logs: IMessageLogRepository;
    let priorTemplate: string | undefined;
    let householdIndex = 500;
    let priceIds: number[] = [];
    let phoneBase = randomInt(10_000_000, 99_990_000);
    const phone = (index: number) => `010${phoneBase + index + 1}`;
    const formattedPhone = (index: number) => phone(index).replace(/^(\d{3})(\d{4})(\d{4})$/, "$1-$2-$3");
    const calls = () => stub.sendCalls.filter(call => staff.some((_employeeId, index) => call.receiver === phone(index)));

    beforeAll(async () => {
        assertTestTarget();
        const module = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
                TenantModule, ClientModule, EmployeeModule, EmployeeScheduleModule, MessageDeliveryModule, SchedulerLeaseModule,
            ],
        }).overrideGuard(JwtGuard).useValue({
            canActivate(context: ExecutionContext) {
                const req = context.switchToHttp().getRequest();
                const branchUserId = req.headers["x-test-branch-user"];
                req.user = {
                    branchId: req.headers["x-test-branch"] ?? branchId,
                    userId: branchUserId ?? ownerId,
                    role: branchUserId ? "user" : "owner",
                };
                return true;
            },
        }).overrideProvider(ALIGO_SMS_API_PORT).useValue(stub).compile();
        app = module.createNestApplication({ logger: false });
        const tenantMiddleware = app.get(TenantAlsMiddleware);
        app.use(tenantMiddleware.use.bind(tenantMiddleware));
        app.useGlobalPipes(new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        app.useGlobalFilters(new PrismaExceptionFilter());
        await app.init();
        db = app.get(PrismaService);
        trigger = app.get(MessageTriggerService);
        linkService = app.get(ServiceRecordLinkService);
        logs = app.get(MESSAGE_LOG_REPOSITORY);
        const requiredPrices = ["B가②형", "C가①형", "D가②형"];
        const existing = await db.voucher_price_info.findMany({
            where: { year: 2026, duration: 31999, type: { in: requiredPrices } }, select: { type: true },
        });
        const missing = requiredPrices.filter(type => !existing.some(row => row.type === type));
        const { _max } = await db.voucher_price_info.aggregate({ _max: { id: true } });
        if (missing.length) priceIds = (await db.voucher_price_info.createManyAndReturn({
            data: missing.map((type, index) => ({
                id: (_max.id ?? 0) + index + 1, year: 2026, type, duration: 31999,
                fullPrice: "1400000", grant: "1000000", actualPrice: "400000",
            })), select: { id: true },
        })).map(row => row.id);
        ownerId = (await db.user.create({ data: { role: "owner", name: "QA-Group operator" } })).id;
        priorTemplate = (await db.system_template.findUnique({ where: { templateKey: key } }))?.content;
        await db.system_template.upsert({ where: { templateKey: key }, update: { content: defaultTemplate }, create: { templateKey: key, content: defaultTemplate } });
    });

    beforeEach(async () => {
        stub.clearScripts();
        stub.sendCalls.length = 0;
        phoneBase += 10;
        branchId = (await db.branch.create({
            data: { name: "QA-Baby group messages", slug: `qa-send-${randomUUID()}`, smsSenderApprovalStatus: "approved" },
        })).id;
        staff = [];
        for (let index = 0; index < 4; index++) {
            staff.push((await db.employee.create({
                data: { branchId, name: `QA-Caregiver ${index + 1}`, phone: phone(index),
                    grade: "스탠다드", openToNextWork: true, smsAutomationEnabled: true },
            })).id);
        }
        await trigger.ensureDefaultRulesForBranch(branchId);
    });

    afterAll(async () => {
        if (db && priceIds.length) await db.voucher_price_info.deleteMany({ where: { id: { in: priceIds } } });
        if (db && priorTemplate !== undefined) {
            await db.system_template.update({ where: { templateKey: key }, data: { content: priorTemplate } });
        }
        await app?.close();
    });

    const http = () => request(app.getHttpServer());
    // This legacy family has different counts per case and cannot get a decision key.
    const extendClientInternally = (clientId: number, endDate: string) =>
        app.get(ClientService).update(branchId, clientId, { endDate });
    const postLink = (scheduleId: number, operation: string, body: object) =>
        http().post(`/admin/service-records/schedules/${scheduleId}/${operation}-link`).send(body);
    const getJobs = (clientId: number) => db.message_trigger_job.findMany({
        where: { branchId, clientId, ruleId: SERVICE_RECORD_LINK_RULE_ID },
        include: { recordMembers: { orderBy: { serviceRecordCaseId: "asc" } } },
        orderBy: [{ recipientEmployeeId: "asc" }, { createdAt: "asc" }],
    });
    const getLogs = (jobId: string) => db.message_log.findMany({ where: { branchId, triggerJobId: jobId }, orderBy: { id: "asc" } });
    const dispatch = (id: string) => trigger.dispatchPendingJobNow(id, { expectedBranchId: branchId });
    const requestIdsOf = (job: { payload: unknown }) =>
        (job.payload as MessageTriggerJobPayload).recordLinkGroup?.requestIds ?? [];
    const getAdoptionAudits = (caseId: string) => db.admin_audit_event.findMany({
        where: { action: "service_record.legacy_case_adopt", targetId: caseId },
        select: {
            branchId: true, tenantId: true, actorUserId: true, actorGlobalRole: true, actorBranchRole: true,
            targetType: true, beforePayload: true, afterPayload: true, outcome: true, reason: true,
        },
    });

    async function createBranchUser(role: "manager" | "user") {
        const { id } = await db.user.create({ data: { name: `QA-Binding ${role}`, role: "user" } });
        await db.user_branch.create({ data: { branchId, userId: id, role } });
        return id;
    }

    async function signedLegacyFamily() {
        const [primaryEmployeeId, secondaryEmployeeId] = staff as [number, number];
        const startDate = new Date(dateAt(-6));
        const endDate = new Date(dateAt(14));
        const client = await db.client.create({ data: {
            branchId, name: "QA-Signed legacy household", serviceStatus: "active", voucherClient: true,
            type: "C-가-1형", startDate, endDate, bookingConfirmedAt: startDate, duration: 10,
            allowSaturdayService: true, allowSundayService: true, allowHolidayService: true,
        } });
        const scope = { branchId, clientId: client.id };
        const schedule = await db.employee_schedule.create({ data: {
            ...scope, primaryEmployeeId, secondaryEmployeeId, workAddress: "", startDate, endDate,
        } });
        const record = await db.service_record_case.create({ data: {
            ...scope, status: "IN_PROGRESS", startDate, endDate, requiredSessionCount: 10,
        } });
        const caseScope = { branchId, scheduleId: schedule.id, serviceRecordCaseId: record.id };
        await db.service_record_assignment.create({ data: {
            ...caseScope, employeeId: primaryEmployeeId, employeeNameSnapshot: "QA-Primary caregiver",
            employeePhoneSnapshot: phone(0), startDate, endDate,
        } });
        const days = await db.service_record_day.createManyAndReturn({ data: [1, 2].map(index => ({
            ...caseScope, employeeId: primaryEmployeeId, sessionIndex: index, caseSessionIndex: index,
            serviceDate: new Date(dateAt(index - 7)), notes: `QA-Signed session ${index}`,
            locked: true, momApproval: "approved", clientSignature: "data:image/png;base64,aGVsbG8=",
            clientSignedAt: new Date(), submittedAt: new Date(),
        })) });
        const document = await db.eformsign_doc.create({ data: {
            ...scope, serviceRecordCaseId: record.id, employeeScheduleId: schedule.id,
            documentKind: "service_record_snapshot", documentId: `qa-snapshot-${randomUUID()}`,
            createdDate: startDate, updatedDate: startDate, expiredDate: endDate, statusType: "completed",
            statusDetail: "", stepType: "", stepIndex: "", stepName: "", stepRecipientType: "",
            stepRecipientName: "", stepRecipientSms: "",
        } });
        const tokens = app.get(ServiceRecordTokenService);
        const { linkToken } = await tokens.issueLink({
            ...caseScope, employeeId: primaryEmployeeId, expectedPhone: phone(0),
            // Deliberately shorter than the client period to detect extension by lifecycle sync.
            expiresAt: new Date(Date.now() + 3_600_000),
        });
        const token = await db.service_record_token.findUniqueOrThrow({ where: { branchId, linkTokenHash: linkToken } });
        const log = await db.message_log.create({ data: {
            ...scope, provider: "aligo_sms", templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY, receiver: phone(0),
            messageBody: `https://example.test/service-record/${linkToken}`, status: "sent",
            providerAcceptanceState: "accepted", providerAcceptedAt: new Date(),
            variables: { scheduleId: String(schedule.id), scheduleIncarnationId: schedule.incarnationId, employeeId: String(primaryEmployeeId) },
        } });
        const { body: projection } = await http().get(`/clients/${client.id}`).expect(200);
        const save = {
            expectedAllocationVersion: projection.allocationVersion, fetalType: "SEVERE_TWINS", babyCount: 2,
            voucherIssuanceYear: 2026, providers: [{ slot: 0, employeeId: primaryEmployeeId }, { slot: 1, employeeId: secondaryEmployeeId }],
            babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 1 }],
            legacyRecordBinding: { caseId: record.id, babyOrdinal: 1 },
        };
        return { scope, schedule, record, token, log, days, document, save, linkToken };
    }

    const legacyStatus = (link: string) => http().get(`/service-record/link/${encodeURIComponent(link)}`);
    const legacyChallenge = (link: string, recipient = phone(0)) =>
        http().post("/service-record/verify").send({ linkToken: link, phone: recipient });
    const caregiverContext = (session: string) => http().get("/service-record/context").auth(session, { type: "bearer" });

    it("binds the signed original on first allocation and queues only the independent sibling link", async () => {
        const f = await signedLegacyFamily();
        await legacyStatus(f.linkToken).expect(200, { valid: true });
        const { body: originalAccess } = await legacyChallenge(f.linkToken).expect(201);
        expect(originalAccess.ok).toBe(true);
        const { body: before } = await caregiverContext(originalAccess.accessToken).expect(200);
        expect(before.babyId).toBeNull();
        expect(before.sessions).toHaveLength(2);
        const tokenWhere = { id: f.token.id, branchId };
        const verifiedToken = await db.service_record_token.findUniqueOrThrow({ where: tokenWhere });
        const unscoped = await db.service_record_token.create({ data: {
            branchId, scheduleId: f.schedule.id, employeeId: staff[0]!, linkTokenHash: `efl_${randomUUID()}`,
            expectedPhoneHash: digest(phone(0)), expiresAt: f.token.expiresAt,
        } });
        const { body: unscopedAccess } = await legacyChallenge(unscoped.linkTokenHash).expect(201);
        expect(unscopedAccess.ok).toBe(true);

        const managerId = await createBranchUser("manager");
        const memberId = await createBranchUser("user");
        const patch = (actor = managerId) => http().patch(`/clients/${f.scope.clientId}`)
            .set("x-test-branch-user", actor).send(f.save);
        await patch(memberId).expect(403);
        expect(await getAdoptionAudits(f.record.id)).toEqual([]);
        expect(await db.client_baby.count({ where: f.scope })).toBe(0);
        await Promise.all([patch().expect(200), patch().expect(200)]);
        const records = await db.service_record_case.findMany({ where: f.scope, include: { baby: true } });
        const original = records.find(record => record.id === f.record.id);
        const sibling = records.find(record => record.id !== f.record.id);
        expect(records).toHaveLength(2);
        expect(original?.baby?.ordinal).toBe(1);
        expect(sibling?.baby?.ordinal).toBe(2);
        const audits = await getAdoptionAudits(f.record.id);
        expect(audits).toEqual([{
            branchId, tenantId: branchId, actorUserId: managerId, actorGlobalRole: "user", actorBranchRole: "manager",
            targetType: "service_record_case", beforePayload: null, afterPayload: { clientId: f.scope.clientId, babyId: original?.babyId },
            outcome: "success", reason: null,
        }]);
        expect(await db.service_record_day.findMany({ where: { branchId, serviceRecordCaseId: f.record.id }, orderBy: { sessionIndex: "asc" } }))
            .toEqual(f.days.sort((a, b) => a.sessionIndex - b.sessionIndex));
        expect(await db.eformsign_doc.findUniqueOrThrow({ where: { branchId, id: f.document.id } })).toEqual(f.document);
        expect(await db.service_record_token.findUniqueOrThrow({ where: tokenWhere })).toEqual(verifiedToken);
        expect(await db.service_record_token.findUniqueOrThrow({ where: { branchId, id: unscoped.id } }))
            .toMatchObject({ active: false, revokedAt: expect.any(Date), accessTokenHash: null });
        await caregiverContext(unscopedAccess.accessToken).expect(401);

        // Ordinary scheduling may admit the second caregiver but the accepted first
        // occurrence prevents a replacement. No carrier is called by this test.
        await linkService.scheduleForServiceStart(f.schedule.id);
        const jobs = (await getJobs(f.scope.clientId)).filter(job => job.status === "pending");
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({ recipientEmployeeId: staff[1], recordMembers: [{ serviceRecordCaseId: sibling?.id }] });
        expect(calls()).toHaveLength(0);
        await app.get(ServiceRecordLifecycleService).ensureAllForClient(f.scope.clientId);
        expect(await db.service_record_token.findUniqueOrThrow({ where: tokenWhere })).toEqual(verifiedToken);
        await patch().expect(200);
        expect(await getAdoptionAudits(f.record.id)).toEqual(audits);
        expect(await getJobs(f.scope.clientId)).toEqual(jobs);
        expect(calls()).toHaveLength(0);
        await legacyStatus(f.linkToken).expect(200, { valid: true });
        const { body: after } = await caregiverContext(originalAccess.accessToken).expect(200);
        expect(after).toMatchObject({ babyId: original?.babyId, babyRank: 1, babyCount: 2, sessions: before.sessions });
        const second = await db.service_record_token.findFirstOrThrow({
            where: { branchId, scheduleId: f.schedule.id, serviceRecordCaseId: sibling!.id, employeeId: staff[1]!, active: true },
        });
        expect((await legacyChallenge(second.linkTokenHash).expect(201)).body.ok).toBe(false);
        const { body: secondAccess } = await legacyChallenge(second.linkTokenHash, phone(1)).expect(201);
        expect(secondAccess.ok).toBe(true);
        const { body: secondContext } = await caregiverContext(secondAccess.accessToken).expect(200);
        expect(secondContext).toMatchObject({ babyId: sibling?.babyId, babyRank: 2, sessions: [] });
        const draft = { serviceDate: dateAt(-4), notes: "QA-First only" };
        await http().put("/service-record/sessions/3").auth(originalAccess.accessToken, { type: "bearer" })
            .send({ ...draft, serviceRecordCaseId: sibling?.id }).expect(400);
        await http().put("/service-record/sessions/3").auth(originalAccess.accessToken, { type: "bearer" }).send(draft).expect(200);
        expect(await db.service_record_day.count({ where: { branchId, serviceRecordCaseId: sibling?.id } })).toBe(0);
        expect(await db.service_record_day.count({ where: { branchId, serviceRecordCaseId: f.record.id } })).toBe(3);
        expect((await legacyChallenge(f.linkToken).expect(201)).body.ok).toBe(true);
    });

    it("extends the retained primary link and verified session only when the customer period grows", async () => {
        const f = await signedLegacyFamily();
        const { body: access } = await legacyChallenge(f.linkToken).expect(201);
        expect(access.ok).toBe(true);
        const where = { branchId, id: f.token.id };
        const verified = await db.service_record_token.findUniqueOrThrow({ where });
        const path = `/clients/${f.scope.clientId}`;
        await http().patch(path).send(f.save).expect(200);
        await http().patch(path).send({ endDate: dateAt(14) }).expect(200);
        expect(isDeepStrictEqual(await db.service_record_token.findUniqueOrThrow({ where }), verified)).toBe(true);

        const endDate = dateAt(21);
        const clientEnd = () => db.client.findUniqueOrThrow({
            where: { id: f.scope.clientId, branchId }, select: { endDate: true },
        });
        const beforeExtension = await clientEnd();
        const { body: conflict } = await http().patch(path).send({ endDate }).expect(409);
        expect(conflict).toMatchObject({ code: "CLIENT_END_DATE_CHANGE_DECISION_REQUIRED" });
        expect(await clientEnd()).toEqual(beforeExtension);

        await extendClientInternally(f.scope.clientId, endDate);
        const record = await db.service_record_case.findUniqueOrThrow({ where: { branchId, id: f.record.id } });
        expect(record.endDate).toEqual(new Date(endDate));
        const { expiresAt, ...renewed } = await db.service_record_token.findUniqueOrThrow({ where });
        expect(expiresAt).toEqual(getServiceRecordTokenExpiresAt(new Date(endDate)));
        expect(isDeepStrictEqual({ ...renewed, expiresAt: verified.expiresAt }, verified)).toBe(true);
        expect(await db.service_record_day.findMany({
            where: { branchId, serviceRecordCaseId: f.record.id }, orderBy: { sessionIndex: "asc" },
        })).toEqual(f.days.sort((a, b) => a.sessionIndex - b.sessionIndex));

        const clock = jest.spyOn(Date, "now").mockReturnValue(verified.expiresAt.getTime() + 1);
        try {
            await legacyStatus(f.linkToken).expect(200, { valid: true });
            const { body: context } = await caregiverContext(access.accessToken).expect(200);
            expect(context.babyId).toBe(record.babyId);
        } finally {
            clock.mockRestore();
        }
        await linkService.scheduleForServiceStart(f.schedule.id);
        const jobs = await getJobs(f.scope.clientId);
        expect(jobs.map(job => job.recipientEmployeeId)).toEqual([staff[1]]);
        expect(calls()).toHaveLength(0);

        const laterExpiry = getServiceRecordTokenExpiresAt(new Date(dateAt(28)));
        await db.service_record_token.update({ where, data: { expiresAt: laterExpiry } });
        await extendClientInternally(f.scope.clientId, dateAt(22));
        expect((await db.service_record_token.findUniqueOrThrow({ where })).expiresAt).toEqual(laterExpiry);
    });

    it("keeps an expired retained primary link of an open record valid until the record is complete", async () => {
        const f = await signedLegacyFamily();
        const path = `/clients/${f.scope.clientId}`;
        await http().patch(path).send(f.save).expect(200);
        const where = { branchId, id: f.token.id };
        const expired = await db.service_record_token.update({ where, data: { expiresAt: new Date(0) } });
        await extendClientInternally(f.scope.clientId, dateAt(21));
        expect(isDeepStrictEqual(await db.service_record_token.findUniqueOrThrow({ where }), expired)).toBe(true);
        await legacyStatus(f.linkToken).expect(200, { valid: true });

        // The same link and family: only the record it points to becomes complete.
        await db.service_record_case.update({ where: { branchId, id: f.record.id }, data: { completedAt: new Date() } });
        await legacyStatus(f.linkToken).expect(200, { valid: false, reason: "unavailable" });
    });

    it.each([
        ["revoked", { revokedAt: new Date() }],
        ["inactive", { active: false }],
    ] as const)(
        "does not revive an %s retained primary link after a customer extension",
        async (_state, data) => {
            const f = await signedLegacyFamily();
            const path = `/clients/${f.scope.clientId}`;
            await http().patch(path).send(f.save).expect(200);
            const where = { branchId, id: f.token.id };
            const invalid = await db.service_record_token.update({ where, data });
            await extendClientInternally(f.scope.clientId, dateAt(21));
            expect(isDeepStrictEqual(await db.service_record_token.findUniqueOrThrow({ where }), invalid)).toBe(true);
            await legacyStatus(f.linkToken).expect(200, { valid: false, reason: "unavailable" });
        },
    );

    it("keeps old scalar expiry unchanged for an unrelated caregiver on the bound case", async () => {
        const f = await signedLegacyFamily();
        const path = `/clients/${f.scope.clientId}`;
        await http().patch(path).send(f.save).expect(200);
        const where = { branchId, id: f.token.id };
        const unrelated = await db.service_record_token.update({
            where, data: { employeeId: staff[2], expectedPhoneHash: digest(phone(2)) },
        });
        await extendClientInternally(f.scope.clientId, dateAt(21));
        expect(isDeepStrictEqual(await db.service_record_token.findUniqueOrThrow({ where }), unrelated)).toBe(true);
        await legacyStatus(f.linkToken).expect(200, { valid: false, reason: "unavailable" });
    });

    it("keeps a locked challenge locked when binding its original case", async () => {
        const f = await signedLegacyFamily();
        const locked = await db.service_record_token.update({
            where: { branchId, id: f.token.id }, data: { failedAttempts: 5, lockedAt: new Date(), challengeWindowStartedAt: new Date() },
        });
        await http().patch(`/clients/${f.scope.clientId}`).send(f.save).expect(200);
        expect(await db.service_record_token.findUniqueOrThrow({ where: { branchId, id: f.token.id } })).toEqual(locked);
        expect((await legacyChallenge(f.linkToken).expect(201)).body.ok).toBe(false);
    });

    it("rolls back the bound case and credential revocations if sibling creation fails", async () => {
        const f = await signedLegacyFamily();
        const unscoped = await db.service_record_token.create({ data: {
            branchId, scheduleId: f.schedule.id, employeeId: staff[0]!, linkTokenHash: `efl_${randomUUID()}`,
            expectedPhoneHash: digest(phone(0)), expiresAt: f.token.expiresAt,
        } });
        const failSibling = jest.spyOn(ServiceRecordLifecycleService.prototype, "ensureAllForClient")
            .mockRejectedValueOnce(new Error("Synthetic sibling failure"));
        const appendAudit = jest.spyOn(AdminAuditEventWriter.prototype, "appendInTransaction");
        try {
            await http().patch(`/clients/${f.scope.clientId}`).send(f.save).expect(500);
            expect(failSibling).toHaveBeenCalledTimes(1);
            expect(appendAudit).toHaveBeenCalledTimes(1);
            expect(appendAudit.mock.calls[0]?.[0]).toBe(failSibling.mock.calls[0]?.[1]);
        } finally {
            appendAudit.mockRestore();
            failSibling.mockRestore();
        }
        expect(await getAdoptionAudits(f.record.id)).toEqual([]);
        expect(await db.service_record_case.findMany({ where: f.scope })).toEqual([f.record]);
        expect(await db.client_baby.count({ where: f.scope })).toBe(0);
        expect(await getJobs(f.scope.clientId)).toEqual([]);
        await legacyStatus(f.linkToken).expect(200, { valid: true });
        await legacyStatus(unscoped.linkTokenHash).expect(200, { valid: true });
    });

    it("keeps the default fail-closed behavior when the administrator supplies no binding", async () => {
        const f = await signedLegacyFamily();
        const ordinarySave = { ...f.save, legacyRecordBinding: undefined };
        await http().patch(`/clients/${f.scope.clientId}`).send(ordinarySave).expect(200);
        expect(await getAdoptionAudits(f.record.id)).toEqual([]);
        expect(await db.service_record_case.findMany({ where: f.scope })).toEqual([f.record]);
        expect(await db.client_baby.count({ where: { ...f.scope, active: true } })).toBe(2);
        await legacyStatus(f.linkToken).expect(200, { valid: false, reason: "unavailable" });
        expect(calls()).toHaveLength(0);
    });

    it.each(["scope", "owner", "schedule", "schedule-period", "stale", "expired", "revoked", "unscoped", "phone", "unproven"] as const)(
        "rejects a %s claim without changing the household or credentials",
        async invalid => {
            const f = await signedLegacyFamily();
            const where = { branchId, id: f.token.id };
            if (invalid === "scope") {
                const other = await db.branch.create({ data: { name: "QA-Foreign", slug: randomUUID() } });
                const foreign = await db.service_record_case.create({ data: { branchId: other.id } });
                f.save.legacyRecordBinding.caseId = foreign.id;
            } else if (invalid === "owner") f.save.legacyRecordBinding.babyOrdinal = 2;
            else if (invalid === "schedule") f.save.providers[0]!.employeeId = staff[2]!;
            else if (invalid === "schedule-period") {
                await db.employee_schedule.update({
                    where: { branchId, id: f.schedule.id }, data: { startDate: new Date(dateAt(-7)) },
                });
            }
            else if (invalid === "stale") f.save.expectedAllocationVersion = "outdated";
            else if (invalid === "expired") await db.service_record_token.update({ where, data: { expiresAt: new Date(0) } });
            else if (invalid === "revoked") await db.service_record_token.update({ where, data: { active: false, revokedAt: new Date() } });
            else if (invalid === "unscoped") await db.service_record_token.update({ where, data: { serviceRecordCaseId: null } });
            else if (invalid === "phone") await db.employee.update({ where: { branchId, id: staff[0] }, data: { phone: phone(3) } });
            else await db.message_log.update({ where: { branchId, id: f.log.id }, data: { providerAcceptedAt: null, providerAcceptanceState: "legacy" } });
            const currentToken = await db.service_record_token.findUniqueOrThrow({ where });
            const response = await http().patch(`/clients/${f.scope.clientId}`).send(f.save).expect(409);
            expect(response.body).toMatchObject({ code: "REQUEST_CONFLICT", outcome: "NOT_APPLIED" });
            expect(response.body.errors[0].pointer)
                .toBe(invalid === "stale" || invalid === "schedule-period" ? "/expectedAllocationVersion" : "/legacyRecordBinding");
            expect(await db.client_baby.count({ where: f.scope })).toBe(0);
            expect(await db.service_record_baby_assignment.count({ where: f.scope })).toBe(0);
            expect(await db.service_record_case.findMany({ where: f.scope })).toEqual([f.record]);
            expect(await db.service_record_token.findUniqueOrThrow({ where })).toEqual(currentToken);
            expect(await getJobs(f.scope.clientId)).toEqual([]);
            expect(calls()).toHaveLength(0);
        },
    );

    async function book(slots: (number | null)[], options: {
        householdSms?: boolean; staffCount?: number; auto?: boolean; startDays?: number; legacyAutomatic?: boolean;
        allowNonBusinessDays?: boolean;
    } = {}) {
        const staffCount = options.staffCount ?? Math.max(1, ...slots.map(slot => slot === null ? 0 : slot + 1));
        const providers = staff.slice(0, staffCount).map((employeeId, slot) => ({ employeeId, slot }));
        const household = slots.length === 3 ? { type: "C-가-1형", fetalType: "TRIPLETS" }
            : slots.length > 3 ? { type: "D가2형", fetalType: "QUADRUPLETS_PLUS" }
                : { type: "B-가-2형", fetalType: slots.length === 1 ? "SEVERE_SINGLETON" : "TWINS" };
        const { body: client } = await http().post("/clients").send({
            name: "QA-Household", voucherClient: true, breastPump: false, serviceStatus: "pre_booking",
            startDate: dateAt(options.startDays ?? 0), endDate: dateAt(16), phone: `01000000${householdIndex++}`, voucherIssuanceYear: 2026,
            ...household,
            babyCount: slots.length, providers, babyAssignments: slots.map((providerSlot, index) => ({ providerSlot, ordinal: index + 1 })),
            applyMessageAutomation: false, smsAutomationEnabled: options.householdSms ?? false,
            ...(options.allowNonBusinessDays ? { allowSaturdayService: true, allowSundayService: true, allowHolidayService: true } : {}),
        }).expect(201);
        expect(await getJobs(client.id)).toHaveLength(0);
        const groups = app.get(ServiceRecordLinkGroupService);
        const legacy = options.legacyAutomatic
            ? jest.spyOn(groups, "schedule").mockImplementationOnce(groups.scheduleLegacy.bind(groups))
            : undefined;
        try {
            await http().patch(`/clients/${client.id}/confirm-booking`).send({}).expect(200);
        } finally {
            legacy?.mockRestore();
        }
        const schedule = await db.employee_schedule.findFirstOrThrow({ where: { branchId, clientId: client.id, replaced: false } });
        if (options.auto === false) expect(await getJobs(client.id)).toHaveLength(0);
        const cases = await db.service_record_case.findMany({ where: { branchId, clientId: client.id }, include: { baby: true } });
        cases.sort((a, b) => (a.baby?.ordinal ?? 0) - (b.baby?.ordinal ?? 0));
        return { clientId: client.id as number, schedule, cases };
    }

    async function prepareV1(scheduleId: number, employeeId: number, caseIds: string[]) {
        // Existing multi-link regressions simulate a composer opened on the compatibility release.
        const body = caseIds.length > 1
            ? await app.get(ServiceRecordLinkGroupService).prepare(branchId, scheduleId, { employeeId, caseIds })
            : (await postLink(scheduleId, "prepare", { employeeId, caseIds }).expect(201)).body;
        expect(body.kind).toBe("group");
        const members = body.members as Member[];
        return { content: body.previewContent as string, members,
            input: { employeeId, members: members.map(({ caseId, assignmentVersion, preparedLinkToken }) => ({ caseId, assignmentVersion, preparedLinkToken })) } };
    }

    async function prepareBundle(scheduleId: number, employeeId: number, caseIds: string[]) {
        const { body: preview } = await postLink(scheduleId, "prepare", { employeeId, caseIds }).expect(201);
        expect(preview.version).toBe(2);
        return { preview, input: {
            version: 2 as const, employeeId, requestId: randomUUID(),
            members: (preview.members as Member[]).map(({ caseId, assignmentVersion, preparedLinkToken }) => ({
                caseId, assignmentVersion, preparedLinkToken,
            })),
        } };
    }

    async function bundleSession(linkToken: string, recipient: string) {
        const result = await app.get(ServiceRecordTokenService).verifyPhoneAndMintAccess(linkToken, recipient);
        if (!result.ok) throw new Error("Fixture bundle verification failed");
        return result.accessToken;
    }

    async function verify(url: string, recipient: string, babyId: string, employeeId: number) {
        const linkToken = new URL(url).pathname.split("/").at(-1);
        const { body: challenge } = await http().post("/service-record/verify").send({ linkToken, phone: recipient }).expect(201);
        expect(challenge.ok).toBe(true);
        const { body: context } = await http().get("/service-record/context").auth(challenge.accessToken, { type: "bearer" }).expect(200);
        expect({ babyId: context.babyId, employeeId: context.employee.id }).toEqual({ babyId, employeeId });
        return challenge.accessToken as string;
    }

    async function assertCarrier(job: Awaited<ReturnType<typeof getJobs>>[number], expectedName: string) {
        const landed = (await getLogs(job.id)).find(log => log.providerAcceptanceState === "accepted");
        expect(landed?.status).toBe("sent");
        const call = stub.sendCalls.find(item => item.receiver === job.recipientPhone && digest(item.message) === digest(landed!.messageBody));
        expect(Boolean(call)).toBe(true);
        const urls = rawLinks(call!.message);
        const proof = (job.payload as unknown as MessageTriggerJobPayload).recordLinkGroup;
        expect(new Set(urls).size).toBe(proof?.version === 2 ? 1 : job.recordMembers.length);
        if (proof?.version === 2) {
            const token = new URL(urls[0]!).pathname.split("/").at(-1)!;
            const session = await bundleSession(token, call!.receiver);
            const contexts = await app.get(ServiceRecordTokenService).resolveAccessContexts(session, token);
            expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toEqual(proof.accessMembers.map(member => member.caseId));
        }
        for (const item of job.recordMembers) {
            const owner = await db.service_record_baby_assignment.findFirstOrThrow({
                where: { branchId, scheduleId: item.scheduleId, babyId: item.babyId, activeOwner: true },
            });
            expect([item.employeeId, item.assignmentVersion]).toEqual([owner.employeeId, owner.version]);
            if (proof?.version === 2) continue;
            const token = await db.service_record_token.findFirstOrThrow({
                where: { branchId, scheduleId: item.scheduleId, serviceRecordCaseId: item.serviceRecordCaseId, employeeId: item.employeeId, active: true, revokedAt: null },
            });
            const expected = urls.find(url => new URL(url).pathname.endsWith(`/${token.linkTokenHash}`));
            expect(Boolean(expected)).toBe(true);
            await verify(expected!, call!.receiver, item.babyId, item.employeeId);
        }
        expect(call!.message.includes(expectedName)).toBe(true);
        return urls;
    }

    async function rejectedGroup(family: Awaited<ReturnType<typeof book>>, manual = false, caregiverIndex = 0) {
        const employeeId = staff[caregiverIndex]!;
        const ready = await prepareV1(family.schedule.id, employeeId, (await getJobs(family.clientId))
            .find(job => job.recipientEmployeeId === employeeId)!.recordMembers.map(member => member.serviceRecordCaseId));
        stub.script(phone(caregiverIndex), "transientReject");
        let jobId: string;
        try {
            if (manual) {
                const sent = await postLink(family.schedule.id, "send", ready.input).expect(201);
                jobId = sent.body.jobId;
            } else {
                const job = (await getJobs(family.clientId)).find(row => row.recipientEmployeeId === employeeId)!;
                await dispatch(job.id);
                jobId = job.id;
            }
        } finally {
            stub.clearScripts();
        }
        const [rejected] = await getLogs(jobId);
        expect(rejected).toMatchObject({ status: "failed", providerAcceptanceState: "rejected" });
        expect(rejected!.nextRetryAt).toBeInstanceOf(Date);
        const due = await db.message_log.update({ where: { id: rejected!.id }, data: { nextRetryAt: new Date(0) } });
        return { ready, due, jobId };
    }

    async function twinsWithLegacyLink(outcome: "accepted" | "uncertain", options: { active?: boolean; locked?: boolean; exhausted?: boolean } = {}) {
        const employeeId = staff[0]!;
        await db.employee.update({ where: { id: employeeId, branchId }, data: { smsAutomationEnabled: false } });
        const family = await book([0, 0], { auto: false });
        const linkToken = `efl_${randomUUID()}_${randomUUID()}`;
        const token = await db.service_record_token.create({ data: {
            branchId, scheduleId: family.schedule.id, employeeId, serviceRecordCaseId: family.cases[0]!.id,
            linkTokenHash: linkToken, expectedPhoneHash: digest(phone(0)),
            expiresAt: getServiceRecordTokenExpiresAt(family.schedule.endDate),
            active: options.active ?? false, revokedAt: options.active ? null : new Date(),
            lockedAt: options.locked ? new Date() : null, failedAttempts: options.exhausted ? 5 : 0,
        } });
        const log = await db.message_log.create({ data: {
            branchId, clientId: family.clientId, provider: "aligo_sms", templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
            receiver: phone(0), messageBody: `https://example.test/service-record/${linkToken}`,
            status: outcome === "accepted" ? "sent" : "failed", providerAcceptanceState: outcome,
            providerCallStartedAt: new Date(), providerAcceptedAt: outcome === "accepted" ? new Date() : null,
            variables: { scheduleId: String(family.schedule.id), scheduleIncarnationId: family.schedule.incarnationId, employeeId: String(employeeId) },
        } });
        const ready = await prepareV1(family.schedule.id, employeeId, family.cases.map(row => row.id));
        return { family, ready, token, log };
    }

    it("resends both links under one new job and deduplicates replays and concurrent requests", async () => {
        const family = await book([0, 0], { legacyAutomatic: true });
        const [original] = await getJobs(family.clientId);
        expect(original!.payload).toMatchObject({ recordLinkGroup: { version: 1 } });
        await expect(linkService.scheduleForServiceStart(family.schedule.id)).resolves.toBe(false);
        expect(await getJobs(family.clientId)).toEqual([original]);
        await dispatch(original!.id);
        const originalUrls = rawLinks(calls()[0]!.message);
        expect(originalUrls).toHaveLength(2);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const requestId = randomUUID();
        const input = { ...ready.input, requestId };
        const [first, parallel] = await Promise.all([
            postLink(family.schedule.id, "send", input).expect(201),
            postLink(family.schedule.id, "send", { ...input, requestId: requestId.toUpperCase() }).expect(201),
        ]);
        expect(first.body.jobId).not.toBe(original!.id);
        expect(parallel.body.jobId).toBe(first.body.jobId);
        const replay = await postLink(family.schedule.id, "send", input).expect(201);
        expect(replay.body).toMatchObject({ jobId: first.body.jobId, status: "sent" });
        expect(calls()).toHaveLength(2);
        expect(rawLinks(calls()[1]!.message).map(digest)).toEqual(originalUrls.map(digest));
        const jobs = await getJobs(family.clientId);
        expect(jobs).toHaveLength(2);
        const resent = jobs.find(job => job.id === first.body.jobId)!;
        expect(resent).toMatchObject({ status: "sent", dedupeKey: `${original!.dedupeKey.split(":").slice(0, 6).join(":")}:manual:${requestId}` });
        await assertCarrier(resent, "첫째와 둘째의 기록지를 각각 작성해 주세요.");

        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
        await trigger.dispatchDueJobs();
        expect(calls()).toHaveLength(2);
    });

    it("resends just one baby after sending both", async () => {
        const family = await book([0, 0]);
        const [original] = await getJobs(family.clientId);
        await dispatch(original!.id);
        const ready = await prepareV1(family.schedule.id, staff[0]!, [family.cases[1]!.id]);
        const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(body).toMatchObject({ status: "sent" });
        expect(calls()).toHaveLength(2);
        expect(rawLinks(calls()[1]!.message).map(digest)).toEqual(ready.members.map(member => digest(member.serviceRecordUrl)));
        expect((await getJobs(family.clientId)).find(job => job.id === body.jobId)?.recordMembers)
            .toMatchObject([{ serviceRecordCaseId: family.cases[1]!.id }]);
    });

    async function setCaregiverQuietHours(enabled: boolean) {
        const policy = defaultMessageAutomationPolicy();
        const kstMinute = (time: number) => new Date(time + 9 * 3_600_000).toISOString().slice(11, 16);
        const now = Date.now();
        Object.assign(policy.quietHours, {
            enabled, action: "DEFER", recipientGroups: ["CAREGIVER"],
            start: kstMinute(now - 15 * 60_000), end: kstMinute(now + 15 * 60_000),
        });
        const key = `branch:${branchId}:message_automation:policy`;
        const value = JSON.stringify(policy);
        await db.system_setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    }

    it("replaces a manual job pending in quiet hours and replays both requests via the sent job", async () => {
        const family = await book([0, 0]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const first = { ...ready.input, requestId: randomUUID() };
        const second = { ...ready.input, requestId: randomUUID() };
        await setCaregiverQuietHours(true);
        const { body: held } = await postLink(family.schedule.id, "send", first).expect(201);
        expect(held.status).toBe("pending");
        expect(await getLogs(held.jobId)).toMatchObject([{ status: "pending", providerAcceptanceState: "prepared", providerCallStartedAt: null }]);
        expect(calls()).toHaveLength(0);

        await setCaregiverQuietHours(false);
        const { body: sent } = await postLink(family.schedule.id, "send", second).expect(201);
        expect(sent.status).toBe("sent");
        expect(sent.jobId).not.toBe(held.jobId);
        const jobs = await getJobs(family.clientId);
        const replaced = jobs.find(job => job.id === held.jobId)!;
        expect(replaced.status).toBe("canceled");
        expect(requestIdsOf(replaced)).toEqual([first.requestId]);
        const replacement = jobs.find(job => job.id === sent.jobId)!;
        expect(replacement.dedupeKey.endsWith(`:manual:${second.requestId}`)).toBe(true);
        expect(requestIdsOf(replacement)).toEqual([first.requestId, second.requestId]);
        for (const input of [second, first, second]) {
            const { body } = await postLink(family.schedule.id, "send", input).expect(201);
            expect(body).toMatchObject({ jobId: sent.jobId, status: "sent" });
        }
        expect(calls()).toHaveLength(1);
    });

    it.each(["manual", "automatic"] as const)("closes the first-attempt log of a replaced %s quiet-hours job", async ownership => {
        const family = await book([0, 0]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        await setCaregiverQuietHours(true);
        const [automatic] = await getJobs(family.clientId);
        const held = ownership === "manual"
            ? (await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201)).body
            : { status: (await dispatch(automatic!.id)).status, jobId: automatic!.id };
        expect(held.status).toBe("pending");
        const [draft] = await getLogs(held.jobId);
        expect(draft).toMatchObject({ status: "pending", providerAcceptanceState: "prepared", providerCallStartedAt: null,
            variables: { quietHoursDisposition: "DEFER" } });
        expect(calls()).toHaveLength(0);
        const history = () => http().get(`/message-logs/client/${family.clientId}`).expect(200);
        expect((await history()).body.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: draft!.id, status: "pending" }),
        ]));

        await setCaregiverQuietHours(false);
        const releaseAt = new Date();
        const [, releasedDraft] = await db.$transaction([
            db.message_trigger_job.update({ where: { id: held.jobId }, data: { nextAttemptAt: releaseAt } }),
            db.message_log.update({ where: { id: draft!.id }, data: {
                variables: { ...draft!.variables as Prisma.JsonObject, quietHoursReleaseAt: releaseAt.toISOString() },
            } }),
        ]);

        // Pause the old dispatcher with its claim before the staff send cancels it.
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        const released = new Promise<void>(resolve => { release = resolve; });
        const dispatcher = trigger as unknown as { persistPreparedDelivery: typeof trigger["persistPreparedDelivery"] };
        const persist = dispatcher.persistPreparedDelivery.bind(dispatcher);
        const pause = jest.spyOn(dispatcher, "persistPreparedDelivery").mockImplementationOnce(async job => {
            enter();
            await released;
            return persist(job);
        });
        const inFlight = dispatch(held.jobId);
        try {
            await Promise.race([entered, inFlight.then(() => { throw new Error("Held job completed before the dispatcher barrier"); })]);
            const { body: sent } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
            expect(sent.status).toBe("sent");
            expect(sent.jobId).not.toBe(held.jobId);
        } finally {
            release();
            pause.mockRestore();
            await inFlight;
        }

        expect((await inFlight).status).toBe("canceled");
        const [closed] = await getLogs(held.jobId);
        expect(closed).toEqual({ ...releasedDraft, updatedAt: closed?.updatedAt, status: "failed", nextRetryAt: null });
        expect((await history()).body.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: draft!.id, status: "failed", nextRetryAt: null }),
        ]));
        expect(calls()).toHaveLength(1);
        expect((await logs.findPendingRetriesSystemScope()).map(log => log.id)).not.toContain(draft!.id);
        await http().post(`/message-logs/${draft!.id}/retry`).expect(409);
        await trigger.dispatchDueJobs();
        expect(calls()).toHaveLength(1);
        expect(await getLogs(held.jobId)).toEqual([closed]);
    });

    it("preserves the held automatic first-attempt log when staff send without requestId", async () => {
        const family = await book([0, 0]);
        const [automatic] = await getJobs(family.clientId);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        await setCaregiverQuietHours(true);
        expect((await dispatch(automatic!.id)).status).toBe("pending");
        const heldLogs = await getLogs(automatic!.id);
        expect(heldLogs).toMatchObject([{
            status: "pending", providerAcceptanceState: "prepared", providerCallStartedAt: null,
            variables: { quietHoursDisposition: "DEFER" },
        }]);
        expect(calls()).toHaveLength(0);

        await setCaregiverQuietHours(false);
        const { body: sent } = await postLink(family.schedule.id, "send", ready.input).expect(201);
        expect(sent.status).toBe("sent");
        expect(sent.jobId).not.toBe(automatic!.id);
        const jobs = await getJobs(family.clientId);
        expect(jobs).toHaveLength(2);
        expect(jobs).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: automatic!.id, status: "canceled" }),
            expect.objectContaining({ id: sent.jobId, status: "sent" }),
        ]));
        expect(await getLogs(automatic!.id)).toStrictEqual(heldLogs);
    });

    it("returns the current failed job when the second press loses the cancellation race", async () => {
        const family = await book([0, 0]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        await setCaregiverQuietHours(true);
        const { body: held } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(held.status).toBe("pending");
        await setCaregiverQuietHours(false);

        const jobs = await getJobs(family.clientId);
        const tokens = () => db.service_record_token.findMany({ where: { branchId, scheduleId: family.schedule.id }, orderBy: { id: "asc" } });
        const before = await tokens();
        expect(before).toHaveLength(2);
        let second: PromiseLike<request.Response> | undefined;
        try {
            await db.$transaction(async tx => {
                const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`
                    SELECT pg_backend_pid() AS pid FROM message_trigger_job
                    WHERE id = ${held.jobId} FOR UPDATE
                `;
                expect(holder).toBeDefined();
                second = postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).then(response => response);
                // Observe the actual UPDATE waiting on this transaction before changing the job.
                let blocked = false;
                for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
                    const [wait] = await db.$queryRaw<Array<{ blocked: boolean }>>`
                        SELECT EXISTS (
                            SELECT 1 FROM pg_stat_activity
                            WHERE datname = current_database() AND wait_event_type = 'Lock'
                              AND query LIKE 'UPDATE%message_trigger_job%'
                              AND ${holder!.pid}::int = ANY(pg_blocking_pids(pid))
                        ) AS blocked
                    `;
                    blocked = wait?.blocked === true;
                    if (!blocked) await delay(25);
                }
                expect(blocked).toBe(true);
                await tx.message_trigger_job.update({ where: { id: held.jobId }, data: { status: "failed" } });
            }, { timeout: 10_000 });
        } finally {
            await second;
        }
        const response = await second;
        expect(response?.status).toBe(201);
        expect(response?.body).toMatchObject({ jobId: held.jobId, status: "failed" });
        expect(calls()).toHaveLength(0);
        expect((await getJobs(family.clientId)).map(job => job.id)).toEqual(jobs.map(job => job.id));
        expect(await tokens()).toEqual(before);
    });

    it.each([0, 3, 8, 15, 24, 38, 55, 77, 102, 130])("settles concurrent presses spaced %i ms apart", async delay => {
        const family = await book([0, 0]);
        const [automatic] = await getJobs(family.clientId);
        expect(automatic?.status).toBe("pending");
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const inputs = [randomUUID(), randomUUID()].map(requestId => ({ ...ready.input, requestId }));
        const send = (input: typeof inputs[number]) => postLink(family.schedule.id, "send", input).expect(201);
        const first = send(inputs[0]!).then(response => response.body);
        const second = new Promise<void>(resolve => setTimeout(resolve, delay))
            .then(() => send(inputs[1]!)).then(response => response.body);
        const answers = await Promise.all([first, second]);

        const jobs = await getJobs(family.clientId);
        expect(jobs.find(job => job.id === automatic!.id)?.status).toBe("canceled");
        expect(jobs.map(job => job.status)).not.toContain("pending");
        expect(jobs.map(job => job.status)).not.toContain("processing");
        expect(jobs.map(job => job.status)).not.toContain("dispatching");
        const sent = jobs.filter(job => job.status === "sent");
        const callCount = calls().length;
        expect(callCount).toBeGreaterThanOrEqual(1);
        expect(callCount).toBeLessThanOrEqual(2);
        expect(sent).toHaveLength(callCount);
        if (callCount === 2) {
            const [earlier, later] = sent.sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
            const [log] = await getLogs(earlier!.id);
            expect(log).toMatchObject({ providerAcceptanceState: "accepted", providerAcceptedAt: expect.any(Date) });
            expect(log!.providerAcceptedAt!.getTime()).toBeLessThanOrEqual(later!.scheduledFor.getTime());
        }
        for (const [index, input] of inputs.entries()) {
            if (jobs.some(job => requestIdsOf(job).includes(input.requestId))) {
                const matching = sent.find(job => requestIdsOf(job).includes(input.requestId))!;
                expect(matching).toBeDefined();
                const { body } = await send(input);
                expect(body).toMatchObject({ jobId: matching.id, status: "sent" });
            } else {
                const answer = answers[index];
                const existing = sent.find(job => job.id === answer.jobId)!;
                expect(existing).toBeDefined();
                expect(["dispatching", "sent"]).toContain(answer.status);
                expect(requestIdsOf(existing)).toContain(inputs[1 - index]!.requestId);
                expect(jobs.some(job => job.dedupeKey.endsWith(`:manual:${input.requestId}`))).toBe(false);
            }
        }
        expect(calls()).toHaveLength(callCount);
    });

    it("reports the replacement to the first press when it loses its claim before persisting delivery", async () => {
        const family = await book([0, 0]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const first = { ...ready.input, requestId: randomUUID() };
        const second = { ...ready.input, requestId: randomUUID() };
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        const released = new Promise<void>(resolve => { release = resolve; });
        const dispatcher = trigger as unknown as {
            persistPreparedDelivery: typeof trigger["persistPreparedDelivery"];
        };
        const persist = dispatcher.persistPreparedDelivery.bind(dispatcher);
        const pause = jest.spyOn(dispatcher, "persistPreparedDelivery");
        pause.mockImplementationOnce(async job => {
            enter();
            await released;
            return persist(job);
        });

        const send = (input: typeof first) => postLink(family.schedule.id, "send", input).expect(201);
        const inFlight = send(first).then(response => response.body);
        let sent;
        try {
            await Promise.race([entered, inFlight.then(() => { throw new Error("First press completed before the dispatcher barrier"); })]);
            const { body } = await send(second);
            sent = body;
        } finally {
            release();
            pause.mockRestore();
            await inFlight;
        }

        expect(sent).toMatchObject({ status: "sent" });
        expect(await inFlight).toMatchObject({ jobId: sent.jobId, status: "sent" });
        expect(calls()).toHaveLength(1);
        const jobs = await getJobs(family.clientId);
        const original = jobs.find(job => job.dedupeKey.endsWith(`:manual:${first.requestId}`))!;
        expect(original.status).toBe("canceled");
        expect(requestIdsOf(original)).toEqual([first.requestId]);
        const replacement = jobs.find(job => job.id === sent.jobId)!;
        expect(requestIdsOf(replacement)).toEqual([first.requestId, second.requestId]);
        for (const input of [first, second]) {
            const { body } = await send(input);
            expect(body).toMatchObject({ jobId: replacement.id, status: "sent" });
        }
        expect(calls()).toHaveLength(1);
    });

    it.each([
        ["dispatching", 1], ["uncertain", 1], ["dispatching", 2], ["uncertain", 2],
    ] as const)("returns the current status for the exact selection while %s (v%i)", async (state, version) => {
        const family = await book([0, 0], { legacyAutomatic: version === 1 });
        const [original] = await getJobs(family.clientId);
        if (state === "dispatching") {
            await db.message_trigger_job.update({ where: { id: original!.id }, data: { status: "dispatching" } });
        } else {
            stub.script(phone(0), "throw");
            await dispatch(original!.id);
            stub.clearScripts();
            expect((await getLogs(original!.id))[0]?.providerAcceptanceState).toBe("uncertain");
        }
        const prepareSelection = version === 1 ? prepareV1 : prepareBundle;
        const ready = await prepareSelection(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const beforeJobs = await getJobs(family.clientId);
        const beforeLogs = await getLogs(original!.id);
        const callCount = calls().length;
        const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(body).toMatchObject({ jobId: original!.id, status: state === "dispatching" ? "dispatching" : "failed" });
        expect(body).not.toHaveProperty("created");
        expect(await getJobs(family.clientId)).toEqual(beforeJobs);
        expect(await getLogs(original!.id)).toEqual(beforeLogs);
        expect(calls()).toHaveLength(callCount);
    });

    it.each([
        ["reconciled_delivered", "sent", "throw", "delivered"],
        ["reconciled_not_delivered", "failed", "throw", "not-delivered"],
        ["legacy", "sent", "accept", undefined],
        ["legacy", "failed", "reject", undefined],
    ] as const)("resends after a %s carrier log with status %s", async (providerAcceptanceState, status, script, outcome) => {
        const family = await book([0, 0]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        stub.script(phone(0), script);
        const { body: first } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        stub.clearScripts();
        const [log] = await getLogs(first.jobId);
        if (outcome) {
            await app.get(SmsProviderAcceptanceService).reconcile({
                branchId, logId: log!.id, actor: ownerId, reason: "QA confirmed carrier outcome", outcome,
            });
        } else {
            await db.message_log.update({ where: { id: log!.id }, data: {
                providerAcceptanceState: "legacy", providerCallStartedAt: null, providerAcceptedAt: null,
            } });
        }
        const outcomes = (await getLogs(first.jobId)).map(row => ({
            providerAcceptanceState: row.providerAcceptanceState, status: row.status,
        }));
        expect(outcomes).toEqual([{ providerAcceptanceState, status }]);
        expect(stub.sendCalls.length).toBe(1);

        const { body: resent } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(stub.sendCalls.length).toBe(2);
        expect(resent.status).toBe("sent");
        expect(resent.jobId).not.toBe(first.jobId);
    });

    it("keeps exactly one automatic reservation for the sibling when a pending manual job is replaced", async () => {
        const family = await book([0, 0]);
        const [automatic] = await getJobs(family.clientId);
        const [selected, sibling] = family.cases;
        const ready = await prepareV1(family.schedule.id, staff[0]!, [selected!.id]);
        await setCaregiverQuietHours(true);
        const { body: held } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(held.status).toBe("pending");
        const reservations = async () => (await getJobs(family.clientId)).filter(job => job.status === "pending"
            && job.recordMembers.some(member => member.serviceRecordCaseId === sibling!.id));
        const before = await reservations();
        expect(before).toMatchObject([{ scheduledFor: automatic!.scheduledFor, recordMembers: [{ serviceRecordCaseId: sibling!.id }] }]);
        await setCaregiverQuietHours(false);
        const { body: sent } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(sent.status).toBe("sent");
        expect(sent.jobId).not.toBe(held.jobId);
        expect(await reservations()).toEqual(before);
        expect(calls()).toHaveLength(1);
    });

    it.each(["dispatching", "started", "uncertain", "uncertain retry"] as const)(
        "keeps %s carrier work blocking a new request", async state => {
            const family = await book([0, 0]);
            const [original] = await getJobs(family.clientId);
            if (state === "dispatching") {
                await db.message_trigger_job.update({ where: { id: original!.id }, data: { status: "dispatching" } });
            } else if (state === "started") {
                await db.message_log.create({ data: {
                    branchId, clientId: family.clientId, triggerJobId: original!.id, provider: "aligo_sms",
                    templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY, receiver: phone(0), messageBody: "QA active carrier attempt",
                    providerAcceptanceState: "prepared", providerCallStartedAt: new Date(),
                } });
            } else {
                if (state === "uncertain retry") {
                    const { due } = await rejectedGroup(family);
                    stub.script(phone(0), "throw");
                    const source = await logs.findByIdInBranch(branchId, due.id);
                    await app.get(SmsRetryService).retry(source!, "automatic");
                    expect((await getLogs(original!.id)).map(log => log.providerAcceptanceState)).toEqual(["rejected", "uncertain"]);
                } else {
                    stub.script(phone(0), "throw");
                    await dispatch(original!.id);
                    expect((await getLogs(original!.id))[0]?.providerAcceptanceState).toBe("uncertain");
                }
                stub.clearScripts();
            }
            const ready = await prepareV1(family.schedule.id, staff[0]!, [family.cases[0]!.id]);
            const count = calls().length;
            const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(409);
            expect(body.code).toBe("SERVICE_RECORD_WRITE_TARGET_CHANGED");
            expect(await getJobs(family.clientId)).toHaveLength(1);
            expect(calls()).toHaveLength(count);
        },
    );

    it.each([false, true])("retires retries from a rejected send (original manual: %s)", async manual => {
        const family = await book([0, 0]);
        const { ready, due } = await rejectedGroup(family, manual);
        const staleDue = await logs.findByIdInBranch(branchId, due.id);
        const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(body.status).toBe("sent");
        const retired = await db.message_log.findUniqueOrThrow({ where: { id: due.id } });
        expect(retired).toEqual({ ...due, updatedAt: retired.updatedAt, nextRetryAt: null });
        expect((await logs.findPendingRetriesSystemScope()).map(log => log.id)).not.toContain(due.id);
        await app.get(SmsRetryService).retry(staleDue!, "automatic");
        expect(calls()).toHaveLength(2);
    });

    it("retires a quiet-hours retry without changing carrier evidence", async () => {
        const family = await book([0, 0]);
        const { ready, due, jobId } = await rejectedGroup(family);
        const held = await db.message_log.create({ data: {
            branchId, clientId: family.clientId, triggerJobId: jobId, provider: due.provider,
            templateKey: due.templateKey, receiver: due.receiver, messageBody: due.messageBody,
            status: "pending", providerAcceptanceState: "prepared", nextRetryAt: new Date(0),
            variables: { quietHoursDisposition: "DEFER", retryOfLogId: String(due.id), retryInvocation: "automatic",
                quietHoursReleaseAt: new Date(0).toISOString(), quietHoursOriginalScheduledFor: new Date(0).toISOString(),
                quietHoursPolicyRevision: "QA-quiet-hours", quietHoursReason: "message_quiet_hours:DEFER" },
        } });
        const result = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(result.body.status).toBe("sent");
        const retired = await db.message_log.findUniqueOrThrow({ where: { id: held.id } });
        expect(retired).toEqual({ ...held, updatedAt: retired.updatedAt, nextRetryAt: null, status: "failed" });
        expect((await logs.findPendingRetriesSystemScope()).map(log => log.id)).not.toContain(held.id);
        expect(calls()).toHaveLength(2);
    });

    it("leaves a second caregiver's retry untouched when resending to the first", async () => {
        const family = await book([0, 1]);
        const first = await rejectedGroup(family);
        const other = await rejectedGroup(family, false, 1);
        const { body } = await postLink(family.schedule.id, "send", { ...first.ready.input, requestId: randomUUID() }).expect(201);
        expect(body.status).toBe("sent");
        expect(await db.message_log.findUniqueOrThrow({ where: { id: other.due.id } })).toEqual(other.due);
        const pending = (await logs.findPendingRetriesSystemScope()).find(log => log.id === other.due.id);
        expect(pending).toBeDefined();
        await app.get(SmsRetryService).retry(pending!, "automatic");
        expect(calls().map(call => call.receiver)).toEqual([phone(0), phone(1), phone(0), phone(1)]);
    });

    it("keeps the unselected twin failed and available for a separate staff resend", async () => {
        const family = await book([0, 0]);
        const { ready } = await rejectedGroup(family);
        const [first, sibling] = ready.input.members;
        const send = (member: typeof first) => postLink(family.schedule.id, "send", {
            ...ready.input, members: [member], requestId: randomUUID(),
        }).expect(201);
        expect((await send(first)).body.status).toBe("sent");
        const { body } = await http().get(`/admin/service-records/client/${family.clientId}`).query({ caseId: sibling!.caseId }).expect(200);
        expect(body.assignments).toMatchObject([{ link: { status: "failed" } }]);
        expect((await getJobs(family.clientId))).toHaveLength(2);
        expect((await send(sibling)).body.status).toBe("sent");
        expect(calls()).toHaveLength(3);
    });

    it.each([false, true])("sends both links after an accepted old single-link SMS (active token: %s)", async active => {
        const { family, ready, token } = await twinsWithLegacyLink("accepted", { active });
        let session: string | undefined;
        if (active) {
            await legacyStatus(token.linkTokenHash).expect(200, { valid: true });
            const { body } = await legacyChallenge(token.linkTokenHash).expect(201);
            expect(body.ok).toBe(true);
            session = body.accessToken;
            await caregiverContext(session!).expect(200);
        }
        const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(201);
        expect(body.status).toBe("sent");
        expect(calls()).toHaveLength(1);
        expect(rawLinks(calls()[0]!.message).map(digest)).toEqual(ready.members.map(member => digest(member.serviceRecordUrl)));
        for (const member of ready.members) await verify(member.serviceRecordUrl, phone(0), member.babyId, staff[0]!);
        if (active) {
            expect(await db.service_record_token.findUniqueOrThrow({ where: { id: token.id } }))
                .toMatchObject({ active: false, revokedAt: expect.any(Date), accessTokenHash: null, verifiedAt: null });
            await caregiverContext(session!).expect(401);
        }
    });

    it.each(["uncertain", "locked", "exhausted"] as const)("refuses an old link with %s history or challenge", async state => {
        const { family, ready, token } = await twinsWithLegacyLink(state === "uncertain" ? "uncertain" : "accepted", {
            active: true, locked: state === "locked", exhausted: state === "exhausted",
        });
        const where = { branchId, scheduleId: family.schedule.id };
        const before = await db.service_record_token.findMany({ where, orderBy: { id: "asc" } });
        expect(before).toContainEqual(token);
        const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(409);
        expect(body.code).toBe("SERVICE_RECORD_WRITE_TARGET_CHANGED");
        expect(await db.service_record_token.findMany({ where, orderBy: { id: "asc" } })).toEqual(before);
        expect(await getJobs(family.clientId)).toEqual([]);
        expect(calls()).toHaveLength(0);
    });

    it.each(["dispatching", "pending"] as const)("refuses new twin links while the old single-link job is %s", async status => {
        const employeeId = staff[0]!;
        await db.employee.update({ where: { id: employeeId, branchId }, data: { smsAutomationEnabled: false } });
        const family = await book([0, 0], { auto: false });
        const { linkToken } = await app.get(ServiceRecordTokenService).issueLink({
            branchId, scheduleId: family.schedule.id, employeeId, serviceRecordCaseId: family.cases[0]!.id,
            expectedPhone: phone(0), expiresAt: getServiceRecordTokenExpiresAt(family.schedule.endDate),
        });
        const url = `https://example.test/service-record/${linkToken}`;
        // No carrier log exists yet, so only the legacy job status can make this history unsettled.
        await db.message_trigger_job.create({ data: {
            branchId, clientId: family.clientId, employeeScheduleId: family.schedule.id, ruleId: SERVICE_RECORD_LINK_RULE_ID,
            scheduledFor: getServiceRecordLinkScheduledFor(family.schedule.startDate), status,
            recipientType: "PRIMARY_EMPLOYEE", recipientPhone: phone(0), templateKey: key,
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:${family.schedule.id}:primary`,
            payload: { employeeId, recipientName: "QA-Caregiver 1", recipientPhone: phone(0),
                memberId: `employee:${employeeId}`, buttonUrl: url, templateVariables: {
                    employeeName: "QA-Caregiver 1", clientName: "QA-Household", serviceStartDate: dateAt(0), serviceRecordUrl: url,
                } },
        } });
        const ready = await prepareV1(family.schedule.id, employeeId, family.cases.map(row => row.id));
        const tokenWhere = { branchId, scheduleId: family.schedule.id, linkTokenHash: linkToken };
        const beforeToken = await db.service_record_token.findFirstOrThrow({ where: tokenWhere });
        const beforeJobs = await getJobs(family.clientId);
        expect(beforeToken.active).toBe(true);
        expect(beforeJobs.map(job => ({ status: job.status, recipientEmployeeId: job.recipientEmployeeId, memberCount: job.recordMembers.length })))
            .toEqual([{ status, recipientEmployeeId: null, memberCount: 0 }]);

        const { body } = await postLink(family.schedule.id, "send", { ...ready.input, requestId: randomUUID() }).expect(409);
        expect(body.code).toBe("SERVICE_RECORD_WRITE_TARGET_CHANGED");
        expect(stub.sendCalls.length).toBe(0);
        expect(isDeepStrictEqual(await getJobs(family.clientId), beforeJobs)).toBe(true);
        const afterToken = await db.service_record_token.findFirstOrThrow({ where: tokenWhere });
        expect(isDeepStrictEqual(afterToken, beforeToken)).toBe(true);
    });

    it("leaves baby one's active legacy token alone when resending for baby two", async () => {
        const { family, ready, token } = await twinsWithLegacyLink("accepted", { active: true });
        const { body } = await postLink(family.schedule.id, "send", {
            ...ready.input, members: [ready.input.members[1]], requestId: randomUUID(),
        }).expect(201);
        expect(body.status).toBe("sent");
        expect(await db.service_record_token.findUniqueOrThrow({ where: { id: token.id } })).toEqual(token);
        await legacyStatus(token.linkTokenHash).expect(200, { valid: true });
        expect(rawLinks(calls()[0]!.message).map(digest)).toEqual([digest(ready.members[1]!.serviceRecordUrl)]);
    });

    it("rechecks legacy evidence at delivery after a staff request was admitted", async () => {
        const { family, ready, log } = await twinsWithLegacyLink("accepted");
        const queued = await app.get(ServiceRecordLinkGroupService).send(branchId, family.schedule.id,
            { ...ready.input, requestId: randomUUID() }, ownerId);
        await db.message_log.update({ where: { id: log.id }, data: {
            status: "pending", providerAcceptanceState: "prepared", providerAcceptedAt: null,
        } });
        expect((await dispatch(queued.jobId)).status).toBe("canceled");
        expect(calls()).toHaveLength(0);
    });

    it("rolls back legacy token retirement when a prepared link cannot be activated", async () => {
        const { family, ready, token } = await twinsWithLegacyLink("accepted", { active: true });
        const [first, second] = ready.input.members;
        const invalid = { ...second, preparedLinkToken: first!.preparedLinkToken };
        await postLink(family.schedule.id, "send", { ...ready.input, members: [first, invalid], requestId: randomUUID() }).expect(409);
        expect(await db.service_record_token.findUniqueOrThrow({ where: { id: token.id } })).toEqual(token);
        expect(await getJobs(family.clientId)).toEqual([]);
        expect(calls()).toHaveLength(0);
    });

    it.each([false, true])("resets both twins and retires the active legacy token (locked: %s)", async locked => {
        const { family, ready, token } = await twinsWithLegacyLink("accepted", { active: true, locked });
        if (!locked) await legacyStatus(token.linkTokenHash).expect(200, { valid: true });
        const { body } = await postLink(family.schedule.id, "reset", {
            employeeId: staff[0], members: ready.members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
        }).expect(201);
        expect(body).toMatchObject({ version: 2, members: [expect.any(Object), expect.any(Object)] });
        const resetToken = new URL(body.serviceRecordUrl).pathname.split("/").at(-1)!;
        const resetSession = await bundleSession(resetToken, phone(0));
        const contexts = await app.get(ServiceRecordTokenService).resolveAccessContexts(resetSession, resetToken);
        expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toEqual((body.members as Member[]).map(member => member.caseId));
        expect((await legacyStatus(token.linkTokenHash).expect(200)).body.valid).toBe(false);
        expect(await db.service_record_token.findUniqueOrThrow({ where: { id: token.id } }))
            .toMatchObject({ active: false, revokedAt: expect.any(Date), accessTokenHash: null, verifiedAt: null });
        expect(calls()).toHaveLength(0);
    });

    it("rejects a request ID reused for a different selection or supplied outside the group form", async () => {
        const family = await book([0, 0]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const requestId = randomUUID();
        const legacy = await postLink(family.schedule.id, "send", { requestId }).expect(400);
        expect(legacy.body.errors).toMatchObject([{ pointer: "/employeeId", code: "INVALID_VALUE" }]);
        const invalid = await postLink(family.schedule.id, "send", { ...ready.input, requestId: "not-a-uuid" }).expect(400);
        expect(invalid.body.errors).toMatchObject([{ pointer: "/requestId" }]);
        await postLink(family.schedule.id, "send", { ...ready.input, requestId }).expect(201);
        const mismatch = await postLink(family.schedule.id, "send", {
            ...ready.input, members: [ready.input.members[0]], requestId,
        }).expect(409);
        expect(mismatch.body.code).toBe("SERVICE_RECORD_WRITE_TARGET_CHANGED");
        expect(calls()).toHaveLength(1);
    });

    it("automatically sends one link for two independently submitted records", async () => {
        const family = await book([0, 0], { allowNonBusinessDays: true });
        const [job, ...others] = await getJobs(family.clientId);
        expect(others).toHaveLength(0);
        expect(job?.recordMembers).toHaveLength(2);
        expect(job?.payload).toMatchObject({ recordLinkGroup: {
            version: 2, members: family.cases.map(row => expect.objectContaining({ caseId: row.id })),
            accessMembers: family.cases.map(row => expect.objectContaining({ caseId: row.id })),
        } });
        expect(job?.scheduledFor).toEqual(getServiceRecordLinkScheduledFor(family.schedule.startDate));
        await trigger.dispatchDueJobs();
        expect(calls().length).toBe(1);
        const urls = await assertCarrier(job!, "첫째와 둘째의 제공기록지를 아래 링크에서 각각 작성해 주세요.");
        expect(urls).toHaveLength(1);
        const token = new URL(urls[0]!).pathname.split("/").at(-1)!;
        const session = await bundleSession(token, phone(0));
        const onCase = (method: "put" | "post", path: string, caseId: string) =>
            http()[method](`/service-record/${path}`).auth(session, { type: "bearer" })
                .set("X-Service-Record-Link", token).set("X-Service-Record-Case-Id", caseId);
        const submit = (caseId: string, signature: string) => onCase("post", "sessions/1/submit", caseId).send({
            serviceDate: dateAt(0), momApproval: "approved", clientSignature: `data:image/png;base64,${signature}`,
        });
        const list = () => http().get("/service-record/cases").auth(session, { type: "bearer" }).set("X-Service-Record-Link", token);
        await submit(randomUUID(), "dGVzdA==").expect(401);
        const submitted: string[] = [];
        for (const [index, record] of family.cases.entries()) {
            await onCase("put", "header", record.id).send({
                momName: "가나다", momBirth: "1990-01-01", babyName: index === 0 ? "가나" : "다라",
                babyBirth: dateAt(-7), babyWeight: "3.1", deliveryType: "자연분만",
            }).expect(200);
            await submit(record.id, Buffer.from(`QA signature ${index}`).toString("base64")).expect(201);
            submitted.push(record.id);
            expect((await list().expect(200)).body.cases.map((row: { caseId: string; progress: { submittedSessions: number } }) =>
                [row.caseId, row.progress.submittedSessions])).toEqual(family.cases.map(row => [row.id, Number(submitted.includes(row.id))]));
        }
        const records = await db.service_record_day.findMany({
            where: { branchId, serviceRecordCaseId: { in: submitted }, caseSessionIndex: 1 },
            select: { serviceRecordCaseId: true, employeeId: true, clientSignature: true, submittedAt: true },
        });
        expect(records).toHaveLength(2);
        for (const [index, caseId] of submitted.entries()) {
            expect(records.find(row => row.serviceRecordCaseId === caseId)).toMatchObject({
                employeeId: staff[0], submittedAt: expect.any(Date),
                clientSignature: `data:image/png;base64,${Buffer.from(`QA signature ${index}`).toString("base64")}`,
            });
        }
        await Promise.all([dispatch(job!.id), linkService.scheduleForServiceStart(family.schedule.id)]);
        expect(calls()).toHaveLength(1);
    });

    it("replays a grouped HTTP reset by UUID and revokes only the selected access", async () => {
        const family = await book([0, 0, 0]);
        const employeeId = staff[0]!;
        const { input } = await prepareBundle(family.schedule.id, employeeId, family.cases.map(record => record.id));
        const tokens = app.get(ServiceRecordTokenService);
        const oldToken = input.members[0]!.preparedLinkToken;
        const oldSession = await bundleSession(oldToken, phone(0));
        const members = input.members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion }));
        const selection = { employeeId, members: members.slice(0, 2) };
        const requestId = randomUUID();
        const reset = (body = selection) => postLink(family.schedule.id, "reset", body);

        await reset().set("Idempotency-Key", "invalid").expect(400);
        await reset().set({ "Idempotency-Key": [requestId, randomUUID()] }).expect(400);
        await postLink(family.schedule.id, "reset", { employeeId, members: [selection.members] })
            .set("Idempotency-Key", requestId).expect(400);
        const userId = await createBranchUser("user");
        await reset().set("x-test-branch-user", userId).set("Idempotency-Key", requestId).expect(403);
        for (const member of members) {
            await expect(tokens.resolveAccess(oldSession, oldToken, member.caseId)).resolves.toMatchObject({ serviceRecordCaseId: member.caseId });
        }

        const [first, replay] = await Promise.all([
            reset().set("Idempotency-Key", requestId.toUpperCase()).expect(201),
            reset({ ...selection, members: [...selection.members].reverse() }).set("Idempotency-Key", requestId).expect(201),
        ]);
        expect(replay.body.bundleId).toBe(first.body.bundleId);
        expect(digest(replay.body.serviceRecordUrl)).toBe(digest(first.body.serviceRecordUrl));
        expect(first.body).toMatchObject({ version: 2, members: selection.members });
        await reset({ employeeId, members: members.slice(1) }).set("Idempotency-Key", requestId).expect(409);
        expect(await db.service_record_link_bundle.count({ where: { branchId, scheduleId: family.schedule.id, resetRequestId: requestId } })).toBe(1);
        const newToken = new URL(first.body.serviceRecordUrl).pathname.split("/").at(-1)!;
        const newSession = await bundleSession(newToken, phone(0));
        for (const member of selection.members) {
            await expect(tokens.resolveAccess(oldSession, oldToken, member.caseId)).resolves.toBeNull();
            await expect(tokens.resolveAccess(newSession, newToken, member.caseId)).resolves.toMatchObject({ serviceRecordCaseId: member.caseId });
        }
        const sibling = members[2]!;
        await expect(tokens.resolveAccess(oldSession, oldToken, sibling.caseId)).resolves.toMatchObject({ serviceRecordCaseId: sibling.caseId });
        await expect(tokens.resolveAccess(newSession, newToken, sibling.caseId)).resolves.toBeNull();
        expect(calls()).toHaveLength(0);
    });

    it("different caregivers sharing a phone receive only their own case", async () => {
        await db.employee.update({ where: { id: staff[1] }, data: { phone: formattedPhone(0) } });
        const family = await book([0, 1]);
        const jobs = await getJobs(family.clientId);
        expect(jobs.map(job => job.recipientEmployeeId)).toEqual(staff.slice(0, 2));
        for (const job of jobs) await dispatch(job.id);
        expect(calls().length).toBe(2);
        const first = await assertCarrier(jobs[0]!, "첫째 아기 제공기록지");
        const second = await assertCarrier(jobs[1]!, "둘째 아기 제공기록지");
        expect(first.every(url => !second.includes(url))).toBe(true);
    });

    it("assistant owns the severe singleton and four caregivers own five babies", async () => {
        const one = await book([1]);
        const single = await getJobs(one.clientId);
        expect(single.map(job => job.recipientEmployeeId)).toEqual([staff[1]]);
        await dispatch(single[0]!.id);
        await assertCarrier(single[0]!, "제공기록지 링크\n");
        const five = await book([0, 1, 2, 3, 0]);
        const jobs = await getJobs(five.clientId);
        expect(jobs.map(job => job.recordMembers.length)).toEqual([2, 1, 1, 1]);
        for (const job of jobs) await dispatch(job.id);
        expect(calls().length).toBe(5);
        const labels = ["첫째와 다섯째의 제공기록지를 아래 링크에서 각각 작성해 주세요.", "둘째 아기 제공기록지", "셋째 아기 제공기록지", "넷째 아기 제공기록지"];
        for (const [index, job] of jobs.entries()) await assertCarrier(job, labels[index]!);
    });

    it("replayed scheduling and manual admission do not duplicate an accepted group", async () => {
        const family = await book([0, 0], { legacyAutomatic: true });
        const [automatic] = await getJobs(family.clientId);
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const results = await Promise.all([
            postLink(family.schedule.id, "send", ready.input).expect(201),
            dispatch(automatic!.id),
        ]);
        await linkService.scheduleForServiceStart(family.schedule.id);
        const replay = await postLink(family.schedule.id, "send", ready.input).expect(201);
        expect(replay.body.jobId).toBe(results[0].body.jobId);
        expect(calls().length).toBe(1);
        expect((await getJobs(family.clientId)).filter(job => job.status === "sent")).toHaveLength(1);

        for (const memberCount of [2, 1]) {
            const canceledFamily = await book([0, 0]);
            const [canceledJob] = await getJobs(canceledFamily.clientId);
            const callCount = calls().length;
            await http().post(`/message-trigger-jobs/${canceledJob!.id}/cancel`).expect(201);
            await linkService.scheduleForServiceStart(canceledFamily.schedule.id);
            expect((await getJobs(canceledFamily.clientId)).map(job => [job.id, job.status, job.canceledByUser]))
                .toEqual([[canceledJob!.id, "canceled", true]]);
            expect(calls()).toHaveLength(callCount);

            const caseIds = canceledFamily.cases.slice(0, memberCount).map(row => row.id);
            const prepared = await prepareV1(canceledFamily.schedule.id, staff[0]!, caseIds);
            const sent = await postLink(canceledFamily.schedule.id, "send", prepared.input).expect(201);
            expect(sent.body.status).toBe("sent");
            expect(sent.body.jobId).not.toBe(canceledJob!.id);
            expect(calls()).toHaveLength(callCount + 1);

            await linkService.scheduleForServiceStart(canceledFamily.schedule.id);
            const repeated = await postLink(canceledFamily.schedule.id, "send", prepared.input).expect(201);
            expect(repeated.body.jobId).toBe(sent.body.jobId);
            const jobs = await getJobs(canceledFamily.clientId);
            expect(jobs).toHaveLength(2);
            expect(jobs.find(job => job.id === canceledJob!.id)).toMatchObject({ status: "canceled", canceledByUser: true });
            expect(jobs.find(job => job.id === sent.body.jobId)?.recordMembers.map(member => member.serviceRecordCaseId).sort())
                .toEqual([...caseIds].sort());
            const submitted = calls().slice(callCount).map(call => [call.receiver, digest(call.message)]);
            expect(submitted).toEqual([[phone(0), digest(prepared.content)]]);
        }
    });

    it.each([2, 1])("explicitly sends %i members once after canceling an unsent manual group", async memberCount => {
        const family = await book([0, 0]);
        const scheduleId = family.schedule.id;
        const caseIds = family.cases.map(row => row.id);
        const original = await prepareV1(scheduleId, staff[0]!, caseIds);
        // Admit the manual request without invoking the immediate dispatcher.
        const admission = await app.get(ServiceRecordLinkGroupService).send(branchId, scheduleId, original.input, ownerId);
        const readOriginal = () => db.message_trigger_job.findUniqueOrThrow({
            where: { id: admission.jobId },
            include: { recordMembers: { orderBy: { serviceRecordCaseId: "asc" } } },
        });
        const jobStatuses = async () => (await getJobs(family.clientId))
            .map(({ id, status }) => ({ id, status })).sort((a, b) => a.id.localeCompare(b.id));
        expect(admission.created).toBe(true);
        expect(await readOriginal()).toMatchObject({ status: "pending", payload: { sentByUserId: ownerId } });
        expect(stub.sendCalls).toHaveLength(0);

        await http().post(`/message-trigger-jobs/${admission.jobId}/cancel`).expect(201);
        const canceled = await readOriginal();
        expect(canceled).toMatchObject({ status: "canceled", canceledByUser: true });
        expect(canceled.recordMembers.map(member => member.serviceRecordCaseId)).toEqual([...caseIds].sort());
        expect(await getLogs(admission.jobId)).toHaveLength(0);
        const postCancel = await jobStatuses();
        expect(postCancel.every(job => job.status === "canceled")).toBe(true);
        await linkService.scheduleForServiceStart(scheduleId);
        expect(await jobStatuses()).toEqual(postCancel);
        expect(stub.sendCalls).toHaveLength(0);

        const selected = caseIds.slice(0, memberCount);
        const prepared = await prepareV1(scheduleId, staff[0]!, selected);
        const { body: sent } = await postLink(scheduleId, "send", prepared.input).expect(201);
        expect(sent.status).toBe("sent");
        expect(sent.jobId).not.toBe(admission.jobId);
        const jobs = await getJobs(family.clientId);
        const replacement = jobs.find(job => job.id === sent.jobId);
        expect(replacement).toMatchObject({ status: "sent", payload: { sentByUserId: ownerId } });
        expect(replacement?.recordMembers.map(member => member.serviceRecordCaseId).sort()).toEqual([...selected].sort());
        const receipt = await getLogs(sent.jobId);
        expect(receipt).toHaveLength(1);
        expect(receipt[0]).toMatchObject({ status: "sent", providerAcceptanceState: "accepted", receiver: phone(0) });
        const previewHash = digest(prepared.content);
        expect(digest(receipt[0]!.messageBody)).toBe(previewHash);
        expect(stub.sendCalls.map(call => [call.receiver, digest(call.message)])).toEqual([[phone(0), previewHash]]);
        expect(await readOriginal()).toStrictEqual(canceled);

        const { body: replay } = await postLink(scheduleId, "send", prepared.input).expect(201);
        expect(replay).toMatchObject({ jobId: sent.jobId, status: "sent" });
        expect(await readOriginal()).toStrictEqual(canceled);
        const postReplay = await jobStatuses();
        expect(postReplay).toHaveLength(postCancel.length + 1);
        expect(postReplay).toEqual(expect.arrayContaining([...postCancel, { id: sent.jobId, status: "sent" }]));
        await linkService.scheduleForServiceStart(scheduleId);
        expect(await jobStatuses()).toEqual(postReplay);
        expect(await readOriginal()).toStrictEqual(canceled);
        expect(await getLogs(admission.jobId)).toHaveLength(0);
        expect(await getLogs(sent.jobId)).toStrictEqual(receipt);
        expect(stub.sendCalls).toHaveLength(1);
    });

    it.each([0, 4])("keeps only the unselected sibling at its original automatic time (start offset %i)", async startDays => {
        const family = await book([0, 0], { startDays });
        const [original] = await getJobs(family.clientId);
        const [selected, sibling] = family.cases;
        const prepared = await prepareV1(family.schedule.id, staff[0]!, [selected!.id]);

        const { body: sent } = await postLink(family.schedule.id, "send", prepared.input).expect(201);
        expect(sent.status).toBe("sent");
        expect(calls()).toHaveLength(1);
        await verify(rawLinks(calls()[0]!.message)[0]!, phone(0), selected!.babyId!, staff[0]!);
        const [residual] = (await getJobs(family.clientId)).filter(job => job.status === "pending");
        expect(residual).toMatchObject({ scheduledFor: original!.scheduledFor, recordMembers: [{ serviceRecordCaseId: sibling!.id }] });
        expect(residual!.payload).toMatchObject({ recordLinkGroup: { version: 2, members: [{ caseId: sibling!.id }],
            accessMembers: [{ caseId: selected!.id }, { caseId: sibling!.id }],
        } });
        expect(residual!.payload).not.toHaveProperty("sentByUserId");

        await linkService.scheduleForServiceStart(family.schedule.id);
        const { body: replay } = await postLink(family.schedule.id, "send", prepared.input).expect(201);
        expect(replay.jobId).toBe(sent.jobId);
        expect((await getJobs(family.clientId)).filter(job => job.status === "pending").map(job => job.id)).toEqual([residual!.id]);
        expect(calls()).toHaveLength(1);

        await dispatch(residual!.id);
        if (startDays > 0) {
            expect(calls()).toHaveLength(1);
            expect(await getLogs(residual!.id)).toHaveLength(0);
        } else {
            expect(calls()).toHaveLength(2);
            const urls = rawLinks(calls()[1]!.message);
            expect(urls).toHaveLength(1);
            const token = new URL(urls[0]!).pathname.split("/").at(-1)!;
            const session = await bundleSession(token, phone(0));
            const contexts = await app.get(ServiceRecordTokenService).resolveAccessContexts(session, token);
            expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toEqual([selected!.id, sibling!.id]);
        }
    });

    it.each(["manual", "automatic"] as const)("cancels only the %s reservation after partial manual admission", async canceledKind => {
        const family = await book([0, 0]);
        const [original] = await getJobs(family.clientId);
        const [selected, sibling] = family.cases;
        const { input } = await prepareV1(family.schedule.id, staff[0]!, [selected!.id]);
        const manual = await app.get(ServiceRecordLinkGroupService).send(branchId, family.schedule.id, input, ownerId);
        const [residual] = (await getJobs(family.clientId)).filter(job => job.status === "pending" && job.id !== manual.jobId);
        expect(residual).toMatchObject({ scheduledFor: original!.scheduledFor, recordMembers: [{ serviceRecordCaseId: sibling!.id }] });

        const [canceledId, remainingId] = canceledKind === "manual" ? [manual.jobId, residual!.id] : [residual!.id, manual.jobId];
        await http().post(`/message-trigger-jobs/${canceledId}/cancel`).expect(201);
        await linkService.scheduleForServiceStart(family.schedule.id);
        const jobs = await getJobs(family.clientId);
        expect(jobs.find(job => job.id === canceledId)).toMatchObject({ status: "canceled", canceledByUser: true });
        expect(jobs.filter(job => job.status === "pending").map(job => job.id)).toEqual([remainingId]);
        expect(jobs.find(job => job.id === residual!.id)?.scheduledFor).toEqual(original!.scheduledFor);
        expect(calls()).toHaveLength(0);

        await dispatch(remainingId);
        expect(calls()).toHaveLength(1);
        const [url] = rawLinks(calls()[0]!.message);
        if (canceledKind === "manual") {
            const token = new URL(url!).pathname.split("/").at(-1)!;
            const session = await bundleSession(token, phone(0));
            const contexts = await app.get(ServiceRecordTokenService).resolveAccessContexts(session, token);
            expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toEqual([selected!.id, sibling!.id]);
        } else {
            await verify(url!, phone(0), selected!.babyId!, staff[0]!);
        }
        await linkService.scheduleForServiceStart(family.schedule.id);
        expect((await getJobs(family.clientId)).filter(job => job.status === "pending")).toHaveLength(0);
        expect(await getLogs(canceledId)).toHaveLength(0);
    });

    it("sends each twin once when a partial manual admission races automatic dispatch", async () => {
        const family = await book([0, 0]);
        const [original] = await getJobs(family.clientId);
        const { input } = await prepareV1(family.schedule.id, staff[0]!, [family.cases[0]!.id]);

        const [manual] = await Promise.all([postLink(family.schedule.id, "send", input), dispatch(original!.id)]);
        expect([201, 409]).toContain(manual.status);
        await linkService.scheduleForServiceStart(family.schedule.id);
        for (const job of (await getJobs(family.clientId)).filter(job => job.status === "pending")) await dispatch(job.id);

        const sent = (await getJobs(family.clientId)).filter(job => job.status === "sent");
        const delivered = sent.flatMap(job => job.recordMembers.map(member => member.serviceRecordCaseId)).sort();
        expect(delivered).toEqual(family.cases.map(record => record.id).sort());
        const links = calls().flatMap(call => rawLinks(call.message));
        expect(links).toHaveLength(sent.length);
        expect(new Set(links).size).toBe(links.length);
        for (const job of sent) await assertCarrier(job, "QA-Household");
    });

    it("rolls back manual admission when reserving the automatic sibling fails", async () => {
        const family = await book([0, 0]);
        const original = await getJobs(family.clientId);
        const { input } = await prepareV1(family.schedule.id, staff[0]!, [family.cases[0]!.id]);
        const readTokens = () => db.service_record_token.findMany({
            where: { branchId, scheduleId: family.schedule.id }, orderBy: { id: "asc" },
        });
        const tokensBeforeSend = await readTokens();
        const failure = jest.spyOn(app.get(ServiceRecordLinkBundleService), "resend").mockRejectedValueOnce(new Error("QA residual reservation failure"));
        try {
            await expect(app.get(ServiceRecordLinkGroupService).send(branchId, family.schedule.id, input, ownerId))
                .rejects.toThrow("QA residual reservation failure");
        } finally {
            failure.mockRestore();
        }
        expect(await getJobs(family.clientId)).toEqual(original);
        expect(await readTokens()).toEqual(tokensBeforeSend);
        expect(calls()).toHaveLength(0);

        await dispatch(original[0]!.id);
        expect(calls()).toHaveLength(1);
        expect(await assertCarrier(original[0]!, "QA-Household")).toHaveLength(1);
    });

    it("partial carrier failure cannot repeat a previously accepted recipient", async () => {
        stub.script(phone(1), "carrierFail");
        const family = await book([0, 1]);
        const jobs = await getJobs(family.clientId);
        for (const job of jobs) await dispatch(job.id);
        const ids = [];
        for (const job of jobs) {
            const [landed] = await getLogs(job.id);
            expect(landed?.providerAcceptanceState).toBe("accepted");
            ids.push(landed!.id);
        }
        await db.message_log.updateMany({ where: { branchId, id: { in: ids } },
            data: { carrierCheckDueAt: new Date(Date.now() - 60_000) } });
        // The suite runs with schedulers disabled. Exercise one carrier poll
        // explicitly against the stub, with the lease granted for this call.
        const lease = jest.spyOn(app.get(SchedulerLeaseService), "holdsLease").mockReturnValue(true);
        try {
            await app.get(SmsCarrierCheckService).checkDueCarrierResults();
        } finally {
            lease.mockRestore();
        }
        expect((await getLogs(jobs[0]!.id))[0]?.carrierResultState).toBe("delivered");
        expect((await getLogs(jobs[1]!.id))[0]?.carrierResultState).toBe("failed");
        await linkService.scheduleForServiceStart(family.schedule.id);
        await trigger.dispatchDueJobs();
        expect(calls().length).toBe(2);
    });

    it("stale preparation or reassignment cannot activate or send a sibling", async () => {
        await db.employee.update({ where: { id: staff[1] }, data: { smsAutomationEnabled: false } });
        const family = await book([0, 1], { startDays: 4 });
        const ready = await prepareV1(family.schedule.id, staff[1]!, [family.cases[1]!.id]);
        const [member] = ready.input.members;
        const stale = { ...ready.input, members: [{ ...member, assignmentVersion: member!.assignmentVersion + 1 }] };
        await postLink(family.schedule.id, "send", stale).expect(409);
        await postLink(family.schedule.id, "send", { ...ready.input, employeeId: staff[0] }).expect(409);
        await postLink(family.schedule.id, "prepare", { employeeId: staff[0], caseIds: family.cases.map(row => row.id) }).expect(409);
        const prepared = () => db.service_record_token.findUniqueOrThrow({
            where: { linkTokenHash: member!.preparedLinkToken },
            select: { active: true, revokedAt: true },
        });
        expect(await prepared()).toEqual({ active: false, revokedAt: null });
        const reassign = async (slots: number[]) => {
            const { body } = await http().get(`/clients/${family.clientId}`).expect(200);
            const response = await http().patch(`/clients/${family.clientId}`).send({
                type: "B-가-2형", voucherIssuanceYear: 2026, fetalType: "TWINS", babyCount: 2, expectedAllocationVersion: body.allocationVersion,
                providers: staff.slice(0, 2).map((employeeId, slot) => ({ employeeId, slot })),
                babyAssignments: family.cases.map(({ babyId }, index) => ({ babyId, providerSlot: slots[index] })),
            });
            expect({ status: response.status, code: response.body.code, fields: response.body.errors?.map((error: { pointer: string; code: string }) => [error.pointer, error.code]) })
                .toEqual({ status: 200, code: undefined, fields: undefined });
        };
        await reassign([0, 0]);
        await reassign([0, 1]);
        const owner = await db.service_record_baby_assignment.findFirstOrThrow({
            where: { branchId, clientId: family.clientId, babyId: family.cases[1]!.babyId!, activeOwner: true },
        });
        expect(owner.version).toBeGreaterThan(member!.assignmentVersion);
        expect((await prepared()).revokedAt).not.toBeNull();
        await postLink(owner.scheduleId, "send", ready.input).expect(409);
        await postLink(owner.scheduleId, "send", { ...ready.input, members: [{ ...member, assignmentVersion: owner.version }] }).expect(409);
        expect(calls().length).toBe(0);
    });

    it("custom template preview matches the adapter and oversized messages are held", async () => {
        const templates = app.get(SystemTemplateService);
        const intro = "QA {{employeeName}} {{clientName}} {{serviceStartDate}}";
        const update = (content: string) => templates.updateForBranch(branchId, key, `${intro}\n${content}`, ownerId);
        for (const variables of ["{{serviceRecordLinks}}", "{{serviceRecordUrl}}", "{{serviceRecordUrl}}\n{{serviceRecordLinks}}"]) {
            await update(variables);
            const family = await book([0, 0]);
            const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
            const { body } = await postLink(family.schedule.id, "send", ready.input).expect(201);
            expect(body.status).toBe("sent");
            const captured = calls().at(-1)!;
            expect(digest(captured.message)).toBe(digest(ready.content));
            expect(rawLinks(captured.message).map(digest)).toEqual(ready.members.map(member => digest(member.serviceRecordUrl)));
        }
        for (const [content, reason] of [
            [`${"가".repeat(1001)}{{serviceRecordLinks}}`, "message_too_large"],
            ["no link placeholder", "missing_link_placeholder"],
        ] as const) {
            await update(content);
            const other = await book([0, 0]);
            const { body } = await postLink(other.schedule.id, "prepare", { employeeId: staff[0], caseIds: other.cases.map(row => row.id) }).expect(400);
            expect(body.code).toBe("VALIDATION_FAILED");
            const [job] = await getJobs(other.clientId);
            const held = await dispatch(job!.id);
            expect({ status: held.status, reason: held.cancelReason?.includes(reason) }).toEqual({ status: "failed", reason: true });
        }
        expect(calls().length).toBe(3);
    });

    it("a task without grouped consent cannot dispatch through ordinary authority", async () => {
        const family = await book([0, 0]);
        const [job] = await getJobs(family.clientId);
        await db.message_trigger_job.update({ where: { id: job!.id }, data: { payload: { ...(job!.payload as object), taskAutomationReference: { version: 1 } } } });
        await dispatch(job!.id);
        expect(calls().length).toBe(0);
        expect(await getLogs(job!.id)).toHaveLength(0);
    });

    it("a household without eligible caregivers makes no carrier call", async () => {
        await db.employee.updateMany({ where: { branchId }, data: { smsAutomationEnabled: false } });
        const family = await book([0, 1], { auto: false, householdSms: true });
        expect((await db.client.findUniqueOrThrow({ where: { id: family.clientId }, select: { smsAutomationEnabled: true } })).smsAutomationEnabled).toBe(true);
        await trigger.dispatchDueJobs();
        expect(calls().length).toBe(0);
    });

    it("employee consent is independent of household opt-out", async () => {
        await db.employee.update({ where: { id: staff[0] }, data: { smsAutomationEnabled: false } });
        const family = await book([0, 1], { householdSms: false });
        const jobs = await getJobs(family.clientId);
        expect(jobs.map(job => job.recipientEmployeeId)).toEqual([staff[1]]);
        await dispatch(jobs[0]!.id);
        expect(calls().length).toBe(1);
        await assertCarrier(jobs[0]!, "둘째 아기 제공기록지");
    });

    it("v1 single pending job can finish while ambiguous legacy is held", async () => {
        const one = await book([0]);
        const two = await book([0, 0], { legacyAutomatic: true });
        for (const family of [one, two]) {
            const [prior] = await getJobs(family.clientId);
            const token = await db.service_record_token.findFirstOrThrow({ where: { branchId, serviceRecordCaseId: family.cases[0]!.id } });
            const url = `https://example.test/service-record/${token.linkTokenHash}`;
            await db.message_trigger_job.update({ where: { id: prior!.id }, data: { status: "canceled" } });
            const legacy = await db.message_trigger_job.create({ data: {
                branchId, ruleId: SERVICE_RECORD_LINK_RULE_ID, scheduledFor: prior!.scheduledFor,
                clientId: family.clientId, employeeScheduleId: family.schedule.id, recipientPhone: phone(0),
                recipientType: "PRIMARY_EMPLOYEE", templateKey: key,
                dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:${family.schedule.id}:primary`,
                payload: { employeeId: staff[0], recipientName: "QA-Caregiver 1", recipientPhone: phone(0),
                    memberId: `employee:${staff[0]}`, buttonUrl: url, templateVariables: {
                        employeeName: "QA-Caregiver 1", clientName: "QA-Household", serviceStartDate: dateAt(0), serviceRecordUrl: url,
                    } },
            } });
            expect((await dispatch(legacy.id)).status).toBe(family === one ? "sent" : "canceled");
        }
        expect(calls().length).toBe(1);
    });

    async function reserveScalarSingleton(ownership: "automatic" | "manual" = "automatic") {
        const employee = { id: staff[0]!, branchId };
        await db.employee.update({ where: employee, data: { smsAutomationEnabled: false } });
        const family = await book([0], { auto: false });
        await db.employee.update({ where: employee, data: { smsAutomationEnabled: true } });
        const { linkToken } = await app.get(ServiceRecordTokenService).issueLink({
            branchId, scheduleId: family.schedule.id, serviceRecordCaseId: family.cases[0]!.id,
            employeeId: staff[0]!, expectedPhone: phone(0), expiresAt: getServiceRecordTokenExpiresAt(family.schedule.endDate),
        });
        const url = `https://example.test/service-record/${linkToken}`;
        const automaticDedupeKey = `${SERVICE_RECORD_LINK_RULE_ID}:schedule:${family.schedule.id}:primary`;
        const job = await db.message_trigger_job.create({ data: {
            branchId, clientId: family.clientId, employeeScheduleId: family.schedule.id, ruleId: SERVICE_RECORD_LINK_RULE_ID,
            scheduledFor: ownership === "manual" ? new Date() : getServiceRecordLinkScheduledFor(family.schedule.startDate),
            recipientType: "PRIMARY_EMPLOYEE", recipientPhone: phone(0), templateKey: key,
            dedupeKey: ownership === "manual" ? `${automaticDedupeKey}:manual:${randomUUID()}` : automaticDedupeKey,
            payload: { employeeId: staff[0]!, recipientName: "QA-Caregiver 1", recipientPhone: phone(0),
                memberId: `employee:${staff[0]}`, buttonUrl: url, templateVariables: {
                    employeeName: "QA-Caregiver 1", clientName: "QA-Household", serviceStartDate: dateAt(0), serviceRecordUrl: url,
                } },
        } });
        return { family, job, linkToken, url };
    }

    it.each(["automatic", "manual"] as const)("removes a refused v1 automatic retry from the due scan after grouped admission (%s job)", async ownership => {
        const { family, job } = await reserveScalarSingleton(ownership);
        stub.script(phone(0), "transientReject");
        await dispatch(job.id);
        stub.clearScripts();
        const [rejected] = await getLogs(job.id);
        expect(rejected).toMatchObject({ status: "failed", providerAcceptanceState: "rejected" });
        expect(rejected!.nextRetryAt).toBeInstanceOf(Date);
        const due = await db.message_log.update({
            where: { id: rejected!.id }, data: { nextRetryAt: new Date(0) },
        });
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(true);
        expect(await getLogs(job.id)).toEqual([due]);

        const source = (await logs.findPendingRetriesSystemScope()).find(log => log.id === due.id);
        expect(source).toBeDefined();
        const retry = app.get(SmsRetryService);
        expect(await retry.retry(source!, "manual")).toBeNull();
        expect(await getLogs(job.id)).toEqual([due]);
        expect(await retry.retry(source!, "automatic")).toBeNull();

        const [retired] = await getLogs(job.id);
        expect(retired).toEqual({ ...due, nextRetryAt: null, updatedAt: retired?.updatedAt });
        expect((await logs.findPendingRetriesSystemScope()).map(log => log.id)).not.toContain(due.id);
        expect(calls()).toHaveLength(1);

        const [group] = (await getJobs(family.clientId)).filter(candidate => candidate.status === "pending");
        await dispatch(group!.id);
        expect(calls()).toHaveLength(2);
        expect(await assertCarrier(group!, "QA-Household")).toHaveLength(1);
    });

    it.each(["delivered", "not-delivered"] as const)("blocks ambiguous v1 admission until explicit reconciliation reports %s", async outcome => {
        const { family, job, linkToken, url } = await reserveScalarSingleton();
        stub.script(phone(0), "throw");
        await dispatch(job.id);
        stub.clearScripts();
        const [unknown] = await getLogs(job.id);
        expect(unknown?.providerAcceptanceState).toBe("uncertain");
        const readLink = () => db.service_record_token.findUniqueOrThrow({ where: { linkTokenHash: linkToken } });
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
        expect(await getJobs(family.clientId)).toHaveLength(1);
        expect((await readLink()).active).toBe(true);
        expect(calls()).toHaveLength(1);

        await app.get(SmsProviderAcceptanceService).reconcile({
            branchId, logId: unknown!.id, actor: ownerId, reason: "QA reconciled carrier history", outcome,
        });
        const reconciled = await getLogs(job.id);
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(outcome === "not-delivered");
        if (outcome === "delivered") {
            expect(await getJobs(family.clientId)).toHaveLength(1);
            expect(calls()).toHaveLength(1);
            await verify(url, phone(0), family.cases[0]!.babyId!, staff[0]!);
        } else {
            const groups = (await getJobs(family.clientId)).filter(group => group.status === "pending" && group.recordMembers.length);
            expect(groups).toHaveLength(1);
            expect((await readLink()).active).toBe(false);
            const source = await logs.findByIdInBranch(branchId, unknown!.id);
            expect(await app.get(SmsRetryService).retry(source!, "manual")).toBeNull();
            await dispatch(groups[0]!.id);
            expect(calls()).toHaveLength(2);
            expect(await assertCarrier(groups[0]!, "QA-Household")).toHaveLength(1);
            expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
        }
        expect(await getLogs(job.id)).toEqual(reconciled);
    });

    it("keeps the v1 credential when a retry descendant is accepted before grouped admission", async () => {
        const { family, job, url } = await reserveScalarSingleton();
        stub.script(phone(0), "reject");
        await dispatch(job.id);
        stub.clearScripts();
        const [rejected] = await getLogs(job.id);
        expect(rejected?.providerAcceptanceState).toBe("rejected");
        const source = await logs.findByIdInBranch(branchId, rejected!.id);
        expect((await app.get(SmsRetryService).retry(source!, "manual"))?.status).toBe("sent");
        expect(digest(rawLinks(calls()[1]!.message)[0]!)).toBe(digest(url));
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
        expect(await getJobs(family.clientId)).toHaveLength(1);
        expect(calls()).toHaveLength(2);
        await verify(url, phone(0), family.cases[0]!.babyId!, staff[0]!);
    });

    it.each(["legacy", "grouped"] as const)("releases a %s successor after reconciling an ambiguous v1 retry descendant", async successor => {
        const { family, job, url } = await reserveScalarSingleton();
        stub.script(phone(0), "reject");
        await dispatch(job.id);
        const [original] = await getLogs(job.id);
        stub.script(phone(0), "throw");
        const retry = await app.get(SmsRetryService).retryById(branchId, original!.id);
        expect(retry.providerAcceptanceState).toBe("uncertain");
        stub.clearScripts();
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
        expect((await getJobs(family.clientId)).map(row => row.id)).toEqual([job.id]);
        expect(calls()).toHaveLength(2);

        await app.get(SmsProviderAcceptanceService).reconcile({
            branchId, logId: retry.id, actor: ownerId, reason: "QA confirmed no retry delivery", outcome: "not-delivered",
        });
        const history = await getLogs(job.id);
        if (successor === "legacy") {
            expect((await app.get(SmsRetryService).retryById(branchId, retry.id)).status).toBe("sent");
            expect(digest(rawLinks(calls()[2]!.message)[0]!)).toBe(digest(url));
            await verify(url, phone(0), family.cases[0]!.babyId!, staff[0]!);
        } else {
            expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(true);
            const [group] = (await getJobs(family.clientId)).filter(candidate => candidate.status === "pending");
            await dispatch(group!.id);
            expect(await assertCarrier(group!, "QA-Household")).toHaveLength(1);
            expect(await getLogs(job.id)).toEqual(history);
        }
        expect(calls()).toHaveLength(3);
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
    });

    it("admits one successor when v1 retry and grouped scheduling race", async () => {
        const { family, job, url } = await reserveScalarSingleton();
        stub.script(phone(0), "reject");
        await dispatch(job.id);
        stub.clearScripts();
        const [rejected] = await getLogs(job.id);
        expect(rejected?.providerAcceptanceState).toBe("rejected");

        const [admitted, retried] = await Promise.all([
            linkService.scheduleForServiceStart(family.schedule.id),
            app.get(SmsRetryService).retryById(branchId, rejected!.id).catch(error => {
                if (error?.status !== 409) throw error;
                return null;
            }),
        ]);
        if (admitted) {
            expect(retried).toBeNull();
            const [group] = (await getJobs(family.clientId)).filter(candidate => candidate.status === "pending");
            await dispatch(group!.id);
            expect(await assertCarrier(group!, "QA-Household")).toHaveLength(1);
        } else {
            expect(retried?.status).toBe("sent");
            expect(digest(rawLinks(calls()[1]!.message)[0]!)).toBe(digest(url));
            await verify(url, phone(0), family.cases[0]!.babyId!, staff[0]!);
        }
        expect(calls()).toHaveLength(2);
        expect(await linkService.scheduleForServiceStart(family.schedule.id)).toBe(false);
        expect((await getJobs(family.clientId)).filter(candidate => candidate.status === "pending")).toHaveLength(0);
    });

    it("reschedules a pending v1 singleton in place when its start date changes", async () => {
        const employee = { id: staff[0], branchId };
        await db.employee.update({ where: employee, data: { smsAutomationEnabled: false } });
        const family = await book([0], { auto: false });
        await db.employee.update({ where: employee, data: { smsAutomationEnabled: true } });
        const token = await app.get(ServiceRecordTokenService).issueLink({ branchId, scheduleId: family.schedule.id,
            serviceRecordCaseId: family.cases[0]!.id, employeeId: staff[0]!, expectedPhone: phone(0),
            expiresAt: getServiceRecordTokenExpiresAt(family.schedule.endDate) });
        const url = `https://example.test/service-record/${token.linkToken}`;
        const legacy = await db.message_trigger_job.create({ data: {
            branchId, ruleId: SERVICE_RECORD_LINK_RULE_ID, scheduledFor: getServiceRecordLinkScheduledFor(family.schedule.startDate),
            clientId: family.clientId, employeeScheduleId: family.schedule.id, recipientPhone: phone(0),
            recipientType: "PRIMARY_EMPLOYEE", templateKey: key,
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:${family.schedule.id}:primary`,
            payload: { employeeId: staff[0], recipientName: "QA-Caregiver 1", recipientPhone: phone(0),
                memberId: `employee:${staff[0]}`, buttonUrl: url, templateVariables: {
                    employeeName: "QA-Caregiver 1", clientName: "QA-Household", serviceStartDate: dateAt(0), serviceRecordUrl: url,
                } },
        } });
        const newStart = dateAt(4);
        await db.employee_schedule.update({ where: { id: family.schedule.id, branchId }, data: { startDate: new Date(newStart) } });
        expect(await linkService.scheduleForServiceStart(family.schedule.id, { rescheduleAutomatic: true, branchId })).toBe(true);
        const jobs = await getJobs(family.clientId);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({ id: legacy.id, status: "pending", scheduledFor: getServiceRecordLinkScheduledFor(new Date(newStart)),
            recipientEmployeeId: null, recordMembers: [], payload: { templateVariables: { serviceStartDate: newStart } } });
        expect((await dispatch(legacy.id)).status).toBe("pending");
        expect(await getLogs(legacy.id)).toHaveLength(0);
        expect(stub.sendCalls).toHaveLength(0);
    });

    it("recomputes an automatic group after a source change at the provider boundary", async () => {
        const family = await book([0, 0]);
        const [job] = await getJobs(family.clientId);
        const ledger = app.get(SmsProviderAcceptanceService);
        const prepareLog = ledger.prepare.bind(ledger);
        const renamed = "QA-Caregiver after preview";
        const moved = jest.spyOn(ledger, "prepare").mockImplementationOnce(async (...args) => {
            const log = await prepareLog(...args);
            await db.employee.update({ where: { id: staff[0], branchId }, data: { name: renamed } });
            return log;
        });
        try {
            expect((await dispatch(job!.id)).cancelReason).toBe(RECORD_LINK_GROUP_CHANGED);
        } finally {
            moved.mockRestore();
        }
        expect(stub.sendCalls).toHaveLength(0);
        expect(await getLogs(job!.id)).toMatchObject([{ status: "failed", providerAcceptanceState: "prepared", providerCallStartedAt: null }]);
        const pending = (await getJobs(family.clientId)).filter(item => item.status === "pending");
        expect(pending).toHaveLength(1);
        expect(pending[0]!.id).not.toBe(job!.id);
        expect((await dispatch(pending[0]!.id)).status).toBe("sent");
        await assertCarrier(pending[0]!, renamed);
        expect(stub.sendCalls).toHaveLength(1);
    });

    it("refreshes the edited caregiver's group without replacing another caregiver's job", async () => {
        const family = await book([0, 1, 2, 3, 0]);
        const before = await getJobs(family.clientId);
        const original = before.find(job => job.recipientEmployeeId === staff[2]);
        const renamed = "QA-Renamed third caregiver";
        const newPhone = phone(5);
        await http().patch(`/employees?id=${staff[2]}`).send({ name: renamed, phone: newPhone }).expect(200);
        const jobs = await getJobs(family.clientId);
        expect(jobs).toHaveLength(5);
        for (const unaffected of before.filter(job => job.id !== original!.id)) {
            expect(jobs.find(job => job.id === unaffected.id)).toMatchObject({ status: "pending", updatedAt: unaffected.updatedAt });
        }
        expect(jobs.find(job => job.id === original!.id)).toMatchObject({ status: "canceled" });
        const pending = jobs.find(job => job.recipientEmployeeId === staff[2] && job.status === "pending");
        expect(pending).toMatchObject({ recipientPhone: newPhone, recordMembers: [{ serviceRecordCaseId: family.cases[2]!.id }] });
        expect((await dispatch(pending!.id)).status).toBe("sent");
        await assertCarrier(pending!, renamed);
        expect(stub.sendCalls.map(call => call.receiver)).toEqual([newPhone]);
    });

    it("failure before a message log creates no duplicate recipient", async () => {
        const family = await book([0, 0]);
        const [job] = await getJobs(family.clientId);
        const ledger = app.get(SmsProviderAcceptanceService);
        const beforeLog = jest.spyOn(ledger, "prepare").mockRejectedValueOnce(new Error("synthetic pre-log failure"));
        try { await dispatch(job!.id); } finally { beforeLog.mockRestore(); }
        expect(await getLogs(job!.id)).toHaveLength(0);
        expect(calls().length).toBe(0);
        await linkService.scheduleForServiceStart(family.schedule.id);
        for (const pending of (await getJobs(family.clientId)).filter(item => item.status === "pending")) await dispatch(pending.id);
        expect(calls().length).toBe(1);
    });

    it("a rejection after a message log respects the retry policy", async () => {
        stub.script(phone(0), "transientReject");
        const where = { id: SERVICE_RECORD_LINK_RULE_ID };
        const original = await db.message_trigger_rule.findUniqueOrThrow({ where, select: { retryOnFailure: true } });
        try {
            await db.message_trigger_rule.update({ where, data: { retryOnFailure: false } });
            const blocked = await book([0, 0]);
            const [blockedJob] = await getJobs(blocked.clientId);
            await dispatch(blockedJob!.id);
            const [noRetry] = await getLogs(blockedJob!.id);
            expect(noRetry?.providerAcceptanceState).toBe("rejected");
            expect(noRetry?.nextRetryAt).toBeNull();

            await db.message_trigger_rule.update({ where, data: { retryOnFailure: true } });
            const family = await book([0, 0]);
            const [job] = await getJobs(family.clientId);
            await dispatch(job!.id);
            const [failed] = await getLogs(job!.id);
            expect(failed?.providerAcceptanceState).toBe("rejected");
            expect(calls().length).toBe(2);
            expect(failed?.nextRetryAt).not.toBeNull();
            await db.message_log.update({ where: { id: failed!.id }, data: { nextRetryAt: new Date(Date.now() - 1_000) } });
            stub.clearScripts();
            const entry = await logs.findByIdInBranch(branchId, failed!.id);
            await app.get(SmsRetryService).retry(entry!, "automatic");
            expect(calls().length).toBe(3);
            expect(digest(calls()[1]!.message)).toBe(digest(calls()[2]!.message));
        } finally {
            await db.message_trigger_rule.update({ where, data: original });
        }
    });

    it("an unknown carrier outcome is reconciled before a new submission", async () => {
        stub.script(phone(0), "throw");
        const family = await book([0, 0]);
        const [job] = await getJobs(family.clientId);
        await dispatch(job!.id);
        const [unknown] = await getLogs(job!.id);
        expect(unknown?.providerAcceptanceState).toBe("uncertain");
        stub.clearScripts();
        await linkService.scheduleForServiceStart(family.schedule.id);
        const source = await logs.findByIdInBranch(branchId, unknown!.id);
        await app.get(SmsRetryService).retry(source!, "automatic");
        expect(calls().length).toBe(1);
        const reconciled = await app.get(SmsProviderAcceptanceService).reconcile({
            branchId, logId: unknown!.id, actor: ownerId, reason: "QA transport trace confirmed no delivery", outcome: "not-delivered",
        });
        expect(reconciled.providerAcceptanceState).toBe("reconciled_not_delivered");
        await app.get(SmsRetryService).retry(reconciled, "manual");
        expect(calls().length).toBe(2);
    });

    it("reset one prepared case leaves its sibling session usable", async () => {
        const family = await book([0, 0], { legacyAutomatic: true });
        const ready = await prepareV1(family.schedule.id, staff[0]!, family.cases.map(row => row.id));
        const [first, sibling] = ready.members;
        const session = await verify(sibling!.serviceRecordUrl, phone(0), sibling!.babyId, staff[0]!);
        const { body: reset } = await postLink(family.schedule.id, "reset", {
            employeeId: staff[0], members: [{ caseId: first!.caseId, assignmentVersion: first!.assignmentVersion }],
        }).expect(201);
        expect(reset.members.map((member: Member) => member.caseId)).toEqual([first!.caseId]);
        expect(digest(reset.members[0].serviceRecordUrl)).toBe(digest(first!.serviceRecordUrl));
        await http().get("/service-record/context").auth(session, { type: "bearer" }).expect(200);
        expect(calls().length).toBe(0);
    });

    it("sends the default v2 preview once through the admin API and keeps a v1 compatibility fixture", async () => {
        const family = await book([0, 1, 0, 0], { startDays: 4 });
        const ids = family.cases.map(item => item.id);
        const employeeId = staff[0]!;
        const legacy = await prepareV1(family.schedule.id, employeeId, [ids[0]!, ids[2]!]);
        expect(rawLinks(legacy.content)).toHaveLength(2);
        expect((await getJobs(family.clientId)).map(job => (job.payload as unknown as MessageTriggerJobPayload).recordLinkGroup?.version))
            .toEqual([2, 1]);

        await app.get(SystemTemplateService).updateForBranch(branchId, key,
            "QA {{employeeName}} {{clientName}} {{serviceStartDate}}\n{{serviceRecordUrl}}\n{{serviceRecordLinks}}", ownerId);
        const { preview, input } = await prepareBundle(family.schedule.id, employeeId, [ids[0]!, ids[2]!]);
        const other = await prepareBundle(family.schedule.id, employeeId, [ids[2]!, ids[3]!]);
        const token = input.members[0]!.preparedLinkToken;
        expect(new Set(input.members.map(member => digest(member.preparedLinkToken))).size).toBe(1);
        expect(rawLinks(preview.previewContent).map(digest)).toEqual([digest(preview.serviceRecordUrl)]);
        expect(digest(preview.buttonUrl!)).toBe(digest(preview.serviceRecordUrl));

        const send = (body: object) => postLink(family.schedule.id, "send", body);
        await send({ ...input, version: undefined }).expect(409);
        await send({ ...input, version: 3 }).expect(400);
        await send({ ...input, members: [input.members] }).expect(400);
        await send({ ...input, members: [input.members[0], other.input.members[0]] }).expect(409);
        await send({ ...input, members: [input.members[0], { ...other.input.members[1], preparedLinkToken: token }] }).expect(409);
        await send({ ...input, employeeId: staff[1] }).expect(409);
        expect(calls()).toHaveLength(0);

        const results = await Promise.all([send(input).expect(201), send(input).expect(201)]);
        const jobId = results[0]!.body.jobId;
        expect(results.map(result => result.body.jobId)).toEqual([jobId, jobId]);
        expect(calls()).toHaveLength(1);
        expect(digest(calls()[0]!.message)).toBe(digest(preview.previewContent));
        const stored = (await getJobs(family.clientId)).find(job => job.id === jobId)!;
        expect(stored.payload).toMatchObject({ recordLinkGroup: { version: 2, bundleId: preview.bundleId,
            members: input.members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
            accessMembers: input.members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
        } });
        expect(JSON.stringify(stored.payload).includes(token)).toBe(false);
        const tokens = app.get(ServiceRecordTokenService);
        const session = await bundleSession(token, phone(0));
        const contexts = await tokens.resolveAccessContexts(session, token);
        expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toEqual([ids[0], ids[2]]);
        await expect(tokens.resolveAccess(session, token, ids[1])).resolves.toBeNull();
        await expect(tokens.resolveAccess(session, token, ids[3])).resolves.toBeNull();
    });

    it("requires reconfirmation if the v2 message changes after admission", async () => {
        const family = await book([0, 0]);
        const { input } = await prepareBundle(family.schedule.id, staff[0]!, family.cases.map(item => item.id));
        const queued = await app.get(ServiceRecordLinkGroupService).send(branchId, family.schedule.id, input, ownerId);
        await app.get(SystemTemplateService).updateForBranch(branchId, key,
            "QA {{employeeName}} {{clientName}} {{serviceStartDate}}\n{{serviceRecordLinks}}", ownerId);
        expect(await dispatch(queued.jobId)).toMatchObject({ status: "canceled", cancelReason: RECORD_LINK_GROUP_CHANGED });
        expect(calls()).toHaveLength(0);
    });

    it("replays a quiet-hours v2 job from its persisted snapshot digest", async () => {
        const family = await book([0, 0]);
        const { input, preview } = await prepareBundle(family.schedule.id, staff[0]!, family.cases.map(item => item.id));
        const { jobId } = await app.get(ServiceRecordLinkGroupService).send(branchId, family.schedule.id, input, ownerId);

        await setCaregiverQuietHours(true);
        expect((await dispatch(jobId)).status).toBe("pending");
        const [draft] = await getLogs(jobId);
        expect(draft).toMatchObject({ status: "pending", providerAcceptanceState: "prepared", providerCallStartedAt: null,
            variables: { quietHoursDisposition: "DEFER" } });
        expect(calls()).toHaveLength(0);
        const held = (await getJobs(family.clientId)).find(job => job.id === jobId)!;
        expect(JSON.stringify(held.payload).includes(input.members[0]!.preparedLinkToken)).toBe(false);

        await setCaregiverQuietHours(false);
        const releaseAt = new Date();
        await db.$transaction([
            db.message_trigger_job.update({ where: { id: jobId }, data: { nextAttemptAt: releaseAt } }),
            db.message_log.update({ where: { id: draft!.id }, data: {
                variables: { ...draft!.variables as Prisma.JsonObject, quietHoursReleaseAt: releaseAt.toISOString() },
            } }),
        ]);
        expect((await dispatch(jobId)).status).toBe("sent");
        expect(await getLogs(jobId)).toMatchObject([{ id: draft!.id, providerAcceptanceState: "accepted" }]);
        expect(calls().map(call => digest(call.message))).toEqual([digest(preview.previewContent)]);
    });

    it("charges only a newly due case in a v2 automatic job with both cases accessible and keeps the other caregiver on v1", async () => {
        await db.employee.updateMany({ where: { branchId }, data: { smsAutomationEnabled: false } });
        const family = await book([0, 0, 1], { auto: false });
        const [first, second, third] = family.cases;
        const ready = await prepareV1(family.schedule.id, staff[0]!, [first!.id]);
        const { body } = await postLink(family.schedule.id, "send", ready.input).expect(201);
        expect(body.status).toBe("sent");
        await db.employee.updateMany({ where: { branchId, id: { in: staff.slice(0, 2) } }, data: { smsAutomationEnabled: true } });
        const groups = app.get(ServiceRecordLinkGroupService);
        await expect(linkService.scheduleForServiceStart(family.schedule.id)).resolves.toBe(true);
        await groups.schedule(branchId, family.schedule.id);
        const pending = (await getJobs(family.clientId)).filter(job => job.status === "pending");
        expect(pending).toHaveLength(2);
        const bundleJob = pending.find(job => job.recipientEmployeeId === staff[0])!;
        const singleton = pending.find(job => job.recipientEmployeeId === staff[1])!;
        expect(bundleJob.payload).toMatchObject({ recordLinkGroup: {
            version: 2, members: [{ caseId: second!.id }], accessMembers: [{ caseId: first!.id }, { caseId: second!.id }],
        } });
        expect(bundleJob.recordMembers.map(row => row.serviceRecordCaseId)).toEqual([second!.id]);
        expect(singleton.payload).toMatchObject({ recordLinkGroup: { version: 1, members: [{ caseId: third!.id }] } });
        expect((await dispatch(bundleJob.id)).status).toBe("sent");
        expect((await dispatch(singleton.id)).status).toBe("sent");
        const urls = rawLinks(calls()[1]!.message);
        expect(urls).toHaveLength(1);
        const token = new URL(urls[0]!).pathname.split("/").at(-1)!;
        const session = await bundleSession(token, phone(0));
        const contexts = await app.get(ServiceRecordTokenService).resolveAccessContexts(session, token);
        expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toEqual([first!.id, second!.id]);
        await verify(rawLinks(calls()[2]!.message)[0]!, phone(1), third!.babyId!, staff[1]!);
        await expect(groups.schedule(branchId, family.schedule.id)).resolves.toBe(false);
        expect(calls()).toHaveLength(3);
    });

    it("holds a v2 unknown carrier outcome until reconciliation and omits credentials from diagnostic logs", async () => {
        const capturedLoggers = (["log", "warn", "error", "debug", "verbose"] as const)
            .map(level => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
        try {
            const family = await book([0, 0]);
            const { input } = await prepareBundle(family.schedule.id, staff[0]!, family.cases.map(item => item.id));
            const token = input.members[0]!.preparedLinkToken;
            const groups = app.get(ServiceRecordLinkGroupService);
            const queued = await groups.send(branchId, family.schedule.id, input, ownerId);
            stub.script(phone(0), "throw");
            await dispatch(queued.jobId);
            const [unknown] = await getLogs(queued.jobId);
            expect(unknown?.providerAcceptanceState).toBe("uncertain");
            stub.clearScripts();
            const source = await logs.findByIdInBranch(branchId, unknown!.id);
            await app.get(SmsRetryService).retry(source!, "automatic");
            const replay = await groups.send(branchId, family.schedule.id, input, ownerId);
            expect(replay.jobId).toBe(queued.jobId);
            await dispatch(replay.jobId);
            expect(calls()).toHaveLength(1);
            const reconciled = await app.get(SmsProviderAcceptanceService).reconcile({
                branchId, logId: unknown!.id, actor: ownerId, reason: "QA confirmed no delivery", outcome: "not-delivered",
            });
            await app.get(SmsRetryService).retry(reconciled, "manual");
            expect(calls()).toHaveLength(2);
            expect(digest(calls()[0]!.message)).toBe(digest(calls()[1]!.message));
            const session = await bundleSession(token, phone(0));
            const printed = inspect(capturedLoggers.flatMap(logger => logger.mock.calls), { depth: 6 });
            for (const secret of [token, session, phone(0), formattedPhone(0), "QA-Household", "QA-Caregiver 1"]) {
                expect(printed.includes(secret)).toBe(false);
            }
        } finally {
            capturedLoggers.forEach(logger => logger.mockRestore());
        }
    });

    it("a v1 admin reset retires only the chosen member of a v2 bundle without sending", async () => {
        const family = await book([0, 0]);
        const groups = app.get(ServiceRecordLinkGroupService);
        const { input } = await prepareBundle(family.schedule.id, staff[0]!, family.cases.map(item => item.id));
        const token = input.members[0]!.preparedLinkToken;
        const queued = await groups.send(branchId, family.schedule.id, input, ownerId);
        const session = await bundleSession(token, phone(0));
        const [first, sibling] = input.members;
        const reset = await postLink(family.schedule.id, "reset", { employeeId: staff[0], members: [{
            caseId: first!.caseId, assignmentVersion: first!.assignmentVersion,
        }] }).expect(201);
        expect(reset.body.version).toBeUndefined();
        expect(reset.body.members[0].serviceRecordUrl.includes("efl_bundle__")).toBe(false);
        const tokens = app.get(ServiceRecordTokenService);
        await expect(tokens.resolveAccess(session, token, first!.caseId)).resolves.toBeNull();
        await expect(tokens.resolveAccess(session, token, sibling!.caseId)).resolves.toMatchObject({ serviceRecordCaseId: sibling!.caseId });
        expect((await dispatch(queued.jobId)).status).toBe("canceled");
        expect(calls()).toHaveLength(0);
    });

    it("revokes the surviving bundle session on scalar reset after the household shrinks", async () => {
        const employeeId = staff[0]!;
        const family = await book([0, 0], { legacyAutomatic: true });
        const [retired, survivor] = family.cases;
        const [automatic] = await getJobs(family.clientId);
        expect(automatic).toMatchObject({ status: "pending", payload: { recordLinkGroup: { version: 1 } } });
        const oldTokens = await db.service_record_token.findMany({
            where: { branchId, employeeId, scheduleId: family.schedule.id, active: true, revokedAt: null },
        });
        expect(oldTokens).toHaveLength(2);
        const oldToken = oldTokens.find(row => row.serviceRecordCaseId === survivor!.id)!;
        const oldSession = await verify(`https://example.test/service-record/${oldToken.linkTokenHash}`, phone(0), survivor!.baby!.id, employeeId);
        const { input } = await prepareBundle(family.schedule.id, employeeId, family.cases.map(item => item.id));
        const bundleToken = input.members[0]!.preparedLinkToken;
        await app.get(ServiceRecordLinkGroupService).send(branchId, family.schedule.id, input, ownerId);
        const session = await bundleSession(bundleToken, phone(0));

        await db.$transaction(async tx => {
            await lockClientForScheduleWrite(tx, branchId, family.clientId);
            await persistClientAllocation(tx, { branchId, clientId: family.clientId }, {
                providers: [{ slot: 0, employeeId }], fetalType: "SINGLETON", unchanged: false,
                retired: [retired!.baby!.id],
                assignments: [{ babyId: survivor!.baby!.id, ordinal: survivor!.baby!.ordinal, providerSlot: 0 }],
            }, family.schedule.id);
        });
        const tokens = app.get(ServiceRecordTokenService);
        const beforeReset = await tokens.resolveAccess(session, bundleToken, survivor!.id);
        expect(beforeReset?.serviceRecordCaseId).toBe(survivor!.id);
        await caregiverContext(oldSession).expect(200);
        const otherToken = oldTokens.find(row => row.serviceRecordCaseId === retired!.id)!;
        const retiredState = await db.service_record_token.findUniqueOrThrow({ where: { id: otherToken.id } });

        // The admin route requires an explicit selection when historical cases remain.
        const { serviceRecordUrl } = await linkService.resetLink(family.schedule.id);
        expect(await tokens.resolveAccess(session, bundleToken, survivor!.id) === null).toBe(true);
        expect(serviceRecordUrl.includes("efl_bundle__")).toBe(false);
        await caregiverContext(oldSession).expect(401);
        expect((await legacyStatus(oldToken.linkTokenHash).expect(200)).body.valid).toBe(false);
        expect(await db.service_record_token.findUniqueOrThrow({ where: { id: oldToken.id } }))
            .toMatchObject({ active: false, revokedAt: expect.any(Date), accessTokenHash: null, verifiedAt: null });
        expect(await db.service_record_token.findUniqueOrThrow({ where: { id: otherToken.id } })).toEqual(retiredState);
        await verify(serviceRecordUrl, phone(0), survivor!.baby!.id, employeeId);
        expect(calls()).toHaveLength(0);
    });

    it("resets a scalar link without a prior bundle or an SMS send", async () => {
        const { family } = await reserveScalarSingleton();
        const { body } = await postLink(family.schedule.id, "reset", {}).expect(201);

        expect(body.kind).toBe("legacy");
        expect(body.serviceRecordUrl.includes("efl_bundle__")).toBe(false);
        await verify(body.serviceRecordUrl, phone(0), family.cases[0]!.baby!.id, staff[0]!);
        expect(calls()).toHaveLength(0);
    });

    it("record link routes use only the assigned employee phone", async () => {
        const family = await book([0]);
        const prepareInput = { employeeId: staff[0], caseIds: [family.cases[0]!.id] };
        await postLink(family.schedule.id, "prepare", { ...prepareInput, recipientPhone: phone(1) }).expect(409);
        await postLink(family.schedule.id, "prepare", { recipientPhone: phone(1) }).expect(409);
        await postLink(family.schedule.id, "prepare", { ...prepareInput, caseId: family.cases[0]!.id }).expect(400);
        const { body: targets } = await http().get(`/admin/service-records/schedules/${family.schedule.id}/link-targets`).expect(200);
        expect(targets.targets.map((target: { recipientPhone: string }) => target.recipientPhone)).toEqual([phone(0)]);
        const ready = await prepareV1(family.schedule.id, staff[0]!, prepareInput.caseIds);
        await postLink(family.schedule.id, "send", { ...ready.input, recipientPhone: phone(1) }).expect(409);
        await postLink(family.schedule.id, "send", { ...ready.input, recipientPhone: formattedPhone(0) }).expect(201);
        expect(calls().map(call => call.receiver)).toEqual([phone(0)]);
        const sent = (await getJobs(family.clientId)).find(job => job.status === "sent");
        expect((sent?.payload as { sentByUserId?: string })?.sentByUserId).toBe(ownerId);
    });
});
