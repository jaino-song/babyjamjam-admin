import { buildClientMessageRecipe } from "application/services/message-trigger-recipes";
import { ReceiptLinkDeliveryEnricher } from "application/services/receipt-link-delivery-enricher.service";
import type { IssueReceiptLinkParams } from "application/services/receipt-link-issue.service";
import { SmsTriggerPayloadEnricherRegistry } from "application/services/sms-trigger-payload-enricher.registry";
import { MessageTriggerRuleEntity } from "domain/entities/message-trigger-rule.entity";
import { ReceiptLinkTokenService } from "application/services/receipt-link-token.service";
import { buildSmsProviderAcceptanceKey, SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { messageQuietHoldVariables, parseMessageQuietHold } from "domain/message-policy-evaluator";
import { SystemSettingService } from "application/services/system-setting.service";
import { createLegacyAutomationDeliveryGate } from "../fixtures/legacy-automation-delivery-gate";
import { Prisma } from "@prisma/client";
import { ConfigService } from "@nestjs/config";
import { AligoApiClient } from "infrastructure/api/aligo-api.client";
import { SendAligoSmsUsecase } from "application/usecases/aligo";
import { AligoService } from "application/services/aligo.service";
import {
    SMS_DELIVERY_CONFIG_VERSION,
    SMS_DELIVERY_SNAPSHOT_VARIABLE,
    SMS_TEMPLATE_DELIVERY,
    SmsTriggerDeliveryService,
} from "application/services/sms-trigger-delivery.service";
import { SystemTemplateService } from "application/services/system-template.service";
import {
    SYSTEM_TEMPLATE_REGISTRY,
    SystemTemplateKey,
} from "domain/constants/system-template-registry";
import {
    MESSAGE_TRIGGER_TEMPLATE_CATALOG,
    MessageTriggerEventType,
    MessageTriggerOffsetType,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { BranchSystemTemplateSnapshotError } from "domain/entities/branch-system-template-snapshot";
import { AgentAutomationDispatchUncertainError } from "domain/errors/agent-automation-dispatch-uncertain.error";
import { TriggerJobDeferredError } from "domain/errors/trigger-job-deferred.error";
import { CARRIER_CHECK_DELAY_MS, MessageLogEntity } from "domain/entities/message-log.entity";
import { IMessageLogRepository } from "domain/repositories/message-log.repository.interface";
import { MESSAGE_AUTOMATION_INTENT_RULE_ID } from "domain/constants/message-automation-intent";
import { AGENT_AUTOMATION_RECORD_DEDUPE_PREFIX, AGENT_AUTOMATION_RECORD_PAYLOAD_KEY } from "domain/constants/agent-automation-storage";
import { OCCURRENCE_ALREADY_ACCEPTED, SMS_OCCURRENCE_HOLD_FIELD } from "domain/entities/message-occurrence";
import { manualTemplateVariables } from "infrastructure/database/repositories/message-occurrence-ledger";
import { memoryQueue } from "../fixtures/message-quiet-queue.fixture";

function providerBoundary(repository: Pick<IMessageLogRepository, "save">): SmsProviderAcceptanceService {
    return {
        prepare: (log: MessageLogEntity) => repository.save(log),
        beginProviderCall: async (log: MessageLogEntity) => {
            log.markProviderCallStarted();
            return log;
        },
    } as SmsProviderAcceptanceService;
}

describe("dispatch through a prepared occurrence hold", () => {
    const night = new Date("2026-11-03T13:00:00.000Z");
    const release = new Date("2026-11-03T23:00:00.000Z");
    beforeEach(() => jest.useFakeTimers({ now: night }));
    afterEach(() => jest.useRealTimers());

    async function setup(quietEnabled = false) {
        const f = memoryQueue("합성 안내");
        f.configuration.quietHours.enabled = quietEnabled;
        f.configuration.pastExpiryHours = 1;
        f.configure(f.configuration);
        f.tables["message_trigger_rule"]!.push({ id: "rule-occurrence", branchId: f.branchId,
            isActive: true, deletedAt: null, templateKey: "CLIENT_GREETING", eventType: "CLIENT_CREATED", retryOnFailure: true });
        const automatic = await f.jobs.create(MessageTriggerJobEntity.create({
            branchId: f.branchId, ruleId: "rule-occurrence", clientId: 7, scheduledFor: night,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING, dedupeKey: "fixture-occurrence",
            recipientPhone: "01000000011", recipientType: MessageTriggerRecipientType.CLIENT,
            payload: { clientId: 7, memberId: "7", recipientPhone: "01000000011", recipientName: "synthetic",
                templateVariables: { name: "synthetic" } },
        }));
        const manual = MessageLogEntity.create({
            branchId: f.branchId, provider: "aligo_sms", templateKey: "manual_sms", clientId: 7, receiver: "01000000011",
            messageBody: "수동 안내", variables: manualTemplateVariables({ kind: "system", key: "GREETING" }),
            providerAcceptanceState: "prepared", providerAcceptanceKey: "manual-fixture", providerAcceptanceFingerprint: "manual-fixture",
        });
        const startManual = async () => f.acceptance.beginProviderCall(await f.acceptance.prepare(manual));
        const dispatch = () => f.core.dispatchPendingJobNow(automatic.id, { expectedBranchId: f.branchId });
        const autoLog = () => f.tables["message_log"]!.find(row => row["triggerJobId"] === automatic.id)!;
        return { ...f, dispatch, automatic, startManual, autoLog };
    }

    it.each(["delivered", "not-delivered"] as const)("rechecks a held job after manual reconciliation as %s", async outcome => {
        const f = await setup();
        const manual = await f.startManual();
        expect(await f.dispatch()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: new Date(night.getTime() + 60_000) });
        expect(f.aligo.sendSms).not.toHaveBeenCalled();
        expect(f.autoLog()).toMatchObject({ attempts: 0, providerAcceptanceState: "prepared", providerCallStartedAt: null,
            variables: { [SMS_OCCURRENCE_HOLD_FIELD]: expect.stringMatching(/^[a-f0-9]{64}$/) } });

        manual.markProviderOutcomeUncertain("supplier result lost");
        await f.acceptance.persist(manual);
        await f.acceptance.reconcile({ branchId: f.branchId, logId: manual.id, actor: "fixture", reason: "provider history", outcome });
        jest.setSystemTime(new Date(night.getTime() + 60_000));
        expect(await f.dispatch()).toMatchObject(outcome === "delivered"
            ? { status: "canceled", cancelReason: OCCURRENCE_ALREADY_ACCEPTED, attempts: 0 }
            : { status: "sent" });
        expect(f.aligo.sendSms).toHaveBeenCalledTimes(outcome === "delivered" ? 0 : 1);
        expect(f.autoLog()["variables"]).not.toHaveProperty(SMS_OCCURRENCE_HOLD_FIELD);
    });

    it("rejects absent quiet metadata after removing an occurrence hold marker", async () => {
        const f = await setup();
        await f.startManual();
        await f.dispatch();
        const variables = f.autoLog()["variables"] as Record<string, unknown>;
        delete variables[SMS_OCCURRENCE_HOLD_FIELD];
        await expect(f.dispatch()).rejects.toThrow("Quiet hold metadata is missing");
        expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });

    it.each([false, true])("rebinds a service-end notice and verifies the deterministic receipt fingerprint (document changed=%s)", async changedDocument => {
        const f = memoryQueue("{{name}} 산모님 영수증 {{receiptUrl}}");
        const rule = new MessageTriggerRuleEntity("rule-end-notice", f.branchId, "End notice", true,
            MessageTriggerEventType.SERVICE_END, MessageTriggerOffsetType.IMMEDIATE, 0, MessageTriggerRecipientType.CLIENT,
            MessageTriggerTemplateKey.SERVICE_END_NOTICE, night, night);
        f.tables["message_trigger_rule"]!.push({ ...rule, deletedAt: null });
        const client = {
            id: 7, name: "이전 합성 고객", phone: "01000000011", endDate: night, startDate: null,
            type: null, serviceEndNoticeSentAt: null,
        };
        const row = f.tables["client"]![0]!;
        Object.assign(row, client);
        jest.spyOn(f.core, "readClientAutomationSource").mockImplementation(async () => ({ ...client, serviceRecordIncomplete: false }));

        const generation = { documentId: 42, sourceUpdatedDate: night, sha256: "a".repeat(64) };
        const tokenService = new ReceiptLinkTokenService({
            createOrRefreshContractLink: async (input: { expiresAt: Date }) => ({ id: "fixture-token", expiresAt: input.expiresAt }),
        } as never, new ConfigService({ RECEIPT_LINK_HASH_SALT: "synthetic-unit-test-salt" }));
        const issuedUrls: string[] = [];
        const issue = jest.fn(async ({ onPrepared, branchId, clientId, jobId }: IssueReceiptLinkParams) => {
            onPrepared?.({ ...generation });
            const token = await tokenService.issue({ branchId, clientId, jobId, eformsignDocId: generation.documentId,
                birthday: "20000101", storagePath: "fixture.jpg", contentSha256: generation.sha256, byteSize: 10, source: "auto_trigger" });
            const url = `https://receipt.test/receipt/${token.linkToken}`;
            issuedUrls.push(url);
            return { url };
        });
        const checkRecovery = jest.fn().mockResolvedValue({ kind: "ready", documentId: generation.documentId });
        const activeToken = jest.fn(async () => ({ eformsignDocId: generation.documentId }));
        const registry = new SmsTriggerPayloadEnricherRegistry();
        new ReceiptLinkDeliveryEnricher(registry, { issue, checkRecovery } as never,
            undefined, undefined, { findActiveContractForDelivery: activeToken } as never).onModuleInit();
        Object.assign(f.sms, { enricherRegistry: registry });
        Object.assign(f.core, {
            ruleRepository: { findByIdIncludingGlobal: jest.fn().mockResolvedValue(rule) },
            receiptRetrySettings: { readMemberEpoch: jest.fn().mockResolvedValue(null) },
            smsDelivery: f.sms,
        });

        const raw = f.db.$queryRaw.getMockImplementation()!;
        (f.db.$queryRaw as jest.Mock<Promise<unknown[]>, [Prisma.Sql]>).mockImplementation(async sql => {
            if (sql.sql.includes("AS approved") && sql.sql.includes("FROM branch")) return [{ approved: true }];
            if (sql.sql.includes('FROM "client"') && sql.sql.includes("FOR UPDATE")) return [{ id: client.id }];
            return raw(sql);
        });

        const recipe = buildClientMessageRecipe(rule, { ...client, serviceRecordIncomplete: false }, night)!;
        const job = await f.jobs.create(MessageTriggerJobEntity.create({ ...recipe, branchId: f.branchId }));
        Object.assign(f.tables["message_trigger_job"]![0]!, { originalJobId: null, canceledByUser: false });
        const dispatch = () => f.core.dispatchPendingJobNow(job.id, { expectedBranchId: f.branchId });
        expect(await dispatch()).toMatchObject({ status: "pending", nextAttemptAt: release });
        expect(f.aligo.sendSms).not.toHaveBeenCalled();
        const held = f.tables["message_log"]![0]!;
        const key = held["providerAcceptanceKey"];
        const fingerprint = held["providerAcceptanceFingerprint"];
        expect(held).toMatchObject({ providerAcceptanceState: "prepared", providerCallStartedAt: null, triggerJobId: job.id });

        if (changedDocument) generation.documentId += 1;
        client.phone = "01000000022";
        client.name = "현재 합성 고객";
        Object.assign(row, client);
        f.configuration.quietHours.enabled = false;
        f.configure(f.configuration);
        jest.setSystemTime(release);

        const url = issuedUrls[0]!;
        const prepare = f.sms.prepareJob.bind(f.sms);
        const freshPreparation = jest.spyOn(f.sms, "prepareJob").mockImplementationOnce(async job => {
            expect(job.payload).toHaveProperty("buttonUrl", url);
            expect(job.payload.templateVariables).toHaveProperty("receiptUrl", url);
            expect(job.payload.templateVariables).not.toHaveProperty(SMS_DELIVERY_SNAPSHOT_VARIABLE);
            expect(f.tables["message_log"]).toEqual([expect.objectContaining({ id: held["id"], triggerJobId: job.id,
                receiver: client.phone, messageBody: `${client.name} 산모님 영수증 ${url}`, status: "pending",
                providerAcceptanceState: "prepared", providerAcceptanceKey: key })]);
            expect(parseMessageQuietHold(f.tables["message_log"]![0]!["variables"])?.releaseAt).toEqual(release);
            return prepare(job);
        });

        const outcome = await dispatch();

        expect(freshPreparation).toHaveBeenCalledTimes(1);
        expect(issue).toHaveBeenCalledTimes(2);
        expect(issue).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: job.id, observeRecovery: true, existingUrl: url }));
        expect(f.tables["message_log"]).toHaveLength(1);
        expect(f.tables["message_log"]![0]!["providerAcceptanceFingerprint"]).not.toBe(fingerprint);
        if (changedDocument) {
            expect(issuedUrls[1]).not.toBe(url);
            expect(outcome).toMatchObject({ status: "failed", cancelReason: "SMS provider acceptance fingerprint mismatch" });
            expect(f.aligo.sendSms).not.toHaveBeenCalled();
            expect(f.tables["message_log"]![0]).toMatchObject({ id: held["id"], providerAcceptanceState: "prepared", providerCallStartedAt: null });
        } else {
            expect(issuedUrls[1]).toBe(url);
            expect(outcome).toMatchObject({ status: "sent", recipientPhone: client.phone });
            expect(f.aligo.sendSms).toHaveBeenCalledTimes(1);
            expect(f.aligo.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: client.phone,
                message: `${client.name} 산모님 영수증 ${url}` }));
            expect(checkRecovery).toHaveBeenCalledTimes(2);
            expect(checkRecovery).toHaveBeenLastCalledWith(f.branchId, client.id,
                { kind: "pinned", documentId: generation.documentId }, f.db, generation);
            expect(activeToken).toHaveBeenCalledTimes(2);
            expect(f.tables["message_log"]![0]).toMatchObject({ id: held["id"], status: "sent", triggerJobId: job.id,
                receiver: client.phone, providerAcceptanceState: "accepted", providerAcceptanceKey: key });
        }
    });

    it.each(["phone", "name", "held again"])("reuses the original draft at release after a %s change", async change => {
        const f = memoryQueue("안내 {{name}}");
        const rule = new MessageTriggerRuleEntity("rule-quiet-recipient", f.branchId, "Greeting", true,
            MessageTriggerEventType.CLIENT_CREATED, MessageTriggerOffsetType.IMMEDIATE, 0, MessageTriggerRecipientType.CLIENT,
            MessageTriggerTemplateKey.CLIENT_GREETING, night, night);
        f.tables["message_trigger_rule"]!.push({ ...rule, deletedAt: null });
        const client = { id: 7, name: "이전 이름", phone: "01000000011", createdAt: night, type: null,
            startDate: null, endDate: null, serviceEndNoticeSentAt: null };
        Object.assign(f.tables["client"]![0]!, client);
        jest.spyOn(f.core, "readClientAutomationSource").mockImplementation(async () => ({ ...client, serviceRecordIncomplete: false }));
        Object.assign(f.core, { ruleRepository: { findByIdIncludingGlobal: async () => rule }, smsDelivery: f.sms });
        const job = await f.jobs.create(MessageTriggerJobEntity.create({
            ...buildClientMessageRecipe(rule, { ...client, serviceRecordIncomplete: false }, night)!, branchId: f.branchId,
        }));
        const dispatch = () => f.core.dispatchPendingJobNow(job.id, { expectedBranchId: f.branchId });
        expect(await dispatch()).toMatchObject({ status: "pending", nextAttemptAt: release });
        const held = structuredClone(f.tables["message_log"]![0]!);
        const fingerprint = held["providerAcceptanceFingerprint"];
        const key = held["providerAcceptanceKey"];
        if (change === "name") client.name = "현재 이름";
        else client.phone = "01000000022";
        Object.assign(f.tables["client"]![0]!, client);
        f.configuration.quietHours.enabled = change === "held again";
        if (change === "held again") f.configuration.quietHours.end = "09:00";
        f.configure(f.configuration);
        jest.setSystemTime(release);
        const expectedBody = `안내 ${client.name}`;
        const prepare = f.sms.prepareJob.bind(f.sms);
        const freshPreparation = jest.spyOn(f.sms, "prepareJob").mockImplementationOnce(async candidate => {
            expect(candidate.quietHold).toEqual(parseMessageQuietHold(held["variables"]));
            expect(candidate.payload.templateVariables).not.toHaveProperty(SMS_DELIVERY_SNAPSHOT_VARIABLE);
            expect(f.tables["message_log"]).toEqual([expect.objectContaining({
                id: held["id"], triggerJobId: job.id, receiver: client.phone, recipientPhone: client.phone,
                recipientName: client.name, messageBody: expectedBody, status: "pending", providerAcceptanceState: "prepared",
                providerAcceptanceKey: key, providerCallStartedAt: null,
                variables: expect.objectContaining(messageQuietHoldVariables(candidate.quietHold!)),
            })]);
            expect(f.tables["message_log"]![0]!["providerAcceptanceFingerprint"]).not.toBe(fingerprint);
            return prepare(candidate);
        });
        if (change === "held again") {
            const nextRelease = new Date(release.getTime() + 3_600_000);
            expect(await dispatch()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: nextRelease });
            expect(f.aligo.sendSms).not.toHaveBeenCalled();
            expect(f.tables["message_log"]).toEqual([expect.objectContaining({ id: held["id"], status: "pending",
                providerAcceptanceState: "prepared", providerCallStartedAt: null, receiver: client.phone, messageBody: expectedBody })]);
            expect(parseMessageQuietHold(f.tables["message_log"]![0]!["variables"])).toMatchObject({ releaseAt: nextRelease,
                originalScheduledFor: night });
            jest.setSystemTime(nextRelease);
        }
        expect(await dispatch()).toMatchObject({ status: "sent", recipientPhone: client.phone });
        expect(freshPreparation).toHaveBeenCalledTimes(change === "held again" ? 2 : 1);
        expect(f.aligo.sendSms.mock.calls).toEqual([[expect.objectContaining({ receiver: client.phone, message: expectedBody })]]);
        expect(f.tables["message_log"]).toEqual([expect.objectContaining({ id: held["id"], triggerJobId: job.id,
            status: "sent", providerAcceptanceState: "accepted", providerAcceptanceKey: key })]);
    });

    it("keeps quiet expiry anchored to the quiet release when occurrence admission is held", async () => {
        const f = await setup(true);
        expect(await f.dispatch()).toMatchObject({ status: "pending", nextAttemptAt: release, attempts: 0 });
        await f.startManual();
        jest.setSystemTime(release);
        expect(await f.dispatch()).toMatchObject({ status: "pending", nextAttemptAt: new Date(release.getTime() + 60_000), attempts: 0 });
        expect(f.autoLog()["variables"]).toHaveProperty(SMS_OCCURRENCE_HOLD_FIELD);
        expect(parseMessageQuietHold(f.autoLog()["variables"])?.releaseAt).toEqual(release);
        jest.setSystemTime(new Date(release.getTime() + 3_600_001));
        expect(await f.dispatch()).toMatchObject({ status: "canceled", cancelReason: "expired_after_quiet", attempts: 0 });
        expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });
});

