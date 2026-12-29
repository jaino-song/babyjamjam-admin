import { BadRequestException, Logger } from "@nestjs/common";
import { SmsRetryService } from "application/services/sms-retry.service";
import { SMS_DELIVERY_SNAPSHOT_VARIABLE } from "domain/constants/sms-delivery-snapshot";
import { FileStorageObjectNotFoundError } from "domain/ports/file-storage.port";
import { protectedReceiptOriginalSql } from "infrastructure/database/repositories/receipt-job-recovery.repository";
import { AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY } from "domain/constants/agent-automation-storage";
import { AUTOMATION_CONSENT_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { EformsignDocumentMirrorService } from "application/services/eformsign-document-mirror.service";
import { MirrorUnassignedEformsignDocUsecase } from "application/usecases/eformsign-doc/mirror-unassigned-eformsign-doc.usecase";
import { manualTemplateVariables } from "infrastructure/database/repositories/message-occurrence-ledger";
import { MessageLogMapper } from "infrastructure/database/mapper/message-log.mapper";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { EformsignWebhookEventWriter } from "application/services/eformsign-webhook-event.service";
import { EformsignWebhookService } from "application/services/eformsign-webhook.service";
import { EformsignWebhookController } from "interface/controllers/eformsign-webhook.controller";
import { Prisma, PrismaClient, type message_trigger_job } from "@prisma/client";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { AgentAutomationAuthorityService } from "application/agent/agent-automation-authority.service";
import { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { AgentAutomationDeliveryGateService } from "application/services/agent-automation-delivery-gate.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { AligoDefaultSenderPolicyService } from "application/services/aligo-default-sender-policy.service";
import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import { CanceledAutomationRetrySettingsService } from "application/services/canceled-automation-retry-settings.service";
import { ClientAutomationSourceReader } from "application/services/client-automation-source.reader";
import { ClientService } from "application/services/client.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { MessageAutomationActivationService } from "application/services/message-automation-activation.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { MessageQuietHoursService } from "application/services/message-quiet-hours.service";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { MessageTemplateAutomationLockService } from "application/services/message-template-automation-lock.service";
import { MessageTriggerDeliveryService } from "application/services/message-trigger-delivery.service";
import { buildMessageRecipeDedupeKey } from "application/services/message-trigger-recipes";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ReceiptLinkDeliveryEnricher } from "application/services/receipt-link-delivery-enricher.service";
import { RECEIPT_LINK_SKIP_MESSAGES, ReceiptLinkIssueService } from "application/services/receipt-link-issue.service";
import { ReceiptLinkTokenService } from "application/services/receipt-link-token.service";
import { SmsAutomationSafeguardService } from "application/services/sms-automation-safeguard.service";
import { SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { SmsTriggerDeliveryService } from "application/services/sms-trigger-delivery.service";
import { SmsTriggerPayloadEnricherRegistry } from "application/services/sms-trigger-payload-enricher.registry";
import { StandaloneReceiptIssueService } from "application/services/standalone-receipt-issue.service";
import { StandaloneReceiptPreparationService } from "application/services/standalone-receipt-preparation.service";
import { StandaloneReceiptRenderer } from "infrastructure/pdf/standalone-receipt-renderer";
import { StandaloneReceiptTemplateLoader } from "infrastructure/pdf/standalone-receipt-template.loader";
import { SystemSettingService } from "application/services/system-setting.service";
import { FindClientByIdUsecase } from "application/usecases/client/find-client-by-id.usecase";
import { DeleteClientUsecase } from "application/usecases/client/delete-client.usecase";
import { UpdateClientUsecase } from "application/usecases/client/update-client.usecase";
import { GetSettingUsecase, UpdateSettingUsecase } from "application/usecases/system-setting";
import { MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { MessageTriggerRecipientType } from "domain/constants/message-trigger-catalog";
import { OCCURRENCE_ALREADY_ACCEPTED } from "domain/entities/message-occurrence";
import { SYSTEM_TEMPLATE_REGISTRY, type SystemTemplateKey } from "domain/constants/system-template-registry";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { CanceledAutomationRetryRepository } from "infrastructure/database/repositories/canceled-automation-retry.repository";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { SbEformsignDocumentMirrorRepository } from "infrastructure/database/repositories/sb.eformsign-document-mirror.repository";
import { SbEformsignDocRepository } from "infrastructure/database/repositories/sb.eformsign-doc.repository";
import { SbHolidayCalendarRepository } from "infrastructure/database/repositories/sb.holiday-calendar.repository";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { SbMessageTriggerRuleBranchOverrideRepository } from "infrastructure/database/repositories/sb.message-trigger-rule-branch-override.repository";
import { SbMessageTriggerRuleRepository } from "infrastructure/database/repositories/sb.message-trigger-rule.repository";
import { SbReceiptLinkTokenRepository } from "infrastructure/database/repositories/sb.receipt-link-token.repository";
import { SbSystemSettingRepository } from "infrastructure/database/repositories/sb.system-setting.repository";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import { mirrorDetail } from "../contracts/contracts-fixture";
import {
    createBranch, createClient, createEformsignDoc, createEmployee, createEmployeeSchedule,
    createMessageLog, createMessageTriggerJob, createMessageTriggerRule, createUser,
} from "../helpers/factories";
import { closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";

const beforeDue = new Date("2026-11-24T00:00:00.000Z");
const originalDue = new Date("2026-11-24T01:00:00.000Z");
const nineDaysLater = new Date("2026-12-03T01:00:00.000Z");
const pdf = Buffer.from("%PDF-1.7 synthetic private fixture");
const pdfDigest = createHash("sha256").update(pdf).digest("hex");
const receiptReasons = ["live_unsigned_contract", "missing_birthday", "missing_current_contract", "current_contract_pdf_pending"] as const;

describeReal("automatic receipt eligibility recovery on PostgreSQL", () => {
    let db: IntegrityPrisma;
    let independent: IntegrityPrisma;
    let tracker: RowTracker;
    let branchId: string;
    const sendSms = jest.fn(async (request: { receiver: string; message?: string }) => ({
        request: { ...request, msgType: "LMS", testModeYn: "N" },
        response: { result_code: 1, success_cnt: 1, error_cnt: 0, message: "accepted", msg_id: 42 },
    }));

    beforeAll(async () => {
        db = await createIntegrityPrisma();
        independent = await createIntegrityPrisma();
    });

    beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "hrtime", "performance"] });
        jest.setSystemTime(beforeDue);
        sendSms.mockClear();
        tracker = new RowTracker();
        ({ id: branchId } = await createBranch(db.raw, tracker, { smsSenderApprovalStatus: "approved" }));
    });

    afterEach(async () => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        await db.raw.message_occurrence_manual_attempt.deleteMany({ where: { branchId } });
        await db.raw.message_occurrence_claim.deleteMany({ where: { branchId } });
        await db.raw.message_log.deleteMany({ where: { branchId } });
        await db.raw.receipt_link_token.deleteMany({ where: { branchId } });
        await db.raw.message_trigger_job.deleteMany({ where: { branchId, originalJobId: { not: null } } });
        await db.raw.message_trigger_job.deleteMany({ where: { branchId } });
        await db.raw.message_trigger_rule_branch_override.deleteMany({ where: { branchId } });
        await db.raw.system_setting.deleteMany({ where: { key: { startsWith: `branch:${branchId}:` } } });
        await db.raw.message_trigger_rule.updateMany({ where: { branchId }, data: { groupId: null } });
        await db.raw.message_trigger_rule_group.deleteMany({ where: { branchId } });
        await tracker.cleanup(db.raw);
    });

    afterAll(async () => {
        await closeIntegrityPrisma(independent);
        await closeIntegrityPrisma(db);
    });

    function worker(handle: IntegrityPrisma) {
        const database = handle.service;
        const lock = new MessageAutomationBranchLockService(database);
        const activation = new MessageAutomationActivationService(database, lock, {} as never);
        const approval = new MessageSenderApprovalService(database);
        const retry = new CanceledAutomationRetrySettingsService(new CanceledAutomationRetryRepository(database), lock, activation);
        const logs = new SbMessageLogRepository(database);
        const jobs = new SbMessageTriggerJobRepository(database);
        const rules = new SbMessageTriggerRuleRepository(database);
        const overrides = new SbMessageTriggerRuleBranchOverrideRepository(database);
        const settingRepo = new SbSystemSettingRepository(database);
        const settings = new SystemSettingService(new GetSettingUsecase(settingRepo), new UpdateSettingUsecase(settingRepo),
            undefined, activation, rules, jobs, logs, lock);
        const templates = { getByKeyForBranch: async (_branchId: string, key: SystemTemplateKey) => ({
            id: key, content: SYSTEM_TEMPLATE_REGISTRY[key].defaultContent, updatedAt: new Date(0),
        }) };
        const config = new ConfigService({ RECEIPT_LINK_HASH_SALT: "synthetic-private-db-test",
            MOBILE_RECEIPT_BASE_URL: "https://example.test", CLIENT_TOMBSTONE_DELETE_ENABLED: "true" });
        const clientRepo = new SbClientRepository(database, config);
        const docRepo = new SbEformsignDocRepository(database);
        const mirror = new SbEformsignDocumentMirrorRepository(database);
        const tokenRepo = new SbReceiptLinkTokenRepository(database);
        const tokens = new ReceiptLinkTokenService(tokenRepo, config);
        const privateObjects = new Map<string, Buffer>();
        const storage = {
            upload: jest.fn(async () => {}),
            createSignedUrl: jest.fn(async () => "https://example.test/file"),
            createPrivateObject: async (bytes: Buffer, path: string) => { privateObjects.set(path, bytes); },
            download: async (path: string) => {
                const bytes = privateObjects.get(path);
                if (!bytes) throw new Error("Synthetic private object missing");
                return bytes;
            },
        };
        const loader = new StandaloneReceiptTemplateLoader(storage);
        jest.spyOn(loader, "load").mockImplementation(async () =>
            readFileSync(resolve(__dirname, "../../fixtures/standalone-receipt-synthetic.png")));
        const standalone = new StandaloneReceiptPreparationService(database, tokenRepo, tokens, loader,
            new StandaloneReceiptRenderer(), storage);
        const standaloneIssue = new StandaloneReceiptIssueService(database, approval, loader, tokens, rules);
        const vendor = { syncDocument: jest.fn(async (): Promise<void> => { throw new Error("synthetic vendor read failure"); }) };
        const issue = new ReceiptLinkIssueService(clientRepo, docRepo, mirror, vendor as never, config,
            { renderPageToPng: async () => Buffer.from("synthetic PNG") } as never, tokens, storage as never,
            loader, new StandaloneReceiptRenderer());
        const registry = new SmsTriggerPayloadEnricherRegistry();
        const enricher = new ReceiptLinkDeliveryEnricher(registry, issue, tokens, storage as never, tokenRepo, standalone);
        enricher.onModuleInit();
        const sources = new ClientAutomationSourceReader(database, rules, overrides, approval, settings, activation);
        const sender = new AligoDefaultSenderPolicyService({ getDefaultSenderPolicy: () => ({ availability: "unavailable" }) } as never);
        const authority = new AgentAutomationJobAuthorityService(new AgentAutomationAuthorityService(new AgentAutomationRecordStoreService(lock)),
            sources, sender);
        const gate = new AgentAutomationDeliveryGateService(database, lock, authority);
        const acceptance = new SmsProviderAcceptanceService(logs);
        const quiet = new MessageQuietHoursService(settings, logs, lock);
        const safeguard = new SmsAutomationSafeguardService(database, activation);
        const delivery = new SmsTriggerDeliveryService({ sendSms } as never, templates as never, logs,
            acceptance, registry, gate, rules, settings, undefined, quiet, jobs);
        const trigger = new MessageTriggerService(database, new MessageTriggerDeliveryService(delivery), approval, rules, jobs, logs,
            templates as never, new MessageTemplateAutomationLockService(database), settings, overrides, activation, lock, sources, gate,
            clientRepo, safeguard, undefined, undefined, delivery, retry);
        const transport = new SmsRetryService(logs, { sendSms } as never, approval, acceptance, activation,
            authority, delivery, jobs, safeguard, settings, quiet, sender, trigger);
        const calendar = { forBranch: async () => KR_BUILTIN_CALENDAR } as never;
        const intents = new MessageAutomationIntentService(database, trigger, {} as never, {} as never);
        const clients = new ClientService({} as never, new FindClientByIdUsecase(clientRepo), {} as never, {} as never,
            new UpdateClientUsecase(clientRepo, calendar), new DeleteClientUsecase(clientRepo), database, clientRepo, settings,
            { invalidate: async () => {} } as never, intents, calendar, trigger,
            undefined, undefined, config, undefined, undefined, undefined, lock);
        return { retry, trigger, clients, delivery, issue, vendor, mirror, acceptance, lock, docRepo, transport, settings, intents, jobs, storage, standalone, standaloneIssue };
    }

    async function fixture(birthday: string | null = "19940510") {
        const client = await createClient(db.raw, tracker, { branchId, voucherClient: true, birthday, smsAutomationEnabled: true,
            startDate: new Date("2026-11-14"), endDate: new Date("2026-11-24") });
        const rule = await createMessageTriggerRule(db.raw, tracker, { branchId, eventType: "SERVICE_END", offsetType: "SAME_DAY",
            templateKey: "SERVICE_END_NOTICE", sendTime: "10:00", isActive: true });
        return { ...worker(db), client, rule };
    }

    async function makeContract(clientId: number) {
        return createEformsignDoc(db.raw, tracker, { branchId, clientId, documentKind: "contract", statusType: "060" });
    }

    async function syncGeneration(document: { id: number; documentId: string }, step: "unsigned" | "signed", ready: boolean,
        syncStatus = ready ? "ready" : "syncing") {
        const at = new Date();
        const status = step === "signed" ? "070" : "060";
        const detail = mirrorDetail({ documentId: document.documentId, statusType: status, updatedDate: at,
            stepType: step === "signed" ? "06" : "05", stepName: step === "signed" ? "제공기관 확인" : "고객 서명" });
        await db.raw.eformsign_doc.update({ where: { id: document.id }, data: {
            statusType: status, detailPayload: detail as unknown as Prisma.InputJsonValue, detailSourceUpdatedDate: at,
            detailSyncedAt: at, syncStatus, syncError: syncStatus === "failed" ? "fixture failure" : null,
        } });
        if (ready) {
            const mirror = new SbEformsignDocumentMirrorRepository(db.service);
            expect(await mirror.saveFile({ documentId: document.documentId, fileType: "document",
                contentType: "application/pdf", contentDisposition: null, byteSize: pdf.length, sha256: pdfDigest,
                content: pdf, sourceUpdatedDate: at, syncedAt: at })).toBe(true);
        }
    }

    const advance = (at: Date, minutes: number) => jest.setSystemTime(new Date(at.getTime() + minutes * 60_000));
    async function voidContract(document: { id: number }) {
        await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { voidedAt: new Date() } });
    }
    const receiptKey = (ruleId: string, clientId: number, due: Date) =>
        buildMessageRecipeDedupeKey(ruleId, `client:${clientId}`, due, MessageTriggerRecipientType.CLIENT);

    async function getOriginal(ruleId: string): Promise<message_trigger_job> {
        return db.raw.message_trigger_job.findFirstOrThrow({ where: { branchId, ruleId, originalJobId: null } });
    }

    async function outcomes(original: message_trigger_job, expected: { children: number; accepted: number; calls: number }) {
        const rows = await db.raw.message_trigger_job.findMany({ where: { branchId, ruleId: original.ruleId } });
        const retained = rows.find(row => row.id === original.id);
        expect(retained).toMatchObject({ status: "canceled", canceledAt: original.canceledAt, scheduledFor: original.scheduledFor });
        const children = rows.filter(row => row.originalJobId === original.id);
        expect(children).toHaveLength(expected.children);
        expect(rows).toHaveLength(expected.children + 1);
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, state: "accepted", slot: { not: null } } }))
            .toBe(expected.accepted);
        expect(sendSms).toHaveBeenCalledTimes(expected.calls);
        return children[0];
    }

    async function firstAttempt(f: Awaited<ReturnType<typeof fixture>>, at = originalDue, forgeStandalone = false) {
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const pending = await getOriginal(f.rule.id);
        expect(pending).toMatchObject({ status: "pending", scheduledFor: originalDue, standaloneRequestId: null });
        if (forgeStandalone) {
            await db.raw.message_trigger_job.update({
                where: { id: pending.id },
                data: { payload: { ...pending.payload as Prisma.JsonObject, standaloneReceipt: { version: 1 } } },
            });
        }
        jest.setSystemTime(at);
        await f.trigger.dispatchDueJobs();
        return getOriginal(f.rule.id);
    }

    async function eligibleUnsignedReceipt(f: Awaited<ReturnType<typeof fixture>>) {
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "unsigned", false);
        await f.retry.update(branchId, f.rule.id, true);
        const original = await firstAttempt(f);
        expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "live_unsigned_contract" });
        return { document, original };
    }

    async function expectReceiptRecoveryAt(f: Awaited<ReturnType<typeof fixture>>,
        document: Awaited<ReturnType<typeof makeContract>>, original: message_trigger_job, due: Date) {
        await syncGeneration(document, "signed", true);
        await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
        if (new Date() < due) {
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        }
        jest.setSystemTime(due);
        await f.trigger.dispatchDueJobs();
        expect(await outcomes(original, { children: 1, accepted: 1, calls: 1 }))
            .toMatchObject({ createdAt: due, scheduledFor: due, recoveryEpoch: original.recoveryEpoch });
    }

    const noRecovery = { canceledAt: null, firstBlockedAt: null, recoveryReason: null,
        recoveryEpoch: null, recoveryState: null, nextCheckAt: null };
    const noDelivery = { children: 0, accepted: 0, calls: 0 };
    const terminal = { status: "canceled", attempts: 0, canceledAt: originalDue, firstBlockedAt: originalDue,
        recoveryReason: "receipt_recovery_not_proven", recoveryState: "ineligible_terminal", recoveryEpoch: null, nextCheckAt: null };
    const skip = (reason: keyof typeof RECEIPT_LINK_SKIP_MESSAGES) => `메시지 발송 건너뜀: ${RECEIPT_LINK_SKIP_MESSAGES[reason]}`;
    const linkUnusable = "메시지 발송 건너뜀: 승인된 영수증 링크가 만료되었거나 취소되어 재시도하지 않았습니다";
    const paired = <T>(cases: readonly T[]) => [false, true].flatMap(enabled => cases.map(testCase => [enabled, testCase] as const));

    describe("reissued contract recovery", () => {
        const laterDue = new Date("2026-11-25T01:00:00.000Z");
        type ReceiptFixture = Awaited<ReturnType<typeof fixture>>;
        type Contract = Awaited<ReturnType<typeof makeContract>>;

        async function expectWaiting(f: ReceiptFixture, original: message_trigger_job) {
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "eligible", nextCheckAt: expect.any(Date) });
            await outcomes(original, noDelivery);
        }

        async function expectSentFor(f: ReceiptFixture, original: message_trigger_job, document: Contract, due = new Date()) {
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", payload: { receiptRecovery: { admittedDocumentId: document.id } },
            });
            expect(await outcomes(original, { children: 1, accepted: 1, calls: 1 }))
                .toMatchObject({ status: "sent", scheduledFor: due });
            expect(await db.raw.receipt_link_token.count({ where: { branchId, eformsignDocId: document.id } })).toBe(1);
            await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 1, accepted: 1, calls: 1 });
        }

        function voidAfterNextFileRead(f: ReceiptFixture, document: Contract) {
            const read = f.mirror.findFile.bind(f.mirror);
            jest.spyOn(f.mirror, "findFile").mockImplementationOnce(async (...args) => {
                const file = await read(...args);
                await voidContract(document);
                return file;
            });
        }

        /** The delivery-time check reads the contract, then the file, then the contract again. */
        const syncReadyMoments = ["before the first read", "between the two reads"] as const;
        function voidDuringSyncReady(f: ReceiptFixture, document: Contract, moment: typeof syncReadyMoments[number]) {
            const check = f.issue.assertDocumentSyncReady.bind(f.issue);
            return jest.spyOn(f.issue, "assertDocumentSyncReady").mockImplementationOnce(async (target, recoveryTarget) => {
                if (moment === "before the first read") await voidContract(document);
                else voidAfterNextFileRead(f, document);
                return check(target, recoveryTarget);
            });
        }

        /** Signed at the provider review step, but with a status code the repository does not know. */
        async function signWithUnknownStatus(document: Contract) {
            await syncGeneration(document, "signed", true);
            const { detailSourceUpdatedDate } = await db.raw.eformsign_doc.findUniqueOrThrow({ where: { id: document.id } });
            const detail = mirrorDetail({ documentId: document.documentId, statusType: "998",
                updatedDate: detailSourceUpdatedDate!, stepType: "06", stepName: "제공기관 확인" });
            await db.raw.eformsign_doc.update({ where: { id: document.id },
                data: { detailPayload: detail as unknown as Prisma.InputJsonValue } });
        }

        it("ends the wait when the client's service is terminated", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            await db.raw.client.update({ where: { id: f.client.id }, data: { serviceStatus: "terminated" } });
            advance(originalDue, 2);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
            await outcomes(original, noDelivery);
        });

        it.each([false, true])("sends a signed contract with an unknown review-step status on the ordinary path with retry enabled=%s", async enabled => {
            const f = await fixture();
            await signWithUnknownStatus(await makeContract(f.client.id));
            await f.retry.update(branchId, f.rule.id, enabled);
            expect(await firstAttempt(f)).toMatchObject({ status: "sent", cancelReason: null });
            expect(sendSms).toHaveBeenCalledTimes(1);
        });

        it("admits a waiting original for a signed contract with an unknown review-step status", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            advance(originalDue, 1);
            await signWithUnknownStatus(document);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
            await expectSentFor(f, original, document);
        });

        it("logs a thrown admission read and retries the still eligible original", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            advance(originalDue, 1);
            await syncGeneration(document, "signed", true);
            jest.spyOn(f.mirror, "findFile").mockRejectedValueOnce(new Error("local read failed"));
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            await f.trigger.sweepReceiptRecovery(new Date());
            expect(warn).toHaveBeenCalledWith(`Receipt recovery recheck failed for job ${original.id}`);
            await expectWaiting(f, original);
            advance(originalDue, 2);
            await expectSentFor(f, original, document);
        });

        it("waits after a void, then through missing detail and unsigned detail on the replacement", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            const replacement = await makeContract(f.client.id);
            advance(originalDue, 2);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            await syncGeneration(replacement, "unsigned", false);
            advance(originalDue, 3);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await expectSentFor(f, original, replacement);
        });

        it.each([false, true])("handles a contract already voided at the due time with retry enabled=%s", async enabled => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "unsigned", false);
            await voidContract(document);
            await f.retry.update(branchId, f.rule.id, enabled);
            const original = await firstAttempt(f);
            expect(original).toMatchObject({
                recoveryReason: "missing_current_contract", recoveryState: enabled ? "eligible" : "ineligible_terminal",
                cancelReason: skip("contract_voided"), payload: { receiptRecovery: { documentId: document.id } },
            });
            await outcomes(original, noDelivery);
            advance(originalDue, 1);
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            if (enabled) await expectSentFor(f, original, replacement);
            else {
                await f.trigger.dispatchDueJobs();
                await outcomes(original, noDelivery);
            }
        });

        it.each([false, true])("sends at the later due time with a second reissue=%s", async reissueAgain => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            await f.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
            advance(originalDue, 1);
            let replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await expectWaiting(f, original);
            if (reissueAgain) {
                advance(originalDue, 2);
                await voidContract(replacement);
                replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                await expectWaiting(f, original);
            }
            jest.setSystemTime(new Date(laterDue.getTime() - 1));
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            jest.setSystemTime(laterDue);
            await expectSentFor(f, original, replacement, laterDue);
        });

        it("blocks automatic recovery after a manual receipt between the void and the new signature", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            await manuallyAdmit(f, "accepted");
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal" });
            await outcomes(original, { children: 0, accepted: 0, calls: 1 });
        });

        it("keeps a voided contract eligible without reissue", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            jest.setSystemTime(nineDaysLater);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
        });

        it.each([false, true])("keeps waiting after purging the observed contract when the older id is higher=%s", async olderIdHigher => {
            const f = await fixture();
            const first = await makeContract(f.client.id);
            const second = await makeContract(f.client.id);
            const [older, observed] = olderIdHigher ? [second, first] : [first, second];
            await db.raw.$executeRaw`UPDATE eformsign_doc SET created_date = ${beforeDue}
                + (CASE WHEN id = ${observed.id} THEN interval '2 microseconds' ELSE interval '1 microsecond' END)
                WHERE id IN (${first.id}, ${second.id})`;
            await syncGeneration(older, "signed", true);
            await syncGeneration(observed, "unsigned", false);
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            expect(original.payload).toMatchObject({ receiptRecovery: { documentId: observed.id } });
            advance(originalDue, 1);
            await f.mirror.purgeContent([observed.documentId], new Date());
            expect(await db.raw.eformsign_doc.findUnique({ where: { id: observed.id } })).toMatchObject({ clientId: null });
            expect(await f.mirror.findFile(older.documentId, "document")).toMatchObject({ content: pdf });
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
        });

        it("waits through an end-date clear and sends at the date reentered through the client service", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            await f.clients.update(branchId, f.client.id, { endDate: null });
            expect(await db.raw.client.findUnique({ where: { id: f.client.id } })).toMatchObject({ endDate: null });
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            await f.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await expectWaiting(f, original);
            jest.setSystemTime(laterDue);
            await expectSentFor(f, original, replacement, laterDue);
        });

        it.each([
            ["no mirror detail", null, null],
            ["040", "040", "040"],
            ["045", "045", "045"],
            ["a live row whose mirror detail shows 042", "060", "042"],
        ] as const)("starts waiting when the due-time contract has %s", async (_contract, rowStatus, detailStatus) => {
            const f = await fixture();
            const older = await makeContract(f.client.id);
            await voidContract(older);
            const document = await makeContract(f.client.id);
            if (detailStatus !== null) {
                await syncGeneration(document, "unsigned", false);
                const detail = mirrorDetail({ documentId: document.documentId, statusType: detailStatus, updatedDate: beforeDue,
                    stepType: "05", stepName: "고객 서명" });
                await db.raw.eformsign_doc.update({ where: { id: document.id },
                    data: { statusType: rowStatus, detailPayload: detail as unknown as Prisma.InputJsonValue } });
            }
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            expect(original).toMatchObject({ recoveryReason: "missing_current_contract",
                payload: { receiptRecovery: { documentId: document.id } } });
            await expectWaiting(f, original);
            advance(originalDue, 1);
            if (detailStatus === null) await syncGeneration(document, "signed", true);
            else {
                await voidContract(document);
                const replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
                await expectSentFor(f, original, replacement);
                return;
            }
            await expectSentFor(f, original, document);
        });

        /** The receipt's own re-sync through the real mirror service; only the provider's HTTP answers are faked. */
        function resyncAsEnded(f: ReceiptFixture, document: Contract, downloadStatus: 200 | 404) {
            const detail = mirrorDetail({ documentId: document.documentId, statusType: "042", updatedDate: originalDue });
            const credentials = { withCredentials: (_owner: unknown, _scope: unknown,
                callback: (credential: { accessToken: string }) => unknown) => callback({ accessToken: "synthetic" }) };
            const owner = new MirrorUnassignedEformsignDocUsecase(credentials as never, {} as never, f.docRepo);
            const mirrorService = new EformsignDocumentMirrorService({ getDocument: async () => detail } as never,
                credentials as never, f.mirror, owner, {} as never, {
                    downloadDocumentFile: async () => ({ status: downloadStatus,
                        body: downloadStatus === 200 ? pdf : Buffer.alloc(0),
                        contentType: "application/pdf", contentDisposition: null }),
                } as never);
            f.vendor.syncDocument.mockImplementationOnce((async (...args: Parameters<typeof mirrorService.syncDocument>) => {
                await mirrorService.syncDocument(...args);
            }) as never);
        }

        it.each(["voided with a stored PDF", "ended at 042 by a re-sync whose PDF download answers 404",
            "ended at 042 by a re-sync whose PDF download answers 200"] as const)(
            "starts waiting when the signed contract is %s during the preflight", async change => {
                const f = await fixture();
                const document = await makeContract(f.client.id);
                const stored = change === "voided with a stored PDF";
                const downloadStatus = change.endsWith("200") ? 200 : 404;
                await syncGeneration(document, "signed", stored);
                if (stored) voidAfterNextFileRead(f, document);
                else resyncAsEnded(f, document, downloadStatus);
                await f.retry.update(branchId, f.rule.id, true);
                const original = await firstAttempt(f);
                expect(f.vendor.syncDocument).toHaveBeenCalledTimes(stored ? 0 : 1);
                if (!stored) {
                    // The branch-owned row keeps its status; only the mirror detail shows the end.
                    expect(await db.raw.eformsign_doc.findUniqueOrThrow({ where: { id: document.id } }))
                        .toMatchObject({ statusType: "070", voidedAt: null,
                            detailPayload: { current_status: { status_type: "042" } } });
                }
                expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "missing_current_contract",
                    cancelReason: skip(stored ? "contract_voided"
                        : downloadStatus === 200 ? "contract_not_signed" : "pdf_unavailable"),
                    payload: { receiptRecovery: { documentId: document.id } } });
                await expectWaiting(f, original);
                advance(originalDue, 1);
                if (!stored) await voidContract(document);
                const replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                await expectSentFor(f, original, replacement);
            });

        it.each(syncReadyMoments)(
            "starts waiting when the contract is voided %s of the check after preflight", async moment => {
                const f = await fixture();
                const document = await makeContract(f.client.id);
                await syncGeneration(document, "signed", true);
                await f.retry.update(branchId, f.rule.id, true);
                const check = voidDuringSyncReady(f, document, moment);
                const original = await firstAttempt(f);
                expect(check.mock.calls).toEqual([[expect.objectContaining({ automatic: true }),
                    expect.objectContaining({ clientId: f.client.id })]]);
                expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "missing_current_contract",
                    cancelReason: skip("contract_voided"), payload: { receiptRecovery: { documentId: document.id } } });
                await expectWaiting(f, original);
                advance(originalDue, 1);
                const replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                await expectSentFor(f, original, replacement);
            });

        it.each(syncReadyMoments)(
            "starts waiting for a held prepared receipt voided %s of its validation", async moment => {
                const f = await fixture();
                const document = await makeContract(f.client.id);
                await syncGeneration(document, "signed", true);
                await configureQuietHold(f);
                await f.retry.update(branchId, f.rule.id, true);
                const release = new Date("2026-11-24T01:30:00.000Z");
                expect(await firstAttempt(f)).toMatchObject({ ...noRecovery, status: "pending", nextAttemptAt: release });
                const check = voidDuringSyncReady(f, document, moment);
                jest.setSystemTime(release);
                await f.trigger.dispatchDueJobs();
                expect(check.mock.calls).toEqual([[expect.objectContaining({ automatic: true, expectedEformsignDocId: document.id }),
                    expect.objectContaining({ clientId: f.client.id, document: { id: document.id } })]]);
                const original = await getOriginal(f.rule.id);
                expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "missing_current_contract",
                    canceledAt: release, firstBlockedAt: release, cancelReason: skip("contract_voided"),
                    payload: { receiptRecovery: { documentId: document.id } } });
                expect(await db.raw.message_log.findMany({ where: { branchId, triggerJobId: original.id } }))
                    .toEqual([expect.objectContaining({ status: "failed", errorMessage: skip("contract_voided"), nextRetryAt: null })]);
                await expectWaiting(f, original);
                advance(release, 1);
                const replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                await expectSentFor(f, original, replacement);
            });

        /** The contract reads that follow the first one while a due receipt is prepared. */
        const laterReads = ["after the PDF is loaded", "on the first pending-PDF read",
            "in the check after preflight"] as const;
        type LaterRead = typeof laterReads[number];

        /** Prepares a signed contract at its due time and applies the change just before the named read. */
        async function changeBeforeRead(f: ReceiptFixture, document: Contract, moment: LaterRead, change: () => Promise<void>) {
            const pending = moment === "on the first pending-PDF read";
            await syncGeneration(document, "signed", !pending);
            const read = f.mirror.findFile.bind(f.mirror);
            const changeAfterRead = async (...args: Parameters<typeof read>) => {
                const file = await read(...args);
                await change();
                return file;
            };
            const check = f.issue.assertDocumentSyncReady.bind(f.issue);
            const syncReady = jest.spyOn(f.issue, "assertDocumentSyncReady");
            if (moment === "after the PDF is loaded") {
                jest.spyOn(f.mirror, "findFile").mockImplementationOnce(changeAfterRead);
            } else if (moment === "on the first pending-PDF read") {
                f.vendor.syncDocument.mockImplementationOnce(async () => {
                    await change();
                    throw new Error("synthetic vendor read failure");
                });
            } else {
                syncReady.mockImplementationOnce(async (target, recoveryTarget) => {
                    await change();
                    return check(target, recoveryTarget);
                });
            }
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            expect(syncReady).toHaveBeenCalledTimes(moment === "in the check after preflight" ? 1 : 0);
            return original;
        }

        const laterChanges = ["detached from the client", "replaced by an unsigned contract",
            "replaced by a contract with no mirror detail", "replaced by a signed contract"] as const;

        it.each([
            ["voided", "on the first pending-PDF read"] as const,
            ...laterChanges.flatMap(change => laterReads.map(moment => [change, moment] as const)),
        ])("starts waiting when the contract is %s %s", async (change, moment) => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            let replacement: Contract | undefined;
            const original = await changeBeforeRead(f, document, moment, async () => {
                if (change === "detached from the client") {
                    await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { clientId: null } });
                    return;
                }
                await voidContract(document);
                if (change === "voided") return;
                replacement = await makeContract(f.client.id);
                if (change === "replaced by an unsigned contract") await syncGeneration(replacement, "unsigned", false);
                if (change === "replaced by a signed contract") await syncGeneration(replacement, "signed", true);
            });
            // Every later read observes the contract being prepared, whatever it found.
            expect(original).toMatchObject({ recoveryState: "eligible",
                recoveryReason: change === "replaced by an unsigned contract" ? "live_unsigned_contract" : "missing_current_contract",
                payload: { receiptRecovery: { documentId: document.id } } });
            advance(originalDue, 1);
            if (change !== "replaced by a signed contract") {
                await f.trigger.dispatchDueJobs();
                await expectWaiting(f, original);
                replacement ??= await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            }
            await expectSentFor(f, original, replacement!);
        });

        it.each(laterReads)("never sends an older signed contract when the prepared one is detached %s", async moment => {
            const f = await fixture();
            const older = await makeContract(f.client.id);
            await syncGeneration(older, "signed", true);
            const document = await makeContract(f.client.id);
            const original = await changeBeforeRead(f, document, moment, async () => {
                await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { clientId: null } });
            });
            expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "missing_current_contract",
                payload: { receiptRecovery: { documentId: document.id } } });
            advance(originalDue, 1);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, older.documentId);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
        });

        const detachContract = (document: Contract) =>
            db.raw.eformsign_doc.update({ where: { id: document.id }, data: { clientId: null } });

        it.each(laterReads)("keeps waiting when the older unsigned contract left by a detach %s is then signed", async moment => {
            const f = await fixture();
            const older = await makeContract(f.client.id);
            await syncGeneration(older, "unsigned", false);
            const document = await makeContract(f.client.id);
            const original = await changeBeforeRead(f, document, moment, async () => { await detachContract(document); });
            expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "live_unsigned_contract",
                payload: { receiptRecovery: { documentId: document.id } } });
            advance(originalDue, 1);
            await syncGeneration(older, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, older.documentId);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
        });

        it.each(laterReads)("sends only a newer contract after the prepared one is detached with none left %s", async moment => {
            const f = await fixture();
            const older = await makeContract(f.client.id);
            await detachContract(older);
            const document = await makeContract(f.client.id);
            const original = await changeBeforeRead(f, document, moment, async () => { await detachContract(document); });
            expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "missing_current_contract",
                payload: { receiptRecovery: { documentId: document.id } } });
            advance(originalDue, 1);
            await db.raw.eformsign_doc.update({ where: { id: older.id }, data: { clientId: f.client.id } });
            await syncGeneration(older, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, older.documentId);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            advance(originalDue, 2);
            const newer = await makeContract(f.client.id);
            await syncGeneration(newer, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, newer.documentId);
            await expectSentFor(f, original, newer);
        });

        it("keeps an unknown row status without mirror detail terminal", async () => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { statusType: "998" } });
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            expect(original).toMatchObject(terminal);
            await outcomes(original, noDelivery);
            advance(originalDue, 1);
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject(terminal);
            await outcomes(original, noDelivery);
        });

        it("waits while the client's phone is cleared and sends once after it is restored", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            await f.clients.update(branchId, f.client.id, { phone: null });
            expect(await db.raw.client.findUnique({ where: { id: f.client.id } })).toMatchObject({ phone: null });
            await f.trigger.sweepReceiptRecovery(new Date());
            await expectWaiting(f, original);
            await f.clients.update(branchId, f.client.id, { phone: f.client.phone });
            advance(originalDue, 2);
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await expectSentFor(f, original, replacement);
        });

        it("waits while the client is temporarily classified as non-voucher", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: false } });
            advance(originalDue, 1);
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.dispatchDueJobs();
            await expectWaiting(f, original);
            await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: true } });
            advance(originalDue, 2);
            await expectSentFor(f, original, replacement);
        });

        describe("wait limit of 90 days after the due time", () => {
            const ninetyDays = 90 * 24 * 60 * 60_000;
            const originalLimit = new Date(originalDue.getTime() + ninetyDays);
            const movedLimit = new Date(new Date("2026-12-04T01:00:00.000Z").getTime() + ninetyDays);

            const moveEndDate = (f: ReceiptFixture) =>
                f.clients.update(branchId, f.client.id, { endDate: "2026-12-04", allowBusinessDayMismatch: true });

            async function sweepAt(f: ReceiptFixture, at: Date, minutes: number) {
                advance(at, minutes);
                await f.trigger.dispatchDueJobs();
            }

            async function expectEnded(f: ReceiptFixture, original: message_trigger_job) {
                expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
                await outcomes(original, noDelivery);
            }

            async function signAndWake(f: ReceiptFixture, document: Contract) {
                await syncGeneration(document, "signed", true);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
                await f.trigger.dispatchDueJobs();
            }

            it("still waits just before the limit and sends one receipt after the signature", async () => {
                const f = await fixture();
                const { original, document } = await eligibleUnsignedReceipt(f);
                await sweepAt(f, originalLimit, -2);
                await expectWaiting(f, original);
                advance(originalLimit, -1);
                await syncGeneration(document, "signed", true);
                await expectSentFor(f, original, document);
            });

            it.each(["at the next sweep", "at the signature's own wake"] as const)(
                "ends the wait just after the limit %s", async moment => {
                    const f = await fixture();
                    const { original, document } = await eligibleUnsignedReceipt(f);
                    if (moment === "at the next sweep") {
                        await sweepAt(f, originalLimit, 1);
                        await expectEnded(f, original);
                    }
                    advance(originalLimit, 2);
                    await signAndWake(f, document);
                    await expectEnded(f, original);
                    // A later end date after the limit does not start a new automatic receipt.
                    await f.clients.update(branchId, f.client.id, { endDate: "2027-03-02", allowBusinessDayMismatch: true });
                    await sweepAt(f, new Date("2027-03-02T01:00:00.000Z"), 1);
                    await expectEnded(f, original);
                });

            it("moves the limit with an end date moved later during the wait", async () => {
                const f = await fixture();
                const { original, document } = await eligibleUnsignedReceipt(f);
                advance(originalDue, 1);
                await moveEndDate(f);
                await sweepAt(f, originalLimit, 1);
                await expectWaiting(f, original);
                await sweepAt(f, movedLimit, -1);
                await expectWaiting(f, original);
                await sweepAt(f, movedLimit, 1);
                await expectEnded(f, original);
                advance(movedLimit, 2);
                await signAndWake(f, document);
                await expectEnded(f, original);
            });

            it("counts from the original due time while the end date is cleared", async () => {
                const f = await fixture();
                const { original } = await eligibleUnsignedReceipt(f);
                advance(originalDue, 1);
                await f.clients.update(branchId, f.client.id, { endDate: null });
                await sweepAt(f, originalLimit, -1);
                await expectWaiting(f, original);
                await sweepAt(f, originalLimit, 1);
                await expectEnded(f, original);
            });

            it("keeps the moved limit while the phone is cleared and sends once after it is restored", async () => {
                const f = await fixture();
                const { original, document } = await eligibleUnsignedReceipt(f);
                advance(originalDue, 1);
                await moveEndDate(f);
                await f.clients.update(branchId, f.client.id, { phone: null });
                await sweepAt(f, originalLimit, 1);
                await expectWaiting(f, original);
                advance(originalLimit, 2);
                await f.clients.update(branchId, f.client.id, { phone: f.client.phone });
                // Restoring the phone rechecks the original; its next timed recheck is a minute later.
                advance(originalLimit, 3);
                await syncGeneration(document, "signed", true);
                await expectSentFor(f, original, document);
            });

            it("ends the wait at the moved limit while the phone is still missing", async () => {
                const f = await fixture();
                const { original } = await eligibleUnsignedReceipt(f);
                advance(originalDue, 1);
                await moveEndDate(f);
                await f.clients.update(branchId, f.client.id, { phone: null });
                await sweepAt(f, movedLimit, -1);
                await expectWaiting(f, original);
                await sweepAt(f, movedLimit, 1);
                await expectEnded(f, original);
            });

            it("ends the wait at the limit for a client outside the rule's target status", async () => {
                const f = await fixture();
                const { original, document } = await eligibleUnsignedReceipt(f);
                await db.raw.message_trigger_rule.update({ where: { id: f.rule.id }, data: { targetClientStatus: "pre_booking" } });
                await sweepAt(f, originalLimit, -1);
                await expectWaiting(f, original);
                await sweepAt(f, originalLimit, 1);
                await expectEnded(f, original);
                await db.raw.message_trigger_rule.update({ where: { id: f.rule.id }, data: { targetClientStatus: "all" } });
                advance(originalLimit, 2);
                await signAndWake(f, document);
                await expectEnded(f, original);
            });
        });

        it("reopens the wait when the replacement a child is pinned to is voided before dispatch", async () => {
            const f = await fixture();
            const { original, document } = await eligibleUnsignedReceipt(f);
            await voidContract(document);
            advance(originalDue, 1);
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", payload: { receiptRecovery: { admittedDocumentId: replacement.id } },
            });
            const child = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { originalJobId: original.id } });
            await voidContract(replacement);
            advance(originalDue, 2);
            const next = await makeContract(f.client.id);
            await syncGeneration(next, "signed", true);
            await f.trigger.dispatchDueJobs();
            await outcomes(original, noDelivery);
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toBeNull();
            const parent = await getOriginal(f.rule.id);
            expect(parent).toMatchObject({ recoveryState: "eligible", nextCheckAt: new Date(Date.now() + 60_000) });
            expect((parent.payload as Prisma.JsonObject)["receiptRecovery"]).toEqual({
                event: "SERVICE_END", slot: `rule:${f.rule.id}`, documentId: replacement.id, reopenings: 1,
            });
            advance(originalDue, 3);
            await expectSentFor(f, original, next);
        });
    });

    it.each([
        ...paired([...receiptReasons, "pdf disappears at boundary"] as const),
        [true, "live_unsigned_contract with forged standalone marker"] as const,
    ])(
        "toggle %s captures %s and only continuous ON recovers after committed evidence", async (enabled, scenario) => {
        const atBoundary = scenario === "pdf disappears at boundary";
        const forged = scenario === "live_unsigned_contract with forged standalone marker";
        const reason = forged ? "live_unsigned_contract" : atBoundary ? "current_contract_pdf_pending" : scenario;
        const f = await fixture(reason === "missing_birthday" ? null : undefined);
        let document = reason === "missing_current_contract" ? null : await makeContract(f.client.id);
        if (document) await syncGeneration(document, reason === "live_unsigned_contract" ? "unsigned" : "signed",
            reason === "missing_birthday" || atBoundary, atBoundary ? "syncing" : undefined);
        if (atBoundary && document) {
            const { id: eformsignDocId, documentId } = document;
            const actualRead = f.mirror.findFile.bind(f.mirror);
            jest.spyOn(f.mirror, "findFile").mockImplementationOnce(actualRead).mockImplementationOnce(async () => {
                await independent.raw.eformsign_doc_file.deleteMany({ where: { eformsignDocId } });
                return actualRead(documentId, "document");
            });
        }
        const setting = await f.retry.update(branchId, f.rule.id, enabled);
        const standalonePreparation = jest.spyOn(f.standalone, "resolve");
        const original = await firstAttempt(f, originalDue, forged);
        expect(standalonePreparation).not.toHaveBeenCalled();
        const skipCode = {
            live_unsigned_contract: "contract_not_signed", missing_birthday: "missing_birthday",
            missing_current_contract: "no_contract_document", current_contract_pdf_pending: "pdf_unavailable",
        } as const;
        expect(original).toMatchObject({
            status: "canceled", attempts: 0, recoveryReason: reason, cancelReason: skip(skipCode[reason]),
            firstBlockedAt: originalDue, canceledAt: originalDue, recoveryState: enabled ? "eligible" : "ineligible_terminal",
            recoveryEpoch: enabled ? new Date(setting.enabledAt!) : null,
            nextCheckAt: enabled ? new Date(originalDue.getTime() + 60_000) : null,
        });
        await outcomes(original, noDelivery);
        if (!enabled) await f.retry.update(branchId, f.rule.id, true);
        jest.setSystemTime(nineDaysLater);
        if (reason === "missing_birthday") {
            await f.clients.update(branchId, f.client.id, { birthday: "19940510" });
        } else {
            document ??= await makeContract(f.client.id);
            if (!enabled || reason !== "live_unsigned_contract") await syncGeneration(document, "signed", true);
        }
        const secondWorker = worker(independent);
        if (enabled && reason === "live_unsigned_contract" && document) {
            const detail = mirrorDetail({ documentId: document.documentId, statusType: "070", updatedDate: nineDaysLater,
                stepType: "06", stepName: "제공기관 확인" });
            const credentials = { withCredentials: (_owner: unknown, _scope: unknown,
                callback: (credential: { accessToken: string }) => unknown) => callback({ accessToken: "synthetic" }) };
            const owner = new MirrorUnassignedEformsignDocUsecase(credentials as never, {} as never, secondWorker.docRepo);
            const mirrorService = new EformsignDocumentMirrorService({ getDocument: async () => detail } as never,
                credentials as never, secondWorker.mirror, owner, { execute: async () => "already_linked" } as never, {
                    downloadDocumentFile: async () => ({ status: 200, body: pdf, contentType: "application/pdf", contentDisposition: null }),
                } as never, undefined, undefined, undefined, secondWorker.trigger);
            let haveCommitted!: () => void;
            let wake!: () => void;
            const committed = new Promise<void>(resolve => { haveCommitted = resolve; });
            const wakeGate = new Promise<void>(resolve => { wake = resolve; });
            const wakeForDocument = secondWorker.trigger.wakeReceiptRecoveryForDocument.bind(secondWorker.trigger);
            jest.spyOn(secondWorker.trigger, "wakeReceiptRecoveryForDocument").mockImplementationOnce(async (...args) => {
                haveCommitted();
                await wakeGate;
                await wakeForDocument(...args);
            });
            const processWebhook = jest.fn();
            const webhookKey = "synthetic-webhook-key";
            const companyId = "synthetic-company";
            const module = await Test.createTestingModule({
                controllers: [EformsignWebhookController],
                providers: [
                    { provide: ConfigService, useValue: new ConfigService({
                        EFORMSIGN_WEBHOOK_SECRET: webhookKey, EFORMSIGN_WEBHOOK_ALLOWED_COMPANY_IDS: companyId,
                    }) },
                    { provide: EformsignDocumentMirrorService, useValue: mirrorService },
                    { provide: EformsignWebhookService, useValue: { processWebhook } },
                    { provide: EformsignWebhookEventWriter, useValue: { append: jest.fn() } },
                ],
            }).compile();
            const app = module.createNestApplication({ logger: false });
            await app.listen(0, "127.0.0.1");
            const syncing = request(app.getHttpServer()).post("/webhooks/eformsign")
                .set("Authorization", `Bearer ${webhookKey}`)
                .send({ webhook_id: "synthetic-review", company_id: companyId, event_type: "document",
                    document: { id: document.documentId, status: "doc_sign", updated_date: nineDaysLater.getTime() } })
                .expect(200).then(response => {
                    expect(response.body).toEqual({ success: true });
                    expect(processWebhook).toHaveBeenCalledWith(expect.any(Object), {
                        mirroredDocument: expect.objectContaining({ current_status: expect.objectContaining({ status_type: "070" }) }),
                    });
                });
            const read = f.mirror.findFile.bind(f.mirror);
            let resume!: () => void;
            let haveLock!: () => void;
            let bothSelected!: () => void;
            const release = new Promise<void>(resolve => { resume = resolve; });
            const locked = new Promise<void>(resolve => { haveLock = resolve; });
            const selected = new Promise<void>(resolve => { bothSelected = resolve; });
            jest.spyOn(f.mirror, "findFile").mockImplementationOnce(async (...args) => {
                haveLock();
                await release;
                return read(...args);
            });
            const select = secondWorker.jobs.findReceiptRecoveryCandidates.bind(secondWorker.jobs);
            let competingReads = 0;
            jest.spyOn(secondWorker.jobs, "findReceiptRecoveryCandidates").mockImplementation(async (...args) => {
                const result = await select(...args);
                expect(result).toContainEqual({ id: original.id, branchId });
                if (++competingReads === 2) bothSelected();
                return result;
            });
            let sweeper: Promise<void> | undefined;
            let competingCron: Promise<void> | undefined;
            try {
                await Promise.race([committed, syncing.then(() => { throw new Error("Mirror finished without waking recovery"); })]);
                expect(await secondWorker.mirror.findState(document.documentId)).toMatchObject({
                    syncStatus: "ready", detailSourceUpdatedDate: nineDaysLater,
                });
                sweeper = f.trigger.sweepReceiptRecovery();
                await Promise.race([locked, sweeper.then(() => { throw new Error("Sweep finished before admission barrier"); })]);
                competingCron = secondWorker.trigger.sweepReceiptRecovery();
                wake();
                const competitors = Promise.all([syncing, competingCron]);
                await Promise.race([selected, competitors.then(() => { throw new Error("Competitors finished before selecting the parent"); })]);
            } finally {
                wake();
                resume();
                try {
                    await Promise.all([sweeper, syncing, competingCron]);
                } finally {
                    await app.close();
                    jest.restoreAllMocks();
                }
            }
        } else {
            await Promise.all([
                f.trigger.sweepReceiptRecovery(), secondWorker.trigger.sweepReceiptRecovery(),
                secondWorker.trigger.wakeReceiptRecovery(branchId, f.client.id),
            ]);
        }
        if (!enabled) {
            await Promise.all([f.trigger.dispatchDueJobs(), secondWorker.trigger.dispatchDueJobs()]);
            await outcomes(original, noDelivery);
            return;
        }
        const child = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { originalJobId: original.id } });
        expect(child).toMatchObject({ scheduledFor: nineDaysLater, createdAt: nineDaysLater, recoveryEpoch: original.recoveryEpoch });
        await Promise.all([f.trigger.dispatchDueJobs(), secondWorker.trigger.dispatchDueJobs()]);
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it.each(["off-at-failure", "changed-epoch", "legacy-text", "legacy-null"] as const)(
        "keeps %s history immutable through a real client edit", async scenario => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "unsigned", false);
            if (scenario !== "off-at-failure") await f.retry.update(branchId, f.rule.id, true);
            const first = await firstAttempt(f);
            if (scenario === "changed-epoch") await f.retry.update(branchId, f.rule.id, false);
            if (scenario.startsWith("legacy")) await db.raw.message_trigger_job.update({ where: { id: first.id }, data: {
                recoveryReason: null, recoveryEpoch: null, firstBlockedAt: null, recoveryState: null, nextCheckAt: null,
                payload: first.payload as Prisma.InputJsonObject,
                cancelReason: scenario === "legacy-null" ? null : "이전 영수증 관련 기록",
            } });
            await f.retry.update(branchId, f.rule.id, true);
            const original = await getOriginal(f.rule.id);
            const unrelated = await createMessageTriggerRule(db.raw, tracker, { branchId, templateKey: "THANKS",
                eventType: "SERVICE_END", offsetType: "AFTER_DAYS", offsetDays: 1, sendTime: "10:00", isActive: true });
            advance(originalDue, 300);
            await syncGeneration(document, "signed", true);
            await f.clients.update(branchId, f.client.id, { name: "QA-수정" });
            await f.trigger.dispatchDueJobs();
            expect(await db.raw.message_trigger_job.count({ where: { branchId, ruleId: unrelated.id, status: "pending" } })).toBe(1);
            await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        },
    );

    it.each([false, true])("does not send an automatic receipt after a standalone acceptance (service-date edit: %s)", async edited => {
        const f = await fixture();
        await db.raw.client.update({ where: { id: f.client.id }, data: { fullPrice: "100000", grant: "70000", actualPrice: "30000" } });
        const { id: userId } = await createUser(db.raw, tracker);
        const manual = await f.standaloneIssue.issue({
            branchId, userId, clientId: f.client.id, copaymentReceivedDate: "2026-11-24", requestId: randomUUID(),
        });
        await expect(f.trigger.dispatchPendingJobNow(manual.jobId, { expectedBranchId: branchId }))
            .resolves.toMatchObject({ status: "sent" });
        expect(sendSms).toHaveBeenCalledTimes(1);

        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", true);
        if (edited) await f.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const due = edited ? new Date("2026-11-25T01:00:00.000Z") : originalDue;
        expect(await getOriginal(f.rule.id)).toMatchObject({
            dedupeKey: receiptKey(f.rule.id, f.client.id, due), status: "canceled",
            cancelReason: OCCURRENCE_ALREADY_ACCEPTED,
        });
        jest.setSystemTime(due);
        await Promise.all([f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId), f.trigger.dispatchDueJobs()]);
        expect(sendSms).toHaveBeenCalledTimes(1);
        expect(await db.raw.message_log.count({ where: { branchId, providerCallStartedAt: { not: null } } })).toBe(1);
    });

    it("keeps a signed-before-due normal trigger scheduled until due", async () => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", true);
        await f.retry.update(branchId, f.rule.id, true);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
        await f.trigger.dispatchDueJobs();
        expect(sendSms).not.toHaveBeenCalled();
        jest.setSystemTime(originalDue);
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(f.rule.id)).toMatchObject({ status: "sent", recoveryReason: null });
        expect(sendSms).toHaveBeenCalledTimes(1);
    });

    it.each(["before first attempt", "after successor creation"])("makes sender denial %s terminal", async stage => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "unsigned", false);
        await f.retry.update(branchId, f.rule.id, true);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const deny = (status: string) => db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: status } });
        if (stage === "before first attempt") await deny("pending");
        jest.setSystemTime(originalDue);
        await f.trigger.dispatchDueJobs();
        const original = await getOriginal(f.rule.id);
        await syncGeneration(document, "signed", true);
        await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
        const child = await db.raw.message_trigger_job.findUnique({ where: { originalJobId: original.id } });
        if (stage === "after successor creation") {
            expect(child).not.toBeNull();
            await deny("pending");
            advance(originalDue, 2);
            await f.trigger.dispatchDueJobs();
        }
        expect(await db.raw.message_trigger_job.findUnique({ where: { id: child?.id ?? original.id } }))
            .toMatchObject({ status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
        await deny("approved");
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, true);
        await f.trigger.dispatchDueJobs();
        await outcomes(original, { children: child ? 1 : 0, accepted: 0, calls: 0 });
    });

    async function admittedChild() {
        const f = await fixture();
        const { document, original } = await eligibleUnsignedReceipt(f);
        advance(originalDue, 300);
        await syncGeneration(document, "signed", true);
        await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
        const child = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { originalJobId: original.id } });
        return { f, document, original, child };
    }

    function pauseAfterPreparation(workerUnderTest: ReturnType<typeof worker>) {
        type Preparation = Awaited<ReturnType<SmsTriggerDeliveryService["prepareJob"]>>;
        let markPrepared!: (result: Preparation) => void;
        let resume!: () => void;
        const prepared = new Promise<Preparation>(resolve => { markPrepared = resolve; });
        const paused = new Promise<void>(resolve => { resume = resolve; });
        const prepare = workerUnderTest.delivery.prepareJob.bind(workerUnderTest.delivery);
        jest.spyOn(workerUnderTest.delivery, "prepareJob").mockImplementationOnce(async job => {
            const result = await prepare(job);
            markPrepared(result);
            await paused;
            return result;
        });
        return { prepared, resume };
    }

    it.each([
        ["client", "pending"], ["client", "processing"], ["rule", "pending"], ["rule", "processing"],
    ] as const)("refreshes a %s edit on an admitted %s child in place", async (edit, state) => {
        const { f, original, child } = await admittedChild();
        const editor = worker(independent);
        const oldTime = child.scheduledFor;
        const newTime = edit === "client" ? new Date("2026-11-25T01:00:00.000Z") : new Date("2026-11-24T07:00:00.000Z");
        const pause = state === "processing" ? pauseAfterPreparation(f) : null;
        const inflight = pause && f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        try {
            if (pause) await pause.prepared;
            if (edit === "client") {
                await editor.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
                await editor.trigger.reconcileServiceRecordDateRules(branchId, f.client.id, { startDate: false, endDate: true, scheduleIds: [] });
            } else {
                await editor.trigger.updateRule(branchId, f.rule.id, { sendTime: "16:00" });
            }
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } }))
                .toMatchObject({ originalJobId: original.id, status: "pending", scheduledFor: newTime, createdAt: child.createdAt, claimToken: null });
        } finally {
            pause?.resume();
            await inflight;
        }
        jest.setSystemTime(oldTime);
        await editor.trigger.dispatchDueJobs();
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        jest.setSystemTime(newTime);
        await editor.trigger.dispatchDueJobs();
        expect((await outcomes(original, { children: 1, accepted: 1, calls: 1 }))?.id).toBe(child.id);
    });

    it("releases a prepared snapshot on a payload-only edit even if its due time is unchanged", async () => {
        const { f, original, child } = await admittedChild();
        const editor = worker(independent);
        const pause = pauseAfterPreparation(f);
        const inflight = f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        try {
            await pause.prepared;
            await editor.clients.update(branchId, f.client.id, { name: "QA-교체된 이름" });
        } finally {
            pause.resume();
            await inflight;
        }
        const refreshed = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: child.id } });
        expect(refreshed).toMatchObject({ scheduledFor: child.scheduledFor, status: "pending", claimToken: null,
            payload: { clientName: "QA-교체된 이름" } });
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        await editor.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it.each(["pending", "processing"] as const)("uses the approved-target rule mutation fence for a %s child", async state => {
        const { f, original, child } = await admittedChild();
        const editor = worker(independent);
        const rule = await editor.trigger.getRule(branchId, f.rule.id);
        const version = editor.trigger["ruleTargetVersion"](rule);
        const snapshot = { ...rule, updatedAt: rule.updatedAt.toISOString(), createdAt: rule.createdAt.toISOString() };
        const pause = state === "processing" ? pauseAfterPreparation(f) : null;
        const inflight = pause && f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        try {
            if (pause) {
                await pause.prepared;
                expect(await independent.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toMatchObject({
                    status: "processing", claimToken: expect.any(String), originalJobId: original.id,
                });
                expect(editor.trigger["ruleTargetVersion"](await editor.trigger.getRule(branchId, rule.id))).toBe(version);
            }
            const mutation = editor.trigger.updateRuleApprovedTarget(branchId, f.rule.id, { sendTime: "16:00" }, version, snapshot);
            if (pause) {
                const error = await mutation.catch((cause: unknown) => cause);
                expect(error).toBeInstanceOf(BadRequestException);
                expect((error as BadRequestException).getStatus()).toBe(400);
                expect((error as BadRequestException).getResponse()).toMatchObject({
                    code: "VALIDATION_FAILED", outcome: "NOT_APPLIED",
                    errors: [{ pointer: "/targetVersion", code: "INVALID_VALUE", location: "body",
                        detail: "Automation rule changed after approval" }],
                });
                const retainedRule = await editor.trigger.getRule(branchId, rule.id);
                expect(retainedRule.sendTime).toBe("10:00");
                expect(editor.trigger["ruleTargetVersion"](retainedRule)).toBe(version);
            } else {
                await mutation;
                expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toMatchObject({
                    originalJobId: original.id, status: "pending", scheduledFor: new Date("2026-11-24T07:00:00.000Z"),
                });
            }
        } finally {
            pause?.resume();
            await inflight;
        }
        if (!pause) {
            await editor.trigger.dispatchDueJobs();
            expect(sendSms).not.toHaveBeenCalled();
            jest.setSystemTime(new Date("2026-11-24T07:00:00.000Z"));
            await editor.trigger.dispatchDueJobs();
        }
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it.each([
        ["user cancellation", "pending"], ["user cancellation", "processing"],
        ["client deletion", "pending"], ["client deletion", "processing"],
        ["epoch change", "pending"], ["epoch change", "processing"],
        ["sender denial", "pending"], ["sender denial", "processing"],
    ] as const)("keeps %s terminal for an admitted %s child", async (action, state) => {
        const { f, original, child } = await admittedChild();
        const editor = worker(independent);
        const pause = state === "processing" ? pauseAfterPreparation(f) : null;
        const inflight = pause && f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        try {
            if (pause) await pause.prepared;
            if (action === "user cancellation") await editor.trigger.cancelJobByUser(branchId, child.id);
            else if (action === "client deletion") await editor.clients.delete(branchId, f.client.id);
            else if (action === "sender denial") await independent.raw.branch.update({ where: { id: branchId },
                data: { smsSenderApprovalStatus: "pending" } });
            else {
                await editor.retry.update(branchId, f.rule.id, false);
                await editor.retry.update(branchId, f.rule.id, true);
            }
        } finally {
            pause?.resume();
            await inflight;
        }
        advance(child.scheduledFor, 2);
        await editor.trigger.wakeReceiptRecovery(branchId, f.client.id);
        await editor.trigger.dispatchDueJobs();
        expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toMatchObject({ status: "canceled" });
        if (action === "sender denial") {
            await db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: "approved" } });
            await editor.trigger.wakeReceiptRecovery(branchId, f.client.id);
            await editor.trigger.dispatchDueJobs();
        }
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
    });

    it.each([
        "unknown status", "wrong document tenant", "deleted client", "wrong client tenant",
    ] as const)(
        "makes %s terminal despite a later signed document", async condition => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "unsigned", false);
            if (condition === "unknown status") {
                await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { detailPayload: mirrorDetail({
                    documentId: document.documentId, statusType: "998", updatedDate: beforeDue,
                }) as unknown as Prisma.InputJsonObject } });
            } else if (condition === "wrong document tenant") {
                const foreign = await createBranch(db.raw, tracker);
                await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { branchId: foreign.id } });
            }
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            advance(originalDue, 65);
            const clientUnavailable = condition === "deleted client" || condition === "wrong client tenant";
            if (clientUnavailable) {
                expect(original).toMatchObject({ recoveryState: "eligible", recoveryReason: "live_unsigned_contract" });
                const data = condition === "deleted client"
                    ? { deletedAt: new Date() }
                    : { branchId: (await createBranch(db.raw, tracker)).id };
                await independent.raw.client.update({ where: { id: f.client.id }, data });
            }
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
            if (clientUnavailable) {
                await independent.raw.client.update({ where: { id: f.client.id }, data: { branchId, deletedAt: null } });
            }
            await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { voidedAt: null, permanentPurgeRequestedAt: null, branchId } });
            await syncGeneration(document, "signed", true);
            advance(originalDue, 120);
            await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        },
    );

    it.each(["missing mirror", "void", "revoke", "purge"] as const)(
        "waits through %s and recovers after the current contract is restored and signed", async condition => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "unsigned", false);
            if (condition === "missing mirror") {
                await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { detailPayload: Prisma.DbNull } });
            }
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            advance(originalDue, 65);
            if (condition === "void" || condition === "purge") {
                await db.raw.eformsign_doc.update({ where: { id: document.id },
                    data: condition === "void" ? { voidedAt: new Date() } : { permanentPurgeRequestedAt: new Date() } });
            } else if (condition === "revoke") {
                await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { statusType: "090",
                    detailPayload: mirrorDetail({ documentId: document.documentId, statusType: "090", updatedDate: new Date() }) as unknown as Prisma.InputJsonObject } });
            }
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "eligible", nextCheckAt: expect.any(Date) });
            await outcomes(original, noDelivery);
            await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { voidedAt: null, permanentPurgeRequestedAt: null, branchId } });
            await syncGeneration(document, "signed", true);
            advance(originalDue, 120);
            await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ payload: { receiptRecovery: { admittedDocumentId: document.id } } });
            await outcomes(original, { children: 1, accepted: 1, calls: 1 });
        },
    );

    it("admits the newer signed replacement at the first recheck", async () => {
        const f = await fixture();
        const { original } = await eligibleUnsignedReceipt(f);
        advance(originalDue, 65);
        const replacement = await makeContract(f.client.id);
        await syncGeneration(replacement, "signed", true);
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(f.rule.id)).toMatchObject({ payload: { receiptRecovery: { admittedDocumentId: replacement.id } } });
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it.each(paired(["initial", "post-refresh"] as const))("toggle %s propagates the %s preflight file read error", async (enabled, site) => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", false);
        await f.retry.update(branchId, f.rule.id, enabled);
        const read = jest.spyOn(f.mirror, "findFile");
        if (site === "post-refresh") {
            read.mockResolvedValueOnce(null);
            f.vendor.syncDocument.mockImplementationOnce(async () => { await syncGeneration(document, "signed", true); });
        }
        read.mockRejectedValueOnce(new Error("local read failed"));
        const original = await firstAttempt(f);
        expect(read).toHaveBeenCalledTimes(site === "initial" ? 1 : 2);
        expect(f.vendor.syncDocument).toHaveBeenCalledTimes(site === "initial" ? 0 : 1);
        expect(original).toMatchObject({ ...noRecovery, status: "failed", attempts: 0, cancelReason: "local read failed" });
        expect(await db.raw.message_trigger_job.count({ where: { originalJobId: original.id } })).toBe(0);
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, state: "accepted" } })).toBe(0);
        expect(sendSms).not.toHaveBeenCalled();
    });

    it.each(paired(["boundary error", "proof error"] as const))(
        "toggle %s protects a %s PDF refusal without enrolling it", async (enabled, site) => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            const readable = site === "boundary error";
            await syncGeneration(document, "signed", readable);
            if (readable) {
                const actualRead = f.mirror.findFile.bind(f.mirror);
                jest.spyOn(f.mirror, "findFile").mockImplementationOnce(actualRead)
                    .mockRejectedValueOnce(new Error("local read failed"));
            } else {
                // The second contract read is the one that decides whether a missing PDF may be waited for.
                const actualRead = f.docRepo.findContractCandidatesByClientId.bind(f.docRepo);
                jest.spyOn(f.docRepo, "findContractCandidatesByClientId").mockImplementationOnce(actualRead)
                    .mockRejectedValueOnce(new Error("local read failed"));
            }
            await f.retry.update(branchId, f.rule.id, enabled);
            const original = await firstAttempt(f);
            expect(original).toMatchObject({ ...terminal, cancelReason: skip("pdf_unavailable") });
            await outcomes(original, noDelivery);
            advance(originalDue, 2);
            await syncGeneration(document, "signed", true);
            await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
            await f.trigger.dispatchDueJobs();
            await outcomes(original, noDelivery);
        },
    );

    it.each(paired(["partial", "failed", "pending", "unidentified"] as const))(
        "toggle %s records a pending PDF for a %s mirror and sends it once only when the wait was on", async (enabled, site) => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "signed", false, site === "unidentified" ? "syncing" : site);
            if (site === "partial") await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { syncError: "Files not ready: document" } });
            if (site === "unidentified") await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { detailSyncedAt: null } });
            await f.retry.update(branchId, f.rule.id, enabled);
            const original = await firstAttempt(f);
            expect(original).toMatchObject({ status: "canceled", attempts: 0, canceledAt: originalDue,
                cancelReason: skip("pdf_unavailable"), recoveryReason: "current_contract_pdf_pending",
                recoveryState: enabled ? "eligible" : "ineligible_terminal",
                payload: { receiptRecovery: { documentId: document.id } } });
            await outcomes(original, noDelivery);
            advance(originalDue, 1);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: enabled ? "eligible" : "ineligible_terminal" });
            await outcomes(original, noDelivery);
            if (!enabled) await f.retry.update(branchId, f.rule.id, true);
            advance(originalDue, 2);
            await syncGeneration(document, "signed", true);
            await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
            await f.trigger.dispatchDueJobs();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, enabled ? { children: 1, accepted: 1, calls: 1 } : noDelivery);
        },
    );

    it.each(["the vendor sync stores the PDF and then fails", "the check after preflight misses the stored PDF once"] as const)(
        "waits and sends once at the next sweep when %s", async fault => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            const missedOnce = fault === "the check after preflight misses the stored PDF once";
            await syncGeneration(document, "signed", missedOnce);
            const actualRead = f.mirror.findFile.bind(f.mirror);
            const read = jest.spyOn(f.mirror, "findFile");
            if (missedOnce) read.mockImplementationOnce(actualRead).mockResolvedValueOnce(null);
            else f.vendor.syncDocument.mockImplementationOnce(async () => {
                await syncGeneration(document, "signed", true);
                throw new Error("synthetic vendor failure after storing the PDF");
            });
            const syncReady = jest.spyOn(f.issue, "assertDocumentSyncReady");
            await f.retry.update(branchId, f.rule.id, true);
            const original = await firstAttempt(f);
            expect(syncReady).toHaveBeenCalledTimes(missedOnce ? 1 : 0);
            expect(await f.mirror.findState(document.documentId)).toMatchObject({ syncStatus: "ready" });
            expect(await actualRead(document.documentId, "document")).toMatchObject({ content: pdf });
            expect(original).toMatchObject({ cancelReason: skip("pdf_unavailable"), recoveryState: "eligible",
                recoveryReason: "current_contract_pdf_pending", payload: { receiptRecovery: { documentId: document.id } } });
            await outcomes(original, noDelivery);
            advance(originalDue, 1);
            await f.trigger.dispatchDueJobs();
            expect(await outcomes(original, { children: 1, accepted: 1, calls: 1 }))
                .toMatchObject({ status: "sent" });
        },
    );

    it.each(paired(["072", "070", "071", "legacy branch"] as const))("toggle %s sends an ordinary signed %s receipt", async (enabled, status) => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", true);
        if (status === "legacy branch") {
            await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { branchId: null } });
        } else {
            await db.raw.eformsign_doc.update({ where: { id: document.id }, data: {
                // A stale projection is not a stricter signature gate than the live detail.
                statusType: status === "070" ? "998" : status,
                detailPayload: mirrorDetail({ documentId: document.documentId, statusType: status, updatedDate: beforeDue,
                    stepType: status === "070" ? "06" : "05", stepName: status === "070" ? "제공기관 확인" : "고객 서명" }) as unknown as Prisma.InputJsonObject,
            } });
        }
        await f.retry.update(branchId, f.rule.id, enabled);
        const original = await firstAttempt(f);
        await expectOrdinarySent(original);
    });

    it.each([false, true])("toggle %s sends a signed 070 receipt after the review deadline", async enabled => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", true);
        await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { expired: true } });
        await f.retry.update(branchId, f.rule.id, enabled);

        const original = await firstAttempt(f);

        await expectOrdinarySent(original);
    });

    it.each([false, true])("toggle %s controls recovery after an unsigned 060 signing deadline", async enabled => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "unsigned", false);
        await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { expired: true } });
        await f.retry.update(branchId, f.rule.id, enabled);

        const original = await firstAttempt(f);
        expect(original).toMatchObject({
            status: "canceled", cancelReason: skip("contract_not_signed"),
            recoveryState: enabled ? "eligible" : "ineligible_terminal",
            ...(enabled ? { recoveryReason: "live_unsigned_contract" } : {}),
        });
        await outcomes(original, noDelivery);

        advance(originalDue, 2);
        const signedAt = new Date();
        await syncGeneration(document, "signed", true);
        await expect(db.raw.eformsign_doc.findUniqueOrThrow({ where: { id: document.id } }))
            .resolves.toMatchObject({ statusType: "070", expired: true });
        await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
        await f.trigger.dispatchDueJobs();

        const child = await outcomes(original, enabled ? { children: 1, accepted: 1, calls: 1 } : noDelivery);
        if (enabled) expect(child).toMatchObject({ status: "sent", scheduledFor: signedAt });
    });

    async function expectOrdinarySent(original: message_trigger_job) {
        expect(original).toMatchObject({ ...noRecovery, status: "sent", attempts: 0, cancelReason: null });
        expect(await db.raw.message_trigger_job.count({ where: { originalJobId: original.id } })).toBe(0);
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, state: "accepted", slot: { not: null } } })).toBe(1);
        expect(sendSms).toHaveBeenCalledTimes(1);
    }

    it.each(["throws", "returns terminal absence"] as const)("rechecks a due eligible original when the admission file read %s", async fault => {
        const f = await fixture();
        const { original, document } = await eligibleUnsignedReceipt(f);
        advance(originalDue, 1);
        const now = new Date();
        await syncGeneration(document, "signed", true);
        const read = jest.spyOn(f.mirror, "findFile");
        if (fault === "throws") read.mockRejectedValueOnce(new Error("local read failed"));
        else read.mockResolvedValueOnce(null);
        await f.trigger.sweepReceiptRecovery(now);
        expect(await getOriginal(f.rule.id)).toMatchObject({
            status: "canceled", attempts: original.attempts, cancelReason: original.cancelReason, canceledAt: original.canceledAt,
            scheduledFor: original.scheduledFor, recoveryReason: original.recoveryReason, firstBlockedAt: original.firstBlockedAt,
            recoveryEpoch: original.recoveryEpoch, recoveryState: "eligible",
            nextCheckAt: new Date(now.getTime() + 60_000),
        });
        await outcomes(original, noDelivery);
        advance(now, 1);
        await f.trigger.dispatchDueJobs();
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it.each(["committed syncing PDF", "legacy null branch signing"] as const)(
        "wakes recovery after real mirror sync of %s before the due sweep", async scenario => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        const legacy = scenario === "legacy null branch signing";
        await f.retry.update(branchId, f.rule.id, true);
        let original: message_trigger_job;
        if (legacy) {
            await db.raw.eformsign_doc.update({ where: { id: document.id }, data: { branchId: null } });
            await syncGeneration(document, "unsigned", false);
            original = await firstAttempt(f);
            expect(original).toMatchObject({ recoveryReason: "live_unsigned_contract", recoveryState: "eligible" });
        }
        const sourceUpdatedDate = legacy ? originalDue : beforeDue;
        const detail = mirrorDetail({ documentId: document.documentId, statusType: "070", updatedDate: sourceUpdatedDate });
        let enteredDownload!: () => void;
        let finishDownload!: () => void;
        const downloading = new Promise<void>(resolve => { enteredDownload = resolve; });
        const resume = new Promise<void>(resolve => { finishDownload = resolve; });
        const credentials = { withCredentials: (_owner: unknown, _scope: unknown,
            callback: (credential: { accessToken: string }) => unknown) => callback({ accessToken: "synthetic" }) };
        const owner = new MirrorUnassignedEformsignDocUsecase(credentials as never, {} as never, f.docRepo);
        const mirrorService = new EformsignDocumentMirrorService({ getDocument: async () => detail } as never,
            credentials as never, f.mirror, owner, {} as never, {
                downloadDocumentFile: async (_token: string, _id: string, kind: string) => {
                    if (kind === "document") {
                        enteredDownload();
                        await resume;
                    }
                    return { status: 200, body: pdf, contentType: "application/pdf", contentDisposition: null };
                },
            } as never, undefined, undefined, undefined, f.trigger);
        const principal = { branchId, source: "worker" } as const;
        const syncOptions = { skipClientReconciliation: true, skipBranchOwnedProjection: legacy };
        const syncing = mirrorService.syncDocument(document.documentId, principal,
            { ...syncOptions, suppressOutboundAutomation: legacy });
        try {
            await Promise.race([downloading, syncing.then(() => { throw new Error("Mirror completed before its document download"); })]);
            expect(await f.mirror.findState(document.documentId)).toMatchObject({
                syncStatus: "syncing", syncError: null, permanentPurgeRequestedAt: null,
                detailSourceUpdatedDate: sourceUpdatedDate, detailSyncedAt: sourceUpdatedDate, branchId: legacy ? null : branchId,
            });
            expect(await f.mirror.findFile(document.documentId, "document")).toBeNull();
            if (!legacy) {
                original = await firstAttempt(f);
                expect(f.vendor.syncDocument).toHaveBeenCalledTimes(1);
                expect(original).toMatchObject({ recoveryReason: "current_contract_pdf_pending", recoveryState: "eligible" });
            }
            expect(await f.mirror.findFile(document.documentId, "document")).toBeNull();
        } finally {
            finishDownload();
            await syncing;
        }
        if (legacy) {
            await outcomes(original!, noDelivery);
            await mirrorService.syncDocument(document.documentId, principal, syncOptions);
        }
        const admitted = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { originalJobId: original!.id } });
        expect(admitted.createdAt.getTime()).toBeLessThan(original!.nextCheckAt!.getTime());
        await f.trigger.dispatchPendingJobNow(admitted.id, { expectedBranchId: branchId });
        await outcomes(original!, { children: 1, accepted: 1, calls: 1 });
    });

    it.each(paired([
        "foreign selection", "foreign mirror branch", "different mirror id", "terminal stale review",
        "terminal 080", "terminal 080 with stale detail", "void", "purge",
    ] as const))(
        "toggle %s protects the current contract with %s even with an older signed contract", async (enabled, scenario) => {
            const terminalWithNoBirthday = scenario === "terminal stale review";
            const f = await fixture(terminalWithNoBirthday ? null : undefined);
            await syncGeneration(await makeContract(f.client.id), "signed", true);
            const current = await makeContract(f.client.id);
            await syncGeneration(current, "signed", true);
            const foreign = (await createBranch(db.raw, tracker)).id;
            let refusal: keyof typeof RECEIPT_LINK_SKIP_MESSAGES = "contract_not_signed";
            if (scenario === "foreign selection") {
                await db.raw.eformsign_doc.update({ where: { id: current.id }, data: { branchId: foreign } });
            } else if (scenario === "foreign mirror branch" || scenario === "different mirror id") {
                const read = f.mirror.findState.bind(f.mirror);
                jest.spyOn(f.mirror, "findState").mockImplementationOnce(async documentId => {
                    const result = await read(documentId);
                    expect(documentId).toBe(current.documentId);
                    if (!result) return result;
                    return scenario === "foreign mirror branch" ? { ...result, branchId: foreign } : { ...result, documentId: "different-id" };
                });
            } else if (scenario === "terminal stale review") {
                await db.raw.eformsign_doc.update({ where: { id: current.id }, data: {
                    statusType: "090", detailPayload: mirrorDetail({ documentId: current.documentId, statusType: "090",
                        updatedDate: beforeDue, stepType: "06", stepName: "제공기관 확인" }) as unknown as Prisma.InputJsonObject,
                } });
            } else if (scenario === "terminal 080") {
                await db.raw.eformsign_doc.update({ where: { id: current.id }, data: {
                    expired: true, statusType: "080", detailPayload: mirrorDetail({ documentId: current.documentId, statusType: "080",
                        updatedDate: beforeDue, stepType: "06", stepName: "제공기관 확인" }) as unknown as Prisma.InputJsonObject,
                } });
            } else if (scenario === "terminal 080 with stale detail") {
                await db.raw.eformsign_doc.update({ where: { id: current.id }, data: { expired: true, statusType: "080" } });
            } else {
                refusal = scenario === "void" ? "contract_voided" : "no_contract_document";
                await db.raw.eformsign_doc.update({ where: { id: current.id },
                    data: scenario === "void"
                        ? { statusType: "042", voidedAt: beforeDue }
                        : { statusType: "042", permanentPurgeRequestedAt: beforeDue } });
            }
            const setting = await f.retry.update(branchId, f.rule.id, enabled);
            const original = await firstAttempt(f);
            const recoverable = scenario !== "foreign selection" && scenario !== "foreign mirror branch" && scenario !== "different mirror id";
            const eligible = recoverable && enabled;
            expect(original).toMatchObject({
                ...terminal, cancelReason: skip(refusal),
                ...(recoverable ? { recoveryReason: "missing_current_contract" } : {}),
                ...(eligible ? { recoveryState: "eligible", recoveryEpoch: new Date(setting.enabledAt!),
                    nextCheckAt: new Date(originalDue.getTime() + 60_000) } : {}),
            });
            await outcomes(original, noDelivery);
            advance(originalDue, 2);
            if (eligible) {
                await f.trigger.dispatchDueJobs();
                expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "eligible" });
                await outcomes(original, noDelivery);
            }
            await db.raw.eformsign_doc.update({ where: { id: current.id }, data: { branchId, expired: false, voidedAt: null, permanentPurgeRequestedAt: null } });
            await syncGeneration(current, "signed", true);
            if (terminalWithNoBirthday) await f.clients.update(branchId, f.client.id, { birthday: "19940510" });
            await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
            await f.trigger.dispatchDueJobs();
            if (eligible) {
                expect(await getOriginal(f.rule.id)).toMatchObject({ payload: { receiptRecovery: { admittedDocumentId: current.id } } });
                await outcomes(original, { children: 1, accepted: 1, calls: 1 });
            } else await outcomes(original, noDelivery);
        },
    );

    async function configureQuietHold(f: Awaited<ReturnType<typeof fixture>>, start = "09:30", end = "10:30") {
        const { version, configuration } = await f.settings.getMessageAutomationPolicyConfig(branchId);
        await f.settings.setMessageAutomationPolicyConfig(branchId, version, {
            ...configuration,
            quietHours: { ...configuration.quietHours, enabled: true, action: "DEFER", start, end, recipientGroups: ["CLIENT"] },
        });
    }

    async function stripStagedGeneration(job: message_trigger_job, malformed = false) {
        const payload = job.payload as { templateVariables: Record<string, string> };
        const snapshot = JSON.parse(payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]!);
        expect(snapshot.receiptGeneration).toMatchObject({ documentId: expect.any(Number), sha256: pdfDigest });
        if (malformed) snapshot.receiptGeneration = null;
        else delete snapshot.receiptGeneration;
        await db.raw.message_trigger_job.update({ where: { id: job.id }, data: {
            payload: { ...payload, templateVariables: {
                ...payload.templateVariables, [SMS_DELIVERY_SNAPSHOT_VARIABLE]: JSON.stringify(snapshot),
            } },
        } });
    }

    it.each(paired(["ready", "expired at validation", "expires before provider", "malformed generation", "foreign token", "revoked token", "replaced contract", "unreadable at provider"] as const))(
        "toggle %s releases a pre-upgrade quiet hold with %s", async (enabled, site) => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "signed", true);
            await configureQuietHold(f);
            await f.retry.update(branchId, f.rule.id, enabled);
            const original = await firstAttempt(f);
            const release = new Date("2026-11-24T01:30:00.000Z");
            expect(original).toMatchObject({ ...noRecovery, status: "pending", attempts: 0, nextAttemptAt: release });
            const log = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: original.id } });
            expect(log).toMatchObject({ providerAcceptanceState: "prepared", providerCallStartedAt: null,
                variables: expect.objectContaining({ quietHoursDisposition: "DEFER", quietHoursReleaseAt: release.toISOString() }) });
            const token = await db.raw.receipt_link_token.findFirstOrThrow({ where: { branchId, eformsignDocId: document.id, active: true } });
            expect(token).toMatchObject({ kind: "contract", clientId: f.client.id });
            await stripStagedGeneration(original, site === "malformed generation");
            jest.setSystemTime(release);
            if (site === "expired at validation" || site === "expires before provider") {
                await independent.raw.receipt_link_token.update({ where: { id: token.id }, data: {
                    expiresAt: new Date(release.getTime() + (site === "expired at validation" ? -1 : 1)),
                } });
            } else if (site === "foreign token") {
                await independent.raw.receipt_link_token.update({ where: { id: token.id }, data: { branchId: (await createBranch(db.raw, tracker)).id } });
            } else if (site === "revoked token") {
                await independent.raw.receipt_link_token.update({ where: { id: token.id }, data: { active: false, revokedAt: release } });
            }
            let replacement: Awaited<ReturnType<typeof makeContract>> | undefined;
            if (site === "replaced contract") {
                replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "signed", true);
            }

            const fresh = worker(independent);
            try {
                if (site === "expires before provider" || site === "unreadable at provider") {
                    const pause = pauseAfterPreparation(fresh);
                    const sending = fresh.trigger.dispatchDueJobs();
                    try {
                        await Promise.race([pause.prepared, sending.then(() => { throw new Error("Release finished without preparation"); })]);
                        if (site === "expires before provider") jest.setSystemTime(new Date(release.getTime() + 1));
                        else jest.spyOn(fresh.mirror, "findFile").mockRejectedValueOnce(new Error("local read failed"));
                    } finally {
                        pause.resume();
                        await sending;
                    }
                } else {
                    await fresh.trigger.dispatchDueJobs();
                }
                const after = await getOriginal(f.rule.id);
                expect(fresh.storage.upload).not.toHaveBeenCalled();
                expect(f.storage.upload).toHaveBeenCalledTimes(1);
                if (site === "ready") {
                    await expectOrdinarySent(after);
                    expect(sendSms.mock.calls[0]?.[0].message).toBe(log.messageBody);
                    expect(await db.raw.receipt_link_token.findUnique({ where: { id: token.id } })).toEqual(token);
                    await fresh.trigger.dispatchDueJobs();
                    expect(sendSms).toHaveBeenCalledTimes(1);
                } else {
                    if (enabled && site === "unreadable at provider") {
                        expect(after).toMatchObject({ status: "canceled", attempts: 0, canceledAt: release, firstBlockedAt: release,
                            cancelReason: "receipt_recovery_not_proven", recoveryState: "eligible",
                            recoveryReason: "current_contract_pdf_pending", recoveryEpoch: expect.any(Date),
                            nextCheckAt: new Date(release.getTime() + 60_000),
                            payload: { receiptRecovery: { documentId: document.id } } });
                    } else if (site === "replaced contract") {
                        expect(after).toMatchObject({ status: "canceled", attempts: 0, canceledAt: release, firstBlockedAt: release,
                            cancelReason: linkUnusable, recoveryReason: "missing_current_contract",
                            recoveryState: enabled ? "eligible" : "ineligible_terminal",
                            nextCheckAt: enabled ? new Date(release.getTime() + 60_000) : null,
                            payload: { receiptRecovery: { documentId: document.id } } });
                    } else if (site === "expired at validation" || site === "foreign token" || site === "revoked token") {
                        expect(after).toMatchObject({ ...terminal, canceledAt: release, firstBlockedAt: release, cancelReason: linkUnusable });
                    } else {
                        expect(after).toMatchObject({ ...noRecovery, canceledAt: new Date(), status: "canceled", attempts: 0,
                            cancelReason: "receipt_recovery_not_proven" });
                    }
                    await outcomes(after, noDelivery);
                    expect(await db.raw.message_log.findUnique({ where: { id: log.id } }))
                        .toMatchObject({ triggerJobId: after.id, status: "failed", errorMessage: after.cancelReason, nextRetryAt: null });
                    if (enabled && site === "replaced contract") {
                        advance(release, 1);
                        await fresh.trigger.dispatchDueJobs();
                        expect(await outcomes(after, { children: 1, accepted: 1, calls: 1 })).toMatchObject({ status: "sent" });
                        expect(await getOriginal(f.rule.id)).toMatchObject({
                            payload: { receiptRecovery: { admittedDocumentId: replacement!.id } },
                        });
                    }
                    if (enabled && site === "unreadable at provider") {
                        advance(release, 1);
                        await fresh.trigger.dispatchDueJobs();
                        expect(await outcomes(after, { children: 1, accepted: 1, calls: 1 })).toMatchObject({ status: "sent" });
                    }
                    if (site === "revoked token") {
                        expect(await db.raw.receipt_link_token.findUnique({ where: { id: token.id } }))
                            .toMatchObject({ active: false, revokedAt: release });
                    }
                }
            } finally {
                if (site === "foreign token") {
                    await independent.raw.receipt_link_token.update({ where: { id: token.id }, data: { branchId } });
                }
            }
        },
    );

    it.each(["active", "revoked"] as const)("rechecks a generation-bound contract token at the provider (token %s)", async tokenState => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", true);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        jest.setSystemTime(originalDue);
        const pause = pauseAfterPreparation(f);
        const dispatching = f.trigger.dispatchDueJobs();
        try {
            const snapshot = await Promise.race([pause.prepared, dispatching.then(() => {
                throw new Error("Dispatch completed without preparation");
            })]);
            expect(snapshot).not.toBeNull();
            expect(JSON.parse(snapshot!.serializedSnapshot).receiptGeneration)
                .toMatchObject({ documentId: document.id, sha256: pdfDigest });
            const token = await independent.raw.receipt_link_token.findFirstOrThrow({
                where: { branchId, eformsignDocId: document.id, active: true },
            });
            if (tokenState === "revoked") {
                await independent.raw.receipt_link_token.update({
                    where: { id: token.id }, data: { active: false, revokedAt: originalDue },
                });
            }
            expect(sendSms).not.toHaveBeenCalled();
        } finally {
            pause.resume();
            await dispatching;
        }
        const job = await getOriginal(f.rule.id);
        if (tokenState === "active") await expectOrdinarySent(job);
        else {
            expect(job).toMatchObject({ ...noRecovery, canceledAt: originalDue, status: "canceled",
                cancelReason: "receipt_recovery_not_proven", attempts: 0 });
            await outcomes(job, noDelivery);
        }
    });

    it("refuses the ordinary legacy fallback for a quiet-held recovered child", async () => {
        const { f, original, child } = await admittedChild();
        await configureQuietHold(f, "14:30", "15:30");
        advance(child.scheduledFor, 1);
        await f.trigger.dispatchDueJobs();
        const held = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: child.id } });
        const release = new Date("2026-11-24T06:30:00.000Z");
        expect(held).toMatchObject({ status: "pending", nextAttemptAt: release });
        await stripStagedGeneration(held);
        jest.setSystemTime(release);
        await worker(independent).trigger.dispatchDueJobs();
        expect(await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: child.id } })).toMatchObject({
            status: "canceled", cancelReason: "receipt_recovery_not_proven",
        });
        expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "admitted" });
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
    });

    it("moves waiting parents behind a ready parent after a missed wake", async () => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "unsigned", false);
        await f.retry.update(branchId, f.rule.id, true);
        const original = await firstAttempt(f);
        advance(originalDue, 65);
        const now = new Date();
        await syncGeneration(document, "signed", true);
        const readyCheckAt = original.nextCheckAt!;
        const waiting = await fixture();
        const waitingDoc = await makeContract(waiting.client.id);
        await syncGeneration(waitingDoc, "unsigned", false);
        const epoch = await waiting.retry.update(branchId, waiting.rule.id, true);
        const earlier = new Date(readyCheckAt.getTime() - 1);
        await db.raw.message_trigger_job.createMany({ data: Array.from({ length: 101 }, (_, i) => ({
            branchId, clientId: waiting.client.id, ruleId: waiting.rule.id, recipientType: "CLIENT",
            templateKey: "SERVICE_END_NOTICE", scheduledFor: originalDue, status: "canceled", canceledAt: originalDue,
            firstBlockedAt: originalDue, recoveryState: "eligible", recoveryReason: "live_unsigned_contract",
            recoveryEpoch: new Date(epoch.enabledAt!), nextCheckAt: earlier, dedupeKey: `waiting-receipt:${waiting.rule.id}:${i}`,
            payload: { receiptRecovery: { event: "SERVICE_END", slot: `rule:${waiting.rule.id}`, documentId: waitingDoc.id } },
        })) });
        await f.trigger.sweepReceiptRecovery(now);
        expect(await db.raw.message_trigger_job.count({ where: { originalJobId: original.id } })).toBe(0);
        expect(await db.raw.message_trigger_job.count({ where: { ruleId: waiting.rule.id, nextCheckAt: { gt: now } } })).toBe(100);
        await f.trigger.sweepReceiptRecovery(now);
        await f.trigger.dispatchDueJobs();
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    /** A staff resend of a refused receipt's draft is a conflict: no call beyond `calls` and no new log row. */
    async function expectResendRefused(f: Awaited<ReturnType<typeof fixture>>, draftId: number, jobId: string, calls = 0) {
        // The retry claim compares millisecond timestamps; remove the accidental protection of a finer one.
        await db.raw.$executeRaw`UPDATE message_log SET updated_at = date_trunc('milliseconds', updated_at) WHERE id = ${draftId}`;
        expect(await db.raw.message_log.findUnique({ where: { id: draftId } })).toMatchObject({ triggerJobId: jobId, status: "failed",
            providerAcceptanceState: "prepared", nextRetryAt: null, variables: { supersededTriggerJobId: jobId } });
        const logs = () => db.raw.message_log.findMany({ where: { branchId }, orderBy: { id: "asc" } });
        const before = await logs();
        await expect(f.transport.retryById(branchId, draftId)).rejects.toMatchObject({ status: 409 });
        expect(await logs()).toEqual(before);
        expect(sendSms).toHaveBeenCalledTimes(calls);
    }

    /** The draft of a held receipt that ended for good, next to the reason its job was canceled with. */
    async function expectDraftEnded(f: Awaited<ReturnType<typeof fixture>>, draftId: number, jobId: string) {
        const job = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: jobId } });
        expect(job).toMatchObject({ status: "canceled", cancelReason: expect.any(String) });
        expect(await db.raw.message_log.findUnique({ where: { id: draftId } }))
            .toMatchObject({ errorMessage: job.cancelReason });
        await expectResendRefused(f, draftId, jobId);
    }

    /** Logs of a job whose provider call has started or whose result is uncertain: no cancellation may touch them. */
    async function startedAttempts(f: Awaited<ReturnType<typeof fixture>>, jobId: string) {
        const rows = [];
        for (const providerAcceptanceState of ["started", "uncertain", "prepared"]) {
            rows.push(await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id, triggerJobId: jobId,
                providerAcceptanceState, providerCallStartedAt: new Date() }));
        }
        return rows;
    }

    const logsById = (rows: ReadonlyArray<{ id: number }>) => db.raw.message_log.findMany({
        where: { id: { in: rows.map(row => row.id) } }, orderBy: { id: "asc" },
    });

    async function manuallyAdmit(f: Awaited<ReturnType<typeof fixture>>, result: "accepted" | "uncertain" | "in_flight") {
        const row = await createMessageLog(db.raw, tracker, {
            branchId, clientId: f.client.id, receiver: f.client.phone!, providerAcceptanceState: "prepared",
            templateKey: "MANUAL_SMS", providerAcceptanceKey: randomUUID(), providerAcceptanceFingerprint: randomUUID(),
            variables: manualTemplateVariables({ kind: "system", key: "SERVICE_END_NOTICE" }),
        });
        const log = await f.acceptance.beginProviderCall(MessageLogMapper.toDomain(row));
        if (result === "accepted") {
            await sendSms({ receiver: f.client.phone! });
            log.recordProviderResult({ accepted: true, providerMessageId: String(row.id) });
            await f.acceptance.persist(log);
        } else if (result === "uncertain") {
            log.providerAcceptanceState = "uncertain";
            log.status = "failed";
            await f.acceptance.persist(log);
        }
        return log;
    }

    it("blocks recovery after a matching accepted manual and permits a second explicit manual", async () => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "unsigned", false);
        await f.retry.update(branchId, f.rule.id, true);
        const original = await firstAttempt(f);
        await manuallyAdmit(f, "accepted");
        advance(originalDue, 65);
        await syncGeneration(document, "signed", true);
        await f.trigger.dispatchDueJobs();
        await outcomes(original, { children: 0, accepted: 0, calls: 1 });
        await manuallyAdmit(f, "accepted");
        expect(await db.raw.message_occurrence_manual_attempt.count({ where: { branchId, state: "accepted" } })).toBe(2);
        await outcomes(original, { children: 0, accepted: 0, calls: 2 });
    });

    it.each(["in_flight", "uncertain"] as const)("holds a child while a manual attempt is %s", async state => {
        const { f, original, child } = await admittedChild();
        const manual = await manuallyAdmit(f, state);
        await f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        const held = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: child.id } });
        expect(held).toMatchObject({ status: "pending", claimToken: null });
        expect(held.nextAttemptAt).not.toBeNull();
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        if (state === "uncertain") {
            await f.acceptance.reconcile({ branchId, logId: manual.id, actor: "qa",
                reason: "synthetic definite provider refusal", outcome: "not-delivered" });
        } else {
            manual.recordProviderResult({ accepted: false, errorMessage: "definitely declined" });
            await f.acceptance.persist(manual);
        }
        jest.setSystemTime(held.nextAttemptAt!);
        await f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it("cannot acquire an epoch enabled during its own first preparation", async () => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "unsigned", false);
        const barrier = pauseAfterPreparation(f);
        const inflight = firstAttempt(f);
        try {
            await barrier.prepared;
            await worker(independent).retry.update(branchId, f.rule.id, true);
        } finally {
            barrier.resume();
            await inflight;
        }
        const original = await getOriginal(f.rule.id);
        expect(original).toMatchObject({ recoveryReason: "live_unsigned_contract", recoveryState: "ineligible_terminal", recoveryEpoch: null });
        jest.setSystemTime(nineDaysLater);
        await syncGeneration(document, "signed", true);
        await f.trigger.dispatchDueJobs();
        await outcomes(original, { children: 0, accepted: 0, calls: 0 });
    });

    it("rematerializes a real ordinary consent refusal without recording a recovery epoch", async () => {
        const f = await fixture();
        const document = await makeContract(f.client.id);
        await syncGeneration(document, "signed", true);
        await f.retry.update(branchId, f.rule.id, true);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const job = await getOriginal(f.rule.id);
        await db.raw.message_trigger_job.update({ where: { id: job.id }, data: {
            payload: { ...(job.payload as Prisma.JsonObject), [AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY]: { stale: true } },
        } });
        jest.setSystemTime(originalDue);
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(f.rule.id)).toMatchObject({ status: "canceled", cancelReason: AUTOMATION_CONSENT_CANCEL_REASON, recoveryEpoch: null });
        expect(sendSms).not.toHaveBeenCalled();
        advance(originalDue, 300);
        await f.clients.update(branchId, f.client.id, { name: "QA-동의 확인" });
        expect(await getOriginal(f.rule.id)).toMatchObject({ id: job.id, status: "pending", recoveryReason: null, recoveryEpoch: null });
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(f.rule.id)).toMatchObject({ id: job.id, status: "sent", originalJobId: null });
        expect(sendSms).toHaveBeenCalledTimes(1);
    });

    it("rematerializes a receipt canceled by the real Client data changed path", async () => {
        const f = await fixture();
        await syncGeneration(await makeContract(f.client.id), "signed", true);
        await f.retry.update(branchId, f.rule.id, true);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const original = await getOriginal(f.rule.id);

        advance(originalDue, 300);
        await f.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
        expect(await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
            status: "canceled", cancelReason: "Client data changed", firstBlockedAt: null, recoveryEpoch: null,
        });
        await f.clients.update(branchId, f.client.id, { endDate: "2026-11-24", allowBusinessDayMismatch: true });
        expect(await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
            status: "pending", scheduledFor: originalDue, canceledAt: null, recoveryReason: null, recoveryEpoch: null,
        });
        await f.trigger.dispatchDueJobs();
        const rows = await db.raw.message_trigger_job.findMany({ where: { branchId, ruleId: f.rule.id } });
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: original.id, status: "sent", originalJobId: null, recoveryEpoch: null }),
            expect.objectContaining({ status: "canceled", cancelReason: "Client data changed", originalJobId: null }),
        ]));
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, slot: { not: null }, state: "accepted" } })).toBe(1);
        expect(sendSms).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("suppresses a changed-key catch-up with preserveExisting=%s", async preserveExisting => {
        const f = await fixture();
        const { original } = await eligibleUnsignedReceipt(f);
        const unrelated = await createMessageTriggerRule(db.raw, tracker, { branchId, eventType: "SERVICE_END",
            offsetType: "SAME_DAY", sendTime: "11:00", templateKey: "THANKS", isActive: true });
        await f.settings.setMessageSettingsPolicyEnabled(branchId, "past-trigger", true);
        advance(originalDue, 300);
        const catchUpAt = new Date();
        const catchUpKey = receiptKey(f.rule.id, f.client.id, catchUpAt);
        expect(catchUpKey).not.toBe(original.dedupeKey);
        const persist = jest.spyOn(f.jobs, "upsertPendingForRuleGeneration");
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, true, false, { stableBatchAt: catchUpAt, preserveExisting });
        expect(persist).toHaveBeenCalledWith(expect.objectContaining({
            dedupeKey: catchUpKey, payload: expect.objectContaining({
                catchUp: expect.objectContaining({ originalScheduledFor: originalDue.toISOString() }),
            }),
        }), expect.any(Date), false, preserveExisting, expect.anything());
        const next = await getOriginal(unrelated.id);
        expect(next).toMatchObject({ status: "pending", scheduledFor: catchUpAt,
            payload: { catchUp: { sequence: 1, predecessorDedupeKey: null } } });
        await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(unrelated.id)).toMatchObject({ id: next.id, status: "sent" });
        await outcomes(original, { children: 0, accepted: 1, calls: 1 });
        expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "eligible", dedupeKey: original.dedupeKey });
    });

    it.each(["same key", "changed key"] as const)("protects a typed original through a %s rule rebuild", async key => {
        const f = await fixture();
        const { document, original } = await eligibleUnsignedReceipt(f);
        advance(originalDue, 300);
        const editAt = new Date();
        const changed = key === "changed key";
        const currentDue = changed ? new Date("2026-11-24T07:00:00.000Z") : originalDue;
        const candidateKey = receiptKey(f.rule.id, f.client.id, currentDue);
        expect(candidateKey === original.dedupeKey).toBe(!changed);
        const persist = jest.spyOn(f.jobs, "upsertPendingForRuleGeneration");
        await f.trigger.updateRule(branchId, f.rule.id, changed ? { sendTime: "16:00" } : { name: "QA-영수증 규칙 수정" });
        expect(persist).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: candidateKey }),
            expect.any(Date), true, false, expect.anything());
        expect(await db.raw.message_trigger_rule.findUniqueOrThrow({ where: { id: f.rule.id } }))
            .toMatchObject({ jobsStale: false, sendTime: changed ? "16:00" : "10:00" });
        await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        await expectReceiptRecoveryAt(f, document, original, changed ? currentDue : editAt);
    });

    it("suppresses an unlinked receipt after a real client contract date edit changes its key", async () => {
        const f = await fixture();
        const { document, original } = await eligibleUnsignedReceipt(f);
        advance(originalDue, 300);
        const currentDue = new Date("2026-11-25T01:00:00.000Z");
        const candidateKey = receiptKey(f.rule.id, f.client.id, currentDue);
        expect(candidateKey).not.toBe(original.dedupeKey);
        const persist = jest.spyOn(f.jobs, "upsertPendingForRuleGeneration");
        await f.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
        expect(persist).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: candidateKey }),
            expect.any(Date), false, false, expect.anything());
        await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        await expectReceiptRecoveryAt(f, document, original, currentDue);
    });

    it("moves only the operator reservation and cannot move it onto a protected receipt key", async () => {
        const f = await fixture();
        const { original } = await eligibleUnsignedReceipt(f);
        const reservationDue = new Date("2026-11-25T01:00:00.000Z");
        const reservation = await createMessageTriggerJob(db.raw, tracker, { ruleId: f.rule.id }, {
            branchId, clientId: f.client.id, templateKey: "SERVICE_END_NOTICE", recipientPhone: original.recipientPhone,
            status: "needs_setup", cancelReason: "QA-operator reservation", scheduledFor: reservationDue,
            dedupeKey: receiptKey(f.rule.id, f.client.id, reservationDue),
        });
        const scope = { startDate: false, endDate: true, scheduleIds: [] };
        const movedDue = new Date("2026-11-26T01:00:00.000Z");
        advance(originalDue, 300);
        await independent.raw.client.update({ where: { id: f.client.id }, data: { endDate: new Date("2026-11-26") } });
        await f.trigger.reconcileServiceRecordDateRules(branchId, f.client.id, scope);
        const moved = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: reservation.id } });
        expect(moved).toMatchObject({ status: "needs_setup", scheduledFor: movedDue, cancelReason: reservation.cancelReason,
            dedupeKey: receiptKey(f.rule.id, f.client.id, movedDue) });

        await independent.raw.client.update({ where: { id: f.client.id }, data: { endDate: new Date("2026-11-24") } });
        await f.trigger.reconcileServiceRecordDateRules(branchId, f.client.id, scope);
        await f.trigger.dispatchDueJobs();
        expect(await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: reservation.id } })).toEqual(moved);
        expect(await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
            status: "canceled", canceledAt: original.canceledAt, scheduledFor: originalDue, dedupeKey: original.dedupeKey,
            recoveryState: "eligible",
        });
        expect(await db.raw.message_trigger_job.count({ where: { branchId, ruleId: f.rule.id } })).toBe(2);
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, slot: { not: null }, state: "accepted" } })).toBe(0);
        expect(sendSms).not.toHaveBeenCalled();
    });

    it.each([
        { edit: "same key", dates: ["2026-11-20", "2026-11-23", "2026-11-24"], startDate: true, endDate: false },
        { edit: "changed key", dates: ["2026-11-19", "2026-11-23", "2026-11-25"], startDate: false, endDate: true },
    ] as const)("protects a typed original through a confirmed payroll date edit with $edit", async ({ dates, startDate, endDate }) => {
        const f = await fixture();
        const client = await db.raw.client.update({ where: { id: f.client.id }, data: {
            startDate: new Date("2026-11-19"), duration: 3, bookingConfirmedAt: beforeDue,
            fullPrice: "150000", grant: "90000", actualPrice: "60000",
        } });
        const employee = await createEmployee(db.raw, tracker, { branchId });
        const schedule = await createEmployeeSchedule(db.raw, tracker, { clientId: client.id, primaryEmployeeId: employee.id }, {
            branchId, startDate: new Date("2026-11-19"), endDate: new Date("2026-11-24"),
        });
        const record = await db.raw.service_record_case.create({ data: {
            branchId, clientId: client.id, startDate: client.startDate, endDate: client.endDate, requiredSessionCount: 3,
            status: "IN_PROGRESS", momName: client.name,
        } });
        await db.raw.service_record_assignment.create({ data: {
            branchId, serviceRecordCaseId: record.id, scheduleId: schedule.id, employeeId: employee.id,
            employeeNameSnapshot: employee.name, startDate: schedule.startDate, endDate: schedule.endDate,
        } });
        const actor = await createUser(db.raw, tracker, { role: "admin" }, { membership: { branchId, role: "admin" } });
        const { document, original } = await eligibleUnsignedReceipt(f);
        advance(originalDue, 300);
        const admissionAt = new Date();

        const editor = new AdminServiceRecordEditService(new ServiceRecordEditRepository(independent.service),
            new HolidayCalendarService(new SbHolidayCalendarRepository(independent.service)));
        const started = await editor.startDraft(branchId, client.id, actor.id);
        if (!started.draft) throw new Error("Missing payroll date draft");
        const saved = await editor.updateDraft(branchId, started.draft.id, actor.id, {
            expectedDraftVersion: started.draft.draftVersion, changes: {},
            schedule: { serviceDays: { saturday: false, sunday: false, holiday: false }, dates: [...dates] },
        });
        if (!saved.draft) throw new Error("Missing saved payroll date draft");
        const draftVersion = { expectedDraftVersion: saved.draft.draftVersion };
        const preview = await editor.previewDraft(branchId, saved.draft.id, actor.id, draftVersion);
        expect(preview.blockingReasons).toEqual([]);
        await expect(editor.confirmDraft(branchId, saved.draft.id, actor.id, {
            ...draftVersion, previewId: preview.previewId, idempotencyKey: randomUUID(),
        })).resolves.toMatchObject({ status: "confirmed" });
        const [start, , end] = dates;
        expect(await db.raw.client.findUniqueOrThrow({ where: { id: client.id } }))
            .toMatchObject({ startDate: new Date(start), endDate: new Date(end) });

        const intent = await db.raw.message_trigger_job.findFirstOrThrow({
            where: { branchId, clientId: client.id, payload: { path: ["templateVariables", "intentKind"], equals: "client_dates" } },
        });
        const dateScope = { startDate, endDate, scheduleIds: [schedule.id] };
        expect(intent).toMatchObject({
            nextAttemptAt: intent.scheduledFor, payload: { templateVariables: { dateScope: JSON.stringify(dateScope) } },
        });
        // The intent claim uses PostgreSQL's clock, which Jest's fake time does not advance.
        await db.raw.message_trigger_job.update({ where: { id: intent.id }, data: { nextAttemptAt: new Date(0) } });
        await expect(f.intents.fulfillClientDateIntent({
            branchId, clientId: client.id, dedupeKey: intent.dedupeKey, intentAt: intent.scheduledFor,
            dateScope,
        })).resolves.toBe(true);
        expect(await db.raw.message_trigger_job.findUnique({ where: { id: intent.id } })).toBeNull();
        const currentDue = new Date(`${end}T01:00:00.000Z`);
        const candidateKey = receiptKey(f.rule.id, client.id, currentDue);
        expect(candidateKey === original.dedupeKey).toBe(!endDate);
        await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        expect(await getOriginal(f.rule.id)).toMatchObject({ dedupeKey: original.dedupeKey, recoveryState: "eligible" });
        await expectReceiptRecoveryAt(f, document, original, endDate ? currentDue : admissionAt);
    });

    it("recognizes only the exact ordinary scheduling, policy, timing and duplicate dispositions", async () => {
        const f = await fixture();
        const reasons = [
            "Client data changed", "Service record dates changed", "Rule updated", "규칙 재생성", "Rule deactivated",
            "Message automation parent disabled", AUTOMATION_CONSENT_CANCEL_REASON, "message_quiet_hours:CANCEL",
            "sms_automation_safeguard:branch", "sms_automation_safeguard:rule", "sms_automation_safeguard:recipient",
            "expired_after_quiet", "보충 발송 이전 순위 job 없음", "duplicate_at_release", "OCCURRENCE_ALREADY_ACCEPTED",
            "target_client_status_mismatch: 규칙의 대상 고객 상태와 고객의 현재 상태가 달라 발송하지 않았습니다",
            ...Array.from({ length: 720 }, (_, i) => `기존 발송 예정 ${i + 1}시간 경과`),
        ];
        const keys = reasons.map((_, i) => `ordinary-receipt:${i}`);
        const disallowed = [null, "Client data changed again", "기존 발송 예정 0시간 경과", "기존 발송 예정 721시간 경과",
            "메시지 발송 건너뜀: 이전 영수증 관련 기록", MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON];
        await db.raw.message_trigger_job.createMany({ data: [...reasons, ...disallowed].map((cancelReason, i) => ({
            branchId, clientId: f.client.id, ruleId: f.rule.id, templateKey: "SERVICE_END_NOTICE", recipientType: "CLIENT",
            status: "canceled", scheduledFor: originalDue, canceledAt: originalDue, cancelReason,
            dedupeKey: keys[i] ?? `protected-receipt:${i}`,
        })) });
        const protectedRows = await db.raw.$queryRaw<Array<{ cancel_reason: string | null }>>(Prisma.sql`
            SELECT stored.cancel_reason FROM message_trigger_job AS stored WHERE stored.branch_id = ${branchId}::uuid
              AND ${protectedReceiptOriginalSql("stored")}
            ORDER BY stored.cancel_reason NULLS FIRST
        `);
        expect(protectedRows.map(row => row.cancel_reason)).toEqual(expect.arrayContaining(disallowed));
        expect(protectedRows).toHaveLength(disallowed.length);
    });

    it.each([null, "이전 영수증 관련 기록", "user", "sender"] as const)(
        "suppresses an unlinked changed-key receipt candidate for legacy disposition %s", async reason => {
            const f = await fixture();
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "unsigned", false);
            const original = await firstAttempt(f);
            const cancelReason = reason === "sender" ? MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON
                : reason === "user" ? "사용자가 발송을 취소함" : reason;
            await db.raw.message_trigger_job.update({ where: { id: original.id }, data: {
                recoveryReason: null, firstBlockedAt: null, recoveryEpoch: null, recoveryState: null, nextCheckAt: null,
                cancelReason, canceledByUser: reason === "user", payload: {},
            } });
            advance(originalDue, 300);
            await syncGeneration(document, "signed", true);
            await f.clients.update(branchId, f.client.id, { endDate: "2026-11-25", allowBusinessDayMismatch: true });
            await f.trigger.reconcileServiceRecordDateRules(branchId, f.client.id, { startDate: false, endDate: true, scheduleIds: [] });
            jest.setSystemTime(new Date("2026-11-25T01:00:00.000Z"));
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 0, accepted: 0, calls: 0 });
        },
    );

    it("rereads a committed due edit before expiring a selected child without a callback", async () => {
        const { f, child, original } = await admittedChild();
        const newDate = new Date("2026-12-10");
        await independent.raw.client.update({ where: { id: f.client.id }, data: { endDate: newDate } });
        jest.setSystemTime(nineDaysLater);
        await f.trigger.dispatchDueJobs();
        const current = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: child.id } });
        expect(current).toMatchObject({ originalJobId: original.id, status: "pending", scheduledFor: new Date("2026-12-10T01:00:00Z"),
            createdAt: child.createdAt });
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        jest.setSystemTime(current.scheduledFor);
        await f.trigger.dispatchDueJobs();
        await outcomes(original, { children: 1, accepted: 1, calls: 1 });
    });

    it.each(["accepted", "in_flight", "uncertain"] as const)("blocks the ordinary worker behind a matching manual %s attempt", async state => {
        const f = await fixture();
        const doc = await makeContract(f.client.id);
        await syncGeneration(doc, "signed", true);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        await manuallyAdmit(f, state);
        jest.setSystemTime(originalDue);
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(f.rule.id)).toMatchObject({
            status: state === "accepted" ? "canceled" : "pending", recoveryReason: null, originalJobId: null,
        });
        expect(sendSms).toHaveBeenCalledTimes(state === "accepted" ? 1 : 0);
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, slot: { not: null }, state: "accepted" } })).toBe(0);
    });

    it.each([false, true])("rechecks the epoch on an existing definite transport rejection with changed epoch=%s", async changeEpoch => {
        const { f, child, original } = await admittedChild();
        sendSms.mockImplementationOnce(async request => ({
            request: { ...request, msgType: "LMS", testModeYn: "N" },
            response: { result_code: -6, success_cnt: 0, error_cnt: 1, message: "synthetic transient rejection", msg_id: 0 },
        }));
        await f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        const rejected = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: child.id } });
        expect(rejected).toMatchObject({ providerAcceptanceState: "rejected" });
        expect(rejected.nextRetryAt).not.toBeNull();
        if (changeEpoch) {
            await f.retry.update(branchId, f.rule.id, false);
            await f.retry.update(branchId, f.rule.id, true);
        }
        jest.setSystemTime(rejected.nextRetryAt!);
        await f.transport.retry(MessageLogMapper.toDomain(rejected), "automatic");
        await outcomes(original, { children: 1, accepted: changeEpoch ? 0 : 1, calls: changeEpoch ? 1 : 2 });
    });

    it("rereads the exact epoch after dispatch authorization and before provider start", async () => {
        const { f, child, original } = await admittedChild();
        let reached!: () => void;
        let resume!: () => void;
        const authorized = new Promise<void>(resolve => { reached = resolve; });
        const paused = new Promise<void>(resolve => { resume = resolve; });
        const send = f.delivery.sendPreparedJob.bind(f.delivery);
        jest.spyOn(f.delivery, "sendPreparedJob").mockImplementationOnce(async (job, preparation) => {
            reached();
            await paused;
            return send(job, preparation);
        });
        const inflight = f.trigger.dispatchPendingJobNow(child.id, { expectedBranchId: branchId });
        try {
            await authorized;
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toMatchObject({ status: "dispatching" });
            const editor = worker(independent);
            await editor.retry.update(branchId, f.rule.id, false);
            await editor.retry.update(branchId, f.rule.id, true);
        } finally {
            resume();
            await inflight;
        }
        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
    });

    it("retains an unattempted scheduled receipt through a valid target-status transition and ordinary client edit", async () => {
        const f = await fixture();
        const doc = await makeContract(f.client.id);
        await syncGeneration(doc, "signed", true);
        await db.raw.client.update({ where: { id: f.client.id }, data: { serviceStatus: "pre_booking" } });
        await db.raw.message_trigger_rule.update({ where: { id: f.rule.id }, data: { targetClientStatus: "active" } });
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const prior = await getOriginal(f.rule.id);
        await f.clients.confirmBooking(branchId, f.client.id);
        await f.clients.update(branchId, f.client.id, { name: "QA-예약 확인 고객" });
        expect(await getOriginal(f.rule.id)).toMatchObject({ id: prior.id, status: "pending", scheduledFor: originalDue, firstBlockedAt: null });
        jest.setSystemTime(originalDue);
        await f.trigger.dispatchDueJobs();
        expect(await getOriginal(f.rule.id)).toMatchObject({ id: prior.id, status: "sent", originalJobId: null });
        expect(sendSms).toHaveBeenCalledTimes(1);
    });

    it("lets a fresh service and a non-receipt routine materialize beside a protected receipt", async () => {
        const f = await fixture();
        const doc = await makeContract(f.client.id);
        await syncGeneration(doc, "unsigned", false);
        const canceled = await firstAttempt(f);
        const info = await createMessageTriggerRule(db.raw, tracker, { branchId, eventType: "SERVICE_END",
            offsetType: "SAME_DAY", sendTime: "10:00", templateKey: "INFO", isActive: true });
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const infoJob = await getOriginal(info.id);
        await db.raw.message_trigger_job.update({ where: { id: infoJob.id }, data: {
            status: "canceled", canceledAt: new Date(), cancelReason: "분류하지 않은 과거 사유",
        } });
        advance(originalDue, 300);
        await f.clients.update(branchId, f.client.id, { name: "QA-고객 수정" });
        expect(await getOriginal(info.id)).toMatchObject({ id: infoJob.id, status: "pending" });
        const another = await createClient(db.raw, tracker, { branchId, voucherClient: true, birthday: "19940510",
            smsAutomationEnabled: true, startDate: new Date("2026-11-14"), endDate: new Date("2026-11-25") });
        await syncGeneration(await makeContract(another.id), "signed", true);
        await f.trigger.syncClientRulesForClient(branchId, another.id, false);
        const fresh = await db.raw.message_trigger_job.findFirstOrThrow({ where: { branchId, ruleId: f.rule.id, clientId: another.id } });
        expect(fresh).toMatchObject({ status: "pending", originalJobId: null, firstBlockedAt: null });
        expect(await db.raw.message_trigger_job.findUnique({ where: { id: canceled.id } }))
            .toMatchObject({ status: "canceled", canceledAt: canceled.canceledAt, scheduledFor: originalDue });
        jest.setSystemTime(fresh.scheduledFor);
        await f.trigger.dispatchPendingJobNow(fresh.id, { expectedBranchId: branchId });
        expect(sendSms).toHaveBeenCalledTimes(1);
    });

    it.each(["ordinary", "recovered"] as const)("suppresses the %s worker after another auto accepted the same occurrence", async mode => {
        let f: Awaited<ReturnType<typeof fixture>>;
        let selected: message_trigger_job;
        if (mode === "recovered") {
            const recovered = await admittedChild();
            f = recovered.f;
            selected = recovered.child;
        } else {
            f = await fixture();
            const doc = await makeContract(f.client.id);
            await syncGeneration(doc, "signed", true);
            await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
            jest.setSystemTime(originalDue);
            selected = await getOriginal(f.rule.id);
        }
        const alternate = await db.raw.message_trigger_job.create({ data: { branchId,
            ruleId: f.rule.id, clientId: f.client.id, scheduledFor: selected.scheduledFor, status: "sent",
            templateKey: "SERVICE_END_NOTICE", recipientType: "CLIENT", dedupeKey: randomUUID(), recipientPhone: f.client.phone } });
        const draft = await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id, triggerJobId: alternate.id,
            receiver: f.client.phone!, templateKey: "service_end_notice_sms", providerAcceptanceState: "prepared",
            providerAcceptanceKey: randomUUID(), providerAcceptanceFingerprint: randomUUID() });
        const attempt = await f.acceptance.beginProviderCall(MessageLogMapper.toDomain(draft));
        await sendSms({ receiver: f.client.phone! });
        attempt.recordProviderResult({ accepted: true, providerMessageId: String(draft.id) });
        await f.acceptance.persist(attempt);
        await f.trigger.dispatchPendingJobNow(selected.id, { expectedBranchId: branchId });
        expect(await db.raw.message_trigger_job.findUnique({ where: { id: selected.id } }))
            .toMatchObject({ status: "canceled", cancelReason: "OCCURRENCE_ALREADY_ACCEPTED" });
        expect(sendSms).toHaveBeenCalledTimes(1);
        expect(await db.raw.message_occurrence_claim.count({ where: { branchId, slot: { not: null }, state: "accepted" } })).toBe(1);
    });

    describe("a recovery child refused before the provider call", () => {
        type Fixture = Awaited<ReturnType<typeof fixture>>;
        type Contract = Awaited<ReturnType<typeof makeContract>>;
        const childOf = (original: message_trigger_job) =>
            db.raw.message_trigger_job.findUnique({ where: { originalJobId: original.id } });
        const nextMinute = () => advance(new Date(), 1);
        const sendNow = (f: Fixture, id: string) => f.trigger.dispatchPendingJobNow(id, { expectedBranchId: branchId });
        const stagedSnapshot = (job: message_trigger_job) =>
            (job.payload as { templateVariables: Record<string, string> }).templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE];

        async function reissue(f: Fixture) {
            const contract = await makeContract(f.client.id);
            await syncGeneration(contract, "signed", true);
            return contract;
        }

        async function expectReopened(f: Fixture, original: message_trigger_job, document: Contract, reopenings = 1) {
            await outcomes(original, noDelivery);
            const parent = await getOriginal(f.rule.id);
            expect(parent).toMatchObject({ recoveryState: "eligible", nextCheckAt: new Date(Date.now() + 60_000) });
            expect((parent.payload as Prisma.JsonObject)["receiptRecovery"]).toEqual({
                event: "SERVICE_END", slot: `rule:${f.rule.id}`, documentId: document.id, reopenings,
            });
        }

        async function retiredDraft(childId: string) {
            const drafts = await db.raw.message_log.findMany({
                where: { branchId, variables: { path: ["supersededTriggerJobId"], equals: childId } },
            });
            expect(drafts).toHaveLength(1);
            expect(drafts[0]).toMatchObject({
                triggerJobId: null, providerAcceptanceKey: null, providerAcceptanceFingerprint: null,
                providerAcceptanceState: "prepared", providerCallStartedAt: null, status: "failed",
                nextRetryAt: null, errorMessage: "receipt_recovery_not_proven",
            });
            return drafts[0]!;
        }

        /** The one provider call carries the link of `document`, and no later sync or tick repeats it. */
        async function expectOneReceipt(f: Fixture, original: message_trigger_job, document: Contract) {
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", payload: { receiptRecovery: { admittedDocumentId: document.id } },
            });
            expect(await outcomes(original, { children: 1, accepted: 1, calls: 1 })).toMatchObject({ status: "sent" });
            const link = sendSms.mock.calls[0]![0].message!.match(/\/receipt\/(efr_[A-Za-z0-9_-]+)/)![1]!;
            expect(await db.raw.receipt_link_token.findUnique({
                where: { linkTokenHash: createHash("sha256").update(link).digest("hex") },
            })).toMatchObject({ eformsignDocId: document.id });
            await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 1, accepted: 1, calls: 1 });
        }

        async function wakeAndExpectOneReceipt(f: Fixture, original: message_trigger_job, document: Contract) {
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
        }

        function beforeProviderFence(f: Fixture, change: () => Promise<unknown>) {
            const send = f.delivery.sendPreparedJob.bind(f.delivery);
            jest.spyOn(f.delivery, "sendPreparedJob").mockImplementationOnce(async (job, preparation) => {
                await change();
                return send(job, preparation);
            });
        }

        function beforePreparationFence(f: Fixture, change: () => Promise<unknown>) {
            const trigger = f.trigger as unknown as {
                authorizeClaimedJobBeforePreparation: (...args: unknown[]) => Promise<unknown>;
            };
            const authorize = trigger.authorizeClaimedJobBeforePreparation.bind(f.trigger);
            jest.spyOn(trigger, "authorizeClaimedJobBeforePreparation").mockImplementationOnce(async (...args) => {
                await change();
                return authorize(...args);
            });
        }

        it.each(["signed after the release", "signed before the release", "client sync before the release"] as const)(
            "sends once after the contract of a child held overnight is voided and reissued: %s", async variant => {
                const f = await fixture();
                const { original, document } = await eligibleUnsignedReceipt(f);
                await configureQuietHold(f, "22:00", "08:00");
                const night = new Date("2026-11-24T14:00:00.000Z");
                const release = new Date("2026-11-24T23:00:00.000Z");
                jest.setSystemTime(night);
                await syncGeneration(document, "signed", true);
                await f.trigger.wakeReceiptRecovery(branchId, f.client.id);
                await f.trigger.dispatchDueJobs();
                const held = (await childOf(original))!;
                expect(held).toMatchObject({ status: "pending", nextAttemptAt: release });
                const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: held.id } });
                expect(draft).toMatchObject({ providerAcceptanceState: "prepared",
                    variables: expect.objectContaining({ quietHoursDisposition: "DEFER" }) });
                advance(night, 10);
                await voidContract(document);
                const replacement = await makeContract(f.client.id);
                await syncGeneration(replacement, "unsigned", false);

                if (variant === "signed before the release") {
                    advance(night, 60);
                    await syncGeneration(replacement, "signed", true);
                    await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                    await outcomes(original, { children: 1, accepted: 0, calls: 0 });
                }
                if (variant === "client sync before the release") {
                    await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
                } else {
                    jest.setSystemTime(release);
                    await f.trigger.dispatchDueJobs();
                }
                await expectReopened(f, original, document);
                expect(await db.raw.message_trigger_job.findUnique({ where: { id: held.id } })).toBeNull();
                expect((await retiredDraft(held.id)).id).toBe(draft.id);

                if (variant === "signed before the release") {
                    nextMinute();
                    await f.trigger.dispatchDueJobs();
                } else {
                    await syncGeneration(replacement, "signed", true);
                    await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                    const child = (await childOf(original))!;
                    expect(child).toMatchObject({ status: "pending" });
                    expect(child.id).not.toBe(held.id);
                    expect(stagedSnapshot(child)).toBeUndefined();
                    await f.trigger.dispatchDueJobs();
                    if (variant === "client sync before the release") {
                        await outcomes(original, { children: 1, accepted: 0, calls: 0 });
                        jest.setSystemTime(release);
                        await f.trigger.dispatchDueJobs();
                    }
                }
                await expectOneReceipt(f, original, replacement);
                expect(sendSms.mock.calls[0]![0].message).not.toBe(draft.messageBody);
            },
        );

        it.each(["claim", "preparation fence", "authorization", "provider fence"] as const)(
            "waits again after a void at the %s and sends once for the reissued contract", async stage => {
                const { f, original, child, document } = await admittedChild();
                const pause = stage === "authorization" ? pauseAfterPreparation(f) : null;
                if (stage === "claim") await voidContract(document);
                if (stage === "preparation fence") beforePreparationFence(f, () => voidContract(document));
                if (stage === "provider fence") beforeProviderFence(f, () => voidContract(document));
                const inflight = sendNow(f, child.id);
                try {
                    if (pause) {
                        await pause.prepared;
                        await voidContract(document);
                    }
                } finally {
                    pause?.resume();
                    await inflight;
                }
                await expectReopened(f, original, document);
                expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toBeNull();
                if (stage === "provider fence") await retiredDraft(child.id);
                nextMinute();
                await wakeAndExpectOneReceipt(f, original, await reissue(f));
            },
        );

        it("waits again after a thrown file read at the provider fence and sends once for the same contract", async () => {
            const { f, original, child, document } = await admittedChild();
            beforeProviderFence(f, async () => {
                jest.spyOn(f.mirror, "findFile").mockRejectedValueOnce(new Error("local read failed"));
            });
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
        });

        it("waits again after the PDF generation changes before the provider fence and sends the new one", async () => {
            const { f, original, child, document } = await admittedChild();
            beforeProviderFence(f, async () => {
                jest.setSystemTime(new Date(Date.now() + 1_000));
                await syncGeneration(document, "signed", true);
            });
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            const { detailSourceUpdatedDate } = await db.raw.eformsign_doc.findUniqueOrThrow({ where: { id: document.id } });
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
            expect(JSON.parse(stagedSnapshot((await childOf(original))!)!).receiptGeneration)
                .toMatchObject({ documentId: document.id, sourceUpdatedDate: detailSourceUpdatedDate!.toISOString() });
        });

        it.each(["birthday", "file", "signature"] as const)("waits again for a missing %s and sends once after it is restored", async missing => {
            const { f, original, child, document } = await admittedChild();
            const file = await db.raw.eformsign_doc_file.findFirstOrThrow({
                where: { eformsignDocId: document.id, fileType: "document" },
            });
            const setBirthday = (birthday: string | null) => db.raw.client.update({ where: { id: f.client.id }, data: { birthday } });
            if (missing === "birthday") await setBirthday(null);
            else if (missing === "file") await db.raw.eformsign_doc_file.delete({ where: { id: file.id } });
            else await syncGeneration(document, "unsigned", false);
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            if (missing === "birthday") await setBirthday("19940510");
            else if (missing === "file") await db.raw.eformsign_doc_file.create({ data: file });
            else await syncGeneration(document, "signed", true);
            nextMinute();
            await wakeAndExpectOneReceipt(f, original, document);
        });

        /** The child stays admitted for `document` but is prepared from the contract that replaces it. */
        function reissueBeforePreparing(f: Fixture, document: Contract, afterPreparing?: () => Promise<unknown>) {
            const replacement: { contract?: Contract } = {};
            const prepare = f.delivery.prepareJob.bind(f.delivery);
            jest.spyOn(f.delivery, "prepareJob").mockImplementationOnce(async job => {
                await voidContract(document);
                replacement.contract = await reissue(f);
                const preparation = await prepare(job);
                await afterPreparing?.();
                return preparation;
            });
            return replacement;
        }

        it("waits again for a child prepared from another contract than the admitted one and sends that one", async () => {
            const { f, original, child, document } = await admittedChild();
            const replacement = reissueBeforePreparing(f, document);
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, replacement.contract!);
        });

        it("stays final for a child prepared from another contract once the client is self-pay", async () => {
            const { f, original, child, document } = await admittedChild();
            const replacement = reissueBeforePreparing(f, document,
                () => db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: false } }));
            await sendNow(f, child.id);
            expect(replacement.contract).toBeDefined();
            expect(await childOf(original)).toMatchObject({
                id: child.id, status: "canceled", cancelReason: "receipt_recovery_not_proven",
            });
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "admitted", nextCheckAt: null });
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it.each(["revoked token", "self-pay client", "started draft", "uncertain draft", "expired child", "staff cancel"] as const)(
            "stays final for a %s", async guard => {
                const { f, original, child, document } = await admittedChild();
                if (guard === "revoked token") {
                    beforeProviderFence(f, () => independent.raw.receipt_link_token.updateMany({
                        where: { branchId, eformsignDocId: document.id }, data: { active: false, revokedAt: new Date() },
                    }));
                    await sendNow(f, child.id);
                    const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: child.id } });
                    await expectResendRefused(f, draft.id, child.id);
                } else if (guard === "self-pay client") {
                    await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: false } });
                    await sendNow(f, child.id);
                } else if (guard === "started draft" || guard === "uncertain draft") {
                    await configureQuietHold(f, "14:30", "15:30");
                    advance(child.scheduledFor, 1);
                    await f.trigger.dispatchDueJobs();
                    await db.raw.message_log.updateMany({ where: { branchId, triggerJobId: child.id }, data: {
                        providerAcceptanceState: guard === "started draft" ? "started" : "uncertain",
                        providerCallStartedAt: new Date(),
                    } });
                    await voidContract(document);
                    await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
                } else {
                    if (guard === "staff cancel") await f.trigger.cancelJobByUser(branchId, child.id);
                    else jest.setSystemTime(new Date(child.createdAt.getTime() + 25 * 60 * 60_000));
                    await voidContract(document);
                    await sendNow(f, child.id);
                }
                expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled" });
                expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "admitted", nextCheckAt: null });
                if (guard === "self-pay client") {
                    await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: true } });
                }
                nextMinute();
                const next = await reissue(f);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
                await f.trigger.dispatchDueJobs();
                await outcomes(original, { children: 1, accepted: 0, calls: 0 });
                expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "admitted" });
            },
        );

        it("reopens at most five times and then leaves the refusal final", async () => {
            const { f, original, document } = await admittedChild();
            const warn = jest.spyOn(Logger.prototype, "warn");
            let current = document;
            for (let refusal = 1; refusal <= 6; refusal++) {
                const child = (await childOf(original))!;
                expect(child).toMatchObject({ status: "pending" });
                await voidContract(current);
                await sendNow(f, child.id);
                if (refusal === 6) break;
                await expectReopened(f, original, current, refusal);
                nextMinute();
                current = await reissue(f);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, current.documentId);
            }
            const warnings = warn.mock.calls.map(([message]) => message).filter(message => String(message).startsWith("Receipt recovery"));
            expect(warnings).toEqual([
                ...[1, 2, 3, 4, 5].map(count => `Receipt recovery reopened job ${original.id} (${count})`),
                `Receipt recovery reopen limit reached for job ${original.id}`,
            ]);
            expect(await childOf(original)).toMatchObject({ status: "canceled", cancelReason: "receipt_recovery_not_proven" });
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", nextCheckAt: null, payload: { receiptRecovery: { reopenings: 5 } },
            });
            nextMinute();
            const next = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it("does not send after a manual receipt during the reopened wait", async () => {
            const { f, original, child, document } = await admittedChild();
            await voidContract(document);
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            await manuallyAdmit(f, "accepted");
            nextMinute();
            const next = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
            await outcomes(original, { children: 0, accepted: 0, calls: 1 });
        });

        it("neither sends nor writes from a worker whose prepared child another worker reopened", async () => {
            const { f, original, child, document } = await admittedChild();
            const editor = worker(independent);
            const errors = jest.spyOn(Logger.prototype, "error");
            const pause = pauseAfterPreparation(f);
            const inflight = sendNow(f, child.id);
            try {
                await pause.prepared;
                await voidContract(document);
                await editor.trigger.syncClientRulesForClient(branchId, f.client.id, false);
                await expectReopened(f, original, document);
            } finally {
                pause.resume();
                await inflight;
            }
            expect(errors).not.toHaveBeenCalled();
            await expectReopened(f, original, document);
            nextMinute();
            await wakeAndExpectOneReceipt({ ...f, ...editor }, original, await reissue(f));
        });

        it("counts each void between two fences and after a re-admission", async () => {
            const { f, original, child, document } = await admittedChild();
            beforePreparationFence(f, () => voidContract(document));
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            nextMinute();
            const second = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, second.documentId);
            await voidContract(second);
            await sendNow(f, (await childOf(original))!.id);
            await expectReopened(f, original, second, 2);
            nextMinute();
            await wakeAndExpectOneReceipt(f, original, await reissue(f));
        });

        it("admits one child when two sweeps race after a reopening", async () => {
            const { f, original, child, document } = await admittedChild();
            await voidContract(document);
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            nextMinute();
            const next = await reissue(f);
            await Promise.all([
                f.trigger.sweepReceiptRecovery(new Date()),
                worker(independent).trigger.sweepReceiptRecovery(new Date()),
            ]);
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, next);
        });

        it.each(["past the 90-day limit", "after an epoch toggle"] as const)("ends a reopened wait %s", async end => {
            const { f, original, child, document } = await admittedChild();
            await voidContract(document);
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            if (end === "past the 90-day limit") {
                jest.setSystemTime(new Date(originalDue.getTime() + 90 * 24 * 60 * 60_000 + 60_000));
            } else {
                nextMinute();
                await f.retry.update(branchId, f.rule.id, false);
                await f.retry.update(branchId, f.rule.id, true);
            }
            const next = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
            await outcomes(original, noDelivery);
        });

        it("refuses a staff resend of a retired draft and still sends the reissued receipt once", async () => {
            const { f, original, child, document } = await admittedChild();
            beforeProviderFence(f, () => voidContract(document));
            await sendNow(f, child.id);
            const draft = await retiredDraft(child.id);
            // The retry claim compares millisecond timestamps; remove the accidental protection of a finer one.
            await db.raw.$executeRaw`UPDATE message_log SET updated_at = date_trunc('milliseconds', updated_at)
                WHERE id = ${draft.id}`;
            await expect(f.transport.retryById(branchId, draft.id)).rejects.toMatchObject({ status: 409 });
            expect(sendSms).not.toHaveBeenCalled();
            nextMinute();
            await wakeAndExpectOneReceipt(f, original, await reissue(f));
            await expect(f.transport.retryById(branchId, draft.id)).rejects.toMatchObject({ status: 409 });
            expect(sendSms).toHaveBeenCalledTimes(1);
        });

        /** Runs `before` after the preparation fence, ahead of the contract reads of the preparation. */
        function duringPreparation(f: Fixture, before: () => Promise<unknown>, after?: () => Promise<unknown>) {
            const prepare = f.delivery.prepareJob.bind(f.delivery);
            return jest.spyOn(f.delivery, "prepareJob").mockImplementationOnce(async job => {
                await before();
                const preparation = await prepare(job);
                await after?.();
                return preparation;
            });
        }

        /** An admitted child, prepared and then held by quiet hours until `release`. */
        async function heldChild() {
            const admitted = await admittedChild();
            const { f, child } = admitted;
            await configureQuietHold(f, "14:30", "15:30");
            advance(child.scheduledFor, 1);
            await f.trigger.dispatchDueJobs();
            const release = new Date("2026-11-24T06:30:00.000Z");
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } }))
                .toMatchObject({ status: "pending", nextAttemptAt: release });
            const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: child.id } });
            expect(draft).toMatchObject({ status: "pending",
                variables: expect.objectContaining({ quietHoursDisposition: "DEFER" }) });
            return { ...admitted, draft, release };
        }

        it.each(["first preparation", "release of a held child"] as const)(
            "waits again after a void during the %s and sends once for the reissued contract", async moment => {
                const held = moment === "release of a held child" ? await heldChild() : null;
                const { f, original, child, document } = held ?? await admittedChild();
                const prepare = duringPreparation(f, () => voidContract(document));
                if (held) {
                    jest.setSystemTime(held.release);
                    await f.trigger.dispatchDueJobs();
                } else await sendNow(f, child.id);
                expect(prepare).toHaveBeenCalledTimes(1);
                await expectReopened(f, original, document);
                expect(await db.raw.message_trigger_job.findUnique({ where: { id: child.id } })).toBeNull();
                if (held) expect((await retiredDraft(child.id)).id).toBe(held.draft.id);
                nextMinute();
                await wakeAndExpectOneReceipt(f, original, await reissue(f));
            },
        );

        /** An admitted child, prepared and then held behind another attempt of the same occurrence. */
        async function occurrenceHeldChild() {
            const admitted = await admittedChild();
            const { f, child } = admitted;
            const manual = await manuallyAdmit(f, "in_flight");
            await sendNow(f, child.id);
            manual.recordProviderResult({ accepted: false, errorMessage: "definitely declined" });
            await f.acceptance.persist(manual);
            const held = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: child.id } });
            expect(held).toMatchObject({ status: "pending", nextAttemptAt: expect.any(Date) });
            const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: child.id } });
            expect((draft.variables as Prisma.JsonObject)["quietHoursDisposition"]).toBeUndefined();
            return { ...admitted, draft, release: held.nextAttemptAt! };
        }

        it.each(["quiet hours", "occurrence hold"] as const)(
            "stays final for a child held by %s and refused without a proof, and refuses a resend of its draft", async kind => {
                const { f, original, child, document, draft, release } =
                    await (kind === "quiet hours" ? heldChild() : occurrenceHeldChild());
                duringPreparation(f, () => independent.raw.receipt_link_token.updateMany({
                    where: { branchId, eformsignDocId: document.id }, data: { active: false, revokedAt: new Date() },
                }));
                jest.setSystemTime(release);
                await f.trigger.dispatchDueJobs();
                expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled", cancelReason: linkUnusable });
                expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "admitted", nextCheckAt: null });
                expect(await db.raw.message_log.findUnique({ where: { id: draft.id } })).toMatchObject({ errorMessage: linkUnusable });
                await expectResendRefused(f, draft.id, child.id);
                nextMinute();
                const next = await reissue(f);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
                await f.trigger.dispatchDueJobs();
                await outcomes(original, { children: 1, accepted: 0, calls: 0 });
            },
        );

        it("reopens at most five times through refused preparations and then ends the child with the skip message", async () => {
            const { f, original, document } = await admittedChild();
            const warn = jest.spyOn(Logger.prototype, "warn");
            let current = document;
            for (let refusal = 1; refusal <= 6; refusal++) {
                const child = (await childOf(original))!;
                expect(child).toMatchObject({ status: "pending" });
                duringPreparation(f, () => voidContract(current));
                await sendNow(f, child.id);
                if (refusal === 6) break;
                await expectReopened(f, original, current, refusal);
                nextMinute();
                current = await reissue(f);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, current.documentId);
            }
            const warnings = warn.mock.calls.map(([message]) => message).filter(message => String(message).startsWith("Receipt recovery"));
            expect(warnings).toEqual([
                ...[1, 2, 3, 4, 5].map(count => `Receipt recovery reopened job ${original.id} (${count})`),
                `Receipt recovery reopen limit reached for job ${original.id}`,
            ]);
            expect(await childOf(original)).toMatchObject({ status: "canceled", cancelReason: skip("contract_voided") });
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", nextCheckAt: null, payload: { receiptRecovery: { reopenings: 5 } },
            });
            nextMinute();
            const next = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it("ends a held child for good at the reopening limit and refuses a resend of its draft", async () => {
            const { f, original, child, document, draft, release } = await heldChild();
            const parent = await getOriginal(f.rule.id);
            const payload = parent.payload as Prisma.JsonObject;
            await db.raw.message_trigger_job.update({ where: { id: parent.id }, data: { payload: { ...payload,
                receiptRecovery: { ...payload["receiptRecovery"] as Prisma.JsonObject, reopenings: 5 } } } });
            const prepare = duringPreparation(f, () => voidContract(document));
            jest.setSystemTime(release);
            await f.trigger.dispatchDueJobs();
            expect(prepare).toHaveBeenCalledTimes(1);
            expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled", cancelReason: skip("contract_voided") });
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", nextCheckAt: null, payload: { receiptRecovery: { reopenings: 5 } },
            });
            expect(await db.raw.message_log.findUnique({ where: { id: draft.id } }))
                .toMatchObject({ errorMessage: skip("contract_voided") });
            await expectResendRefused(f, draft.id, child.id);
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it("fails the draft of a held child ended at its claim fence for a client who became self-pay", async () => {
            const { f, original, child, draft, release } = await heldChild();
            await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: false } });
            const prepare = jest.spyOn(f.delivery, "prepareJob");
            jest.setSystemTime(release);
            await f.trigger.dispatchDueJobs();
            expect(prepare).not.toHaveBeenCalled();
            expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled" });
            await expectDraftEnded(f, draft.id, child.id);
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it("leaves started attempts and another job's draft alone when a held child ends at its claim fence", async () => {
            const { f, original, child, draft, release } = await heldChild();
            const started = await startedAttempts(f, child.id);
            const other = await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id,
                triggerJobId: original.id, providerAcceptanceState: "prepared" });
            const untouched = await logsById([...started, other]);
            await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: false } });
            jest.setSystemTime(release);
            await f.trigger.dispatchDueJobs();
            expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled" });
            expect(await db.raw.message_log.findUnique({ where: { id: draft.id } })).toMatchObject({
                status: "failed", nextRetryAt: null, variables: { supersededTriggerJobId: child.id },
            });
            expect(await logsById([...started, other])).toEqual(untouched);
            expect(sendSms).not.toHaveBeenCalled();
        });

        it("fails the draft of a held child canceled by the tick after the sender approval is withdrawn", async () => {
            const { f, original, child, draft, release } = await heldChild();
            await db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: "pending" } });
            jest.setSystemTime(release);
            await f.trigger.dispatchDueJobs();
            expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled",
                cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
            await db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: "approved" } });
            await expectDraftEnded(f, draft.id, child.id);
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it("fails only the unstarted draft of a held child canceled by staff", async () => {
            const { f, original, child, draft } = await heldChild();
            const started = await startedAttempts(f, child.id);
            const other = await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id,
                triggerJobId: original.id, providerAcceptanceState: "prepared" });
            const untouched = await logsById([...started, other]);
            await f.trigger.cancelJobByUser(branchId, child.id);
            expect(await childOf(original)).toMatchObject({ id: child.id, status: "canceled", canceledByUser: true });
            await expectDraftEnded(f, draft.id, child.id);
            expect(await logsById([...started, other])).toEqual(untouched);
            await outcomes(original, { children: 1, accepted: 0, calls: 0 });
        });

        it("reopens for a PDF that is stored again before the reopening", async () => {
            const { f, original, child, document } = await admittedChild();
            const file = await db.raw.eformsign_doc_file.findFirstOrThrow({
                where: { eformsignDocId: document.id, fileType: "document" },
            });
            duringPreparation(f, () => db.raw.eformsign_doc_file.delete({ where: { id: file.id } }),
                () => db.raw.eformsign_doc_file.create({ data: file }));
            await sendNow(f, child.id);
            await expectReopened(f, original, document);
            nextMinute();
            await wakeAndExpectOneReceipt(f, original, document);
        });

        it("counts one reopening when a client sync reopens the parent while the child is being prepared", async () => {
            const { f, original, child, document } = await admittedChild();
            const editor = worker(independent);
            const errors = jest.spyOn(Logger.prototype, "error");
            duringPreparation(f, () => voidContract(document),
                () => editor.trigger.syncClientRulesForClient(branchId, f.client.id, false));
            await sendNow(f, child.id);
            expect(errors).not.toHaveBeenCalled();
            await expectReopened(f, original, document);
            nextMinute();
            await wakeAndExpectOneReceipt(f, original, await reissue(f));
        });

        it("waits again for a child reclaimed after a crashed preparation", async () => {
            const { f, original, child, document } = await admittedChild();
            const editor = worker(independent);
            const pause = pauseAfterPreparation(f);
            const crashed = sendNow(f, child.id);
            try {
                await pause.prepared;
                advance(new Date(), 30);
                await editor.trigger.dispatchDueJobs();
                const reclaimed = (await childOf(original))!;
                expect(reclaimed).toMatchObject({ id: child.id, status: "pending", attempts: 1, claimToken: null });
                await voidContract(document);
                jest.setSystemTime(reclaimed.nextAttemptAt!);
                await editor.trigger.dispatchDueJobs();
                await expectReopened(f, original, document);
                nextMinute();
                await wakeAndExpectOneReceipt({ ...f, ...editor }, original, await reissue(f));
            } finally {
                pause.resume();
                await crashed;
            }
            await outcomes(original, { children: 1, accepted: 1, calls: 1 });
        });
    });

    describe("an ordinary receipt refused after preparation", () => {
        type Fixture = Awaited<ReturnType<typeof fixture>>;
        type Contract = Awaited<ReturnType<typeof makeContract>>;
        const nextMinute = () => advance(new Date(), 1);
        const release = new Date("2026-11-24T01:30:00.000Z");

        /** A signed contract whose receipt is due now and not yet prepared. */
        async function dueReceipt(enabled = true, earlier?: (f: Fixture) => Promise<unknown>) {
            const f = await fixture();
            await earlier?.(f);
            const document = await makeContract(f.client.id);
            await syncGeneration(document, "signed", true);
            await f.retry.update(branchId, f.rule.id, enabled);
            await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
            const pending = await getOriginal(f.rule.id);
            expect(pending).toMatchObject({ status: "pending", scheduledFor: originalDue });
            jest.setSystemTime(originalDue);
            return { f, document, pending };
        }

        function beforeProviderFence(f: Fixture, change: () => Promise<unknown>) {
            const send = f.delivery.sendPreparedJob.bind(f.delivery);
            jest.spyOn(f.delivery, "sendPreparedJob").mockImplementationOnce(async (job, preparation) => {
                await change();
                return send(job, preparation);
            });
        }

        const unreadable = (f: Fixture) => async () => {
            jest.spyOn(f.mirror, "findFile").mockRejectedValueOnce(new Error("local read failed"));
        };

        async function reissue(f: Fixture) {
            const contract = await makeContract(f.client.id);
            await syncGeneration(contract, "signed", true);
            return contract;
        }

        /** The original waits for `document`, and nothing of it has reached the provider. */
        async function expectOrdinaryWaiting(f: Fixture, document: Contract, reason = "current_contract_pdf_pending",
            cancelReason = "receipt_recovery_not_proven") {
            const original = await getOriginal(f.rule.id);
            expect(original).toMatchObject({ status: "canceled", attempts: 0, claimToken: null, cancelReason,
                canceledAt: new Date(), firstBlockedAt: new Date(), recoveryState: "eligible", recoveryReason: reason,
                recoveryEpoch: expect.any(Date), nextCheckAt: new Date(Date.now() + 60_000) });
            expect((original.payload as Prisma.JsonObject)["receiptRecovery"]).toEqual({
                event: "SERVICE_END", slot: `rule:${f.rule.id}`, documentId: document.id,
            });
            const drafts = await db.raw.message_log.findMany({ where: { branchId, triggerJobId: original.id } });
            expect(drafts).toEqual([expect.objectContaining({ status: "failed", errorMessage: cancelReason,
                nextRetryAt: null, providerAcceptanceState: "prepared", providerCallStartedAt: null })]);
            await outcomes(original, noDelivery);
            return { original, draft: drafts[0]! };
        }

        /** The one provider call carries the link of `document`, and no later sync or tick repeats it. */
        async function expectOneReceipt(f: Fixture, original: message_trigger_job, document: Contract) {
            expect(await getOriginal(f.rule.id)).toMatchObject({
                recoveryState: "admitted", payload: { receiptRecovery: { admittedDocumentId: document.id } },
            });
            expect(await outcomes(original, { children: 1, accepted: 1, calls: 1 })).toMatchObject({ status: "sent" });
            const link = sendSms.mock.calls[0]![0].message!.match(/\/receipt\/(efr_[A-Za-z0-9_-]+)/)![1]!;
            expect(await db.raw.receipt_link_token.findUnique({
                where: { linkTokenHash: createHash("sha256").update(link).digest("hex") },
            })).toMatchObject({ eformsignDocId: document.id });
            await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, { children: 1, accepted: 1, calls: 1 });
        }

        async function expectFinal(f: Fixture, final: Record<string, unknown>) {
            const original = await getOriginal(f.rule.id);
            expect(original).toMatchObject(final);
            await outcomes(original, noDelivery);
            nextMinute();
            const next = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject(final);
            await outcomes(original, noDelivery);
        }

        it.each([false, true])("toggle %s handles a thrown file read at the provider fence of a receipt that was never held", async enabled => {
            const { f, document } = await dueReceipt(enabled);
            beforeProviderFence(f, unreadable(f));
            await f.trigger.dispatchDueJobs();
            if (!enabled) {
                await expectFinal(f, { ...noRecovery, status: "canceled", canceledAt: originalDue, cancelReason: "receipt_recovery_not_proven" });
                return;
            }
            const { original } = await expectOrdinaryWaiting(f, document);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
        });

        it("waits after a void between preparation and the provider fence and sends once for the reissued contract", async () => {
            const { f, document } = await dueReceipt();
            beforeProviderFence(f, () => voidContract(document));
            await f.trigger.dispatchDueJobs();
            const { original } = await expectOrdinaryWaiting(f, document);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, noDelivery);
            const replacement = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, replacement);
        });

        it("waits after the PDF generation changes before the provider fence and sends the new one", async () => {
            const { f, document } = await dueReceipt();
            beforeProviderFence(f, async () => {
                jest.setSystemTime(new Date(originalDue.getTime() + 1_000));
                await syncGeneration(document, "signed", true);
            });
            await f.trigger.dispatchDueJobs();
            const { original } = await expectOrdinaryWaiting(f, document);
            const { detailSourceUpdatedDate } = await db.raw.eformsign_doc.findUniqueOrThrow({ where: { id: document.id } });
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
            const child = await db.raw.message_trigger_job.findUniqueOrThrow({ where: { originalJobId: original.id } });
            const { templateVariables } = child.payload as { templateVariables: Record<string, string> };
            expect(JSON.parse(templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]!).receiptGeneration)
                .toMatchObject({ documentId: document.id, sourceUpdatedDate: detailSourceUpdatedDate!.toISOString() });
        });

        it("stays final at the provider fence once another attempt of the receipt has started", async () => {
            const { f, document, pending } = await dueReceipt();
            beforeProviderFence(f, async () => {
                await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id, triggerJobId: pending.id,
                    providerAcceptanceState: "started", providerCallStartedAt: new Date() });
                await voidContract(document);
            });
            await f.trigger.dispatchDueJobs();
            await expectFinal(f, { ...noRecovery, status: "canceled", canceledAt: originalDue, cancelReason: "receipt_recovery_not_proven" });
        });

        it("waits like a first send for a held staff resend refused at its release and sends once", async () => {
            const { f, document, pending } = await dueReceipt();
            await db.raw.message_trigger_job.update({ where: { id: pending.id }, data: { status: "needs_setup" } });
            await configureQuietHold(f);
            expect(await f.trigger.resendNeedsSetupJob(branchId, pending.id)).toMatchObject({ status: "pending" });
            expect(await getOriginal(f.rule.id)).toMatchObject({ ...noRecovery, status: "pending", nextAttemptAt: release });
            await voidContract(document);
            await releaseHold(f);
            const { original } = await expectOrdinaryWaiting(f, document, "missing_current_contract", skip("contract_voided"));
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, noDelivery);
            const replacement = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, replacement);
        });

        it("stays final when the retry setting is toggled between the preparation and provider fences", async () => {
            const { f, document } = await dueReceipt();
            beforeProviderFence(f, async () => {
                await f.retry.update(branchId, f.rule.id, false);
                await f.retry.update(branchId, f.rule.id, true);
                await voidContract(document);
            });
            await f.trigger.dispatchDueJobs();
            await expectFinal(f, { ...noRecovery, status: "canceled", canceledAt: originalDue, cancelReason: "receipt_recovery_not_proven" });
        });

        it("stays final for a staff resend refused at the provider fence", async () => {
            const { f, document, pending } = await dueReceipt();
            await db.raw.message_trigger_job.update({ where: { id: pending.id }, data: { status: "needs_setup" } });
            beforeProviderFence(f, () => voidContract(document));
            expect(await f.trigger.resendNeedsSetupJob(branchId, pending.id))
                .toMatchObject({ status: "canceled", reason: "receipt_recovery_not_proven" });
            await expectFinal(f, { ...noRecovery, status: "canceled", canceledAt: originalDue, cancelReason: "receipt_recovery_not_proven" });
        });

        it("stays final at the provider fence for a receipt whose first preparation was interrupted", async () => {
            const { f, document } = await dueReceipt();
            const restarted = { ...f, ...worker(independent) };
            const pause = pauseAfterPreparation(f);
            const interrupted = f.trigger.dispatchDueJobs();
            try {
                await pause.prepared;
                advance(new Date(), 30);
                await restarted.trigger.dispatchDueJobs();
                const reclaimed = await getOriginal(f.rule.id);
                expect(reclaimed).toMatchObject({ ...noRecovery, status: "pending", attempts: 1, claimToken: null });
                beforeProviderFence(restarted, () => voidContract(document));
                jest.setSystemTime(reclaimed.nextAttemptAt!);
                await restarted.trigger.dispatchDueJobs();
                await expectFinal(restarted, { ...noRecovery, status: "canceled", attempts: 1,
                    canceledAt: reclaimed.nextAttemptAt, cancelReason: "receipt_recovery_not_proven" });
            } finally {
                pause.resume();
                await interrupted;
            }
            await outcomes(await getOriginal(f.rule.id), noDelivery);
        });

        it.each(["event changes", "slot changes with a move into a group"] as const)(
            "stays final at the provider fence when the rule's %s after the preparation fence", async change => {
                const { f, document } = await dueReceipt();
                beforeProviderFence(f, async () => {
                    const data = change === "event changes" ? { eventType: "SERVICE_START" } : {
                        groupId: (await db.raw.message_trigger_rule_group.create({
                            data: { branchId, name: "synthetic receipt group", recipientMode: "CLIENT" },
                        })).id,
                    };
                    await db.raw.message_trigger_rule.update({ where: { id: f.rule.id }, data });
                    await voidContract(document);
                });
                await f.trigger.dispatchDueJobs();
                await expectFinal(f, { ...noRecovery, status: "canceled", canceledAt: originalDue,
                    cancelReason: "receipt_recovery_not_proven" });
            },
        );

        it("does not send after a manual receipt during the wait", async () => {
            const { f, document } = await dueReceipt();
            beforeProviderFence(f, () => voidContract(document));
            await f.trigger.dispatchDueJobs();
            const { original } = await expectOrdinaryWaiting(f, document);
            await manuallyAdmit(f, "accepted");
            nextMinute();
            const next = await reissue(f);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
            await outcomes(original, { children: 0, accepted: 0, calls: 1 });
        });

        /**
         * Leaves the due receipt pending until the returned time: with no draft yet, or with one held
         * by quiet hours or behind another attempt of the same occurrence.
         */
        async function holdDraft(f: Fixture, kind: "never held" | "quiet hours" | "occurrence hold") {
            if (kind === "never held") return new Date();
            if (kind === "quiet hours") {
                await configureQuietHold(f);
                await f.trigger.dispatchDueJobs();
            } else {
                let manual!: Awaited<ReturnType<typeof manuallyAdmit>>;
                beforeProviderFence(f, async () => { manual = await manuallyAdmit(f, "in_flight"); });
                await f.trigger.dispatchDueJobs();
                manual.recordProviderResult({ accepted: false, errorMessage: "definitely declined" });
                await f.acceptance.persist(manual);
            }
            const held = await getOriginal(f.rule.id);
            expect(held).toMatchObject({ ...noRecovery, status: "pending", nextAttemptAt: expect.any(Date) });
            const { variables } = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: held.id } });
            expect((variables as Prisma.JsonObject)["quietHoursDisposition"])
                .toBe(kind === "quiet hours" ? "DEFER" : undefined);
            return held.nextAttemptAt!;
        }

        it.each(paired(["never held", "quiet hours", "occurrence hold"] as const))(
            "toggle %s refuses a staff resend of the %s draft of a receipt refused at the provider fence", async (enabled, kind) => {
                const { f, document, pending } = await dueReceipt(enabled);
                const until = await holdDraft(f, kind);
                beforeProviderFence(f, unreadable(f));
                jest.setSystemTime(until);
                await f.trigger.dispatchDueJobs();
                const original = await getOriginal(f.rule.id);
                expect(original).toMatchObject({ id: pending.id, status: "canceled", cancelReason: "receipt_recovery_not_proven" });
                const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: original.id } });
                if (enabled) await expectOrdinaryWaiting(f, document);
                else expect(original).toMatchObject({ recoveryState: null, recoveryReason: null, firstBlockedAt: null });
                await expectResendRefused(f, draft.id, original.id);
                nextMinute();
                await f.trigger.dispatchDueJobs();
                if (enabled) await expectOneReceipt(f, original, document);
                else await outcomes(original, noDelivery);
            },
        );

        /** A first receipt prepared at its due time and held by quiet hours until `release`. */
        async function heldReceipt(enabled = true, earlier?: (f: Fixture) => Promise<unknown>) {
            const due = await dueReceipt(enabled, earlier);
            await configureQuietHold(due.f);
            await due.f.trigger.dispatchDueJobs();
            expect(await getOriginal(due.f.rule.id)).toMatchObject({ ...noRecovery, status: "pending", nextAttemptAt: release });
            const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: due.pending.id } });
            expect(draft).toMatchObject({ status: "pending", providerAcceptanceState: "prepared",
                variables: expect.objectContaining({ quietHoursDisposition: "DEFER" }) });
            return { ...due, draft };
        }

        async function releaseHold(f: Fixture) {
            jest.setSystemTime(release);
            await f.trigger.dispatchDueJobs();
        }

        const detach = (document: Contract) =>
            db.raw.eformsign_doc.update({ where: { id: document.id }, data: { clientId: null } });

        /** Final: ineligible_terminal with no wait, and the held draft ended with the job's reason. */
        async function expectReleaseFinal(f: Fixture, draftId: number, reason: string, cancelReason: string) {
            const final = { ...terminal, canceledAt: release, firstBlockedAt: release, recoveryReason: reason, cancelReason };
            expect(await db.raw.message_log.findUnique({ where: { id: draftId } })).toMatchObject({ errorMessage: cancelReason });
            await expectResendRefused(f, draftId, (await getOriginal(f.rule.id)).id);
            await expectFinal(f, final);
        }

        async function signWakeAndDispatch(f: Fixture, document: Contract) {
            await syncGeneration(document, "signed", true);
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, document.documentId);
            await f.trigger.dispatchDueJobs();
        }

        const withdrawSenderApproval = () =>
            db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: "pending" } });

        it("fails the draft of a held original canceled by the tick after the sender approval is withdrawn", async () => {
            const { f, pending, draft } = await heldReceipt();
            await withdrawSenderApproval();
            await releaseHold(f);
            expect(await getOriginal(f.rule.id)).toMatchObject({ id: pending.id, status: "canceled",
                cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
            await db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: "approved" } });
            await expectDraftEnded(f, draft.id, pending.id);
            await outcomes(await getOriginal(f.rule.id), noDelivery);
        });

        it("touches only the unstarted drafts of the jobs the sender cancel has just canceled", async () => {
            const { f, pending, draft } = await heldReceipt();
            const started = await startedAttempts(f, pending.id);
            // Another receipt job of the same client, still held after this tick.
            const later = await createMessageTriggerJob(db.raw, tracker, { ruleId: f.rule.id }, {
                branchId, clientId: f.client.id, templateKey: "SERVICE_END_NOTICE", scheduledFor: originalDue,
                nextAttemptAt: new Date(release.getTime() + 60 * 60_000),
            });
            const laterDraft = await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id,
                triggerJobId: later.id, providerAcceptanceState: "prepared" });
            const untouched = await logsById([...started, laterDraft]);
            await withdrawSenderApproval();
            await releaseHold(f);
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: later.id } }))
                .toMatchObject({ status: "pending" });
            expect(await db.raw.message_log.findUnique({ where: { id: draft.id } })).toMatchObject({
                status: "failed", errorMessage: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, nextRetryAt: null,
                variables: { supersededTriggerJobId: pending.id },
            });
            expect(await logsById([...started, laterDraft])).toEqual(untouched);
            expect(sendSms).not.toHaveBeenCalled();
        });

        /** Started and uncertain attempts of the held job and another job's draft, which no cancel may touch. */
        async function bystanderLogs(f: Fixture, jobId: string) {
            const later = await createMessageTriggerJob(db.raw, tracker, { ruleId: f.rule.id }, {
                branchId, clientId: f.client.id, templateKey: "SERVICE_END_NOTICE", scheduledFor: originalDue,
                nextAttemptAt: new Date(release.getTime() + 60 * 60_000),
            });
            return [...await startedAttempts(f, jobId), await createMessageLog(db.raw, tracker, { branchId,
                clientId: f.client.id, triggerJobId: later.id, providerAcceptanceState: "prepared" })];
        }

        it("fails only the unstarted draft of a held original canceled by staff", async () => {
            const { f, pending, draft } = await heldReceipt();
            const bystanders = await bystanderLogs(f, pending.id);
            const untouched = await logsById(bystanders);
            await f.trigger.cancelJobByUser(branchId, pending.id);
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: pending.id } }))
                .toMatchObject({ status: "canceled", canceledByUser: true });
            await expectDraftEnded(f, draft.id, pending.id);
            expect(await logsById(bystanders)).toEqual(untouched);
            expect(sendSms).not.toHaveBeenCalled();
        });

        it("leaves the draft of a staff-canceled job that is not an automatic receipt as it is", async () => {
            const f = await fixture();
            const job = await createMessageTriggerJob(db.raw, tracker, { ruleId: f.rule.id }, {
                branchId, clientId: f.client.id, templateKey: "SERVICE_INFO", scheduledFor: originalDue,
            });
            const draft = await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id,
                triggerJobId: job.id, providerAcceptanceState: "prepared" });
            const untouched = await logsById([draft]);
            await f.trigger.cancelJobByUser(branchId, job.id);
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: job.id } }))
                .toMatchObject({ status: "canceled", canceledByUser: true });
            expect(await logsById([draft])).toEqual(untouched);
        });

        it("leaves the draft of a staff-canceled manual receipt as it is", async () => {
            const f = await fixture();
            // The manual receipt rule is global, so an earlier manual send may have left it in place.
            const ruleId = "system:service_end_notice";
            if (!await db.raw.message_trigger_rule.findUnique({ where: { id: ruleId } })) {
                await createMessageTriggerRule(db.raw, tracker, { id: ruleId, templateKey: "SERVICE_END_NOTICE" });
            }
            const job = await createMessageTriggerJob(db.raw, tracker, { ruleId }, {
                branchId, clientId: f.client.id, templateKey: "SERVICE_END_NOTICE", scheduledFor: originalDue,
                dedupeKey: `${ruleId}:client:${f.client.id}:manual:${randomUUID()}`,
                payload: { receiptEformsignDocId: 1 },
            });
            const draft = await createMessageLog(db.raw, tracker, { branchId, clientId: f.client.id,
                triggerJobId: job.id, providerAcceptanceState: "prepared" });
            const untouched = await logsById([draft]);
            await f.trigger.cancelJobByUser(branchId, job.id);
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: job.id } }))
                .toMatchObject({ status: "canceled", canceledByUser: true });
            expect(await logsById([draft])).toEqual(untouched);
        });

        it("fails only the unstarted draft of a held original canceled for a protected earlier receipt", async () => {
            const { f, pending, draft } = await heldReceipt();
            const bystanders = await bystanderLogs(f, pending.id);
            const untouched = await logsById(bystanders);
            await createMessageTriggerJob(db.raw, tracker, { ruleId: f.rule.id }, {
                branchId, clientId: f.client.id, templateKey: "SERVICE_END_NOTICE", status: "canceled",
                canceledByUser: true, canceledAt: originalDue, scheduledFor: new Date(originalDue.getTime() - 86_400_000),
            });
            await releaseHold(f);
            expect(await db.raw.message_trigger_job.findUnique({ where: { id: pending.id } }))
                .toMatchObject({ status: "canceled", cancelReason: "receipt_recovery_not_proven" });
            await expectDraftEnded(f, draft.id, pending.id);
            expect(await logsById(bystanders)).toEqual(untouched);
            expect(sendSms).not.toHaveBeenCalled();
        });

        it("fails the draft of a held original canceled at its claim after the sender approval is withdrawn", async () => {
            const { f, pending, draft } = await heldReceipt();
            await withdrawSenderApproval();
            jest.setSystemTime(release);
            await f.trigger.dispatchPendingJobNow(pending.id, { expectedBranchId: branchId });
            expect(await getOriginal(f.rule.id)).toMatchObject({ id: pending.id, status: "canceled",
                cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
            await db.raw.branch.update({ where: { id: branchId }, data: { smsSenderApprovalStatus: "approved" } });
            await expectDraftEnded(f, draft.id, pending.id);
            expect(sendSms).not.toHaveBeenCalled();
        });

        it("waits for the unsigned replacement of a held receipt and sends once after its signature", async () => {
            const { f, document } = await heldReceipt();
            await voidContract(document);
            const replacement = await makeContract(f.client.id);
            await syncGeneration(replacement, "unsigned", false);
            await releaseHold(f);
            // The observed contract stays the prepared one.
            const { original } = await expectOrdinaryWaiting(f, document, "live_unsigned_contract", linkUnusable);
            nextMinute();
            await signWakeAndDispatch(f, replacement);
            await expectOneReceipt(f, original, replacement);
        });

        it.each(paired(["quiet hours", "occurrence hold"] as const))(
            "toggle %s refuses a staff resend of the %s draft of a receipt refused at its release", async (enabled, kind) => {
                const { f, document, pending } = await dueReceipt(enabled);
                const until = await holdDraft(f, kind);
                await voidContract(document);
                jest.setSystemTime(until);
                await f.trigger.dispatchDueJobs();
                const original = await getOriginal(f.rule.id);
                expect(original).toMatchObject({ id: pending.id, status: "canceled", cancelReason: skip("contract_voided"),
                    recoveryState: enabled ? "eligible" : "ineligible_terminal" });
                const draft = await db.raw.message_log.findFirstOrThrow({ where: { branchId, triggerJobId: original.id } });
                expect(draft).toMatchObject({ errorMessage: skip("contract_voided") });
                await expectResendRefused(f, draft.id, original.id);
                nextMinute();
                const replacement = await reissue(f);
                await f.trigger.wakeReceiptRecoveryForDocument(branchId, replacement.documentId);
                await f.trigger.dispatchDueJobs();
                if (enabled) await expectOneReceipt(f, original, replacement);
                else await outcomes(original, noDelivery);
            },
        );

        it.each([false, true])("toggle %s handles a held receipt whose PDF is missing at its release", async enabled => {
            const { f, document, draft } = await heldReceipt(enabled);
            const file = await db.raw.eformsign_doc_file.findFirstOrThrow({
                where: { eformsignDocId: document.id, fileType: "document" },
            });
            await db.raw.eformsign_doc_file.delete({ where: { id: file.id } });
            await releaseHold(f);
            if (!enabled) {
                await expectReleaseFinal(f, draft.id, "current_contract_pdf_pending", skip("pdf_unavailable"));
                return;
            }
            const { original } = await expectOrdinaryWaiting(f, document, "current_contract_pdf_pending", skip("pdf_unavailable"));
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await outcomes(original, noDelivery);
            await db.raw.eformsign_doc_file.create({ data: file });
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
        });

        it("never sends an older signed contract for a held receipt whose prepared contract is detached", async () => {
            let older!: Contract;
            const { f, document } = await heldReceipt(true, async prior => { older = await reissue(prior); });
            await detach(document);
            await releaseHold(f);
            const { original } = await expectOrdinaryWaiting(f, document, "missing_current_contract", linkUnusable);
            nextMinute();
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, older.documentId);
            await f.trigger.dispatchDueJobs();
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "eligible" });
            await outcomes(original, noDelivery);
        });

        it("keeps waiting when an older unsigned contract of a detached held receipt is then signed", async () => {
            let older!: Contract;
            const { f, document } = await heldReceipt(true, async prior => {
                older = await makeContract(prior.client.id);
                await syncGeneration(older, "unsigned", false);
            });
            await detach(document);
            await releaseHold(f);
            const { original } = await expectOrdinaryWaiting(f, document, "live_unsigned_contract", linkUnusable);
            nextMinute();
            await signWakeAndDispatch(f, older);
            expect(await getOriginal(f.rule.id)).toMatchObject({ recoveryState: "eligible" });
            await outcomes(original, noDelivery);
        });

        it("observes the prepared contract of a held receipt detached with none left", async () => {
            const { f, document } = await heldReceipt();
            await detach(document);
            await releaseHold(f);
            const { original } = await expectOrdinaryWaiting(f, document, "missing_current_contract", skip("no_contract_document"));
            const next = await reissue(f);
            nextMinute();
            await f.trigger.wakeReceiptRecoveryForDocument(branchId, next.documentId);
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, next);
        });

        it("sends the prepared contract once after a newer replacement is voided and then detached", async () => {
            const { f, document } = await heldReceipt();
            const newer = await reissue(f);
            await voidContract(newer);
            await releaseHold(f);
            const { original } = await expectOrdinaryWaiting(f, document, "missing_current_contract", skip("contract_voided"));
            await detach(newer);
            nextMinute();
            await f.trigger.dispatchDueJobs();
            await expectOneReceipt(f, original, document);
        });

        it.each(["self-pay client", "missing receipt image", "unreadable file at the release"] as const)(
            "stays final for a held receipt with a %s", async guard => {
                const { f, draft } = await heldReceipt();
                if (guard === "self-pay client") {
                    await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: false } });
                } else if (guard === "missing receipt image") {
                    f.storage.createSignedUrl.mockRejectedValueOnce(new FileStorageObjectNotFoundError("receipts/x.png", "signed-url"));
                } else {
                    jest.spyOn(f.mirror, "findFile").mockRejectedValueOnce(new Error("local read failed"));
                }
                await releaseHold(f);
                if (guard === "self-pay client") {
                    await db.raw.client.update({ where: { id: f.client.id }, data: { voucherClient: true } });
                }
                await expectReleaseFinal(f, draft.id, "receipt_recovery_not_proven", guard === "self-pay client"
                    ? skip("no_contract_document") : guard === "missing receipt image" ? linkUnusable : skip("pdf_unavailable"));
            });
    });

    it("upgrades populated record-link rows, verifies both CHECK arms and replays occurrence RLS", async () => {
        const url = new URL(process.env["DATABASE_URL"]!); // Guarded by createIntegrityPrisma in beforeAll.
        const databaseName = `receipt_upgrade_throwaway_${randomUUID().replaceAll("-", "")}`;
        const command = (database: URL, args: string[], input?: string) => spawnSync(
            "psql", ["-X", "-v", "ON_ERROR_STOP=1", "-q", database.href, ...args],
            { input, encoding: "utf8" },
        );
        const succeeded = (result: ReturnType<typeof command>) => {
            if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "psql failed");
        };
        succeeded(command(url, ["-c", `CREATE DATABASE ${databaseName}`]));
        const upgradeUrl = new URL(url);
        upgradeUrl.pathname = "/" + databaseName;
        const upgrade = new PrismaClient({ datasourceUrl: upgradeUrl.href });
        const oldName = "20261124000000_add_record_link_job_recovery";
        const newName = "20261124010000_add_receipt_job_recovery";
        const occurrenceName = "20261123010000_add_message_occurrence_claim";
        const migration = (name: string) => resolve("prisma/migrations", name, "migration.sql");
        const verifier = (name: string) => resolve("prisma/scripts", `verify-${name}.sql`);
        const apply = (...paths: string[]) => succeeded(command(upgradeUrl, paths.flatMap(path => ["-f", path])));
        const newVerifier = verifier("receipt-job-recovery");
        const oldVerifier = verifier("record-link-job-recovery");
        const checkName = "ck_message_trigger_job_record_link_recovery";
        const upgradeTracker = new RowTracker();

        try {
            const prefix = readdirSync(resolve("prisma/migrations"), { withFileTypes: true })
                .filter(entry => entry.isDirectory() && entry.name <= oldName)
                .map(entry => entry.name).sort();
            expect(prefix.at(-1)).toBe(oldName);
            apply(...prefix.map(migration), oldVerifier);

            const branch = await createBranch(upgrade, upgradeTracker);
            const client = await upgrade.client.create({
                data: { branchId: branch.id, name: `무결성 고객 ${randomUUID()}`, voucherClient: false },
                select: { id: true },
            });
            upgradeTracker.track("client", client.id);
            const receiptRule = await createMessageTriggerRule(upgrade, upgradeTracker, { branchId: branch.id,
                templateKey: "SERVICE_END_NOTICE", recipientType: "CLIENT", eventType: "SERVICE_END" });
            const recordRule = await upgrade.message_trigger_rule.upsert({ where: { id: "system:service_record_link" }, update: {},
                create: { id: "system:service_record_link", name: "기록지", eventType: "SERVICE_START", offsetType: "SAME_DAY",
                    templateKey: "SERVICE_RECORD_LINK", recipientType: "PRIMARY_EMPLOYEE" } });
            const ordinary = { branchId: branch.id, ruleId: receiptRule.id, clientId: client.id,
                recipientType: "CLIENT", templateKey: "SERVICE_END_NOTICE", scheduledFor: originalDue };
            const record = { branchId: branch.id, ruleId: recordRule.id, templateKey: "SERVICE_RECORD_LINK",
                recipientType: "PRIMARY_EMPLOYEE", scheduledFor: originalDue, recoveryReason: "record_link_pre_booking", recoveryEpoch: beforeDue };
            const receipt = { ...ordinary, recoveryReason: "live_unsigned_contract", recoveryEpoch: beforeDue };
            // These standalone and per-recipient columns were added after both historical migrations.
            const omit = { standaloneRequestId: true, standaloneIssuedTokenId: true, recipientEmployeeId: true } as const;
            const create = (data: Prisma.message_trigger_jobUncheckedCreateInput) => upgrade.message_trigger_job.create({ data, omit });
            const original = await create({ ...ordinary, dedupeKey: "ordinary" });
            const recordParent = await create({ ...record, dedupeKey: "record-parent", status: "canceled",
                firstBlockedAt: originalDue, recoveryState: "admitted", recoveryTransitionStatus: "active" });
            const recordChild = await create({ ...record, originalJobId: recordParent.id, dedupeKey: `record-retry:${recordParent.id}` });
            const receiptParentData = { ...receipt, id: randomUUID(), dedupeKey: "receipt-parent", status: "canceled",
                canceledAt: originalDue, firstBlockedAt: originalDue, recoveryState: "admitted" };

            await upgrade.$transaction(async tx => {
                await refusesSql(tx, Prisma.sql`INSERT INTO message_trigger_job (id, branch_id, client_id, rule_id, recipient_type,
                    template_key, dedupe_key, status, scheduled_for, updated_at, canceled_at, first_blocked_at, recovery_reason,
                    recovery_epoch, recovery_state) VALUES (${receiptParentData.id}, ${branch.id}::uuid, ${client.id},
                    ${receiptRule.id}, 'CLIENT', 'SERVICE_END_NOTICE', 'receipt-parent', 'canceled', ${originalDue},
                    ${originalDue}, ${originalDue}, ${originalDue}, 'live_unsigned_contract', ${beforeDue}, 'admitted')`,
                    "23514", checkName);
            });
            const rows = () => upgrade.message_trigger_job.findMany({
                where: { branchId: branch.id }, orderBy: { id: "asc" }, omit,
            });
            const before = await rows();
            expect(before).toHaveLength(3);
            expect(before).toEqual(expect.arrayContaining([original, recordParent, recordChild]));

            apply(migration(newName), newVerifier);
            expect(await rows()).toEqual(before);
            const receiptParent = await create(receiptParentData);
            const receiptChild = await create({ ...receipt, originalJobId: receiptParent.id, dedupeKey: `receipt-retry:${receiptParent.id}` });
            const upgraded = await rows();
            expect(upgraded).toHaveLength(5);
            apply(migration(oldName), oldVerifier, migration(newName), newVerifier);
            expect(await rows()).toEqual(upgraded);
            const structure = () => upgrade.$queryRaw<Array<{ conname: string; convalidated: boolean; definition: string }>>(Prisma.sql`
                SELECT conname, convalidated, pg_get_constraintdef(oid, false) AS definition
                FROM pg_constraint WHERE conrelid = 'public.message_trigger_job'::regclass
                  AND conname IN (${checkName}, 'message_trigger_job_original_job_id_fkey')`);
            expect(await structure()).toEqual(expect.arrayContaining([
                expect.objectContaining({ conname: checkName, convalidated: true }),
                { conname: "message_trigger_job_original_job_id_fkey", convalidated: true,
                    definition: "FOREIGN KEY (original_job_id) REFERENCES message_trigger_job(id)" },
            ]));
            expect(await upgrade.$queryRaw`SELECT indisunique, indisvalid, pg_get_indexdef(indexrelid, 1, false) AS column
                FROM pg_index WHERE indexrelid = 'public.uq_message_trigger_job_original_job_id'::regclass
                AND indrelid = 'public.message_trigger_job'::regclass AND indnkeyatts = 1`)
                .toEqual([{ indisunique: true, indisvalid: true, column: "original_job_id" }]);

            await upgrade.$transaction(async tx => {
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET first_blocked_at = now() WHERE id = ${receiptChild.id}`, "23514", checkName);
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET recovery_epoch = NULL WHERE id = ${receiptChild.id}`, "23514", checkName);
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET status = 'pending' WHERE id = ${receiptParent.id}`, "23514", checkName);
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET recovery_reason = 'record_link_pre_booking' WHERE id = ${receiptChild.id}`, "23514", checkName);
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET recovery_transition_status = NULL WHERE id = ${recordParent.id}`, "23514", checkName);
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET first_blocked_at = now() WHERE id = ${recordChild.id}`, "23514", checkName);
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET dedupe_key = 'receipt-retry:ordinary' WHERE id = ${original.id}`, "23514", checkName);
                // A second child with a distinct, CHECK-valid key isolates the original-job unique index.
                await refusesSql(tx, Prisma.sql`INSERT INTO message_trigger_job (branch_id, rule_id, recipient_type, template_key,
                    scheduled_for, updated_at, original_job_id, recovery_epoch, recovery_reason, dedupe_key)
                    VALUES (${branch.id}::uuid, ${recordRule.id}, 'PRIMARY_EMPLOYEE', 'SERVICE_RECORD_LINK', now(), now(),
                        ${receiptParent.id}, ${beforeDue}, 'record_link_pre_booking', ${`record-retry:${receiptParent.id}`})`,
                    "23505", "Key (original_job_id)=");
                const missing = randomUUID();
                await refusesSql(tx, Prisma.sql`UPDATE message_trigger_job SET original_job_id = ${missing}, dedupe_key = ${`receipt-retry:${missing}`}
                    WHERE id = ${receiptChild.id}`, "23503", "message_trigger_job_original_job_id_fkey");
            });

            const approvedPatch = readFileSync(migration(newName), "utf8");
            for (const predicate of [" AND recipient_type = 'PRIMARY_EMPLOYEE'", "recipient_type = 'CLIENT' AND "]) {
                const mutant = approvedPatch.replace(predicate, "");
                expect(mutant).not.toBe(approvedPatch);
                succeeded(command(upgradeUrl, ["-f", "-"], mutant));
                expect(await structure()).toEqual(expect.arrayContaining([expect.objectContaining({ conname: checkName, convalidated: true })]));
                const result = command(upgradeUrl, ["-f", newVerifier]);
                expect(result.status).toBe(3);
                expect(result.stderr).toContain("ERROR:  Receipt recovery CHECK definition mismatch");
                apply(migration(newName), newVerifier);
            }
            expect(await rows()).toEqual(upgraded);

            const occurrenceVerifier = verifier("message-occurrence-claim");
            apply(migration(occurrenceName), occurrenceVerifier, migration(occurrenceName), occurrenceVerifier);
            const acceptedLog = await createMessageLog(upgrade, upgradeTracker, { branchId: branch.id });
            const otherLog = await createMessageLog(upgrade, upgradeTracker, { branchId: branch.id });
            const claim = { branchId: branch.id, occurrenceKey: "a".repeat(64), templateKey: "SERVICE_END_NOTICE",
                lifecycleId: client.id, recipientKind: "client", recipientId: client.id };
            await upgrade.message_occurrence_claim.create({ data: claim });
            await upgrade.message_occurrence_manual_attempt.create({ data: { branchId: branch.id,
                occurrenceKey: claim.occurrenceKey, logId: acceptedLog.id, state: "accepted" } });
            await upgrade.$transaction(async tx => {
                // The role and its grants are transactional and removed when this savepoint rolls back.
                const reader = `occurrence_reader_${randomUUID().replaceAll("-", "")}`;
                await tx.$executeRaw`SAVEPOINT ledger_role`;
                try {
                    await tx.$executeRawUnsafe(`CREATE ROLE ${reader} NOSUPERUSER NOBYPASSRLS`);
                    await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${reader}`);
                    await tx.$executeRawUnsafe(`GRANT SELECT, INSERT ON message_occurrence_claim, message_occurrence_manual_attempt TO ${reader}`);
                    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${reader}`);
                    expect(await tx.message_occurrence_claim.count()).toBe(0);
                    expect(await tx.message_occurrence_manual_attempt.count()).toBe(0);
                    await refusesSql(tx, Prisma.sql`INSERT INTO message_occurrence_claim
                        (branch_id, occurrence_key, template_key, lifecycle_id, recipient_kind, recipient_id)
                        VALUES (${branch.id}::uuid, ${"b".repeat(64)}, 'SERVICE_END_NOTICE', ${client.id}, 'client', ${client.id})`,
                        "42501", "row-level security policy");
                    await refusesSql(tx, Prisma.sql`INSERT INTO message_occurrence_manual_attempt (branch_id, occurrence_key, log_id, state)
                        VALUES (${branch.id}::uuid, ${claim.occurrenceKey}, ${otherLog.id}, 'accepted')`, "42501", "row-level security policy");
                } finally {
                    await tx.$executeRaw`ROLLBACK TO SAVEPOINT ledger_role`;
                }
                expect(await tx.message_occurrence_claim.count({ where: { branchId: branch.id } })).toBe(1);
                expect(await tx.message_occurrence_manual_attempt.count({ where: { branchId: branch.id } })).toBe(1);
            });
        } finally {
            await upgrade.$disconnect();
            succeeded(command(url, ["-c", `DROP DATABASE ${databaseName}`]));
        }
    }, 60_000);

    async function refusesSql(tx: Prisma.TransactionClient, statement: Prisma.Sql, code: string, message: string) {
        await tx.$executeRaw`SAVEPOINT invalid_statement`;
        try {
            await expect(tx.$executeRaw(statement)).rejects.toMatchObject({ meta: { code, message: expect.stringContaining(message) } });
        } finally {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT invalid_statement`;
            await tx.$executeRaw`RELEASE SAVEPOINT invalid_statement`;
        }
    }
});
