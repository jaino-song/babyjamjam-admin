import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { Prisma } from "@prisma/client";

import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { persistClientAllocation } from "application/services/client-allocation.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ServiceRecordLinkGroupService } from "application/services/service-record-link-group.service";
import { RECORD_LINK_GROUP_CHANGED } from "application/services/service-record-link-group-source";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import { ServiceRecordTokenService } from "application/services/service-record-token.service";
import { SmsRetryService } from "application/services/sms-retry.service";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";
import { SYSTEM_TEMPLATE_REGISTRY, SystemTemplateKey } from "domain/constants/system-template-registry";
import type { MessageTriggerJobPayload } from "domain/entities/message-trigger-job.entity";
import { ALIGO_SMS_API_PORT } from "domain/ports/aligo-sms-api.port";
import { EFORMSIGN_CLIENT_REPOSITORY } from "domain/repositories/eformsign.client.interface";
import { MESSAGE_LOG_REPOSITORY, type IMessageLogRepository } from "domain/repositories/message-log.repository.interface";
import { AligoApiClient } from "infrastructure/api/aligo-api.client";
import { PrismaService } from "infrastructure/database/prisma.service";
import { TenantModule } from "infrastructure/tenant/tenant.module";
import { E2eEformsignClientStub } from "infrastructure/vendor-stubs/e2e-vendor-stubs";
import { ClientModule } from "module/client.module";
import { EmployeeModule } from "module/employee.module";
import { EmployeeScheduleModule } from "module/employee-schedule.module";
import { MessageDeliveryModule } from "module/message-delivery.module";
import { SchedulerLeaseModule } from "module/scheduler-lease.module";

import { ScriptedAligoStub } from "../../e2e/helpers/scripted-aligo.stub";
import { createBranch, createClient, createEmployee, createEmployeeSchedule, createUser } from "../helpers/factories";
import { assertThrowawayTarget, describeReal } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";

const key = SystemTemplateKey.SERVICE_RECORD_LINK;
const day = (offset: number) => new Date(new Date(Date.now() + offset * 86_400_000 + 32_400_000).toISOString().slice(0, 10));
const links = (message: string) => message.match(/https?:\/\/[^\s]+\/service-record\/efl_[A-Za-z0-9_-]+/g) ?? [];
const digits = (phone: string) => phone.replace(/\D/g, "");