describe("SmsTriggerDeliveryService", () => {
    // F7: adding a new template key to the catalog cannot change an existing key's configHash —
    // the routing/mapping shape for already-shipped templates hasn't changed, so bumping this
    // version needlessly forces re-approval of every staged snapshot across the whole system.
    it("SMS_DELIVERY_CONFIG_VERSION stays at v1 (adding a template key alone must not force a version bump)", () => {
        expect(SMS_DELIVERY_CONFIG_VERSION).toBe("sms-template-delivery-v1");
    });

    const branchId = "branch-1";

    const captureError = async (promise: Promise<unknown>): Promise<unknown> => {
        try {
            await promise;
            return undefined;
        } catch (error) {
            return error;
        }
    };

    const createServiceInfoJob = () =>
        MessageTriggerJobEntity.reconstitute(
            "job-service-info",
            branchId,
            "rule-service-info",
            "pending",
            new Date("2026-06-12T00:00:00.000Z"),
            null,
            null,
            null,
            7,
            null,
            MessageTriggerRecipientType.CLIENT,
            "010-1234-5678",
            MessageTriggerTemplateKey.SERVICE_INFO,
            "rule-service-info:7",
            {
                clientId: 7,
                clientName: "김지니",
                memberId: "7",
                recipientName: "김지니",
                recipientPhone: "010-1234-5678",
                templateVariables: {
                    name: "김지니",
                    clientName: "김지니",
                },
            },
            new Date("2026-06-05T00:00:00.000Z"),
            new Date("2026-06-05T00:00:00.000Z"),
        );

    function refreshFixture() {
        const previous = createServiceInfoJob();
        const releaseAt = new Date("2026-06-13T00:00:00Z");
        previous.nextAttemptAt = releaseAt;
        const job = Object.assign(Object.create(MessageTriggerJobEntity.prototype) as MessageTriggerJobEntity, structuredClone(previous));
        job.payload.templateVariables["name"] = "QA-current";
        const log = { id: 11, branchId, triggerJobId: job.id, provider: "aligo_sms", status: "pending", attempts: 0,
            nextRetryAt: null, providerAcceptanceState: "prepared", providerCallStartedAt: null, providerAcceptedAt: null,
            aligoMid: null, updatedAt: new Date("2026-06-12Z"),
            providerAcceptanceKey: buildSmsProviderAcceptanceKey("automation", `${branchId}:${job.id}`),
            providerAcceptanceFingerprint: "old-fingerprint", variables: messageQuietHoldVariables({ originalScheduledFor: previous.scheduledFor,
                releaseAt, policyRevision: "original-policy", reason: "message_quiet_hours:DEFER" }) };
        const logs = [log];
        const tx = { $queryRaw: jest.fn(async () => [{ id: log.id }]), message_log: {
            findMany: jest.fn(async () => logs), updateMany: jest.fn<Promise<{ count: number }>, [unknown]>().mockResolvedValue({ count: 1 }),
        } };
        const templates = { getByKeyForBranch: jest.fn(async () => ({ content: "{{name}} current", updatedAt: new Date("2026-06-01Z") })) };
        const provider = { sendSms: jest.fn() };
        const service = new SmsTriggerDeliveryService(provider as never, templates as never, {} as never);
        return { previous, job, log, logs, tx, templates, provider, service };
    }

    it.each([0, 1, 2])("rebuilds only validated delivery details and keeps the exact DEFER metadata and key with %s trigger deferrals", async attempts => {
        const f = refreshFixture();
        f.previous.attempts = f.job.attempts = attempts;
        const deadline = new Date(f.previous.nextAttemptAt!.getTime() + attempts * 300_000);
        f.previous.nextAttemptAt = f.job.nextAttemptAt = deadline;
        await f.service.refreshPendingQuietAttempt(f.previous, f.job, f.tx as never);
        const write = f.tx.message_log.updateMany.mock.calls[0]![0] as unknown as { where: Record<string, unknown>; data: Record<string, unknown> };
        expect(write.where).toMatchObject({ id: f.log.id, branchId, triggerJobId: f.job.id, providerAcceptanceState: "prepared",
            providerAcceptanceKey: f.log.providerAcceptanceKey, providerAcceptanceFingerprint: "old-fingerprint",
            providerCallStartedAt: null, providerAcceptedAt: null, nextRetryAt: null, attempts: 0, updatedAt: f.log.updatedAt });
        expect(write.data).toMatchObject({ messageBody: "QA-current current", variables: expect.objectContaining(f.log.variables) });
        expect(write.data["providerAcceptanceFingerprint"]).not.toBe("old-fingerprint");
        expect(f.job).toMatchObject({ attempts, nextAttemptAt: deadline, quietHold: expect.objectContaining({
            releaseAt: new Date("2026-06-13T00:00:00Z"), originalScheduledFor: f.previous.scheduledFor,
        }) });
        for (const field of ["triggerJobId", "providerAcceptanceKey", "nextRetryAt", "providerAcceptanceState", "status", "attempts"]) expect(write.data).not.toHaveProperty(field);
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });

    it.each(["started", "accepted", "sent", "retry", "attempted", "wrong-key", "missing-fingerprint", "wrong-job", "wrong-branch",
        "wrong-original", "bad-hold", "missing-hold", "duplicate", "late-deadline", "changed-attempts", "claim", "task", "manual", "uncertain"])("refuses %s quiet association before rendering or overwriting a fingerprint", async mode => {
        const f = refreshFixture();
        f.previous.attempts = f.job.attempts = 1;
        if (mode === "started") f.log.providerCallStartedAt = new Date() as never;
        if (mode === "accepted") f.log.providerAcceptedAt = new Date() as never;
        if (mode === "sent") f.log.status = "sent";
        if (mode === "retry") f.log.nextRetryAt = new Date() as never;
        if (mode === "attempted") f.log.attempts = 1;
        if (mode === "wrong-key") f.log.providerAcceptanceKey = "different-key";
        if (mode === "missing-fingerprint") f.log.providerAcceptanceFingerprint = " ";
        if (mode === "wrong-job") f.log.triggerJobId = "different-job";
        if (mode === "wrong-branch") f.log.branchId = "different-branch";
        if (mode === "wrong-original") f.log.variables["quietHoursOriginalScheduledFor"] = new Date(0).toISOString();
        if (mode === "bad-hold") f.log.variables["quietHoursReleaseAt"] = "invalid";
        if (mode === "missing-hold") f.log.variables = {};
        if (mode === "duplicate") f.logs.push({ ...f.log, id: 12 });
        if (mode === "late-deadline") f.job.nextAttemptAt = new Date(f.previous.nextAttemptAt!.getTime() - 1);
        if (mode === "changed-attempts") f.job.attempts = 0;
        if (mode === "claim") f.job.claimToken = "other-claim";
        if (mode === "task") f.job.payload.taskAutomationReference = {} as never;
        if (mode === "manual") f.job.dedupeKey = "manual:qa";
        if (mode === "uncertain") f.log.variables["retrySafety"] = "uncertain";
        await expect(f.service.refreshPendingQuietAttempt(f.previous, f.job, f.tx as never)).rejects.toThrow();
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
        expect(f.templates.getByKeyForBranch).not.toHaveBeenCalled();
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });

    it("fails closed if the exact prepared log changes during rebind", async () => {
        const f = refreshFixture(); f.tx.message_log.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(f.service.refreshPendingQuietAttempt(f.previous, f.job, f.tx as never)).rejects.toThrow();
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });

    const createTransientPrismaError = () =>
        new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
            code: "P1001",
            clientVersion: "test",
        });

    it.each(["rule", "dedupe", "payload"])("refuses internal %s carriers before templates, enrichment, logs or provider calls", async (carrier) => {
        const job = createServiceInfoJob();
        if (carrier === "rule") Object.assign(job, { ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID });
        if (carrier === "dedupe") Object.assign(job, { dedupeKey: `${AGENT_AUTOMATION_RECORD_DEDUPE_PREFIX}synthetic` });
        if (carrier === "payload") Object.assign(job.payload, { [AGENT_AUTOMATION_RECORD_PAYLOAD_KEY]: null });
        const aligo = { sendSms: jest.fn() };
        const templates = { getTemplate: jest.fn() };
        const logs = { create: jest.fn() };
        const enrichers = { enrich: jest.fn() };
        const service = new SmsTriggerDeliveryService(aligo as never, templates as never, logs as never, undefined, enrichers as never, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
        for (const operation of [() => service.resolveDeliverySnapshot(job), () => service.resolveCanonicalDeliverySnapshot(job), () => service.prepareJob(job),
            () => service.sendJob(job), () => service.sendPreparedJob(job, {} as never)]) {
            await expect(operation()).rejects.toThrow("Internal automation records cannot be delivered");
        }
        expect(aligo.sendSms).not.toHaveBeenCalled();
        expect(templates.getTemplate).not.toHaveBeenCalled();
        expect(logs.create).not.toHaveBeenCalled();
        expect(enrichers.enrich).not.toHaveBeenCalled();
    });

    it("sends the service information trigger through SMS instead of alimtalk", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: {
                    senderPhone: "01099998888",
                    receiver: "01012345678",
                    msgType: "LMS",
                    testModeYn: "N",
                },
                response: {
                    result_code: 1,
                    message: "성공적으로 전송요청 하였습니다.",
                    msg_id: 321,
                    success_cnt: 1,
                    error_cnt: 0,
                    msg_type: "LMS",
                },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: "{{name}} 산모님 서비스 안내",
            }),
        };
        const logRepository = {
            save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
        };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        await expect(service.sendJob(createServiceInfoJob())).resolves.toBe(true);

        expect(systemTemplateService.getByKeyForBranch).toHaveBeenCalledWith(branchId, SystemTemplateKey.SERVICE_INFO);
        expect(aligoService.sendSms).toHaveBeenCalledWith({
            receiver: "010-1234-5678",
            message: "김지니 산모님 서비스 안내",
            recipientName: "김지니",
            title: "서비스 안내",
            msgType: "AUTO",
        });
        const savedLog = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
        expect(savedLog.provider).toBe("aligo_sms");
        expect(savedLog.templateKey).toBe("service_info_sms");
        expect(savedLog.triggerJobId).toBe("job-service-info");
        expect(savedLog.receiver).toBe("01012345678");
        expect(savedLog.recipientName).toBe("김지니");
        expect(savedLog.recipientPhone).toBe("010-1234-5678");
        expect(savedLog.messageBody).toBe("김지니 산모님 서비스 안내");
        expect(savedLog.status).toBe("sent");
        expect(savedLog.aligoMid).toBe("321");
        expect(savedLog.variables).toEqual(expect.objectContaining({
            automationKey: "SERVICE_INFO_SMS",
            systemTemplateKey: SystemTemplateKey.SERVICE_INFO,
            name: "김지니",
            recipientName: "김지니",
        }));
    });

    it("freezes one provider-bound snapshot and uses its rendered values for Aligo", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "성공", msg_id: 322, success_cnt: 1, error_cnt: 0 },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                id: "template-service-info",
                updatedAt: new Date("2026-08-04T00:00:00.000Z"),
                content: "{{name}} 산모님, 고정된 승인 본문",
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        const job = createServiceInfoJob();
        const snapshot = await service.resolveDeliverySnapshot(job);

        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(snapshot.message).toBe("김지니 산모님, 고정된 승인 본문");
        expect(snapshot.title).toBe("서비스 안내");
        expect(snapshot.deliveryType).toBe("LMS");
        expect(snapshot.estimatedCost).toBe("LMS 요금제 기준");
        expect(snapshot.templateVersion).toBe("template-service-info:2026-08-04T00:00:00.000Z");
        expect(snapshot.templateHash).toHaveLength(64);
        expect(snapshot.configHash).toHaveLength(64);

        await expect(service.sendJob(job)).resolves.toBe(true);
        expect(aligoService.sendSms).toHaveBeenCalledWith({
            receiver: "010-1234-5678",
            message: snapshot.message,
            recipientName: "김지니",
            title: snapshot.title,
            msgType: "AUTO",
        });
    });

    it("rejects a staged retry when the canonical template changes", async () => {
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                id: "template-service-info",
                updatedAt: new Date("2026-08-04T00:00:00.000Z"),
                content: "승인 시점 본문 {{name}}",
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
        const job = createServiceInfoJob();
        const snapshot = await service.resolveDeliverySnapshot(job);
        job.payload.templateVariables["retrySafety"] = "pending-agent-retry";
        job.payload.templateVariables["__smsDeliverySnapshot"] = service.serializeSnapshot(snapshot);
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info",
            updatedAt: new Date("2026-08-05T00:00:00.000Z"),
            content: "변경된 본문 {{name}}",
        });

        await expect(service.sendJob(job)).rejects.toThrow("template or provider configuration changed");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it.each([
        ["message", "변조된 본문"],
        ["title", "변조된 제목"],
        ["deliveryType", "SMS"],
        ["estimatedCost", "SMS 요금제 기준"],
        ["templateVersion", "tampered-template-version"],
        ["templateHash", "tampered-template-hash"],
        ["configVersion", "tampered-config-version"],
        ["configHash", "tampered-config-hash"],
        ["maskedReceiver", "••••9999"],
    ])("rejects staged SMS tampering in %s before any provider call", async (field, value) => {
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                id: "template-service-info",
                updatedAt: new Date("2026-08-04T00:00:00.000Z"),
                content: "승인 시점 본문 {{name}}",
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
        const job = createServiceInfoJob();
        const snapshot = await service.resolveDeliverySnapshot(job);
        const staged = JSON.parse(service.serializeSnapshot(snapshot)) as Record<string, unknown>;
        staged[field] = value;
        job.payload.templateVariables["retrySafety"] = "pending-agent-retry";
        job.payload.templateVariables["__smsDeliverySnapshot"] = JSON.stringify(staged);

        await expect(service.sendJob(job)).rejects.toThrow(/snapshot|changed/i);
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it("rejects a staged snapshot when the current job receiver changes", async () => {
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                id: "template-service-info",
                updatedAt: new Date("2026-08-04T00:00:00.000Z"),
                content: "승인 시점 본문 {{name}}",
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
        const job = createServiceInfoJob();
        const snapshot = await service.resolveDeliverySnapshot(job);
        job.payload.templateVariables["retrySafety"] = "pending-agent-retry";
        job.payload.templateVariables["__smsDeliverySnapshot"] = service.serializeSnapshot(snapshot);
        job.recipientPhone = "010-9999-8888";
        job.payload.recipientPhone = "010-9999-8888";

        await expect(service.sendJob(job)).rejects.toThrow(/snapshot|changed/i);
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it.each([
        MessageTriggerTemplateKey.CLIENT_WELCOME,
        MessageTriggerTemplateKey.SERVICE_START_REMINDER,
        MessageTriggerTemplateKey.SERVICE_END_REMINDER,
        MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
    ])("does not handle retired fixed-event template %s", (templateKey) => {
        const service = new SmsTriggerDeliveryService(
            { sendSms: jest.fn() } as unknown as AligoService,
            { getByKeyForBranch: jest.fn() } as unknown as SystemTemplateService,
            { save: jest.fn() } as unknown as IMessageLogRepository,
        undefined, undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        expect(service.canHandle(templateKey)).toBe(false);
    });

    it("sends the CLIENT_GREETING trigger through SMS with the same log contract as the retired sender", async () => {
        const greetingJob = MessageTriggerJobEntity.reconstitute(
            "job-greeting-1",
            branchId,
            "rule-greeting-1",
            "pending",
            new Date("2026-06-27T00:00:00.000Z"),
            null,
            null,
            null,
            0,
            42,
            MessageTriggerRecipientType.CLIENT,
            "010-5678-1234",
            MessageTriggerTemplateKey.CLIENT_GREETING,
            "rule-greeting-1:client:42",
            {
                clientId: 42,
                clientName: "김산모",
                memberId: "42",
                recipientName: "김산모",
                recipientPhone: "010-5678-1234",
                templateVariables: {
                    name: "김산모",
                    clientName: "김산모",
                    phone: "010-5678-1234",
                },
            },
            new Date("2026-06-27T00:00:00.000Z"),
            new Date("2026-06-27T00:00:00.000Z"),
        );

        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: {
                    senderPhone: "01099998888",
                    receiver: "01056781234",
                    msgType: "LMS",
                    testModeYn: "N",
                },
                response: {
                    result_code: 1,
                    message: "성공적으로 전송요청 하였습니다.",
                    msg_id: 999,
                    success_cnt: 1,
                    error_cnt: 0,
                    msg_type: "LMS",
                },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: "{{name}}님 안녕하세요! 아이미래입니다.",
            }),
        };
        const logRepository = {
            save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
        };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        await expect(service.sendJob(greetingJob)).resolves.toBe(true);

        expect(systemTemplateService.getByKeyForBranch).toHaveBeenCalledWith(branchId, SystemTemplateKey.GREETING);
        expect(aligoService.sendSms).toHaveBeenCalledWith({
            receiver: "010-5678-1234",
            message: "김산모님 안녕하세요! 아이미래입니다.",
            recipientName: "김산모",
            title: "인사 메시지",
            msgType: "AUTO",
        });

        // Verify the log matches the retired ClientGreetingSmsAutomationService byte-for-byte
        const savedLog = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
        expect(savedLog.provider).toBe("aligo_sms");
        expect(savedLog.templateKey).toBe("client_greeting_sms");
        expect(savedLog.triggerJobId).toBe("job-greeting-1");
        expect(savedLog.recipientName).toBe("김산모");
        expect(savedLog.recipientPhone).toBe("010-5678-1234");
        expect(savedLog.status).toBe("sent");
        expect(savedLog.aligoMid).toBe("999");
        expect(savedLog.variables).toEqual(expect.objectContaining({
            automationKey: "CLIENT_GREETING_SMS",
            systemTemplateKey: SystemTemplateKey.GREETING,
            triggerType: "client_created",
            title: "인사 메시지",
            recipientName: "김산모",
        }));
        expect(savedLog.variables["phone"]).toBeUndefined();
    });

    it("throws a plain error when branchId is missing", async () => {
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = { getByKeyForBranch: jest.fn() };
        const logRepository = { save: jest.fn() };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
        const job = createServiceInfoJob();
        job.branchId = null;

        const error = await captureError(service.sendJob(job));

        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(TriggerJobDeferredError);
        expect(error).toMatchObject({
            message: "SMS trigger job job-service-info is missing branchId",
        });
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("fails closed when a frozen branch snapshot cannot resolve a template", async () => {
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockRejectedValue(
                new BranchSystemTemplateSnapshotError(
                    branchId,
                    SystemTemplateKey.SERVICE_INFO,
                    "template key is missing from the frozen snapshot",
                ),
            ),
        };
        const logRepository = { save: jest.fn() };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        const job = createServiceInfoJob();
        await expect(service.sendJob(job)).resolves.toBe(false);
        expect(job.status).toBe("needs_setup");
        expect(job.cancelReason).toBe("템플릿을 찾을 수 없습니다");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it.each([
        new Error("unexpected template read failure"),
        new Prisma.PrismaClientKnownRequestError("Template column unavailable", {
            code: "P2022",
            clientVersion: "test",
        }),
    ])("preserves template resolution errors before any provider call: %s", async (readError) => {
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockRejectedValue(readError),
        };
        const logRepository = { save: jest.fn() };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        await expect(service.sendJob(createServiceInfoJob())).rejects.toBe(readError);
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("sms pre-provider transient DB error defers the job transiently", async () => {
        const prismaError = createTransientPrismaError();
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockRejectedValue(prismaError),
        };
        const logRepository = { save: jest.fn() };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        const error = await captureError(service.sendJob(createServiceInfoJob()));

        expect(error).toBeInstanceOf(TriggerJobDeferredError);
        expect(error).toMatchObject({
            kind: "transient",
            message: expect.stringContaining("Can't reach database server"),
        });
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("does not call the provider when the pre-provider attempt cannot be persisted", async () => {
        const prismaError = createTransientPrismaError();
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: {
                    senderPhone: "01099998888",
                    receiver: "01012345678",
                    msgType: "LMS",
                    testModeYn: "N",
                },
                response: {
                    result_code: 1,
                    message: "성공적으로 전송요청 하였습니다.",
                    msg_id: 321,
                    success_cnt: 1,
                    error_cnt: 0,
                    msg_type: "LMS",
                },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: "{{name}} 산모님 서비스 안내",
            }),
        };
        const logRepository = { save: jest.fn().mockRejectedValue(prismaError) };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        const error = await captureError(service.sendJob(createServiceInfoJob()));

        expect(error).toBe(prismaError);
        expect(error).not.toBeInstanceOf(TriggerJobDeferredError);
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).toHaveBeenCalledTimes(1);
    });

    it("refuses to start a prepared SMS when the provider acceptance service is absent", async () => {
        const aligo = { sendSms: jest.fn() };
        const templates = {
            getByKeyForBranch: jest.fn().mockResolvedValue({ content: "{{name}} 산모님 서비스 안내" }),
        };
        const logs = { save: jest.fn(async (log: MessageLogEntity) => log) };
        const settings = new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never);
        const service = new SmsTriggerDeliveryService(
            aligo as never, templates as never, logs as never, undefined, undefined,
            createLegacyAutomationDeliveryGate(), undefined, settings,
        );

        await expect(service.sendJob(createServiceInfoJob())).rejects.toBeInstanceOf(AgentAutomationDispatchUncertainError);
        expect(logs.save).toHaveBeenCalledTimes(1);
        expect(logs.save).toHaveBeenCalledWith(expect.objectContaining({
            providerAcceptanceState: "prepared",
            providerCallStartedAt: null,
        }));
        expect(aligo.sendSms).not.toHaveBeenCalled();
    });

    it("keeps the started fence when the provider accepts but result persistence fails", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: {
                    senderPhone: "01099998888",
                    receiver: "01012345678",
                    msgType: "LMS",
                    testModeYn: "N",
                },
                response: {
                    result_code: 1,
                    message: "success",
                    msg_id: 321,
                    success_cnt: 1,
                    error_cnt: 0,
                    msg_type: "LMS",
                },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: "{{name}} 산모님 서비스 안내",
            }),
        };
        let attempt: MessageLogEntity | undefined;
        const logRepository = {
            save: jest.fn().mockImplementation(async (log: MessageLogEntity) => {
                attempt = log;
                return log;
            }),
            update: jest.fn().mockRejectedValue(new Error("database unavailable")),
        };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        await expect(service.sendJob(createServiceInfoJob())).rejects.toThrow("database unavailable");

        expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        expect(logRepository.update).toHaveBeenCalledTimes(2);
        expect(attempt?.providerAcceptanceState).toBe("accepted");
    });

    describe("carrier check scheduling", () => {
        const runWithProviderResponse = async (response: Record<string, unknown>) => {
            const aligoService = {
                sendSms: jest.fn().mockResolvedValue({
                    request: {
                        senderPhone: "01099998888",
                        receiver: "01012345678",
                        msgType: "LMS",
                        testModeYn: "N",
                    },
                    response,
                }),
            };
            const systemTemplateService = {
                getByKeyForBranch: jest.fn().mockResolvedValue({
                    content: "{{name}} 산모님 서비스 안내",
                }),
            };
            let attempt: MessageLogEntity | undefined;
            const logRepository = {
                save: jest.fn().mockImplementation(async (log: MessageLogEntity) => {
                    attempt = log;
                    return log;
                }),
                update: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
            };
            const service = new SmsTriggerDeliveryService(
                aligoService as unknown as AligoService,
                systemTemplateService as unknown as SystemTemplateService,
                logRepository as unknown as IMessageLogRepository,
            providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
            await service.sendJob(createServiceInfoJob());
            return { attempt: attempt!, logRepository };
        };

        it("schedules one carrier check 30 minutes after the provider accepted the send", async () => {
            const { attempt, logRepository } = await runWithProviderResponse({
                result_code: 1, message: "success", msg_id: 321, success_cnt: 1, error_cnt: 0, msg_type: "LMS",
            });

            expect(attempt.providerAcceptanceState).toBe("accepted");
            expect(attempt.providerAcceptedAt).toBeInstanceOf(Date);
            expect(attempt.carrierCheckDueAt?.getTime()).toBe(
                attempt.providerAcceptedAt!.getTime() + CARRIER_CHECK_DELAY_MS,
            );
            expect(attempt.hasPendingCarrierCheckSchedule()).toBe(true);
            expect(logRepository.update).toHaveBeenCalledWith(attempt);
        });

        it("does not schedule a carrier check when the provider rejected the send", async () => {
            const { attempt } = await runWithProviderResponse({
                result_code: -101, message: "rejected", success_cnt: 0, error_cnt: 1, msg_type: "LMS",
            });

            expect(attempt.providerAcceptanceState).toBe("rejected");
            expect(attempt.carrierCheckDueAt).toBeNull();
            expect(attempt.hasPendingCarrierCheckSchedule()).toBe(false);
        });
    });

    it("keeps an uncertain fence when provider failure and uncertainty persistence both fail", async () => {
        const providerError = new Error("provider connection reset");
        const aligoService = {
            sendSms: jest.fn().mockRejectedValue(providerError),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: "{{name}} 산모님 서비스 안내",
            }),
        };
        let attempt: MessageLogEntity | undefined;
        const logRepository = {
            save: jest.fn().mockImplementation(async (log: MessageLogEntity) => {
                attempt = log;
                return log;
            }),
            update: jest.fn().mockRejectedValue(new Error("database unavailable")),
        };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

        await expect(service.sendJob(createServiceInfoJob())).rejects.toBe(providerError);

        expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        expect(logRepository.update).toHaveBeenCalledTimes(1);
        expect(attempt?.providerAcceptanceState).toBe("uncertain");
        expect(attempt?.variables["retrySafety"]).toBeUndefined();
    });

    it("refuses a re-entry dispatch whose durable attempt row already left prepared without resending", async () => {
        // Registration created the trigger job once; the first dispatch already
        // staged its provider attempt (the durable row left `prepared`). Any
        // re-entry (scheduler tick after a reclaim, dispatchPendingJobNow) must
        // converge on that one row via the providerAcceptanceKey idempotency key
        // and never open the provider boundary a second time.
        const aligoService = { sendSms: jest.fn() };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: "{{name}} 산모님 서비스 안내",
            }),
        };
        const inFlightRow = MessageLogEntity.reconstitute(
            901,
            branchId,
            "aligo_sms",
            "service_info_sms",
            "job-service-info",
            "01012345678",
            7,
            "김지니 산모님 서비스 안내",
            { recipientName: "김지니" },
            "pending",
            null,
            null,
            0,
            null,
            null,
            new Date("2026-06-05T00:00:00.000Z"),
            new Date("2026-06-05T00:00:00.000Z"),
            "김지니",
            "01012345678",
            "sms:existing-attempt-key",
            "existing-attempt-fingerprint",
            "started",
            new Date("2026-06-05T00:01:00.000Z"),
        );
        const createdRows: MessageLogEntity[] = [];
        const logRepository = {
            // Mirrors prepareProviderAttempt's unique-key convergence: the same
            // acceptance key returns the existing durable row, not a new one.
            save: jest.fn().mockImplementation(async (log: MessageLogEntity) => {
                createdRows.push(log);
                return inFlightRow;
            }),
            update: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
        };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
            providerBoundary(logRepository),
            undefined,
            createLegacyAutomationDeliveryGate(),undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
        );

        const error = await captureError(service.sendJob(createServiceInfoJob()));

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
            "SMS provider attempt is already in progress or requires reconciliation; automatic resend is disabled",
        );
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        // Exactly one attempt row exists: the pre-existing in-flight row. The
        // re-entry created no duplicate.
        expect(createdRows).toHaveLength(1);
        expect(logRepository.update).not.toHaveBeenCalled();
    });
});

