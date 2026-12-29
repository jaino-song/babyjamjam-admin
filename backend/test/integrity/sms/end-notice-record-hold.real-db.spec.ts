import { SmsRetryService } from "application/services/sms-retry.service";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { AgentAutomationAuthorityService } from "application/agent/agent-automation-authority.service";
import { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { AgentAutomationDeliveryGateService } from "application/services/agent-automation-delivery-gate.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { AligoDefaultSenderPolicyService } from "application/services/aligo-default-sender-policy.service";
import { CanceledAutomationRetrySettingsService } from "application/services/canceled-automation-retry-settings.service";
import { ClientAutomationSourceReader } from "application/services/client-automation-source.reader";
import { ClientService } from "application/services/client.service";
import { MessageAutomationActivationService } from "application/services/message-automation-activation.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { MessageQuietHoursService } from "application/services/message-quiet-hours.service";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { MessageTemplateAutomationLockService } from "application/services/message-template-automation-lock.service";
import { MessageTriggerDeliveryService } from "application/services/message-trigger-delivery.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ReceiptLinkDeliveryEnricher } from "application/services/receipt-link-delivery-enricher.service";
import { ReceiptLinkIssueService } from "application/services/receipt-link-issue.service";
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
import { SYSTEM_TEMPLATE_REGISTRY, type SystemTemplateKey } from "domain/constants/system-template-registry";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { CanceledAutomationRetryRepository } from "infrastructure/database/repositories/canceled-automation-retry.repository";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { SbEformsignDocumentMirrorRepository } from "infrastructure/database/repositories/sb.eformsign-document-mirror.repository";
import { SbEformsignDocRepository } from "infrastructure/database/repositories/sb.eformsign-doc.repository";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { SbMessageTriggerRuleBranchOverrideRepository } from "infrastructure/database/repositories/sb.message-trigger-rule-branch-override.repository";
import { SbMessageTriggerRuleRepository } from "infrastructure/database/repositories/sb.message-trigger-rule.repository";
import { SbReceiptLinkTokenRepository } from "infrastructure/database/repositories/sb.receipt-link-token.repository";
import { SbSystemSettingRepository } from "infrastructure/database/repositories/sb.system-setting.repository";
import { SERVICE_RECORD_CASE_STATUS } from "application/services/service-record-lifecycle.service";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { appendClientRecordCompletionLatch } from "infrastructure/database/utils/client-service-record-completion-latch";
import { mirrorDetail } from "../contracts/contracts-fixture";
import { createBranch, createClient, createEformsignDoc, createMessageTriggerRule } from "../helpers/factories";
import { closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";

const pdf = Buffer.from("%PDF-1.7 synthetic private fixture");
const pdfDigest = createHash("sha256").update(pdf).digest("hex");
const dateChanged = "Service record dates changed";
const endDate = new Date("2026-12-10T00:00:00.000Z");
const dueAt = new Date("2026-12-10T01:00:00.000Z");
const completedAt = new Date("2026-12-14T03:00:00.000Z");

describeReal("automatic end notice held for an open service record on PostgreSQL", () => {
    let db: IntegrityPrisma;
    let tracker: RowTracker;
    let branchId: string;
    const sendSms = jest.fn(async (request: { receiver: string; message?: string }) => ({
        request: { ...request, msgType: "LMS", testModeYn: "N" },
        response: { result_code: 1, success_cnt: 1, error_cnt: 0, message: "accepted", msg_id: 42 },
    }));

    beforeAll(async () => {
        db = await createIntegrityPrisma();
    });

    beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "hrtime", "performance"] });
        jest.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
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
        // admin_audit_event is append-only (trigger admin_audit_event_append_only raises on DELETE) and has no FK:
        // the latch row stays behind, keyed by this run's unique branch and client ids, until the throwaway database is dropped.
        await tracker.cleanup(db.raw);
    });

    afterAll(async () => {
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

    async function fixture() {
        const client = await createClient(db.raw, tracker, { branchId, voucherClient: true, birthday: "19940510", smsAutomationEnabled: true,
            bookingConfirmedAt: new Date("2026-11-01T00:00:00.000Z"), startDate: new Date("2026-12-01"), endDate });
        const rule = await createMessageTriggerRule(db.raw, tracker, { branchId, eventType: "SERVICE_END", offsetType: "SAME_DAY",
            templateKey: "SERVICE_END_NOTICE", sendTime: "10:00", isActive: true });
        const document = await makeContract(client.id);
        await syncGeneration(document, "signed", true);
        return { ...worker(db), client, rule, document };
    }

    const openCase = (clientId: number) => db.raw.service_record_case.create({
        data: { branchId, clientId, status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS, startDate: new Date("2026-12-01"), endDate },
    });

    const jobsOf = (ruleId: string) => db.raw.message_trigger_job.findMany({ where: { branchId, ruleId }, orderBy: { createdAt: "asc" } });

    /**
     * What a completed record leaves behind, then the reconcile `dispatchCompletionMessages` runs. The case row carries the status
     * `recomputeInTransaction` writes for a complete case (READY_TO_FINALIZE with completedAt), the latch row is written by the real
     * `appendClientRecordCompletionLatch`, and the client row gets the COMPLETED status `applyClientServiceRecordCompletion` stores
     * (its end date is already the last service date here, so it stays).
     */
    async function complete(f: Awaited<ReturnType<typeof fixture>>) {
        jest.setSystemTime(completedAt);
        await db.raw.service_record_case.updateMany({ where: { branchId, clientId: f.client.id },
            data: { status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE, completedAt } });
        await db.raw.$transaction(async tx => {
            await appendClientRecordCompletionLatch(tx, { branchId, clientId: f.client.id }, endDate, endDate, completedAt, completedAt);
            expect((await tx.client.updateMany({ where: { id: f.client.id, branchId, deletedAt: null, endDate },
                data: { serviceStatus: SERVICE_STATUS.COMPLETED } })).count).toBe(1);
        });
        await f.trigger.reconcileServiceRecordDateRules(branchId, f.client.id, {
            startDate: false, endDate: true, scheduleIds: [], recordCompletion: true,
        });
    }

    it("builds no job for a client whose record is open", async () => {
        const f = await fixture();
        await openCase(f.client.id);

        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);

        expect(await jobsOf(f.rule.id)).toEqual([]);
    });

    it("cancels the due job of a client whose record opened after the job was built, then sends exactly one notice at completion", async () => {
        const f = await fixture();
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        const [built] = await jobsOf(f.rule.id);
        expect(built).toMatchObject({ status: "pending", scheduledFor: dueAt });
        await openCase(f.client.id);

        // The end date arrives while the record is still open.
        jest.setSystemTime(dueAt);
        await f.trigger.dispatchDueJobs();

        const [held] = await jobsOf(f.rule.id);
        expect(held).toMatchObject({ id: built!.id, status: "canceled", cancelReason: dateChanged, claimToken: null, nextAttemptAt: null,
            firstBlockedAt: null, recoveryReason: null, recoveryState: null, recoveryEpoch: null, canceledByUser: false });
        expect(sendSms).not.toHaveBeenCalled();
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        expect(await jobsOf(f.rule.id)).toHaveLength(1);

        await complete(f);

        const rows = await jobsOf(f.rule.id);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ id: built!.id, status: "canceled", cancelReason: dateChanged });
        expect(rows[1]).toMatchObject({ status: "sent", scheduledFor: completedAt, originalJobId: null });
        expect(rows.filter(row => row.cancelReason === "receipt_recovery_not_proven")).toEqual([]);
        expect(sendSms).toHaveBeenCalledTimes(1);
        await f.trigger.syncClientRulesForClient(branchId, f.client.id, false);
        await f.trigger.dispatchDueJobs();
        expect(await jobsOf(f.rule.id)).toHaveLength(2);
        expect(sendSms).toHaveBeenCalledTimes(1);
    });
});