describeReal("service-record bundle SMS compatibility over PostgreSQL", () => {
    jest.setTimeout(45_000);
    const carrier = new ScriptedAligoStub();
    let app: INestApplication;
    let db: PrismaService;
    let groups: ServiceRecordLinkGroupService;
    let tokens: ServiceRecordTokenService;
    let linkService: ServiceRecordLinkService;
    let triggers: MessageTriggerService;
    let actorId: string;

    beforeAll(async () => {
        assertThrowawayTarget();
        const module = await Test.createTestingModule({ imports: [
            ConfigModule.forRoot({
                isGlobal: true,
                ignoreEnvFile: true,
                skipProcessEnv: true,
                load: [() => ({ E2E_VENDOR_STUBS: "1", STORAGE_BOOTSTRAP_DISABLED: "1" })],
            }),
            TenantModule, ClientModule, EmployeeModule, EmployeeScheduleModule, MessageDeliveryModule, SchedulerLeaseModule,
        ] })
            .overrideProvider(AligoApiClient).useValue(carrier)
            .overrideProvider(EFORMSIGN_CLIENT_REPOSITORY).useValue(new E2eEformsignClientStub())
            .compile();
        if (module.get(ALIGO_SMS_API_PORT) !== carrier) throw new Error("Bundle SMS fixtures require the scripted carrier");
        app = module.createNestApplication({ logger: false });
        await app.init();
        db = app.get(PrismaService);
        groups = app.get(ServiceRecordLinkGroupService);
        tokens = app.get(ServiceRecordTokenService);
        linkService = app.get(ServiceRecordLinkService);
        triggers = app.get(MessageTriggerService);
        actorId = (await createUser(db, new RowTracker(), { name: "QA-Bundle operator", role: "owner" })).id;
        const content = SYSTEM_TEMPLATE_REGISTRY[key].defaultContent;
        await db.system_template.upsert({ where: { templateKey: key }, create: { templateKey: key, content }, update: { content } });
    });
    beforeEach(() => carrier.reset());
    afterAll(async () => { await app?.close(); });

    async function fixture(initial: (0 | 1 | null)[], startOffset = -1) {
        // Assignment and credential history belong to this throwaway database.
        const tracker = new RowTracker();
        const { id: branchId } = await createBranch(db, tracker, { smsSenderApprovalStatus: "approved" });
        const primary = await createEmployee(db, tracker, { branchId, smsAutomationEnabled: true });
        const secondary = await createEmployee(db, tracker, { branchId, smsAutomationEnabled: true });
        const startDate = day(startOffset);
        const endDate = day(14);
        const client = await createClient(db, tracker, {
            branchId, voucherClient: true, serviceStatus: "active",
            startDate, endDate, duration: 10, bookingConfirmedAt: day(-3),
        });
        const scope = { branchId, clientId: client.id };
        const schedule = await createEmployeeSchedule(db, tracker, { clientId: client.id, primaryEmployeeId: primary.id }, {
            branchId, secondaryEmployeeId: secondary.id, startDate, endDate,
        });
        const providers = [{ slot: 0 as const, employeeId: primary.id }, { slot: 1 as const, employeeId: secondary.id }];
        const allocate = (assignments: Parameters<typeof persistClientAllocation>[2]["assignments"], previous: number | null) =>
            db.$transaction(async tx => {
                await lockServiceRecordWriteSet(tx, { ...scope, scheduleIds: [schedule.id] });
                await persistClientAllocation(tx, scope, {
                    fetalType: initial.length === 2 ? "TWINS" : "TRIPLETS", providers, retired: [], unchanged: false, assignments,
                }, schedule.id, previous);
            });
        await allocate(initial.map((providerSlot, index) => ({ babyId: null, ordinal: index + 1, providerSlot })), null);
        const babies = await db.client_baby.findMany({ where: scope, orderBy: { ordinal: "asc" } });
        const cases = [];
        for (const baby of babies) {
            cases.push(await db.service_record_case.create({ data: {
                ...scope, babyId: baby.id, startDate, endDate, requiredSessionCount: 10, status: "IN_PROGRESS",
            } }));
        }
        const assign = (slots: (0 | 1 | null)[]) => allocate(babies.map(({ id, ordinal }, index) => ({
            babyId: id, ordinal, providerSlot: slots[index]!,
        })), schedule.id);
        const jobs = () => db.message_trigger_job.findMany({ where: { ...scope, ruleId: SERVICE_RECORD_LINK_RULE_ID },
            include: { recordMembers: true }, orderBy: { createdAt: "asc" } });
        const dispatch = (id: string) => triggers.dispatchPendingJobNow(id, { expectedBranchId: branchId });
        return { branchId, clientId: client.id, scheduleId: schedule.id, primary, secondary, cases, assign, jobs, dispatch };
    }

    async function prepare(f: Awaited<ReturnType<typeof fixture>>, caseIds = f.cases.map(item => item.id)) {
        const preview = await groups.prepareBundle(f.branchId, f.scheduleId, { employeeId: f.primary.id, caseIds });
        const input = { version: preview.version, employeeId: f.primary.id, requestId: randomUUID(), members: preview.members };
        const token = preview.members[0]!.preparedLinkToken;
        return { preview, input, token };
    }

    async function session(token: string, phone: string) {
        const result = await tokens.verifyPhoneAndMintAccess(token, phone);
        if (!result.ok) throw new Error("Fixture bundle verification failed");
        return result.accessToken;
    }

    it("adds a case in the same schedule without recharging the v1 case or changing its old access", async () => {
        const f = await fixture([0, null, 1]);
        await expect(linkService.scheduleForServiceStart(f.scheduleId)).resolves.toBe(true);
        const jobs = await f.jobs();
        const first = jobs.find(job => job.recipientEmployeeId === f.primary.id)!;
        const singleton = jobs.find(job => job.recipientEmployeeId === f.secondary.id)!;
        expect(first.payload).toMatchObject({ recordLinkGroup: { version: 1, members: [{ caseId: f.cases[0]!.id }] } });
        expect((await f.dispatch(first.id)).status).toBe("sent");
        expect((await f.dispatch(singleton.id)).status).toBe("sent");
        const original = links(carrier.sendCalls[0]!.message);
        expect(original).toHaveLength(1);
        const originalToken = new URL(original[0]!).pathname.split("/").at(-1)!;
        const originalSession = await session(originalToken, f.primary.phone);
        await f.assign([0, 0, 1]);
        expect(await tokens.resolveAccess(originalSession)).toMatchObject({ serviceRecordCaseId: f.cases[0]!.id });
        expect(await linkService.scheduleForServiceStart(f.scheduleId)).toBe(true);
        await groups.schedule(f.branchId, f.scheduleId);
        const [bundleJob] = (await f.jobs()).filter(job => job.status === "pending");
        expect(bundleJob?.recordMembers.map(item => item.serviceRecordCaseId)).toEqual([f.cases[1]!.id]);
        expect(bundleJob?.payload).toMatchObject({ recordLinkGroup: { version: 2,
            accessMembers: f.cases.slice(0, 2).map(item => ({ caseId: item.id, assignmentVersion: 1 })),
        } });
        await Promise.all([f.dispatch(bundleJob!.id), f.dispatch(bundleJob!.id)]);
        expect(carrier.sendCalls).toHaveLength(3);
        const delivered = links(carrier.sendCalls[2]!.message);
        expect(delivered).toHaveLength(1);
        const token = new URL(delivered[0]!).pathname.split("/").at(-1)!;
        const access = await session(token, f.primary.phone);
        const contexts = await tokens.resolveAccessContexts(access, token);
        expect(contexts.map(item => item.serviceRecordCaseId)).toEqual(f.cases.slice(0, 2).map(item => item.id));
        await expect(tokens.resolveAccess(access, token, f.cases[2]!.id)).resolves.toBeNull();
        await expect(groups.schedule(f.branchId, f.scheduleId)).resolves.toBe(false);
    });

    it("rejects a v2 job that points at a bundle with a different issued scope", async () => {
        const f = await fixture([0, 0, 0], 3);
        await linkService.scheduleForServiceStart(f.scheduleId);
        const ids = f.cases.map(item => item.id);
        const { input } = await prepare(f, ids.slice(0, 2));
        const job = await groups.send(f.branchId, f.scheduleId, input, actorId);
        const other = await groups.resetBundle(f.branchId, f.scheduleId, {
            employeeId: f.primary.id, members: ids.slice(1).map(caseId => ({ caseId, assignmentVersion: 1 })),
        }, randomUUID());
        const row = await db.message_trigger_job.findUniqueOrThrow({ where: { id: job.jobId } });
        const payload = row.payload as unknown as MessageTriggerJobPayload;
        await db.message_trigger_job.update({ where: { id: job.jobId }, data: { payload: {
            ...payload, recordLinkGroup: { ...payload.recordLinkGroup, bundleId: other.bundleId },
        } as unknown as Prisma.InputJsonValue } });
        expect(await f.dispatch(job.jobId)).toMatchObject({ status: "canceled", cancelReason: RECORD_LINK_GROUP_CHANGED });
        expect(carrier.sendCalls).toHaveLength(0);
    });

    it("dispatches a bundle with lapsed open members and expires each member when its own case completes", async () => {
        const f = await fixture([0, 0]);
        const { branchId, clientId } = f;
        const [first, second] = f.cases;
        await db.client.update({
            where: { branchId, id: clientId },
            data: { endDate: new Date(Math.max(first!.endDate!.getTime(), Date.UTC(2026, 11, 1))) },
        });
        await linkService.scheduleForServiceStart(f.scheduleId);
        const { input, preview, token } = await prepare(f);
        const job = await groups.send(f.branchId, f.scheduleId, input, actorId);
        await db.service_record_link_bundle_member.updateMany({
            where: { branchId, bundleId: preview.bundleId }, data: { expiresAt: new Date(0) },
        });

        expect(await f.dispatch(job.jobId)).toMatchObject({ status: "sent" });
        expect(links(carrier.sendCalls[0]!.message)).toEqual([preview.serviceRecordUrl]);
        const access = await session(token, f.primary.phone);
        expect((await tokens.resolveAccessContexts(access, token)).map(({ serviceRecordCaseId }) => serviceRecordCaseId))
            .toEqual([first!.id, second!.id]);

        await db.service_record_case.update({ where: { branchId, id: first!.id }, data: { completedAt: new Date() } });
        await expect(tokens.resolveAccess(access, token, first!.id)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, token, second!.id)).resolves.toMatchObject({ serviceRecordCaseId: second!.id });
    });

    it("holds an uncertain result and keeps request replays bound to the exact prepared bundle", async () => {
        const f = await fixture([0, 0]);
        await linkService.scheduleForServiceStart(f.scheduleId);
        const { input } = await prepare(f);
        const results = await Promise.all(Array.from({ length: 2 }, () => groups.send(f.branchId, f.scheduleId, input, actorId)));
        const jobId = results[0]!.jobId;
        expect(results.map(item => item.jobId)).toEqual([jobId, jobId]);
        carrier.script(digits(f.primary.phone), "throw");
        await f.dispatch(jobId);
        const unknown = await db.message_log.findFirstOrThrow({ where: { branchId: f.branchId, triggerJobId: jobId } });
        expect(unknown.providerAcceptanceState).toBe("uncertain");
        carrier.clearScripts();
        const source = await app.get<IMessageLogRepository>(MESSAGE_LOG_REPOSITORY).findByIdInBranch(f.branchId, unknown.id);
        await app.get(SmsRetryService).retry(source!, "automatic");
        expect(carrier.sendCalls).toHaveLength(1);
        const resetKey = randomUUID();
        const reset = await groups.resetBundle(f.branchId, f.scheduleId, input, resetKey);
        const replay = await groups.resetBundle(f.branchId, f.scheduleId, input, resetKey);
        expect(replay.bundleId).toBe(reset.bundleId);
        const replacement = await prepare(f);
        expect(replacement.preview.bundleId).toBe(reset.bundleId);
        await expect(groups.send(f.branchId, f.scheduleId, { ...replacement.input, requestId: input.requestId }, actorId))
            .rejects.toMatchObject({ status: 409 });
        expect(carrier.sendCalls).toHaveLength(1);
    });

    it("requires an explicit reset to replace a locked bundle and isolates the later v1 member reset", async () => {
        const f = await fixture([0, 0]);
        await linkService.scheduleForServiceStart(f.scheduleId);
        const { preview, input, token } = await prepare(f);
        const job = await groups.send(f.branchId, f.scheduleId, input, actorId);
        for (let index = 0; index < 5; index++) {
            expect((await tokens.verifyPhoneAndMintAccess(token, "010-0000-0000")).ok).toBe(false);
        }
        await expect(prepare(f)).rejects.toMatchObject({ status: 409 });
        await expect(groups.prepare(f.branchId, f.scheduleId, { employeeId: input.employeeId, caseIds: [input.members[0]!.caseId] }))
            .rejects.toMatchObject({ status: 409 });
        expect((await f.dispatch(job.jobId)).status).toBe("canceled");
        const reset = await groups.resetBundle(f.branchId, f.scheduleId, input, randomUUID());
        expect(reset.bundleId).not.toBe(preview.bundleId);
        const fresh = new URL(reset.serviceRecordUrl).pathname.split("/").at(-1)!;
        const access = await session(fresh, f.primary.phone);
        const [first, sibling] = input.members;
        await groups.reset(f.branchId, f.scheduleId, { employeeId: input.employeeId, members: [first!] });
        await expect(tokens.resolveAccess(access, fresh, first!.caseId)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, fresh, sibling!.caseId)).resolves.toMatchObject({ serviceRecordCaseId: sibling!.caseId });
        expect(carrier.sendCalls).toHaveLength(0);
    });
});