describe("SMS delivery routing drift guard", () => {
});

describe("SERVICE_RECORD_LINK delivery", () => {
    const serviceRecordLinkTemplate = `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)

{{employeeName}} 관리사님, {{clientName}} 산모님의 {{serviceStartDate}} 시작 서비스 제공기록지 작성 링크입니다.
매일 서비스 제공 완료 직전에 서비스 세부사항 기록 후에, 산모님께 승인을 받으시면 됩니다.

최초 접속 시에 관리사님의 전화번호 인증이 필요합니다. 링크 접속 후 휴대폰 번호로 본인확인하고, 방문일마다 기록을 남겨주세요.

감사합니다.

제공기록지 링크
{{serviceRecordUrl}}`;
    const renderedServiceRecordLinkMessage = `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)

홍제공 관리사님, 김산모 산모님의 2026-07-03 시작 서비스 제공기록지 작성 링크입니다.
매일 서비스 제공 완료 직전에 서비스 세부사항 기록 후에, 산모님께 승인을 받으시면 됩니다.

최초 접속 시에 관리사님의 전화번호 인증이 필요합니다. 링크 접속 후 휴대폰 번호로 본인확인하고, 방문일마다 기록을 남겨주세요.

감사합니다.

제공기록지 링크
https://mobile.test/service-record/efl_token`;

    const buildService = (overrides: {
        aligoService: unknown;
        logRepository: unknown;
        systemTemplateService?: unknown;
        ruleRepository?: unknown;
    }) =>
        new SmsTriggerDeliveryService(
            overrides.aligoService as unknown as AligoService,
            (overrides.systemTemplateService ?? { getByKeyForBranch: jest.fn() }) as unknown as SystemTemplateService,
            overrides.logRepository as unknown as IMessageLogRepository,
        providerBoundary(overrides.logRepository as Pick<IMessageLogRepository, "save">), undefined, createLegacyAutomationDeliveryGate(), overrides.ruleRepository as never, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

    const createServiceRecordJob = () =>
        MessageTriggerJobEntity.reconstitute(
            "job-service-record-link",
            "branch-1",
            "system:service_record_link",
            "pending",
            new Date("2026-07-03T06:00:00.000Z"),
            null,
            null,
            null,
            7,
            11,
            MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            "010-1111-2222",
            MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            "system:service_record_link:schedule:11:primary",
            {
                clientId: 7,
                clientName: "김산모",
                employeeId: 30,
                employeeName: "홍제공",
                memberId: "employee:30",
                recipientName: "홍제공",
                recipientPhone: "010-1111-2222",
                messageBody: "[아가잼잼] 김산모님 제공기록지 링크\nhttps://mobile.test/service-record/efl_token",
                templateVariables: {
                    clientName: "김산모",
                    employeeName: "홍제공",
                    serviceStartDate: "2026-07-03",
                    serviceRecordUrl: "https://mobile.test/service-record/efl_token",
                },
            },
            new Date("2026-07-02T00:00:00.000Z"),
            new Date("2026-07-02T00:00:00.000Z"),
        );

    it("keeps a staged service-record default valid across reads until its content changes", async () => {
        const firstReadAt = new Date("2026-07-03T06:00:00.000Z");
        const nextReadAt = new Date("2026-07-03T06:01:00.000Z");
        const defaultTemplate = { id: "", content: serviceRecordLinkTemplate };
        const getByKeyForBranch = jest.fn()
            .mockResolvedValueOnce({ ...defaultTemplate, createdAt: firstReadAt, updatedAt: firstReadAt })
            .mockResolvedValue({ ...defaultTemplate, createdAt: nextReadAt, updatedAt: nextReadAt });
        const service = buildService({
            aligoService: { sendSms: jest.fn() },
            logRepository: { save: jest.fn() },
            systemTemplateService: { getByKeyForBranch },
        });
        const job = createServiceRecordJob();

        const snapshot = await service.resolveDeliverySnapshot(job);
        job.payload.templateVariables["__smsDeliverySnapshot"] = service.serializeSnapshot(snapshot);

        await expect(service.resolveCanonicalDeliverySnapshot(job)).resolves.toEqual(snapshot);
        await expect(service.resolveDeliverySnapshot(job)).resolves.toEqual(snapshot);

        getByKeyForBranch.mockResolvedValue({
            ...defaultTemplate,
            content: `${serviceRecordLinkTemplate}\n안내 문구 수정`,
            createdAt: nextReadAt,
            updatedAt: nextReadAt,
        });
        const edited = await service.resolveCanonicalDeliverySnapshot(job);
        expect(edited.templateVersion).not.toBe(snapshot.templateVersion);
        expect(edited.snapshotHash).not.toBe(snapshot.snapshotHash);
        await expect(service.resolveDeliverySnapshot(job)).rejects.toThrow("template or provider configuration changed");
    });

    it("renders the editable service-record system template and records it in SMS history", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01011112222", msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "성공", msg_id: 123, success_cnt: 1, error_cnt: 0 },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: serviceRecordLinkTemplate,
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = buildService({ aligoService, logRepository, systemTemplateService });

        await expect(service.sendJob(createServiceRecordJob())).resolves.toBe(true);

        expect(systemTemplateService.getByKeyForBranch).toHaveBeenCalledWith("branch-1", SystemTemplateKey.SERVICE_RECORD_LINK);
        expect(aligoService.sendSms).toHaveBeenCalledWith({
            receiver: "010-1111-2222",
            message: renderedServiceRecordLinkMessage,
            recipientName: "홍제공",
            title: "제공기록지 작성 링크",
            msgType: "AUTO",
        });
        const savedLog = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
        expect(savedLog.provider).toBe("aligo_sms");
        expect(savedLog.templateKey).toBe("service_record_link_sms");
        expect(savedLog.status).toBe("sent");
        expect(savedLog.variables).toEqual(expect.objectContaining({
            automationKey: "SERVICE_RECORD_LINK_SMS",
            triggerType: "service_start_at_15",
            systemTemplateKey: SystemTemplateKey.SERVICE_RECORD_LINK,
            employeeName: "홍제공",
            serviceRecordUrl: "https://mobile.test/service-record/efl_token",
        }));
    });

    it("records a failed retryable SMS history row when Aligo rejects the service-record link message", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01011112222", msgType: "LMS", testModeYn: "N" },
                response: { result_code: -1, message: "일시적인 서버 장애", msg_id: null, success_cnt: 0, error_cnt: 1 },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockResolvedValue({
                content: serviceRecordLinkTemplate,
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = buildService({ aligoService, logRepository, systemTemplateService });

        const beforeSend = Date.now();
        await expect(service.sendJob(createServiceRecordJob())).resolves.toBe(false);

        const savedLog = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
        expect(savedLog.templateKey).toBe("service_record_link_sms");
        expect(savedLog.status).toBe("failed");
        expect(savedLog.errorMessage).toBe("일시적인 서버 장애");
        expect(savedLog.nextRetryAt).toBeInstanceOf(Date);
        expect(savedLog.nextRetryAt?.getTime()).toBeGreaterThanOrEqual(beforeSend + 300000);
        expect(savedLog.nextRetryAt?.getTime()).toBeLessThanOrEqual(Date.now() + 300000);
    });

    describe("rule 실패 시 재전송 (규칙 메시지-04)", () => {
        const rejectionService = (ruleRepository: unknown) => {
            const aligoService = {
                sendSms: jest.fn().mockResolvedValue({
                    request: { receiver: "01011112222", msgType: "LMS", testModeYn: "N" },
                    response: { result_code: -1, message: "일시적인 서버 장애", msg_id: null, success_cnt: 0, error_cnt: 1 },
                }),
            };
            const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
            const service = buildService({
                aligoService, logRepository, ruleRepository,
                systemTemplateService: { getByKeyForBranch: jest.fn().mockResolvedValue({ content: serviceRecordLinkTemplate }) },
            });
            return { service, aligoService, logRepository };
        };
        const ruleWith = (retryOnFailure: boolean) => ({
            findByIdIncludingGlobal: jest.fn().mockResolvedValue({ retryOnFailure, targetClientStatus: "all" }),
        });

        it("retry on: a transient rejection is scheduled for the 5-minute retry as today", async () => {
            const ruleRepository = ruleWith(true);
            const { service, logRepository } = rejectionService(ruleRepository);

            await expect(service.sendJob(createServiceRecordJob())).resolves.toBe(false);

            expect(ruleRepository.findByIdIncludingGlobal).toHaveBeenCalledWith("branch-1", "system:service_record_link");
            const saved = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
            expect(saved.status).toBe("failed");
            expect(saved.nextRetryAt).toBeInstanceOf(Date);
        });

        it("retry off: the transient rejection is final (failed, nothing scheduled) and the rule is read before the provider call", async () => {
            const ruleRepository = ruleWith(false);
            const { service, aligoService, logRepository } = rejectionService(ruleRepository);

            await expect(service.sendJob(createServiceRecordJob())).resolves.toBe(false);

            const saved = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
            expect(saved).toMatchObject({ status: "failed", providerAcceptanceState: "rejected", attempts: 1, nextRetryAt: null });
            expect(saved.canRetry()).toBe(true);
            expect(ruleRepository.findByIdIncludingGlobal.mock.invocationCallOrder[0]!)
                .toBeLessThan(aligoService.sendSms.mock.invocationCallOrder[0]!);
        });

        it.each([
            ["a missing rule row", { findByIdIncludingGlobal: jest.fn().mockResolvedValue(null) }],
            ["no rule repository", undefined],
        ])("treats %s as retry on", async (_name, ruleRepository) => {
            const { service, aligoService, logRepository } = rejectionService(ruleRepository);

            await expect(service.sendJob(createServiceRecordJob())).resolves.toBe(false);

            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            expect((logRepository.save.mock.calls[0]?.[0] as MessageLogEntity).nextRetryAt).toBeInstanceOf(Date);
        });

        it("a failed rule read is not permission: the job is deferred before any attempt row or provider call", async () => {
            const ruleRepository = { findByIdIncludingGlobal: jest.fn().mockRejectedValue(new Error("db down")) };
            const { service, aligoService, logRepository } = rejectionService(ruleRepository);

            await expect(service.sendJob(createServiceRecordJob())).rejects.toMatchObject({
                name: "TriggerJobDeferredError",
                kind: "transient",
            });

            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(logRepository.save).not.toHaveBeenCalled();
        });

        it("prepared path: a failed rule read before dispatch defers the job in prepareJob", async () => {
            const ruleRepository = { findByIdIncludingGlobal: jest.fn().mockRejectedValue(new Error("db down")) };
            const { service, aligoService, logRepository } = rejectionService(ruleRepository);

            await expect(service.prepareJob(createServiceRecordJob())).rejects.toBeInstanceOf(TriggerJobDeferredError);

            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(logRepository.save).not.toHaveBeenCalled();
        });

        it("prepared path: dispatch is already committed, so a rule read that fails then is final, never a scheduled retry", async () => {
            const ruleRepository = {
                findByIdIncludingGlobal: jest.fn()
                    .mockResolvedValueOnce({ retryOnFailure: true, targetClientStatus: "all" })
                    .mockRejectedValueOnce(new Error("db down")),
            };
            const { service, aligoService, logRepository } = rejectionService(ruleRepository);
            const job = createServiceRecordJob();
            const preparation = await service.prepareJob(job);

            await expect(service.sendPreparedJob(job, preparation!)).resolves.toBe(false);

            expect(ruleRepository.findByIdIncludingGlobal).toHaveBeenCalledTimes(2);
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            const saved = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
            expect(saved).toMatchObject({ status: "failed", providerAcceptanceState: "rejected", nextRetryAt: null });
        });

        describe("manual-owned jobs never read the automatic rule retry policy", () => {
            const MANUAL_UUID = "0b9c1c1e-6d2a-4c53-9a6e-1f2b3c4d5e6f";
            const manualKinds: ReadonlyArray<readonly [string, { ruleId: string; dedupeKey: string }]> = [
                ["agent-scheduled send", { ruleId: "agent-sms:abc", dedupeKey: "agent-sms:abc:7" }],
                ["agent-approved retry", { ruleId: "system:service_record_link", dedupeKey: "agent-sms-retry:job-1:2" }],
                ["manual service-record-link send", {
                    ruleId: "system:service_record_link",
                    dedupeKey: `system:service_record_link:schedule:11:primary:manual:${MANUAL_UUID}`,
                }],
                ["manual service-end notice", {
                    ruleId: "system:service_end_notice",
                    dedupeKey: `system:service_end_notice:client:7:manual:${MANUAL_UUID}`,
                }],
            ];
            const manualJob = (ownership: { ruleId: string; dedupeKey: string }) =>
                Object.assign(createServiceRecordJob(), ownership);
            const throwingRepository = () => ({
                findByIdIncludingGlobal: jest.fn().mockRejectedValue(new Error("db down")),
            });

            it.each(manualKinds)("%s: sendJob sends once although the policy read would throw, and does not even attempt it", async (_name, ownership) => {
                const ruleRepository = throwingRepository();
                const { service, aligoService, logRepository } = rejectionService(ruleRepository);

                await expect(service.sendJob(manualJob(ownership))).resolves.toBe(false);

                expect(ruleRepository.findByIdIncludingGlobal).not.toHaveBeenCalled();
                expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
                const saved = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
                expect(saved).toMatchObject({ status: "failed", providerAcceptanceState: "rejected" });
                expect(saved.nextRetryAt).toBeInstanceOf(Date);
            });

            it.each(manualKinds)("%s: prepareJob and sendPreparedJob send once with the policy read never attempted", async (_name, ownership) => {
                const ruleRepository = throwingRepository();
                const { service, aligoService, logRepository } = rejectionService(ruleRepository);
                const job = manualJob(ownership);

                const preparation = await service.prepareJob(job);
                await expect(service.sendPreparedJob(job, preparation!)).resolves.toBe(false);

                expect(ruleRepository.findByIdIncludingGlobal).not.toHaveBeenCalled();
                expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
                expect((logRepository.save.mock.calls[0]?.[0] as MessageLogEntity).nextRetryAt).toBeInstanceOf(Date);
            });

            it("an automatic job with a throwing policy read still defers with no provider call", async () => {
                const ruleRepository = throwingRepository();
                const { service, aligoService, logRepository } = rejectionService(ruleRepository);

                await expect(service.sendJob(createServiceRecordJob())).rejects.toBeInstanceOf(TriggerJobDeferredError);

                expect(ruleRepository.findByIdIncludingGlobal).toHaveBeenCalledTimes(1);
                expect(aligoService.sendSms).not.toHaveBeenCalled();
                expect(logRepository.save).not.toHaveBeenCalled();
            });
        });

        it("prepared path: a readable rule that is on still schedules the retry", async () => {
            const ruleRepository = ruleWith(true);
            const { service, logRepository } = rejectionService(ruleRepository);
            const job = createServiceRecordJob();
            const preparation = await service.prepareJob(job);

            await expect(service.sendPreparedJob(job, preparation!)).resolves.toBe(false);

            expect((logRepository.save.mock.calls[0]?.[0] as MessageLogEntity).nextRetryAt).toBeInstanceOf(Date);
        });
    });

    it.each([
        { configured: true, error: "Blocked by staging recipient allowlist: SMS recipient ***2222" },
        { configured: false, error: "Aligo SMS integration is not configured." },
    ])("persists a settled pre-HTTP failure when configured=$configured", async ({ configured, error }) => {
        const env = { ...process.env };
        delete env["OUTBOUND_ALLOWLIST_REQUIRED"];
        delete env["SMS_RECIPIENT_ALLOWLIST"];
        if (configured) env["SMS_RECIPIENT_ALLOWLIST"] = "01000000001";
        const envMock = jest.replaceProperty(process, "env", env);
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));
        try {
            const values: Record<string, string> = configured
                ? { ALIGO_API_KEY: "test-key", ALIGO_USER_ID: "test-user" }
                : {};
            const config = { get: (name: string) => values[name] } as ConfigService;
            const aligoService = new AligoService(new SendAligoSmsUsecase(new AligoApiClient(config)));
            const logRepository = {
                save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
                update: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
            };
            const service = buildService({
                aligoService,
                systemTemplateService: { getByKeyForBranch: jest.fn().mockResolvedValue({ content: serviceRecordLinkTemplate }) },
                logRepository,
            });
            const job = createServiceRecordJob();

            await expect(service.sendJob(job)).rejects.toThrow(error);
            expect(fetchMock).not.toHaveBeenCalled();
            expect(logRepository.update).toHaveBeenCalledTimes(1);
            expect(logRepository.update).toHaveBeenCalledWith(expect.objectContaining({
                status: "failed", providerAcceptanceState: "rejected", nextRetryAt: null,
                errorMessage: error, attempts: 1,
                variables: expect.objectContaining({ retrySafety: "permanent-provider-rejected" }),
            }));
            expect(job.payload.templateVariables["retrySafety"]).toBe("permanent-provider-rejected");
        } finally {
            fetchMock.mockRestore();
            envMock.restore();
        }
    });

    it.each([
        [-101, "인증오류입니다.", "인증 오류"],
        [-999, "잔액 부족", "잔액 부족"],
    ])("parks permanent first-send rejection %s without job retry authorization", async (result_code, message, reason) => {
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = buildService({
            aligoService: { sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01011112222" },
                response: { result_code, message, success_cnt: 0, error_cnt: 1 },
            }) },
            systemTemplateService: { getByKeyForBranch: jest.fn().mockResolvedValue({ content: serviceRecordLinkTemplate }) },
            logRepository,
        });
        const job = createServiceRecordJob();
        await expect(service.sendJob(job)).resolves.toBe(false);
        expect(logRepository.save.mock.calls[0]?.[0]).toMatchObject({
            status: "failed", providerAcceptanceState: "rejected", nextRetryAt: null,
            errorMessage: `발송 실패: ${reason}`, attempts: 1,
            variables: expect.objectContaining({ retrySafety: "permanent-provider-rejected" }),
        });
        expect(job.payload.templateVariables["retrySafety"]).toBe("permanent-provider-rejected");
    });

    it("preserves the existing failed/retryable first-send partial path", async () => {
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = buildService({
            aligoService: { sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01011112222,01033334444" },
                response: { result_code: 1, message: "부분 성공", success_cnt: 1, error_cnt: 1 },
            }) },
            systemTemplateService: { getByKeyForBranch: jest.fn().mockResolvedValue({ content: serviceRecordLinkTemplate }) },
            logRepository,
        });
        const job = createServiceRecordJob();
        job.payload.recipientPhone = "01011112222,01033334444";
        await expect(service.sendJob(job)).resolves.toBe(false);
        expect(logRepository.save.mock.calls[0]?.[0]).toMatchObject({ status: "failed", providerAcceptanceState: "rejected" });
        expect(logRepository.save.mock.calls[0]?.[0].nextRetryAt).toBeInstanceOf(Date);
        expect(job.payload.templateVariables["retrySafety"]).toBe("provider-rejected");
    });

    it("does not schedule past the third attempt for a prepared first-send row", async () => {
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => {
            if (log.providerAcceptanceState === "prepared") log.attempts = 2;
            return log;
        }) };
        const service = buildService({
            aligoService: { sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01011112222" },
                response: { result_code: -999, message: "일시적인 서버 장애" },
            }) },
            systemTemplateService: { getByKeyForBranch: jest.fn().mockResolvedValue({ content: serviceRecordLinkTemplate }) },
            logRepository,
        });
        await expect(service.sendJob(createServiceRecordJob())).resolves.toBe(false);
        expect(logRepository.save.mock.calls[0]?.[0]).toMatchObject({ status: "failed", attempts: 3, nextRetryAt: null });
    });

    it.each([
        { result_code: 0, message: "응답", msg_id: 123, success_cnt: 0, error_cnt: 0 },
        { result_code: 1, message: "성공", msg_id: 123 },
        { result_code: -101, message: "인증오류입니다.", msg_id: 123, success_cnt: 1, error_cnt: 0 },
        {},
        null,
    ])("fences unclassifiable first-send response %j using the exception path", async (response) => {
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = buildService({
            aligoService: { sendSms: jest.fn().mockResolvedValue({ request: { receiver: "01011112222" }, response }) },
            systemTemplateService: { getByKeyForBranch: jest.fn().mockResolvedValue({ content: serviceRecordLinkTemplate }) },
            logRepository,
        });
        const job = createServiceRecordJob();
        await expect(service.sendJob(job)).rejects.toThrow();
        expect(logRepository.save.mock.calls[0]?.[0]).toMatchObject({
            status: "pending", providerAcceptanceState: "uncertain", nextRetryAt: null,
            aligoMid: response && "msg_id" in response ? "123" : null,
        });
        expect(job.payload.templateVariables["retrySafety"]).toBe("uncertain");
    });

    it("does not send a registry default when branch template resolution fails", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01011112222", msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "성공", msg_id: 123, success_cnt: 1, error_cnt: 0 },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockRejectedValue(new Error("template row unavailable")),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log) };
        const service = buildService({ aligoService, logRepository, systemTemplateService });
        const job = createServiceRecordJob();
        job.payload.messageBody = "   ";

        await expect(service.sendJob(job)).rejects.toThrow("template row unavailable");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });
});

describe("SMS system-template variable coverage", () => {
    const allTemplateVariables: Record<string, string> = {
        name: "fixture-name",
        clientName: "fixture-clientName",
        phone: "010-0000-6621",
        employeeName: "fixture-employeeName",
        registrationDate: "fixture-registrationDate",
        serviceType: "fixture-serviceType",
        serviceStartDate: "fixture-serviceStartDate",
        serviceEndDate: "fixture-serviceEndDate",
        timingText: "fixture-timingText",
        weeks: "fixture-weeks",
        duration: "fixture-duration",
        type: "fixture-type",
        fullPrice: "fixture-fullPrice",
        grant: "fixture-grant",
        actualPrice: "fixture-actualPrice",
        bankName: "fixture-bankName",
        accNum: "fixture-accNum",
        serviceRecordUrl: "fixture-serviceRecordUrl",
        // The two caregiver missed-record reminders fill these from their own job builder.
        branchName: "fixture-branchName",
        missedDate: "fixture-missedDate",
        missedDates: "fixture-missedDates",
        // Normally injected by the delivery-time payload enricher, not derived from the
        // client record; the fixture supplies it directly so SERVICE_END_NOTICE renders here.
        receiptUrl: "fixture-receiptUrl",
    };

    const smsTemplateCases = Object.values(MESSAGE_TRIGGER_TEMPLATE_CATALOG)
        // New automatic caregiver keys are covered through real permits in the recipient resolver suite.
        .filter((item) => item.providers.sms && item.key !== "CAREGIVER_SERVICE_START_NOTICE" && item.key !== "CAREGIVER_SERVICE_END_NOTICE")
        .map((item) => {
            const systemTemplateKey = SMS_TEMPLATE_DELIVERY[item.key]?.systemTemplateKey;
            if (!systemTemplateKey) {
                throw new Error(`Missing system-template delivery mapping for ${item.key}`);
            }
            const recipientType = item.allowedRecipientTypes[0];
            if (!recipientType) {
                throw new Error(`Missing recipient type for ${item.key}`);
            }
            return [item.key, recipientType, systemTemplateKey] as const;
        });

    const createJob = (
        templateKey: MessageTriggerTemplateKey,
        recipientType: MessageTriggerRecipientType,
        templateVariables: Record<string, string>,
    ) => MessageTriggerJobEntity.reconstitute(
        `job-${templateKey}`,
        "branch-1",
        `rule-${templateKey}`,
        "pending",
        new Date("2026-08-24T00:00:00.000Z"),
        null,
        null,
        null,
        155,
        recipientType === MessageTriggerRecipientType.CLIENT ? null : 77,
        recipientType,
        "010-0000-6621",
        templateKey,
        `rule-${templateKey}:fixture`,
        {
            clientId: 155,
            clientName: templateVariables["clientName"] ?? "자동발송 테스트",
            employeeId: recipientType === MessageTriggerRecipientType.CLIENT ? undefined : 0,
            employeeName: templateVariables["employeeName"],
            memberId: recipientType === MessageTriggerRecipientType.CLIENT ? "155" : "employee:0",
            recipientName: templateVariables["name"] ?? templateVariables["employeeName"] ?? "최가나",
            recipientPhone: "010-0000-6621",
            buttonUrl: templateVariables["serviceRecordUrl"],
            templateVariables,
        },
        new Date("2026-08-24T00:00:00.000Z"),
        new Date("2026-08-24T00:00:00.000Z"),
    );

    const createDeliveryHarness = () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: { receiver: "01000006621", msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "성공", msg_id: 1878, success_cnt: 1, error_cnt: 0 },
            }),
        };
        const systemTemplateService = {
            getByKeyForBranch: jest.fn().mockImplementation(async (_branchId: string, key: SystemTemplateKey) => ({
                id: `template-${key}`,
                content: SYSTEM_TEMPLATE_REGISTRY[key].defaultContent,
                requiredVariables: SYSTEM_TEMPLATE_REGISTRY[key].requiredVariables,
                customVariables: [],
                updatedAt: new Date("2026-08-24T00:00:00.000Z"),
            })),
        };
        const logRepository = {
            save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
        };
        const service = new SmsTriggerDeliveryService(
            aligoService as unknown as AligoService,
            systemTemplateService as unknown as SystemTemplateService,
            logRepository as unknown as IMessageLogRepository,
        providerBoundary(logRepository), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));
        return { aligoService, logRepository, service };
    };

    it.each(["sendJob", "prepareJob"] as const)("%s marks automatic missing values needs_setup and retains the claim fence", async (method) => {
        const { aligoService, logRepository, service } = createDeliveryHarness();
        const job = createJob(MessageTriggerTemplateKey.SERVICE_INFO, MessageTriggerRecipientType.CLIENT, { ...allTemplateVariables, name: "" });
        job.markProcessing("claim-setup");
        job.nextAttemptAt = new Date();
        await service[method](job);
        expect(job.status).toBe("needs_setup");
        expect(job.cancelReason).toBe("필수 정보 누락 (name)");
        expect(job.claimToken).toBe("claim-setup");
        expect(job.nextAttemptAt).toBeNull();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it.each(["sendJob", "prepareJob"] as const)("%s preserves manual and agent-owned missing-value cancellations", async (method) => {
        for (const ownership of [
            { ruleId: "system:service_record_link", dedupeKey: "system:service_record_link:schedule:77:primary:manual:00000000-0000-0000-0000-000000000001" },
            { ruleId: "agent-sms:scheduled", dedupeKey: "agent-scheduled-job" },
        ]) {
            const { aligoService, logRepository, service } = createDeliveryHarness();
            const job = createJob(MessageTriggerTemplateKey.SERVICE_RECORD_LINK, MessageTriggerRecipientType.PRIMARY_EMPLOYEE, { ...allTemplateVariables, serviceRecordUrl: "" });
            Object.assign(job, ownership);
            job.payload.buttonUrl = "";
            await service[method](job);
            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toContain("메시지 발송 건너뜀: 필수 정보 누락");
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(logRepository.save).not.toHaveBeenCalled();
        }
    });

    it.each(["sendJob", "prepareJob"] as const)("%s handles an unresolved frozen template only for automatic jobs", async (method) => {
        for (const manual of [false, true]) {
            const { aligoService, logRepository, service } = createDeliveryHarness();
            const job = createJob(MessageTriggerTemplateKey.SERVICE_INFO, MessageTriggerRecipientType.CLIENT, { ...allTemplateVariables });
            if (manual) job.ruleId = "agent-sms:scheduled";
            const templates = (service as unknown as { systemTemplateService: { getByKeyForBranch: jest.Mock } }).systemTemplateService;
            const error = new BranchSystemTemplateSnapshotError("branch-1", SystemTemplateKey.SERVICE_INFO);
            templates.getByKeyForBranch.mockRejectedValue(error);
            if (manual) {
                await expect(service[method](job)).rejects.toBe(error);
                expect(job.status).toBe("pending");
            } else {
                await service[method](job);
                expect(job.status).toBe("needs_setup");
                expect(job.cancelReason).toBe("템플릿을 찾을 수 없습니다");
            }
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(logRepository.save).not.toHaveBeenCalled();
        }
    });

    it.each(smsTemplateCases)(
        "renders %s with every configured variable resolved before the provider call",
        async (templateKey, recipientType) => {
            const { aligoService, service } = createDeliveryHarness();
            const job = createJob(templateKey, recipientType, { ...allTemplateVariables });

            await expect(service.sendJob(job)).resolves.toBe(true);

            const providerRequest = aligoService.sendSms.mock.calls[0]?.[0];
            expect(providerRequest?.message).not.toMatch(/\{\{\s*\w+\s*\}\}/);
            expect(providerRequest?.receiver).toBe("010-0000-6621");
        },
    );

    it.each(
        smsTemplateCases.filter(([, , systemTemplateKey]) =>
            SYSTEM_TEMPLATE_REGISTRY[systemTemplateKey].requiredVariables.some((variable) => variable.required),
        ),
    )(
        "marks %s needs_setup without a provider call when a required variable is blank",
        async (templateKey, recipientType, systemTemplateKey) => {
            const requiredKey = SYSTEM_TEMPLATE_REGISTRY[systemTemplateKey].requiredVariables
                .find((variable) => variable.required)?.key;
            if (!requiredKey) throw new Error(`Missing required-variable fixture for ${templateKey}`);
            const { aligoService, logRepository, service } = createDeliveryHarness();
            const job = createJob(templateKey, recipientType, {
                ...allTemplateVariables,
                [requiredKey]: "",
            });

            await expect(service.sendJob(job)).resolves.toBe(false);

            expect(job.status).toBe("needs_setup");
            expect(job.cancelReason).toContain(requiredKey);
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(logRepository.save).not.toHaveBeenCalled();
        },
    );

    it("cancels SERVICE_END_NOTICE without a provider call when receiptUrl is missing entirely", async () => {
        // receiptUrl is injected by the delivery-time payload enricher (a later task), not
        // derived here — confirm the delivery service still refuses to send when it's absent,
        // not just when it's blank.
        const { aligoService, logRepository, service } = createDeliveryHarness();
        const { receiptUrl: _receiptUrl, ...variablesWithoutReceiptUrl } = allTemplateVariables;
        const job = createJob(
            MessageTriggerTemplateKey.SERVICE_END_NOTICE,
            MessageTriggerRecipientType.CLIENT,
            variablesWithoutReceiptUrl,
        );

        await expect(service.sendJob(job)).resolves.toBe(false);

        expect(job.status).toBe("needs_setup");
        expect(job.cancelReason).toContain("receiptUrl");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("cancels a template with an unresolved required custom variable", async () => {
        const { aligoService, logRepository, service } = createDeliveryHarness();
        const job = createJob(
            MessageTriggerTemplateKey.SERVICE_INFO,
            MessageTriggerRecipientType.CLIENT,
            { ...allTemplateVariables },
        );
        const systemTemplateService = (service as unknown as {
            systemTemplateService: { getByKeyForBranch: jest.Mock };
        }).systemTemplateService;
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info-custom",
            content: "{{name}} 산모님 예약번호 {{reservationCode}}",
            requiredVariables: SYSTEM_TEMPLATE_REGISTRY[SystemTemplateKey.SERVICE_INFO].requiredVariables,
            customVariables: [{ key: "reservationCode", label: "예약번호", required: true }],
            updatedAt: new Date("2026-08-24T00:00:00.000Z"),
        });

        await expect(service.sendJob(job)).resolves.toBe(false);

        expect(job.status).toBe("needs_setup");
        expect(job.cancelReason).toContain("reservationCode");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("renders and sends a required custom variable when the client payload supplies it", async () => {
        const { aligoService, service } = createDeliveryHarness();
        const job = createJob(
            MessageTriggerTemplateKey.SERVICE_INFO,
            MessageTriggerRecipientType.CLIENT,
            { ...allTemplateVariables },
        );
        const systemTemplateService = (service as unknown as {
            systemTemplateService: { getByKeyForBranch: jest.Mock };
        }).systemTemplateService;
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info-phone",
            content: "{{name}} 산모님 연락처 {{phone}}",
            requiredVariables: SYSTEM_TEMPLATE_REGISTRY[SystemTemplateKey.SERVICE_INFO].requiredVariables,
            customVariables: [{ key: "phone", label: "연락처", required: true }],
            updatedAt: new Date("2026-08-24T00:00:00.000Z"),
        });

        await expect(service.sendJob(job)).resolves.toBe(true);

        expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({
            message: "fixture-name 산모님 연락처 010-0000-6621",
        }));
    });

    it("keeps registry-required variables enforced when a template response omits its required list", async () => {
        const { aligoService, service } = createDeliveryHarness();
        const job = createJob(
            MessageTriggerTemplateKey.SERVICE_INFO,
            MessageTriggerRecipientType.CLIENT,
            { ...allTemplateVariables, name: "" },
        );
        const systemTemplateService = (service as unknown as {
            systemTemplateService: { getByKeyForBranch: jest.Mock };
        }).systemTemplateService;
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info-incomplete-contract",
            content: "{{name}} 산모님 안내",
            requiredVariables: [],
            customVariables: [],
            updatedAt: new Date("2026-08-24T00:00:00.000Z"),
        });

        await expect(service.sendJob(job)).resolves.toBe(false);

        expect(job.status).toBe("needs_setup");
        expect(job.cancelReason).toContain("name");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });
});

describe("PRICE_INFO data guard", () => {
    const createPriceInfoJob = (templateVariables: Record<string, string>) =>
        MessageTriggerJobEntity.reconstitute(
            "job-price-info",
            "branch-1",
            "rule-price-info",
            "pending",
            new Date("2026-06-30T00:00:00.000Z"),
            null,
            null,
            null,
            7,
            null,
            MessageTriggerRecipientType.CLIENT,
            "010-1234-5678",
            MessageTriggerTemplateKey.PRICE_INFO,
            "rule-price-info:7",
            {
                clientId: 7,
                clientName: "김지니",
                memberId: "7",
                recipientName: "김지니",
                recipientPhone: "010-1234-5678",
                templateVariables,
            },
            new Date("2026-06-30T00:00:00.000Z"),
            new Date("2026-06-30T00:00:00.000Z"),
        );

    const buildService = (overrides: { aligoService: any; logRepository: any; systemTemplateService?: any }) =>
        new SmsTriggerDeliveryService(
            overrides.aligoService as unknown as AligoService,
            (overrides.systemTemplateService ?? {
                getByKeyForBranch: jest.fn().mockResolvedValue({ content: "총 금액 {{fullPrice}}원 / {{bankName}} {{accNum}}" }),
            }) as unknown as SystemTemplateService,
            overrides.logRepository as unknown as IMessageLogRepository,
        providerBoundary(overrides.logRepository as Pick<IMessageLogRepository, "save">), undefined, createLegacyAutomationDeliveryGate(), undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never));

    it("cancels a PRICE_INFO job and does not send when price/bank data is missing", async () => {
        const aligoService = { sendSms: jest.fn() };
        const logRepository = { save: jest.fn() };
        const service = buildService({ aligoService, logRepository });
        const job = createPriceInfoJob({ name: "김지니", fullPrice: "", actualPrice: "", bankName: "", accNum: "" });

        const sent = await service.sendJob(job);

        expect(sent).toBe(false);
        expect(job.status).toBe("needs_setup");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("sends a PRICE_INFO job when all essential data is present", async () => {
        const aligoService = {
            sendSms: jest.fn().mockResolvedValue({
                request: { senderPhone: "01099998888", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "성공", msg_id: 321, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            }),
        };
        const logRepository = { save: jest.fn().mockImplementation(async (log) => log) };
        const service = buildService({ aligoService, logRepository });
        const job = createPriceInfoJob({
            name: "김지니",
            weeks: "4",
            fullPrice: "1200000",
            grant: "1080000",
            actualPrice: "120000",
            bankName: "국민",
            accNum: "123-45-6789",
            duration: "20",
            type: "단태아 첫째아 A가1형",
        });

        const sent = await service.sendJob(job);

        expect(sent).toBe(true);
        expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        expect(logRepository.save).toHaveBeenCalledTimes(1);
    });

    it("cancels a PRICE_INFO job when the government grant is blank", async () => {
        const aligoService = { sendSms: jest.fn() };
        const logRepository = { save: jest.fn() };
        const service = buildService({ aligoService, logRepository });
        const job = createPriceInfoJob({
            name: "김지니",
            fullPrice: "1200000",
            grant: "",
            actualPrice: "120000",
            bankName: "국민",
            accNum: "123-45-6789",
            duration: "20",
            type: "단태아 첫째아 A가1형",
        });

        const sent = await service.sendJob(job);

        expect(sent).toBe(false);
        expect(job.status).toBe("needs_setup");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it("cancels a PRICE_INFO job when price/bank are present but duration is blank", async () => {
        const aligoService = { sendSms: jest.fn() };
        const logRepository = { save: jest.fn() };
        const service = buildService({ aligoService, logRepository });
        const job = createPriceInfoJob({
            name: "김지니",
            fullPrice: "1200000",
            grant: "1080000",
            actualPrice: "120000",
            bankName: "국민",
            accNum: "123-45-6789",
            duration: "",
            type: "단태아 첫째아 A가1형",
        });

        const sent = await service.sendJob(job);

        expect(sent).toBe(false);
        expect(job.status).toBe("needs_setup");
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });
});
