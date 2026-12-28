import { OutboundRecipientBlockedError } from "infrastructure/config/outbound-recipient-policy";
import { buildSmsProviderAcceptanceFingerprint, SmsOccurrenceBlockedError, SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { OPTIONAL_DEPS_METADATA } from "@nestjs/common/constants";
import { SCHEDULE_CRON_OPTIONS } from "@nestjs/schedule/dist/schedule.constants";
import { SystemSettingService } from "application/services/system-setting.service";
import { SmsTriggerDeliveryService } from "application/services/sms-trigger-delivery.service";
import type { AutomaticRetryRulePolicy } from "application/services/message-automation-activation.service";
import { MessageRetrySchedulerService } from "application/services/message-retry-scheduler.service";
import { SmsCarrierCheckService } from "application/services/sms-carrier-check.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { defaultMessageAutomationPolicy } from "domain/entities/system-setting.entity";
import { messageQuietHoldVariables, publicMessageVariables, type MessageQuietHoursDecision, type MessageQuietHold } from "domain/message-policy-evaluator";
import { createLegacyAutomationDeliveryGate } from "../fixtures/legacy-automation-delivery-gate";
import { ConflictException, ForbiddenException, Logger, NotFoundException } from "@nestjs/common";
import { AligoService } from "application/services/aligo.service";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { SmsRetryApprovalUnavailableError, SmsRetryService } from "application/services/sms-retry.service";
import { SmsAutomationSafeguardService } from "application/services/sms-automation-safeguard.service";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { IMessageLogRepository } from "domain/repositories/message-log.repository.interface";
import { MANUAL_SMS_RULE_PREFIX, MessageTriggerEventType, MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { createAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import { agentAutomationConcreteJobDigest } from "application/services/agent-automation-job-binding";
import { buildAutomationRetrySealVariables, readAutomationRetrySeal } from "application/services/automation-retry-seal";
import { SERVICE_RECORD_LINK_PRE_BOOKING_REASON, SERVICE_RECORD_LINK_RESCHEDULED_REASON, SERVICE_RECORD_LINK_RULE_ID, SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY } from "domain/constants/service-record-link-message";
import { SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY } from "domain/constants/service-end-notice-message";

import type { Request, Response } from "express";
import { mapHttpProblem } from "infrastructure/filters/problem-response";

const mapRetryProblem = (error: unknown) => mapHttpProblem(error, { method: "POST" } as Request, { locals: {} } as Response);

async function expectApprovalUnavailable(result: Promise<unknown>, cause: unknown) {
    const error = await result.catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(SmsRetryApprovalUnavailableError);
    expect((error as SmsRetryApprovalUnavailableError).cause).toBe(cause);
    expect(mapRetryProblem(error)).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", status: 503 });
}

const CLIENT_PHONE_CHANGED_RETRY_REASON = "고객 전화번호가 변경되어 이전 번호로 자동 재발송하지 않았습니다";

describe("SmsRetryService", () => {
    const createMockLogRepository = () => ({
        startRetryAttempt: jest.fn(),
        findByIdInBranch: jest.fn(),
        findRetryFamilyInBranch: jest.fn().mockResolvedValue([]),
        hasNewerServiceRecordSmsInBranch: jest.fn().mockResolvedValue(false),
        update: jest.fn(),
        transitionQuietRetry: jest.fn(),
        findServiceRecordLinkClientState: jest.fn().mockResolvedValue(null),
    });
    const createMockAligoService = () => ({
        sendSms: jest.fn(),
    });
    const createMockMessageSenderApprovalService = () => ({
        ensureApproved: jest.fn().mockResolvedValue(undefined),
    });
    const createSmsRetryLog = (templateKey = "client_greeting_sms", id = 77) =>
        MessageLogEntity.reconstitute(
            id,
            "11111111-1111-1111-1111-111111111111",
            "aligo_sms",
            templateKey,
            null,
            "01012345678",
            7,
            "안녕하세요 김지니 산모님",
            {
                automationKey: "CLIENT_GREETING_SMS",
                systemTemplateKey: "GREETING",
                recipientName: "김지니",
                title: "인사 메시지",
                triggerType: "client_created",
                msgType: "AUTO",
                senderPhone: "0212345678",
                retrySafety: "provider-rejected",
            },
            "failed",
            null,
            "등록되지 않은 IP 입니다.",
            1,
            new Date("2026-06-05T09:20:00.000Z"),
            new Date("2026-06-05T10:20:00.000Z"),
            new Date("2026-06-05T09:20:00.000Z"),
            new Date("2026-06-05T09:20:00.000Z"),
        );
    const persistRetryAttempt = (_source: MessageLogEntity, draft: MessageLogEntity) => ({
        kind: "started" as const,
        log: MessageLogEntity.reconstitute(
            78,
            draft.branchId,
            draft.provider,
            draft.templateKey,
            draft.triggerJobId,
            draft.receiver,
            draft.clientId,
            draft.messageBody,
            draft.variables,
            draft.status,
            draft.aligoMid,
            draft.errorMessage,
            draft.attempts,
            draft.lastAttemptAt,
            draft.nextRetryAt,
            draft.createdAt,
            draft.updatedAt,
            draft.recipientName,
            draft.recipientPhone,
            draft.providerAcceptanceKey,
            draft.providerAcceptanceFingerprint,
            draft.providerAcceptanceState,
        ),
    });

    let service: SmsRetryService;
    let logRepository: ReturnType<typeof createMockLogRepository>;
    let aligoService: ReturnType<typeof createMockAligoService>;
    let messageSenderApprovalService: ReturnType<typeof createMockMessageSenderApprovalService>;
    let nowSpy: jest.SpyInstance<number, []>;
    const acceptance = { beginProviderCall: async (log: MessageLogEntity, tx?: never) => {
        log.markProviderCallStarted(new Date(Date.now()));
        if (tx) await logRepository.update(log, tx);
        return log;
    } } as unknown as SmsProviderAcceptanceService;

    beforeEach(() => {
        logRepository = createMockLogRepository();
        aligoService = createMockAligoService();
        messageSenderApprovalService = createMockMessageSenderApprovalService();
        logRepository.startRetryAttempt.mockImplementation(persistRetryAttempt);
        service = new SmsRetryService(
            logRepository as unknown as IMessageLogRepository,
            aligoService as unknown as AligoService,
            messageSenderApprovalService as unknown as MessageSenderApprovalService,acceptance, undefined, undefined, undefined, undefined, undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
        );
        nowSpy = jest.spyOn(Date, "now");
        nowSpy.mockReturnValue(0);
    });

    afterEach(() => {
        nowSpy.mockRestore();
        jest.clearAllMocks();
    });

    it("returns the original retry without side effects when the scheduler lease is already lost", async () => {
        const source = createSmsRetryLog();
        source.nextRetryAt = new Date(Date.now());
        const before = structuredClone(source);
        logRepository.startRetryAttempt.mockResolvedValueOnce({ kind: "lost" });

        const result = await service.retry(source, "automatic", () => false);

        expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
        expect(result).toBe(source);
        expect(source).toEqual(before);
        expect(messageSenderApprovalService.ensureApproved).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it("copies original mixed batch bindings unchanged into a manual retry attempt", async () => {
        const source = createSmsRetryLog("manual_sms");
        source.clientId = null;
        source.receiver = "01012345678,01088889999";
        const snapshot = JSON.stringify({ version: 1, branchId: source.branchId, recipients: [
            { kind: "CLIENT", id: 7, phone: "01012345678" }, { kind: "CAREGIVER", id: 12, phone: "01088889999" },
        ] });
        source.variables = { triggerType: "immediate", manualRecipientBindings: snapshot, retrySafety: "manual-provider-rejected" };
        aligoService.sendSms.mockResolvedValue({ request: { receiver: source.receiver },
            response: { result_code: -101, message: "rejected", success_cnt: 0, error_cnt: 2 } });
        const result = await service.retry(source, "manual");
        expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
        expect(logRepository.startRetryAttempt.mock.calls[0]![1].variables["manualRecipientBindings"]).toBe(snapshot);
        expect(result!.variables["manualRecipientBindings"]).toBe(snapshot);
        expect(source.variables["manualRecipientBindings"]).toBe(snapshot);
        expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
    });

    it("excludes recipient bindings from the shared public history variables without changing template fields", () => {
        const variables = { recipientName: "합성 고객", title: "안내", optionalTemplateValue: null,
            manualRecipientBindings: JSON.stringify({ version: 1, branchId: "branch-a", recipients: [{ kind: "CLIENT", id: 7, phone: "01012345678" }] }),
            quietHoursDisposition: "DEFER", quietHoursReleaseAt: "2026-11-03T23:00:00.000Z",
            quietHoursOriginalScheduledFor: "2026-11-03T13:00:00.000Z", quietHoursPolicyRevision: "private-revision", quietHoursReason: "message_quiet_hours:DEFER",
            manualQueueMode: "internal", manualQueueSenderIdentity: "private-sender", retryInvocation: "manual", retrySenderIdentity: "private-retry-sender" };
        const before = structuredClone(variables);

        expect(publicMessageVariables(variables)).toEqual({ recipientName: "합성 고객", title: "안내", optionalTemplateValue: null });
        expect(variables).toEqual(before);
    });

    it("projects a newly deferred public retry while retaining internal binding and hold provenance", async () => {
        const source = createSmsRetryLog("manual_sms");
        const snapshot = JSON.stringify({ version: 1, branchId: source.branchId,
            recipients: [{ kind: "CLIENT", id: 7, phone: source.receiver }] });
        const releaseAt = new Date("2026-11-03T23:00:00.000Z");
        nowSpy.mockReturnValue(Date.parse("2026-11-03T13:00:00.000Z"));
        source.providerAcceptanceState = "rejected";
        source.variables = { recipientName: "합성 고객", title: "안내", triggerType: "immediate", msgType: "LMS",
            retrySafety: "provider-rejected", manualRecipientBindings: snapshot,
            quietHoursDisposition: "DEFER", quietHoursReleaseAt: releaseAt.toISOString(),
            quietHoursOriginalScheduledFor: "2026-11-03T12:00:00.000Z", quietHoursPolicyRevision: "private-revision", quietHoursReason: "message_quiet_hours:DEFER" };
        const sourceBefore = structuredClone(source);
        const transaction = { client: { findMany: jest.fn(async () => [{ id: 7, phone: source.receiver }]) },
            employee: { findMany: jest.fn(async () => []) } };
        let storedRetry: MessageLogEntity | undefined;
        logRepository.findByIdInBranch.mockImplementation(async (_branch: string, id: number) => id === source.id ? source : storedRetry);
        logRepository.startRetryAttempt.mockImplementation(async (_source: MessageLogEntity, draft: MessageLogEntity) => {
            storedRetry = Object.assign(createSmsRetryLog("manual_sms", 78), draft, { id: 78 });
            return { kind: "started", log: storedRetry };
        });
        logRepository.transitionQuietRetry.mockImplementation(async (log: MessageLogEntity, hold: MessageQuietHold, cancel: boolean,
            tx: typeof transaction, reason: unknown, invocation: string, senderIdentity: string) => {
            expect(tx).toBe(transaction); expect(cancel).toBe(false); expect(reason).toBeUndefined();
            expect(log).toBe(storedRetry);
            // The repository updates persistence, not the caller's entity.
            storedRetry = Object.assign(createSmsRetryLog("manual_sms", log.id), log, { nextRetryAt: hold.releaseAt,
                variables: { ...log.variables, quietHoursDisposition: "DEFER", quietHoursReleaseAt: hold.releaseAt.toISOString(),
                    quietHoursOriginalScheduledFor: hold.originalScheduledFor.toISOString(), quietHoursPolicyRevision: hold.policyRevision,
                    quietHoursReason: hold.reason, retrySafety: "quiet-deferred", retryInvocation: invocation, retrySenderIdentity: senderIdentity } });
        });
        Object.assign(service, { quietHours: { runAdmission: async (_branch: string, _receiver: string,
            work: (decision: MessageQuietHoursDecision, tx: typeof transaction, revision: string) => Promise<unknown>) =>
            work({ action: "DEFER", reevaluateAt: releaseAt }, transaction, "private-revision") },
            defaultSender: { read: () => ({ availability: "available", identityDigest: "private-sender" }) } });

        const result = await service.retryById(source.branchId!, source.id);

        expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
        expect(logRepository.transitionQuietRetry).toHaveBeenCalledTimes(1);
        expect(result).toBeInstanceOf(MessageLogEntity);
        expect(Object.getPrototypeOf(result)).toBe(Object.getPrototypeOf(storedRetry));
        expect(result).not.toBe(storedRetry);
        expect(result.variables).toEqual({ recipientName: "합성 고객", title: "안내", triggerType: "immediate", msgType: "LMS",
            retrySafety: "quiet-deferred", retryOfLogId: "77", retryAttempt: "2" });
        expect(result).toMatchObject({ id: 78, status: "pending", attempts: 1, nextRetryAt: releaseAt,
            providerAcceptanceState: "prepared", providerCallStartedAt: null });
        expect(result).toEqual(expect.objectContaining({ ...storedRetry, variables: result.variables }));
        expect(result.canRetry()).toBe(true);
        expect(source).toEqual(sourceBefore);
        expect(storedRetry?.variables).toMatchObject({ manualRecipientBindings: snapshot, quietHoursDisposition: "DEFER",
            quietHoursReleaseAt: "2026-11-03T23:00:00.000Z", quietHoursOriginalScheduledFor: "2026-11-03T12:00:00.000Z",
            quietHoursPolicyRevision: "private-revision", quietHoursReason: "message_quiet_hours:DEFER",
            retryInvocation: "manual", retrySenderIdentity: "private-sender" });
        if (!storedRetry) throw new Error("Expected a persisted deferred retry");
        const heldVariables = structuredClone(storedRetry.variables);
        expect(await service.retry(storedRetry, "automatic")).toBe(storedRetry);
        expect(storedRetry.variables).toEqual(heldVariables);
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
    });

    it.each([["retained", true], ["lost", false]] as const)(
        "checks a due quiet retry with the scheduler lease %s during the final recipient read", async (_state, leaseAfterRead) => {
            const source = createSmsRetryLog("manual_sms");
            source.providerAcceptanceState = "rejected";
            const releaseAt = new Date("2026-11-03T23:00:00.000Z");
            nowSpy.mockReturnValue(releaseAt.getTime());
            const hold = messageQuietHoldVariables({
                releaseAt,
                originalScheduledFor: new Date("2026-11-03T12:00:00.000Z"),
                policyRevision: "private-revision",
                reason: "message_quiet_hours:DEFER",
            });
            const retry = Object.assign(createSmsRetryLog("manual_sms", 78), {
                status: "pending",
                nextRetryAt: releaseAt,
                providerAcceptanceKey: "quiet-retry-key",
                providerAcceptanceFingerprint: "quiet-retry-fingerprint",
                providerAcceptanceState: "prepared",
                variables: { ...source.variables, ...hold, retryOfLogId: String(source.id),
                    retryInvocation: "manual", retrySenderIdentity: "private-sender", retrySafety: "quiet-deferred" },
            });
            let leaseHeld = true;
            const owner = { phone: source.receiver };
            const findOwner = jest.fn().mockResolvedValueOnce(owner).mockImplementationOnce(async () => {
                leaseHeld = leaseAfterRead;
                return owner;
            });
            const transaction = {
                client: { findFirst: findOwner },
                system_setting: { findUnique: jest.fn().mockResolvedValue({ value: "false" }) },
            };
            const beginProviderCall = jest.fn(acceptance.beginProviderCall);
            logRepository.findByIdInBranch.mockImplementation(async (_branch: string, id: number) => id === source.id ? source : retry);
            aligoService.sendSms.mockResolvedValue({ request: { receiver: source.receiver },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0 } });
            Object.assign(service, {
                acceptanceService: { beginProviderCall },
                quietHours: { runAdmission: async (_branch: string, _receiver: string,
                    work: (decision: MessageQuietHoursDecision, tx: typeof transaction) => Promise<unknown>) =>
                    work({ action: "ALLOW", reevaluateAt: null }, transaction) },
                defaultSender: { read: () => ({ availability: "available", identityDigest: "private-sender" }) },
            });

            const result = await service.retry(retry, "automatic", () => leaseHeld);

            expect(findOwner).toHaveBeenCalledTimes(2);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(beginProviderCall).toHaveBeenCalledTimes(leaseAfterRead ? 1 : 0);
            expect(aligoService.sendSms).toHaveBeenCalledTimes(leaseAfterRead ? 1 : 0);
            if (leaseAfterRead) {
                expect(result).toMatchObject({ id: retry.id, status: "sent", providerAcceptanceState: "accepted", attempts: 2 });
            } else {
                expect(result).toMatchObject({ id: retry.id, status: "pending", providerAcceptanceState: "prepared",
                    providerCallStartedAt: null, attempts: 1, nextRetryAt: releaseAt });
                expect(logRepository.update).not.toHaveBeenCalled();
                expect(logRepository.transitionQuietRetry).not.toHaveBeenCalled();
            }
        },
    );

    it.each([undefined, "invalid-json", "null", JSON.stringify({ version: 2, recipients: [] })])(
        "rejects a quiet batch with missing/malformed provenance before creating any retry (%s)", async snapshot => {
            const source = createSmsRetryLog("manual_sms");
            source.clientId = null; source.receiver = "01012345678,01088889999";
            source.variables = { triggerType: "immediate", retrySafety: "manual-provider-rejected",
                ...(snapshot === undefined ? {} : { manualRecipientBindings: snapshot }) };
            logRepository.findByIdInBranch.mockResolvedValue(source);
            const before = structuredClone(source);
            Object.assign(service, { quietHours: { runAdmission: async (_branch: string, _receiver: string,
                work: (decision: unknown, tx: unknown, revision: string) => Promise<unknown>) =>
                work({ action: "DEFER", reevaluateAt: new Date(60_000) }, {}, "revision") } });
            await expect(service.retry(source, "manual")).rejects.toMatchObject({ response: { code: "REQUEST_CONFLICT" } });
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(source).toEqual(before);
        });

    describe("a draft retired before anything was sent", () => {
        const retiredLog = (state: "prepared" | "rejected") => {
            const source = createSmsRetryLog();
            source.providerAcceptanceState = state;
            source.variables = { ...source.variables, supersededTriggerJobId: "retired-job-id" };
            return source;
        };

        it("refuses a manual resend without writes or a provider call", async () => {
            const source = retiredLog("prepared");
            logRepository.findByIdInBranch.mockResolvedValue(source);

            await expect(service.retryById(source.branchId!, source.id)).rejects.toMatchObject({ status: 409 });

            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each(["prepared without the marker", "rejected with the marker"] as const)(
            "does not refuse a log that is %s", async kind => {
                const source = retiredLog(kind === "prepared without the marker" ? "prepared" : "rejected");
                if (kind === "prepared without the marker") delete source.variables["supersededTriggerJobId"];
                logRepository.findByIdInBranch.mockResolvedValue(source);
                const retry = jest.spyOn(service, "retry").mockResolvedValue(source);

                await service.retryById(source.branchId!, source.id);

                expect(retry).toHaveBeenCalledWith(source, "manual");
            },
        );
    });

    describe("manual retry duplicate guards", () => {
        it("returns 409 without sending when transactional family admission loses after the fast-path read", async () => {
            const source = createSmsRetryLog();
            logRepository.findByIdInBranch.mockResolvedValue(source);
            logRepository.findRetryFamilyInBranch.mockResolvedValue([source]);
            logRepository.startRetryAttempt.mockResolvedValueOnce({ kind: "lost" });

            await expect(service.retryById(source.branchId!, source.id)).rejects.toMatchObject({ status: 409 });
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        const expectConflict = async (source: MessageLogEntity) => {
            logRepository.findByIdInBranch.mockResolvedValue(source);
            await expect(service.retryById(source.branchId!, source.id)).rejects.toMatchObject({
                status: 409, response: { code: "REQUEST_CONFLICT" },
            });
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        };

        it.each([SERVICE_RECORD_LINK_RESCHEDULED_REASON, SERVICE_RECORD_LINK_PRE_BOOKING_REASON])("refuses a superseded source: %s", async (reason) => {
            const source = createSmsRetryLog();
            source.markRetrySuperseded(reason);
            await expectConflict(source);
        });

        it.each([
            ["sent child", "sent", {}, null],
            ["pending child", "pending", {}, null],
            ["partial child", "failed", { retrySafety: "partial" }, null],
            ["uncertain child", "failed", { retrySafety: "uncertain" }, null],
            ["started child", "failed", {}, "started"],
            ["provider-uncertain child", "failed", {}, "uncertain"],
            ["reconciled child", "failed", {}, "reconciled_delivered"],
        ] as const)("refuses a family with a %s", async (_name, status, variables, acceptance) => {
            const source = createSmsRetryLog();
            const child = createSmsRetryLog(undefined, 78);
            child.status = status;
            child.variables = { ...child.variables, ...variables, retryOfLogId: String(source.id) };
            if (acceptance) child.providerAcceptanceState = acceptance;
            logRepository.findRetryFamilyInBranch.mockResolvedValue([child]);
            await expectConflict(source);
            expect(logRepository.findRetryFamilyInBranch).toHaveBeenCalledWith(source.branchId, source.id);
        });

        it.each(["sent grandchild", "sent sibling"])("refuses a %s even when the immediate child failed", async (kind) => {
            const source = createSmsRetryLog();
            if (kind === "sent sibling") source.variables["retryOfLogId"] = "76";
            const failed = createSmsRetryLog(undefined, 78);
            failed.variables["retryOfLogId"] = String(source.id);
            const sent = createSmsRetryLog(undefined, 79);
            sent.variables["retryOfLogId"] = kind === "sent sibling" ? "76" : "78";
            sent.markSent();
            logRepository.findRetryFamilyInBranch.mockResolvedValue([failed, sent]);
            await expectConflict(source);
        });

        it("refuses an exhausted link log with a newer non-failed link send", async () => {
            const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
            source.nextRetryAt = null;
            logRepository.hasNewerServiceRecordSmsInBranch.mockResolvedValue(true);
            await expectConflict(source);
            expect(logRepository.hasNewerServiceRecordSmsInBranch).toHaveBeenCalledWith(source.branchId, source);
        });

        it.each(["no children", "failed children", "reconciled failure child", "later failed link", "reset without resend", "non-link"])("allows %s", async (kind) => {
            const source = createSmsRetryLog(kind === "later failed link" ? SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY : undefined);
            source.nextRetryAt = null;
            if (kind === "reset without resend") source.errorMessage = "Service record link reset without resend";
            if (kind === "failed children" || kind === "reconciled failure child") {
                const child = createSmsRetryLog(undefined, 78);
                child.variables["retryOfLogId"] = String(source.id);
                if (kind === "reconciled failure child") child.providerAcceptanceState = "reconciled_not_delivered";
                logRepository.findRetryFamilyInBranch.mockResolvedValue([source, child]);
            }
            if (kind === "non-link") logRepository.hasNewerServiceRecordSmsInBranch.mockResolvedValue(true);
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue({
                request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            });
            await expect(service.retryById(source.branchId!, source.id)).resolves.toMatchObject({ status: "sent" });
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            expect(source.status).toBe("failed");
            if (kind === "non-link") expect(logRepository.hasNewerServiceRecordSmsInBranch).not.toHaveBeenCalled();
        });

        it("does not apply the manual duplicate lookups to automatic retry", async () => {
            const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
            const sent = createSmsRetryLog(undefined, 79);
            sent.markSent();
            logRepository.findRetryFamilyInBranch.mockResolvedValue([sent]);
            logRepository.hasNewerServiceRecordSmsInBranch.mockResolvedValue(true);
            aligoService.sendSms.mockResolvedValue({
                request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            });
            await expect(service.retry(source, "automatic")).resolves.toMatchObject({ status: "sent" });
            expect(logRepository.findRetryFamilyInBranch).not.toHaveBeenCalled();
            expect(logRepository.hasNewerServiceRecordSmsInBranch).not.toHaveBeenCalled();
        });
    });

    describe("service-record link client status", () => {
        const states = [
            { serviceStatus: "pre_booking", startDate: new Date("2099-06-01"), endDate: new Date("2099-06-30") },
            { serviceStatus: "waiting", startDate: new Date("2099-06-01"), endDate: null },
        ];
        const createJobRepository = (result = true) => ({
            cancelFailedServiceRecordLinkJobForPreBooking: jest.fn().mockResolvedValue(result),
        });
        const createActivationHarness = (sourceLog: MessageLogEntity, jobRepository?: unknown) => {
            sourceLog.triggerJobId = "job-link";
            // No seal: legacy authority permits retry; activation really runs the callback.
            const findUnique = jest.fn().mockResolvedValue({
                id: sourceLog.triggerJobId, branchId: sourceLog.branchId, dedupeKey: "job-link", payload: {},
            });
            const transaction = { message_trigger_job: { findUnique } };
            const activation = {
                runAutomaticRetryIfEnabled: jest.fn().mockImplementation(async (_branch, _job, work) => ({
                    allowed: true, applies: true, value: await work(transaction),
                })),
            };
            service = new SmsRetryService(
                logRepository as unknown as IMessageLogRepository,
                aligoService as unknown as AligoService,
                messageSenderApprovalService as unknown as MessageSenderApprovalService,
                acceptance,
                activation as never,
                undefined,
                undefined,
                jobRepository as never,undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
            );
            return { activation, findUnique };
        };
        it.each(states)("supersedes automatic retry before activation for effective pre_booking: %j", async (state) => {
            const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
            const { activation, findUnique } = createActivationHarness(source);
            logRepository.findServiceRecordLinkClientState.mockResolvedValue(state);

            await expect(service.retry(source, "automatic")).resolves.toBe(source);

            expect(logRepository.findServiceRecordLinkClientState).toHaveBeenCalledWith(source);
            expect(activation.runAutomaticRetryIfEnabled).not.toHaveBeenCalled();
            expect(findUnique).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(logRepository.update).toHaveBeenCalledTimes(1);
            expect(logRepository.update).toHaveBeenCalledWith(source);
            expect(source.errorMessage).toBe(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            expect(source.nextRetryAt).toBeNull();
        });
        describe("failed link job when the automatic retry is superseded for pre_booking", () => {
            const preBooking = states[0];
            it("cancels the failed link job in the log's branch before superseding the log, and sends nothing", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const jobRepository = createJobRepository();
                const { activation } = createActivationHarness(source, jobRepository);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(preBooking);

                await expect(service.retry(source, "automatic")).resolves.toBe(source);

                expect(jobRepository.cancelFailedServiceRecordLinkJobForPreBooking).toHaveBeenCalledTimes(1);
                expect(jobRepository.cancelFailedServiceRecordLinkJobForPreBooking).toHaveBeenCalledWith("job-link", source.branchId);
                const [cancelOrder] = jobRepository.cancelFailedServiceRecordLinkJobForPreBooking.mock.invocationCallOrder;
                const [updateOrder] = logRepository.update.mock.invocationCallOrder;
                expect(cancelOrder).toBeLessThan(updateOrder!);
                expect(logRepository.update).toHaveBeenCalledWith(source);
                expect(source.errorMessage).toBe(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
                expect(activation.runAutomaticRetryIfEnabled).not.toHaveBeenCalled();
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            });
            it("stays log-only when the log has no trigger job", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const jobRepository = createJobRepository();
                createActivationHarness(source, jobRepository);
                source.triggerJobId = null;
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(preBooking);

                await expect(service.retry(source, "automatic")).resolves.toBe(source);

                expect(jobRepository.cancelFailedServiceRecordLinkJobForPreBooking).not.toHaveBeenCalled();
                expect(logRepository.update).toHaveBeenCalledTimes(1);
                expect(source.errorMessage).toBe(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            });
            it("stays log-only when the service has no job repository", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                createActivationHarness(source);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(preBooking);

                await expect(service.retry(source, "automatic")).resolves.toBe(source);

                expect(logRepository.update).toHaveBeenCalledTimes(1);
                expect(source.errorMessage).toBe(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            });
            it("still supersedes the log when the job is no longer failed (repository returns false)", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const jobRepository = createJobRepository(false);
                createActivationHarness(source, jobRepository);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(preBooking);

                await expect(service.retry(source, "automatic")).resolves.toBe(source);

                expect(jobRepository.cancelFailedServiceRecordLinkJobForPreBooking).toHaveBeenCalledTimes(1);
                expect(logRepository.update).toHaveBeenCalledWith(source);
                expect(source.errorMessage).toBe(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            });
            it("propagates a job write failure without superseding the log or sending", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const jobRepository = createJobRepository();
                jobRepository.cancelFailedServiceRecordLinkJobForPreBooking.mockRejectedValue(new Error("db down"));
                createActivationHarness(source, jobRepository);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(preBooking);

                await expect(service.retry(source, "automatic")).rejects.toThrow("db down");

                expect(logRepository.update).not.toHaveBeenCalled();
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
                expect(source.errorMessage).not.toBe(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            });
            it("does not touch the job on a manual retry refused for pre_booking", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const jobRepository = createJobRepository();
                createActivationHarness(source, jobRepository);
                logRepository.findByIdInBranch.mockResolvedValue(source);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(preBooking);

                await expect(service.retryById(source.branchId!, source.id)).rejects.toMatchObject({ status: 400 });

                expect(jobRepository.cancelFailedServiceRecordLinkJobForPreBooking).not.toHaveBeenCalled();
                expect(logRepository.update).not.toHaveBeenCalled();
            });
            it("does not touch the job and retries as before for a waiting client", async () => {
                const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const jobRepository = createJobRepository();
                const { activation } = createActivationHarness(source, jobRepository);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue({ serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2099-06-01"), endDate: new Date("2099-06-30") });
                aligoService.sendSms.mockResolvedValue({
                    request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                    response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
                });

                const result = await service.retry(source, "automatic");

                expect(result?.status).toBe("sent");
                expect(jobRepository.cancelFailedServiceRecordLinkJobForPreBooking).not.toHaveBeenCalled();
                expect(activation.runAutomaticRetryIfEnabled).toHaveBeenCalledTimes(1);
                expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            });
        });
        it.each(states)("refuses manual retryById without writes for effective pre_booking: %j", async (state) => {
            const source = createSmsRetryLog(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
            logRepository.findByIdInBranch.mockResolvedValue(source);
            logRepository.findServiceRecordLinkClientState.mockResolvedValue(state);

            await expect(service.retryById(source.branchId!, source.id)).rejects.toMatchObject({
                status: 400,
                response: {
                    code: "VALIDATION_FAILED",
                    errors: [{ pointer: "/id", code: "INVALID_VALUE", detail: "예약 전 고객에게는 제공기록지 링크를 보낼 수 없습니다", location: "path" }],
                },
            });
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });
        it.each(["automatic", "manual"] as const)("still sends %s retry for waiting, unresolved and non-link logs", async (invocation) => {
            for (const kind of ["waiting", "unresolved", "non-link"]) {
                jest.clearAllMocks();
                const source = createSmsRetryLog(kind === "non-link" ? "client_greeting_sms" : SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
                const { activation } = createActivationHarness(source);
                logRepository.findByIdInBranch.mockResolvedValue(source);
                logRepository.findServiceRecordLinkClientState.mockResolvedValue(kind === "waiting"
                    ? { serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2099-06-01"), endDate: new Date("2099-06-30") }
                    : null);
                aligoService.sendSms.mockResolvedValue({
                    request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                    response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
                });

                const result = invocation === "manual"
                    ? await service.retryById(source.branchId!, source.id)
                    : await service.retry(source, invocation);

                expect(result?.status).toBe("sent");
                expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
                expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
                expect(activation.runAutomaticRetryIfEnabled).toHaveBeenCalledTimes(invocation === "automatic" ? 1 : 0);
                expect(logRepository.findServiceRecordLinkClientState).toHaveBeenCalledTimes(kind === "non-link" ? 0 : 1);
            }
        });
    });

    it("creates a new sent history item without overwriting the original failed item", async () => {
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: 1,
                message: "성공적으로 전송요청 하였습니다.",
                msg_id: 123,
                success_cnt: 1,
                error_cnt: 0,
                msg_type: "LMS",
            },
        });

        await service.retry(log);

        expect(aligoService.sendSms).toHaveBeenCalledWith({
            senderPhone: "0212345678",
            receiver: "01012345678",
            message: "안녕하세요 김지니 산모님",
            recipientName: "김지니",
            title: "인사 메시지",
            msgType: "AUTO",
        });
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(
            log,
            expect.objectContaining({
                id: 0,
                status: "pending",
                attempts: 1,
                nextRetryAt: new Date(300_000),
                variables: expect.objectContaining({
                    retryOfLogId: "77",
                    retryAttempt: "2",
                    retrySafety: "uncertain",
                }),
            }),
            "manual",
        );
        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "sent",
                aligoMid: "123",
                errorMessage: null,
                nextRetryAt: null,
            }),
        );
        expect(log).toEqual(expect.objectContaining({
            id: 77,
            status: "failed",
            attempts: 1,
            errorMessage: "등록되지 않은 IP 입니다.",
        }));
    });

    it("masks the receiver number when a retry resends the SMS", async () => {
        const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: 1,
                message: "성공적으로 전송요청 하였습니다.",
                msg_id: 123,
                success_cnt: 1,
                error_cnt: 0,
                msg_type: "LMS",
            },
        });

        await service.retry(log);

        expect(logSpy).toHaveBeenCalledWith("[Retry] Successfully resent SMS client_greeting_sms to ***5678");
        expect(JSON.stringify(logSpy.mock.calls)).not.toContain("01012345678");
        logSpy.mockRestore();
    });

    it("manually retries a branch-owned failure as a separate history item", async () => {
        const sourceLog = createSmsRetryLog("service_end_notice_sms");
        logRepository.findByIdInBranch.mockResolvedValue(sourceLog);
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: 1,
                message: "성공적으로 전송요청 하였습니다.",
                msg_id: 123,
                success_cnt: 1,
                error_cnt: 0,
                msg_type: "LMS",
            },
        });

        const result = await service.retryById(
            "11111111-1111-1111-1111-111111111111",
            77,
        );

        expect(logRepository.findByIdInBranch).toHaveBeenCalledWith(
            "11111111-1111-1111-1111-111111111111",
            77,
        );
        expect(result).toEqual(expect.objectContaining({ id: 78, status: "sent" }));
        expect(sourceLog).toEqual(expect.objectContaining({
            id: 77,
            status: "failed",
            errorMessage: "등록되지 않은 IP 입니다.",
        }));
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(
            sourceLog,
            expect.any(MessageLogEntity),
            "manual",
        );
    });

    it("does not call the provider when an automatic service-end retry is transactionally suppressed", async () => {
        const sourceLog = createSmsRetryLog("service_end_notice_sms");
        sourceLog.markRetrySuperseded("서비스 종료 안내가 이미 발송됨");
        logRepository.startRetryAttempt.mockResolvedValue({
            kind: "suppressed",
            log: sourceLog,
        });

        const result = await service.retry(sourceLog, "automatic");

        expect(result).toBe(sourceLog);
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(
            sourceLog,
            expect.any(MessageLogEntity),
            "automatic",
        );
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
    });

    it("does not reveal or retry a log owned by another branch", async () => {
        logRepository.findByIdInBranch.mockResolvedValue(null);

        await expect(service.retryById("branch-2", 77)).rejects.toThrow(NotFoundException);
        await expect(service.retryById("branch-2", 77)).rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });

        expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it("rejects retry of a non-failed message with REQUEST_CONFLICT", async () => {
        const sourceLog = createSmsRetryLog();
        sourceLog.status = "sent";
        logRepository.findByIdInBranch.mockResolvedValue(sourceLog);

        await expect(
            service.retryById("11111111-1111-1111-1111-111111111111", 77),
        ).rejects.toMatchObject({ response: { code: "REQUEST_CONFLICT" } });

        expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
    });

    it("rejects a duplicate manual retry when another request already claimed the log", async () => {        const sourceLog = createSmsRetryLog();
        logRepository.findByIdInBranch.mockResolvedValue(sourceLog);
        logRepository.startRetryAttempt.mockResolvedValue({ kind: "lost" });

        await expect(
            service.retryById("11111111-1111-1111-1111-111111111111", 77),
        ).rejects.toThrow(ConflictException);

        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it("records an allowlist rejection as a settled retry without scheduling a resend", async () => {
        const blocked = new OutboundRecipientBlockedError("SMS recipient ***5678");
        aligoService.sendSms.mockRejectedValue(blocked);

        await expect(service.retry(createSmsRetryLog())).resolves.toMatchObject({
            status: "failed", providerAcceptanceState: "rejected", nextRetryAt: null,
            errorMessage: blocked.message,
            variables: expect.objectContaining({ retrySafety: "permanent-provider-rejected" }),
        });
        expect(logRepository.update).toHaveBeenCalledWith(expect.objectContaining({
            id: 78, providerAcceptanceState: "rejected",
        }));
        expect(logRepository.update).not.toHaveBeenCalledWith(expect.objectContaining({
            providerAcceptanceState: "uncertain",
        }));
    });

    it("stops automatic retries when a provider call throws with an uncertain outcome", async () => {
        nowSpy.mockReturnValue(new Date("2026-06-05T10:20:00.000Z").getTime());
        const log = createSmsRetryLog();
        aligoService.sendSms.mockRejectedValue(
            new Error("Aligo SMS API error (403): 등록되지 않은 IP 입니다."),
        );

        await service.retry(log);

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "failed",
                attempts: 2,
                errorMessage: expect.stringContaining("제공자 이력 확인 후 수동 확인"),
                nextRetryAt: null,
                variables: expect.objectContaining({
                    retrySafety: "uncertain",
                }),
            }),
        );
    });

    it("keeps a definitively rejected explicit retry available without scheduling an automatic resend", async () => {
        nowSpy.mockReturnValue(new Date("2026-06-05T10:20:00.000Z").getTime());
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: -101,
                message: "등록되지 않은 IP 입니다.",
                msg_id: 0,
                success_cnt: 0,
                error_cnt: 1,
                msg_type: "LMS",
            },
        });

        await service.retry(log, "manual");

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "failed",
                attempts: 2,
                errorMessage: "등록되지 않은 IP 입니다.",
                nextRetryAt: null,
                variables: expect.objectContaining({
                    retrySafety: "manual-provider-rejected",
                }),
            }),
        );
    });

    it("parks a manual retry with a permanent-class response as manual-provider-rejected", async () => {
        aligoService.sendSms.mockResolvedValue({
            request: { receiver: "01012345678" },
            response: { result_code: -101, message: "인증오류입니다." },
        });

        const retry = await service.retry(createSmsRetryLog(), "manual");

        expect(retry).toMatchObject({
            status: "failed", attempts: 2, nextRetryAt: null,
            variables: expect.objectContaining({ retrySafety: "manual-provider-rejected" }),
        });
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(
            expect.any(MessageLogEntity), expect.any(MessageLogEntity), "manual",
        );
        expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
    });

    it("retains the bounded schedule for an automated trigger rejection", async () => {
        nowSpy.mockReturnValue(new Date("2026-06-05T10:20:00.000Z").getTime());
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: -999,
                message: "등록되지 않은 IP 입니다.",
                msg_id: 0,
                success_cnt: 0,
                error_cnt: 1,
                msg_type: "LMS",
            },
        });

        await service.retry(log, "automatic");

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "failed",
                nextRetryAt: new Date("2026-06-05T10:25:00.000Z"),
                variables: expect.objectContaining({ retrySafety: "provider-rejected" }),
            }),
        );
    });

    it.each([
        [-101, "인증오류입니다.", "인증 오류"],
        [-999, "잔액을 충전해주세요", "잔액 부족"],
    ])("stops automatic retries for permanent rejection %s although attempts remain", async (result_code, message, reason) => {
        aligoService.sendSms.mockResolvedValue({
            request: { receiver: "01012345678" },
            response: { result_code, message },
        });
        const retry = await service.retry(createSmsRetryLog(), "automatic");
        expect(retry).toMatchObject({
            status: "failed", attempts: 2, nextRetryAt: null, errorMessage: `발송 실패: ${reason}`,
            variables: expect.objectContaining({ retrySafety: "permanent-provider-rejected" }),
        });
        expect(retry?.canRetry()).toBe(true);
    });

    it("does not schedule a fourth attempt after a third transient rejection", async () => {
        const log = createSmsRetryLog();
        log.attempts = 2;
        aligoService.sendSms.mockResolvedValue({
            request: { receiver: "01012345678" },
            response: { result_code: -999, message: "일시적인 서버 장애" },
        });
        const retry = await service.retry(log, "automatic");
        expect(retry).toMatchObject({ status: "failed", attempts: 3, nextRetryAt: null });
        expect(retry?.canRetry()).toBe(false);
    });

    it("treats a result-code-one response without counters as uncertain", async () => {
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: 1,
                message: "success",
            },
        });

        await service.retry(log);

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "failed",
                providerAcceptanceState: "uncertain",
                nextRetryAt: null,
                variables: expect.objectContaining({ retrySafety: "uncertain" }),
            }),
        );
    });

    it("fences a partial retry response instead of resending the whole recipient list", async () => {
        const log = createSmsRetryLog();
        log.receiver = "01012345678,01087654321";
        log.recipientPhone = log.receiver;
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: log.receiver,
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: 1,
                message: "one recipient failed",
                success_cnt: 1,
                error_cnt: 1,
            },
        });

        await service.retry(log);

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "failed",
                providerAcceptanceState: "uncertain",
                nextRetryAt: null,
                variables: expect.objectContaining({ retrySafety: "partial" }),
            }),
        );
    });

    it.each([0, 2])("treats unregistered non-negative result code %s as uncertain", async (resultCode) => {
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                testModeYn: "N",
            },
            response: {
                result_code: resultCode,
                message: "provider response",
                success_cnt: 1,
                error_cnt: 0,
            },
        });

        await service.retry(log);

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                providerAcceptanceState: "uncertain",
                nextRetryAt: null,
                variables: expect.objectContaining({ retrySafety: "uncertain" }),
            }),
        );
    });

    it("preserves scheduled SMS fields when retrying a scheduled delivery log", async () => {
        const log = createSmsRetryLog();
        log.variables = {
            ...log.variables,
            scheduledDate: "20260605",
            scheduledTime: "1430",
            testMode: "true",
        };
        aligoService.sendSms.mockResolvedValue({
            request: {
                senderPhone: "0212345678",
                receiver: "01012345678",
                msgType: "LMS",
                scheduledDate: "20260605",
                scheduledTime: "1430",
                testModeYn: "N",
            },
            response: {
                result_code: 1,
                message: "성공적으로 전송요청 하였습니다.",
                msg_id: 124,
                success_cnt: 1,
                error_cnt: 0,
                msg_type: "LMS",
            },
        });

        await service.retry(log);

        expect(aligoService.sendSms).toHaveBeenCalledWith(
            expect.objectContaining({
                scheduledDate: "20260605",
                scheduledTime: "1430",
                testMode: true,
            }),
        );
        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "pending",
                aligoMid: "124",
                nextRetryAt: null,
            }),
        );
    });

    it.each([
        { scheduledDate: "20260230", scheduledTime: "1200", reason: "impossible calendar day" },
        { scheduledDate: "20260229", scheduledTime: "1200", reason: "non-leap-year calendar day" },
        { scheduledDate: "20240229", scheduledTime: "2400", reason: "out-of-range hour" },
        { scheduledDate: "20260605", scheduledTime: undefined, reason: "missing scheduled time" },
    ])("marks a $reason historical schedule failed before any retry or provider action", async ({ scheduledDate, scheduledTime }) => {
        const log = createSmsRetryLog();
        log.variables = {
            ...log.variables,
            scheduledDate,
            ...(scheduledTime ? { scheduledTime } : {}),
        };

        await service.retry(log);

        expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
        expect(messageSenderApprovalService.ensureApproved).not.toHaveBeenCalled();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 77,
                status: "failed",
                nextRetryAt: null,
                errorMessage: expect.stringContaining("예약 발송 일시"),
            }),
        );
    });

    it("records a still-future scheduled retry as pending", async () => {
        const log = createSmsRetryLog();
        log.variables = {
            ...log.variables,
            scheduledDate: "20301231",
            scheduledTime: "2359",
        };
        aligoService.sendSms.mockResolvedValue({
            request: { senderPhone: "0212345678", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
            response: { result_code: 1, message: "성공적으로 전송요청 하였습니다.", msg_id: 200, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
        });

        await service.retry(log);

        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({ id: 78, status: "pending", nextRetryAt: null }),
        );
    });

    it("schedules the carrier check 30 minutes after the reserved time for a still-future scheduled retry", async () => {
        const log = createSmsRetryLog();
        log.variables = {
            ...log.variables,
            scheduledDate: "20301231",
            scheduledTime: "2359",
        };
        aligoService.sendSms.mockResolvedValue({
            request: { senderPhone: "0212345678", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
            response: { result_code: 1, message: "성공적으로 전송요청 하였습니다.", msg_id: 201, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
        });

        await service.retry(log);

        const updated = logRepository.update.mock.calls[0][0] as MessageLogEntity;
        expect(updated.carrierCheckDueAt).toEqual(new Date("2031-01-01T00:29:00+09:00"));
        expect(updated.hasPendingCarrierCheckSchedule()).toBe(true);
    });

    it("schedules the carrier check 30 minutes after acceptance for an immediate retry", async () => {
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: { senderPhone: "0212345678", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
            response: { result_code: 1, message: "성공적으로 전송요청 하였습니다.", msg_id: 202, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
        });

        await service.retry(log);

        const updated = logRepository.update.mock.calls[0][0] as MessageLogEntity;
        expect(updated.providerAcceptanceState).toBe("accepted");
        expect(updated.carrierCheckDueAt).toEqual(new Date(30 * 60 * 1000));
    });

    it("does not schedule a carrier check when the retry is rejected by the provider", async () => {
        const log = createSmsRetryLog();
        aligoService.sendSms.mockResolvedValue({
            request: { senderPhone: "0212345678", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
            response: { result_code: -101, message: "rejected", success_cnt: 0, error_cnt: 1, msg_type: "LMS" },
        });

        await service.retry(log);

        const updated = logRepository.update.mock.calls[0][0] as MessageLogEntity;
        expect(updated.carrierCheckDueAt).toBeNull();
        expect(updated.hasPendingCarrierCheckSchedule()).toBe(false);
    });

    it("marks a scheduled historical row with no date or time failed before retrying immediately", async () => {
        const log = createSmsRetryLog();
        log.variables = {
            ...log.variables,
            triggerType: "scheduled",
        };

        await service.retry(log);

        expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 77,
                status: "failed",
                nextRetryAt: null,
                errorMessage: expect.stringContaining("예약 발송 일시"),
            }),
        );
    });

    it("drops schedule fields and marks sent when scheduled instant is in the past", async () => {
        const pastInstantKst = new Date("2025-01-01T10:00:00+09:00").getTime();
        nowSpy.mockReturnValue(pastInstantKst + 60_000);

        const log = createSmsRetryLog();
        log.variables = {
            ...log.variables,
            scheduledDate: "20250101",
            scheduledTime: "1000",
        };
        aligoService.sendSms.mockResolvedValue({
            request: { senderPhone: "0212345678", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
            response: { result_code: 1, message: "성공적으로 전송요청 하였습니다.", msg_id: 300, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
        });

        await service.retry(log);

        const sendSmsCall = aligoService.sendSms.mock.calls[0][0];
        expect(sendSmsCall).not.toHaveProperty("scheduledDate");
        expect(sendSmsCall).not.toHaveProperty("scheduledTime");
        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({ id: 78, status: "sent", nextRetryAt: null }),
        );
    });

    it("permanently fails log without re-sending when branch sender approval is not granted", async () => {
        const log = createSmsRetryLog();
        messageSenderApprovalService.ensureApproved.mockRejectedValue(
            new ForbiddenException("메시지 발송 권한 승인이 필요합니다."),
        );

        await service.retry(log);

        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 78,
                status: "failed",
                nextRetryAt: null,
            }),
        );
    });

    it("records an approval read failure on a manual non-candidate without a transaction", async () => {
        const source = createSmsRetryLog();
        logRepository.findByIdInBranch.mockResolvedValue(source);
        const cause = new Error("approval read failed");
        messageSenderApprovalService.ensureApproved.mockRejectedValueOnce(cause);

        const result = await service.retryById(source.branchId!, source.id);

        expect(messageSenderApprovalService.ensureApproved).toHaveBeenCalledWith(source.branchId, undefined);
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.any(MessageLogEntity), "manual");
        expect(result).toMatchObject({ id: 78, status: "failed", attempts: 2, nextRetryAt: null, errorMessage: cause.message });
        expect(logRepository.update).toHaveBeenCalledWith(expect.objectContaining({ id: result.id, errorMessage: cause.message }));
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it("denies an automatic retry while the branch automation parent is disabled before mutating or calling the provider", async () => {
        const sourceLog = createSmsRetryLog();
        sourceLog.triggerJobId = "job-automatic";
        const activationService = {
            runAutomaticRetryIfEnabled: jest.fn().mockResolvedValue({
                allowed: false,
                applies: true,
            }),
        };
        const retryService = new SmsRetryService(
            logRepository as unknown as IMessageLogRepository,
            aligoService as unknown as AligoService,
            messageSenderApprovalService as unknown as MessageSenderApprovalService,
            acceptance,
            activationService as never,undefined, undefined, undefined, undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
        );

        await expect(retryService.retry(sourceLog, "automatic")).resolves.toBeNull();

        expect(activationService.runAutomaticRetryIfEnabled).toHaveBeenCalledWith(
            sourceLog.branchId,
            sourceLog.triggerJobId,
            expect.any(Function),
        );
        expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });
    it("keeps automatic retry suppression inside the branch activation transaction", async () => {
        const sourceLog = createSmsRetryLog();
        sourceLog.triggerJobId = "job-automatic";
        const transaction = { message_log: {} };
        const activationService = {
            runAutomaticRetryIfEnabled: jest.fn().mockImplementation(async (_branch, _job, work) => ({
                allowed: true, applies: true, value: await work(transaction),
            })),
        };
        logRepository.startRetryAttempt.mockResolvedValue({ kind: "suppressed", log: sourceLog });
        const retryService = new SmsRetryService(
            logRepository as unknown as IMessageLogRepository,
            aligoService as unknown as AligoService,
            messageSenderApprovalService as unknown as MessageSenderApprovalService,
            acceptance,
            activationService as never,undefined, undefined, undefined, undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
        );

        await expect(retryService.retry(sourceLog, "automatic")).resolves.toBe(sourceLog);
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(
            sourceLog, expect.anything(), "automatic", transaction,
        );
        expect(messageSenderApprovalService.ensureApproved).not.toHaveBeenCalled();
        expect(aligoService.sendSms).not.toHaveBeenCalled();
    });

    it.each([false, true])("rechecks a task-owned job seal and canonical snapshot with changed client phone=%s", async (phoneChanged) => {
        const sourceLog = createSmsRetryLog();
        sourceLog.branchId = "11111111-1111-4111-8111-111111111111";
        sourceLog.triggerJobId = "33333333-3333-4333-8333-333333333333";
        const job = MessageTriggerJobEntity.reconstitute(
            sourceLog.triggerJobId,
            sourceLog.branchId,
            "client-rule",
            "failed",
            new Date("2026-06-05T09:20:00.000Z"),
            null,
            null,
            "provider rejected",
            7,
            null,
            MessageTriggerRecipientType.CLIENT,
            sourceLog.receiver,
            MessageTriggerTemplateKey.CLIENT_GREETING,
            "client-rule:7:2026-06-05",
            {
                clientId: 7,
                memberId: "7",
                recipientName: "김지니",
                recipientPhone: sourceLog.receiver,
                templateVariables: { name: "김지니" },
            },
            new Date("2026-06-04T09:20:00.000Z"),
            new Date("2026-06-05T09:20:00.000Z"),
            1,
            null,
            null,
        );
        const concreteJobDigest = agentAutomationConcreteJobDigest(job);
        job.payload.agentAutomationSeal = {
            version: 1,
            authorityId: "22222222-2222-4222-8222-222222222222",
            authorityDigest: "a".repeat(64),
            scope: {
                branchId: sourceLog.branchId!,
                clientId: 7,
                clientIdentity: "b".repeat(64),
                kind: "client-rule",
                ruleId: "client-rule",
                scheduleId: null,
                scheduleIdentity: null,
                recipientType: "client",
            },
            memberDigest: "c".repeat(64),
            reviewedEffectDigest: "d".repeat(64),
            concreteJobDigest,
        };
        const snapshotHash = "e".repeat(64);
        sourceLog.variables = { ...sourceLog.variables, ...buildAutomationRetrySealVariables(job, snapshotHash) };
        expect(readAutomationRetrySeal(job, sourceLog.variables)).toEqual(expect.objectContaining({ kind: "valid" }));

        const canonicalSnapshot = {
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            receiver: "01012345678",
            maskedReceiver: "010****5678",
            recipientName: "김지니",
            message: "정규화된 안내 문구",
            title: "정규화된 인사",
            requestedDeliveryType: "AUTO" as const,
            deliveryType: "LMS" as const,
            estimatedCost: "1",
            templateVersion: "synthetic-template-v1",
            templateHash: "f".repeat(64),
            configVersion: "synthetic-config-v1",
            configHash: "0".repeat(64),
            snapshotHash,
        };
        // The historical log is mutable; a retry must use the verified
        // canonical snapshot even if provider-bound fields were changed later.
        sourceLog.receiver = "01099999999";
        sourceLog.messageBody = "변조된 문구";
        sourceLog.variables = { ...sourceLog.variables, title: "변조된 제목", msgType: "LMS" };

        const clientPhone = phoneChanged ? "01099999999" : job.recipientPhone;
        const transaction = {
            message_trigger_job: { findUnique: jest.fn().mockResolvedValue(job) },
            client: { findFirst: jest.fn().mockResolvedValue({ phone: clientPhone }) },
        };
        const activationService = {
            runAutomaticRetryIfEnabled: jest.fn().mockImplementation(async (_branch: string, _id: string, work: (tx: unknown) => Promise<unknown>) => ({
                allowed: true,
                applies: true,
                value: await work(transaction),
            })),
        };
        const authorityService = {
            checkAutomaticJob: jest.fn().mockImplementation(async (_tx: unknown, current: MessageTriggerJobEntity, _phase: string, render: (current: MessageTriggerJobEntity, tx: unknown) => Promise<unknown>) => {
                if (current.recipientPhone !== clientPhone) return { status: "refused" };
                await render(current, transaction);
                return { status: "allowed", seal: job.payload.agentAutomationSeal };
            }),
        };
        const deliveryService = {
            resolveCanonicalDeliverySnapshot: jest.fn().mockResolvedValue(canonicalSnapshot),
        };
        const retryService = new SmsRetryService(
            logRepository as unknown as IMessageLogRepository,
            aligoService as unknown as AligoService,
            messageSenderApprovalService as unknown as MessageSenderApprovalService,
            acceptance,
            activationService as never,
            authorityService as never,
            deliveryService as never,undefined, undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
        );
        aligoService.sendSms.mockResolvedValue({
            request: { senderPhone: "0212345678", receiver: canonicalSnapshot.receiver, msgType: "LMS", testModeYn: "N" },
            response: { result_code: 1, message: "성공적으로 전송요청 하였습니다.", msg_id: 321, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
        });

        const result = await retryService.retry(sourceLog, "automatic");

        expect(authorityService.checkAutomaticJob).toHaveBeenCalledTimes(1);
        expect(transaction.client.findFirst).not.toHaveBeenCalled();
        if (phoneChanged) {
            expect(result?.id).not.toBe(sourceLog.id);
            expect(result).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("자동 문자 권한 증거") });
            expect(sourceLog.errorMessage).not.toBe(CLIENT_PHONE_CHANGED_RETRY_REASON);
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            expect(logRepository.update).toHaveBeenCalledWith(result, transaction);
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            return;
        }
        expect(deliveryService.resolveCanonicalDeliverySnapshot).toHaveBeenCalledTimes(1);
        expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(
            sourceLog,
            expect.objectContaining({
                receiver: canonicalSnapshot.receiver,
                messageBody: canonicalSnapshot.message,
                recipientName: canonicalSnapshot.recipientName,
                variables: expect.objectContaining({
                    title: canonicalSnapshot.title,
                    msgType: canonicalSnapshot.requestedDeliveryType,
                }),
                providerAcceptanceFingerprint: expect.any(String),
            }),
            "automatic",
            transaction,
        );
        expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({
            receiver: canonicalSnapshot.receiver,
            message: canonicalSnapshot.message,
            recipientName: canonicalSnapshot.recipientName,
            title: canonicalSnapshot.title,
            msgType: canonicalSnapshot.requestedDeliveryType,
        }));
    });

    it("stops an automatic retry when the durable log copied a different task seal", async () => {
        const sourceLog = createSmsRetryLog();
        sourceLog.triggerJobId = "33333333-3333-4333-8333-333333333333";
        const transaction = { message_trigger_job: { findUnique: jest.fn().mockResolvedValue({
            id: sourceLog.triggerJobId,
            branchId: sourceLog.branchId,
            ruleId: "client-rule",
            status: "failed",
            scheduledFor: new Date("2026-06-05T09:20:00.000Z"),
            sentAt: null,
            canceledAt: null,
            cancelReason: "provider rejected",
            clientId: 7,
            employeeScheduleId: null,
            recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: sourceLog.receiver,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            dedupeKey: "client-rule:7:2026-06-05",
            payload: { memberId: "7", recipientName: "김지니", recipientPhone: sourceLog.receiver, templateVariables: { name: "김지니" }, agentAutomationSeal: {} },
            createdAt: new Date("2026-06-04T09:20:00.000Z"),
            updatedAt: new Date("2026-06-05T09:20:00.000Z"),
            attempts: 1,
            nextAttemptAt: null,
            claimToken: null,
        }) } };
        const activationService = {
            runAutomaticRetryIfEnabled: jest.fn().mockImplementation(async (_branch: string, _id: string, work: (tx: unknown) => Promise<unknown>) => ({
                allowed: true, applies: true, value: await work(transaction),
            })),
        };
        const retryService = new SmsRetryService(
            logRepository as unknown as IMessageLogRepository,
            aligoService as unknown as AligoService,
            messageSenderApprovalService as unknown as MessageSenderApprovalService,
            acceptance,
            activationService as never,
            { checkAutomaticJob: jest.fn() } as never,
            { resolveCanonicalDeliverySnapshot: jest.fn() } as never,undefined, undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
        );

        await expect(retryService.retry(sourceLog, "automatic")).resolves.toEqual(expect.objectContaining({ status: "failed" }));
        expect(aligoService.sendSms).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", errorMessage: expect.stringContaining("권한 증거") }), transaction);
    });

    describe("rule 실패 시 재전송 / 대상 고객 상태 (규칙 메시지-04)", () => {
        type Policy = Pick<AutomaticRetryRulePolicy, "targetClientStatus" | "retryOnFailure" | "clientId">
            & Partial<Pick<AutomaticRetryRulePolicy, "employeeScheduleId" | "eventType" | "recipientType">>;
        const transientRejection = {
            request: { receiver: "01012345678" },
            response: { result_code: -999, message: "일시적인 서버 장애" },
        };
        const harness = (policy: Policy | undefined, clientFacts: unknown = null, templateKey?: string) => {
            const source = createSmsRetryLog(templateKey);
            source.triggerJobId = "job-rule-policy";
            // No seal on the job: legacy authority, so the callback really runs.
            const clientFindFirst = jest.fn().mockResolvedValue(clientFacts);
            const transaction = {
                message_trigger_job: { findUnique: jest.fn().mockResolvedValue({
                    id: source.triggerJobId, branchId: source.branchId, dedupeKey: "job-rule-policy", payload: {},
                }) },
                client: { findFirst: clientFindFirst },
                service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
            };
            const activation = {
                runAutomaticRetryIfEnabled: jest.fn().mockImplementation(async (
                    _branch: string, _job: string, work: (tx: unknown, policy: AutomaticRetryRulePolicy | undefined) => Promise<unknown>,
                ) => ({ allowed: true, applies: true, value: await work(transaction, policy && {
                    eventType: MessageTriggerEventType.CLIENT_CREATED,
                    recipientType: MessageTriggerRecipientType.CLIENT,
                    employeeScheduleId: null,
                    ...policy,
                }) })),
                // The rule's CURRENT value when a rejection is finalized (defaults to the admission value).
                readJobRuleRetryPermission: jest.fn().mockResolvedValue(policy?.retryOnFailure === false ? "off" : "on"),
            };
            service = new SmsRetryService(
                logRepository as unknown as IMessageLogRepository,
                aligoService as unknown as AligoService,
                messageSenderApprovalService as unknown as MessageSenderApprovalService,
                acceptance,
                activation as never,undefined, undefined, undefined, undefined, new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
            );
            return { source, transaction, clientFindFirst, activation };
        };

        it("retry on: a transient rejection of the automatic retry is rescheduled as today", async () => {
            const { source } = harness({ targetClientStatus: "all", retryOnFailure: true, clientId: 7 });
            aligoService.sendSms.mockResolvedValue(transientRejection);

            const retry = await service.retry(source, "automatic");

            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            expect(retry).toMatchObject({ status: "failed", attempts: 2 });
            expect(retry?.nextRetryAt).toEqual(new Date(300_000));
        });

        it("retry switched off while the provider request is in flight: the rejection is final (nextRetryAt null)", async () => {
            const { source, activation } = harness({ targetClientStatus: "all", retryOnFailure: true, clientId: 7 });
            aligoService.sendSms.mockImplementation(async () => {
                activation.readJobRuleRetryPermission.mockResolvedValue("off");
                return transientRejection;
            });

            const retry = await service.retry(source, "automatic");

            expect(activation.readJobRuleRetryPermission).toHaveBeenCalledWith(source.branchId, "job-rule-policy");
            expect(activation.readJobRuleRetryPermission.mock.invocationCallOrder[0]!)
                .toBeGreaterThan(aligoService.sendSms.mock.invocationCallOrder[0]!);
            expect(retry).toMatchObject({ status: "failed", attempts: 2, nextRetryAt: null, providerAcceptanceState: "rejected" });
            expect(retry?.variables["retrySafety"]).toBe("provider-rejected");
        });

        it("rule row gone at finalization (missing) is treated as on: the rejection is still rescheduled", async () => {
            const { source, activation } = harness({ targetClientStatus: "all", retryOnFailure: true, clientId: 7 });
            activation.readJobRuleRetryPermission.mockResolvedValue("rule-missing");
            aligoService.sendSms.mockResolvedValue(transientRejection);

            const retry = await service.retry(source, "automatic");

            expect(retry?.nextRetryAt).toEqual(new Date(300_000));
        });

        it("a failed current-policy read at finalization is not permission: final, warned without content or phone numbers", async () => {
            const { source, activation } = harness({ targetClientStatus: "all", retryOnFailure: true, clientId: 7 });
            activation.readJobRuleRetryPermission.mockRejectedValue(new Error("db down 01012345678 안녕하세요"));
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            aligoService.sendSms.mockResolvedValue(transientRejection);

            const retry = await service.retry(source, "automatic");

            expect(retry).toMatchObject({ status: "failed", attempts: 2, nextRetryAt: null, providerAcceptanceState: "rejected" });
            const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
            expect(logged).toContain("the rejection is final");
            expect(logged).not.toContain("01012345678");
            expect(logged).not.toContain("안녕하세요");
            warn.mockRestore();
        });

        it("retry off (toggled after the retry was scheduled): the pending automatic retry is superseded, nothing is sent", async () => {
            const { source, transaction } = harness({ targetClientStatus: "all", retryOnFailure: false, clientId: 7 });
            source.nextRetryAt = new Date(0);

            const result = await service.retry(source, "automatic");

            expect(result).toBe(source);
            expect(source).toMatchObject({ status: "failed", nextRetryAt: null });
            expect(source.errorMessage).toContain("rule_retry_disabled");
            expect(logRepository.update).toHaveBeenCalledWith(source, transaction);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("manual [재발송] of a message whose rule has retry off still works", async () => {
            const { source } = harness({ targetClientStatus: "waiting", retryOnFailure: false, clientId: 7 });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue({
                request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            });

            const result = await service.retryById(source.branchId!, source.id);

            expect(result.status).toBe("sent");
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        });

        it("a manual rejection never reschedules, whatever the rule says", async () => {
            const { source } = harness({ targetClientStatus: "all", retryOnFailure: true, clientId: 7 });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue(transientRejection);

            const result = await service.retryById(source.branchId!, source.id);

            expect(result.nextRetryAt).toBeNull();
        });

        const stateFacts = {
            pre_booking: { serviceStatus: null, bookingConfirmedAt: null, startDate: new Date("2099-06-01"), endDate: new Date("2099-06-30") },
            waiting: { serviceStatus: null, bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2099-06-01"), endDate: new Date("2099-06-30") },
            terminated: { serviceStatus: "terminated", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2026-01-01"), endDate: new Date("2099-06-30") },
        };
        it.each([MessageTriggerEventType.SERVICE_START, MessageTriggerEventType.SERVICE_END])(
            "supersedes an automatic %s retry for a terminated client", async eventType => {
                const { source, transaction, clientFindFirst } = harness(
                    { targetClientStatus: "all", retryOnFailure: true, clientId: 7, eventType },
                    stateFacts.terminated,
                );

                await expect(service.retry(source, "automatic")).resolves.toBe(source);

                expect(clientFindFirst).toHaveBeenCalledWith({
                    where: { branchId: source.branchId, id: 7, deletedAt: null },
                    select: { serviceStatus: true },
                });
                expect(source).toMatchObject({ errorMessage: "서비스 중단으로 취소", nextRetryAt: null });
                expect(logRepository.update).toHaveBeenCalledWith(source, transaction);
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            },
        );

        it.each([
            [MessageTriggerEventType.SERVICE_START, "active"],
            [MessageTriggerEventType.SERVICE_START, "waiting"],
            [MessageTriggerEventType.SERVICE_END, "active"],
            [MessageTriggerEventType.SERVICE_END, "waiting"],
        ] as const)("allows an automatic %s retry for a client with %s status", async (eventType, serviceStatus) => {
            const { source, transaction, clientFindFirst } = harness(
                { targetClientStatus: "all", retryOnFailure: true, clientId: 7,
                    eventType, recipientType: MessageTriggerRecipientType.CLIENT },
                { serviceStatus },
            );
            const { errorMessage, nextRetryAt } = source;
            aligoService.sendSms.mockResolvedValue({
                request: { receiver: source.receiver },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0 },
            });

            const result = await service.retry(source, "automatic");

            expect(clientFindFirst).toHaveBeenCalledTimes(1);
            expect(clientFindFirst).toHaveBeenCalledWith({
                where: { branchId: source.branchId, id: 7, deletedAt: null },
                select: { serviceStatus: true },
            });
            expect(source).toMatchObject({ errorMessage, nextRetryAt });
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.any(MessageLogEntity), "automatic", transaction);
            expect(result).toMatchObject({ status: "sent" });
        });

        it("sends a staff-requested receipt retry for a terminated client", async () => {
            const { source, activation, clientFindFirst } = harness(
                { targetClientStatus: "all", retryOnFailure: true, clientId: 7, eventType: MessageTriggerEventType.SERVICE_END },
                stateFacts.terminated, SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY,
            );
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue({
                request: { receiver: source.receiver },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0 },
            });

            await expect(service.retryById(source.branchId!, source.id)).resolves.toMatchObject({ status: "sent" });

            expect(activation.runAutomaticRetryIfEnabled).not.toHaveBeenCalled();
            expect(clientFindFirst).not.toHaveBeenCalled();
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        });

        const quietRetryHarness = (serviceStatus: "terminated" | "active" | "waiting") => {
            const { source, transaction, activation, clientFindFirst } = harness(
                { targetClientStatus: "all", retryOnFailure: true, clientId: 7,
                    eventType: MessageTriggerEventType.SERVICE_END, recipientType: MessageTriggerRecipientType.CLIENT },
                { serviceStatus }, SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY,
            );
            clientFindFirst.mockImplementation(async ({ select }) => select.phone ? { phone: source.receiver } : { serviceStatus });
            const tx = Object.assign(transaction, { system_setting: { findUnique: jest.fn().mockResolvedValue({ value: "true" }) } });
            const releaseAt = new Date("2026-11-03T23:00:00Z");
            const originalScheduledFor = new Date("2026-11-03T12:00:00Z");
            nowSpy.mockReturnValue(releaseAt.getTime());
            const retry = Object.assign(createSmsRetryLog(source.templateKey, 78), {
                triggerJobId: source.triggerJobId, status: "pending", nextRetryAt: releaseAt,
                providerAcceptanceKey: "quiet-retry-key", providerAcceptanceFingerprint: "quiet-retry-fingerprint",
                providerAcceptanceState: "prepared",
                variables: { ...source.variables, ...messageQuietHoldVariables({
                    releaseAt, originalScheduledFor,
                    policyRevision: "test-revision", reason: "message_quiet_hours:DEFER",
                }), retrySafety: "quiet-deferred", retryOfLogId: String(source.id),
                retryInvocation: "automatic", retrySenderIdentity: "test-sender" },
            });
            logRepository.findByIdInBranch.mockImplementation(async (_branch: string, id: number) => id === source.id ? source : retry);
            Object.assign(service, {
                quietHours: { runAdmission: async (_branch: string, _receiver: string,
                    work: (decision: MessageQuietHoursDecision, transaction: typeof tx) => Promise<unknown>) =>
                    work({ action: "ALLOW", reevaluateAt: null }, tx) },
                defaultSender: { read: () => ({ availability: "available", identityDigest: "test-sender" }) },
                jobRepository: { findByIdInBranch: jest.fn().mockResolvedValue({ scheduledFor: originalScheduledFor }) },
            });
            return { source, retry, tx, activation, clientFindFirst };
        };

        it("supersedes a quiet automatic retry when it becomes due after termination", async () => {
            const { retry, tx, activation } = quietRetryHarness("terminated");

            await expect(service.retry(retry, "automatic")).resolves.toMatchObject({
                id: retry.id, status: "failed", errorMessage: "서비스 중단으로 취소", nextRetryAt: null,
            });
            expect(activation.runAutomaticRetryIfEnabled).toHaveBeenCalled();
            expect(logRepository.update).toHaveBeenCalledWith(retry, tx);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each(["active", "waiting"] as const)("resumes a quiet automatic SERVICE_END retry for a client with %s status", async serviceStatus => {
            const { source, retry, clientFindFirst } = quietRetryHarness(serviceStatus);
            const { errorMessage, nextRetryAt } = source;
            aligoService.sendSms.mockResolvedValue({
                request: { receiver: source.receiver },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0 },
            });

            const result = await service.retry(retry, "automatic");

            const statusReads = clientFindFirst.mock.calls.filter(([{ select }]) => select?.serviceStatus);
            expect(statusReads).toEqual([[{
                where: { branchId: source.branchId, id: 7, deletedAt: null },
                select: { serviceStatus: true },
            }]]);
            expect(source).toMatchObject({ errorMessage, nextRetryAt });
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            expect(result).toMatchObject({ id: retry.id, status: "sent" });
        });

        it.each([
            ["waiting", "pre_booking", true],
            ["pre_booking", "pre_booking", false],
            ["waiting", "waiting", false],
            ["active", "terminated", true],
            ["all", "terminated", false],
        ] as const)("automatic retry for target %s with a %s client is superseded=%s", async (target, status, superseded) => {
            const { source, clientFindFirst } = harness(
                { targetClientStatus: target, retryOnFailure: true, clientId: 7 },
                stateFacts[status],
            );
            aligoService.sendSms.mockResolvedValue({
                request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            });

            const result = await service.retry(source, "automatic");

            if (target === "all") expect(clientFindFirst).not.toHaveBeenCalled();
            if (superseded) {
                expect(result).toBe(source);
                expect(source.errorMessage).toContain("target_client_status_mismatch");
                expect(source.nextRetryAt).toBeNull();
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            } else {
                expect(result?.status).toBe("sent");
                expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            }
        });

        it("supersedes an active-only retry when the client has submitted every case before the end date", async () => {
            const { source, transaction } = harness(
                { targetClientStatus: "active", retryOnFailure: true, clientId: 7 },
                { serviceStatus: "active", startDate: new Date("2026-01-01"),
                    endDate: new Date("2099-06-30"), bookingConfirmedAt: new Date("2026-01-01") },
            );
            transaction.service_record_case.findMany.mockResolvedValue([
                { clientId: 7, completedAt: new Date("2026-01-02"), status: "READY_TO_FINALIZE" },
            ]);

            await expect(service.retry(source, "automatic")).resolves.toBe(source);

            expect(source.errorMessage).toContain("target_client_status_mismatch");
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("does not apply the status gate to a job with no client", async () => {
            const { source, clientFindFirst } = harness({ targetClientStatus: "waiting", retryOnFailure: true, clientId: null });
            aligoService.sendSms.mockResolvedValue({
                request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            });

            const result = await service.retry(source, "automatic");

            expect(result?.status).toBe("sent");
            expect(clientFindFirst).not.toHaveBeenCalled();
        });

        it("manual [재발송] is not gated by the rule's target client status", async () => {
            const { source, clientFindFirst } = harness(
                { targetClientStatus: "active", retryOnFailure: true, clientId: 7 },
                stateFacts.waiting,
            );
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue({
                request: { senderPhone: "0212345678", receiver: source.receiver, msgType: "LMS", testModeYn: "N" },
                response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
            });

            const result = await service.retryById(source.branchId!, source.id);

            expect(result.status).toBe("sent");
            expect(clientFindFirst).not.toHaveBeenCalled();
        });
    });


    describe("SMS automation safeguard", () => {
        const okResponse = {
            request: { senderPhone: "0212345678", receiver: "01012345678", msgType: "LMS", testModeYn: "N" },
            response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0, msg_type: "LMS" },
        };
        const jobRow = (overrides: Record<string, unknown> = {}) => ({
            id: "job-1", branchId: "11111111-1111-1111-1111-111111111111", ruleId: "rule-1",
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING, dedupeKey: "dedupe-1", clientId: 7,
            employeeScheduleId: null, recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: "010-1234-5678", payload: {}, ...overrides,
        });
        const harness = (options: {
            job?: Record<string, unknown>; clientEnabled?: boolean; branchOn?: boolean; applies?: boolean;
            clientPhone?: string | null; quietDecision?: (receiver: string) => MessageQuietHoursDecision;
        } = {}) => {
            const row = jobRow(options.job);
            const db = {
                message_trigger_job: {
                    findFirst: jest.fn().mockResolvedValue(row),
                    findUnique: jest.fn().mockResolvedValue(row),
                },
                message_trigger_rule: { findFirst: jest.fn().mockResolvedValue({ isActive: true, branchId: row.branchId }) },
                message_trigger_rule_branch_override: { findFirst: jest.fn().mockResolvedValue(null) },
                employee_schedule: { findFirst: jest.fn().mockResolvedValue({ primaryEmployee: { smsAutomationEnabled: true, deletedAt: null } }) },
                client: {
                    // Reference lookup answers the flag; the phone-match lookup (flag-off filter) finds nobody.
                    findFirst: jest.fn(async ({ where }: { where: { smsAutomationEnabled?: boolean } }) =>
                        where.smsAutomationEnabled === false ? null : {
                            smsAutomationEnabled: options.clientEnabled ?? true,
                            phone: options.clientPhone === undefined ? "01012345678" : options.clientPhone,
                        }),
                },
                employee: { findFirst: jest.fn().mockResolvedValue(null) },
                user: { findMany: jest.fn().mockResolvedValue([]) },
                message_log: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
                // Deleted-client raw-phone lookup: no tombstone matches.
                $queryRaw: jest.fn().mockResolvedValue([]),
            };
            const activation = {
                runAutomaticRetryIfEnabled: jest.fn().mockImplementation(async (
                    _branch: string, _job: string, work: (tx: unknown, policy: undefined) => Promise<unknown>,
                ) => options.applies === false
                    ? { allowed: true, applies: false }
                    : { allowed: true, applies: true, value: await work(db, undefined) }),
                getTriggerDispatchEnabled: jest.fn().mockResolvedValue(options.branchOn ?? true),
                readJobRuleRetryPermission: jest.fn().mockResolvedValue("on"),
            };
            const safeguard = new SmsAutomationSafeguardService(db as never, activation as never);
            const retryService = new SmsRetryService(
                logRepository as unknown as IMessageLogRepository,
                aligoService as unknown as AligoService,
                messageSenderApprovalService as unknown as MessageSenderApprovalService,
                acceptance, activation as never, undefined, undefined, undefined, safeguard,new SystemSettingService({ execute: jest.fn().mockResolvedValue(null) } as never, {} as never),
            );
            const source = createSmsRetryLog();
            source.triggerJobId = row.id;
            const quietDecision = options.quietDecision;
            const runAdmission = jest.fn(async (_branch: string, receiver: string,
                work: (decision: MessageQuietHoursDecision, tx: typeof db, revision: string) => Promise<unknown>,
                transaction?: typeof db,
            ) => work(quietDecision!(receiver), transaction ?? db, "test-policy"));
            if (quietDecision) Object.assign(retryService, { quietHours: { runAdmission },
                defaultSender: { read: () => ({ availability: "available", identityDigest: "test-sender" }) } });
            jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            return { retryService, source, db, activation, runAdmission };
        };

        const newReceiver = "01087654321";
        const newClientPhone = "  010-8765-4321  ";
        const allow = (): MessageQuietHoursDecision => ({ action: "ALLOW", reevaluateAt: null });
        const releaseAt = new Date("2026-11-03T23:00:00.000Z");
        const defer = (): MessageQuietHoursDecision => ({ action: "DEFER", reevaluateAt: releaseAt });
        const newReceiverResponse = { ...okResponse, request: { ...okResponse.request, receiver: newReceiver } };

        const changedPhone = (quietDecision: (receiver: string) => MessageQuietHoursDecision = allow, clientPhone = newClientPhone) => {
            const fixture = harness({ clientPhone, quietDecision });
            Object.assign(fixture.source, { recipientPhone: "010-1234-5678", recipientName: "김지니",
                providerAcceptanceKey: "source-acceptance-key", providerAcceptanceFingerprint: "source-fingerprint" });
            fixture.source.providerAcceptanceState = "rejected";
            logRepository.findByIdInBranch.mockResolvedValue(fixture.source);
            logRepository.findRetryFamilyInBranch.mockResolvedValue([fixture.source]);
            aligoService.sendSms.mockResolvedValue(newReceiverResponse);
            return fixture;
        };

        const expectReaddressedDraft = (source: MessageLogEntity) => {
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            const [parent, draft] = logRepository.startRetryAttempt.mock.calls[0]! as [MessageLogEntity, MessageLogEntity];
            expect(parent).toBe(source);
            expect(draft).toMatchObject({ receiver: "01087654321", recipientPhone: "01087654321", recipientName: "김지니",
                messageBody: "안녕하세요 김지니 산모님", triggerJobId: "job-1", attempts: 1, providerAcceptanceState: "prepared",
                variables: { retryOfLogId: "77", retryAttempt: "2", retrySafety: "uncertain" } });
            expect(draft.providerAcceptanceFingerprint).not.toBe("source-fingerprint");
            expect(draft.providerAcceptanceFingerprint).toBe(buildSmsProviderAcceptanceFingerprint({
                branchId: "11111111-1111-1111-1111-111111111111", triggerJobId: "job-1", templateKey: "client_greeting_sms",
                receiver: "01087654321", message: "안녕하세요 김지니 산모님", retryAttempt: 2,
                variables: { automationKey: "CLIENT_GREETING_SMS", systemTemplateKey: "GREETING", recipientName: "김지니",
                    title: "인사 메시지", triggerType: "client_created", msgType: "AUTO", senderPhone: "0212345678",
                    retryOfLogId: "77", retryAttempt: "2", retrySafety: "uncertain" },
            }));
            return draft;
        };

        const expectReaddressedSend = () => {
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
            expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({
                receiver: "01087654321", message: "안녕하세요 김지니 산모님",
            }));
        };

        it("re-addresses an automatic retry when the client's phone changed", async () => {
            const { retryService, source, db, runAdmission } = changedPhone();

            const result = await retryService.retry(source, "automatic");

            expectReaddressedDraft(source);
            expectReaddressedSend();
            expect(result).toMatchObject({ status: "sent", providerAcceptanceState: "accepted", attempts: 2 });
            expect(source.errorMessage).not.toBe(CLIENT_PHONE_CHANGED_RETRY_REASON);
            expect(runAdmission.mock.calls.map(call => call[1])).toEqual([newReceiver, newReceiver]);
            expect(logRepository.startRetryAttempt.mock.calls[0]?.[3]).toBe(db);
            expect(messageSenderApprovalService.ensureApproved.mock.calls[0]?.[0]).toBe(source.branchId);
            expect(messageSenderApprovalService.ensureApproved.mock.calls[0]?.[1]).toBe(db);
        });

        it.each(["010-8765-4321", "010 8765 4321", "  010,8765,4321  "])(
            "stores the provider-bound phone on a retry for %s", async clientPhone => {
                const { retryService, source } = changedPhone(allow, clientPhone);

                await retryService.retry(source, "automatic");

                const draft = expectReaddressedDraft(source);
                expect(draft.recipientPhone).toBe(draft.receiver);
                expectReaddressedSend();
            },
        );

        describe.each(["automatic", "manual"] as const)("%s sender approval in a transaction", invocation => {
            const start = (retryService: SmsRetryService, source: MessageLogEntity) => invocation === "automatic"
                ? retryService.retry(source, invocation) : retryService.retryById(source.branchId!, source.id);

            it.each([ForbiddenException, NotFoundException])("records a real denial from %p as terminal", async Denial => {
                const { retryService, source, db } = changedPhone();
                const denial = new Denial("approval denied");
                messageSenderApprovalService.ensureApproved.mockRejectedValueOnce(denial);

                const result = await start(retryService, source);

                expect(result).toMatchObject({ id: 78, status: "failed", attempts: 2, nextRetryAt: null, errorMessage: denial.message });
                expect(logRepository.update).toHaveBeenCalledWith(result, db);
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            });

            it.each([
                new Error("approval read failed"),
                Object.assign(new Error("Prisma statement failed"), { code: "P2010", meta: { code: "22012" } }),
                null,
            ])("does not consume an attempt when %p", async cause => {
                const { retryService, source, db } = changedPhone();
                messageSenderApprovalService.ensureApproved.mockRejectedValueOnce(cause);

                await expectApprovalUnavailable(start(retryService, source), cause);
                expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.any(MessageLogEntity), invocation, db);
                expect(messageSenderApprovalService.ensureApproved).toHaveBeenCalledWith(source.branchId, db);
                expect(logRepository.update).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            });
        });

        it("bubbles an approval read failure from the automatic record-link admission wrapper", async () => {
            const { retryService, source, db, runAdmission } = harness({ applies: false, quietDecision: allow });
            source.templateKey = SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY;
            // Isolate approval handling after the record-link provenance fence has passed.
            jest.spyOn(retryService as unknown as { permitsRecordLinkRetry(): Promise<boolean> }, "permitsRecordLinkRetry")
                .mockResolvedValue(true);
            const cause = new Error("approval read failed");
            messageSenderApprovalService.ensureApproved.mockRejectedValueOnce(cause);

            await expectApprovalUnavailable(retryService.retry(source, "automatic"), cause);
            expect(runAdmission).toHaveBeenCalledWith(source.branchId, source.receiver, expect.any(Function));
            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.any(MessageLogEntity), "automatic", db);
            expect(messageSenderApprovalService.ensureApproved).toHaveBeenCalledWith(source.branchId, db);
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each(["automatic", "manual"] as const)("propagates the %s record-link approval precheck error without writing", async invocation => {
            const { retryService, source, db } = harness({ quietDecision: allow });
            source.templateKey = SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY;
            logRepository.findByIdInBranch.mockResolvedValue(source);
            const before = structuredClone(source);
            const cause = new Error("record-link approval read failed");
            const error = new SmsRetryApprovalUnavailableError(cause);
            const precheck = jest.spyOn(retryService as unknown as { permitsRecordLinkRetry(): Promise<boolean> }, "permitsRecordLinkRetry")
                .mockRejectedValue(error);

            const result = invocation === "automatic" ? retryService.retry(source, invocation)
                : retryService.retryById(source.branchId!, source.id);

            await expect(result).rejects.toBe(error);
            if (invocation === "manual") expect(mapRetryProblem(error)).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", status: 503 });
            expect(precheck).toHaveBeenCalledWith(source, db, invocation);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(db.message_log.updateMany).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
            expect(source).toMatchObject(before);
        });

        it.each([
            ["no client ID", null],
            ["a different client ID", 8],
        ] as const)("supersedes an automatic retry with %s on the failed log when the job client's phone changed", async (_label, clientId) => {
            const { retryService, source, db } = changedPhone();
            source.clientId = clientId;

            const result = await retryService.retry(source, "automatic");

            expect(source).toMatchObject({ errorMessage: CLIENT_PHONE_CHANGED_RETRY_REASON, nextRetryAt: null });
            expect(result).toBe(source);
            expect(logRepository.update).toHaveBeenCalledWith(source, db);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each([
            ["same number", "01012345678", "01012345678", true],
            ["different formatting", "010-1234-5678", "01012345678", true],
            ["same unnormalizable number after trimming", " 12345 ", "12345", true],
            ["different unnormalizable number", "12346", "12345", false],
            ["missing phone", null, "01012345678", false],
            ["blank phone", "   ", "01012345678", false],
        ] as const)("handles %s in a legacy client retry", async (_label, currentPhone, receiver, sends) => {
            const { retryService, source, db } = harness({ clientPhone: currentPhone });
            source.receiver = receiver;
            aligoService.sendSms.mockResolvedValue({ ...okResponse, request: { ...okResponse.request, receiver } });

            const result = await retryService.retry(source, "automatic");

            expect(db.client.findFirst).toHaveBeenCalledWith({
                where: { id: source.clientId, branchId: source.branchId, deletedAt: null }, select: { phone: true },
            });
            if (sends) {
                expect(result?.status).toBe("sent");
                expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
                expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver }));
            } else {
                expect(result).toBe(source);
                expect(source).toMatchObject({ errorMessage: CLIENT_PHONE_CHANGED_RETRY_REASON, nextRetryAt: null });
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            }
        });

        it.each([false, true])("handles a coverage-only client with changed phone=%s like a legacy retry", async (phoneChanged) => {
            const taskAutomationReference = createAgentAutomationTaskCommitReference({
                actionId: "11111111-1111-4111-8111-111111111111",
                taskId: "22222222-2222-4222-8222-222222222222",
                taskRevision: 1,
                authorities: [],
                coverages: [{ id: "33333333-3333-4333-8333-333333333333", recordDigest: "a".repeat(64), scopeDigest: "b".repeat(64) }],
            });
            const { retryService, source } = harness({
                clientPhone: phoneChanged ? "01087654321" : "01012345678",
                job: { payload: { taskAutomationReference } },
            });
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            if (phoneChanged) {
                expect(result).toBe(source);
                expect(source.errorMessage).toBe(CLIENT_PHONE_CHANGED_RETRY_REASON);
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            } else {
                expect(result?.status).toBe("sent");
                expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }));
            }
        });

        it("automatically retries an employee-bound message using the employee receiver", async () => {
            const { retryService, source, db } = harness({
                clientPhone: "01087654321",
                job: { recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, employeeScheduleId: 19 },
            });
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            expect(result?.status).toBe("sent");
            expect(db.client.findFirst).not.toHaveBeenCalled();
            expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }));
        });

        it("continues automatic retry when the client phone lookup returns no row", async () => {
            const { retryService, source, db } = harness();
            db.client.findFirst
                .mockResolvedValueOnce({ smsAutomationEnabled: true, phone: "01087654321" }) // The existing recipient safeguard passes.
                .mockResolvedValueOnce(null);
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            expect(db.client.findFirst).toHaveBeenCalledWith({
                where: { id: source.clientId, branchId: source.branchId, deletedAt: null }, select: { phone: true },
            });
            expect(source.errorMessage).not.toBe(CLIENT_PHONE_CHANGED_RETRY_REASON);
            expect(result?.status).toBe("sent");
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }));
        });

        // These synthetic job combinations isolate each exclusion from the others.
        it.each([
            ["a caregiver template", { templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE }],
            ["the service-record-link rule", { ruleId: SERVICE_RECORD_LINK_RULE_ID }],
            ["a standalone receipt", { standaloneRequestId: "44444444-4444-4444-8444-444444444444" }],
            ["a client recipient with an employee schedule", { employeeScheduleId: 19 }],
            ["a non-client recipient without an employee schedule", { recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE }],
        ] as const)("continues automatic retry for %s after a client phone change", async (_label, job) => {
            const { retryService, source } = harness({ clientPhone: "01087654321", job });
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            expect(source.errorMessage).not.toBe(CLIENT_PHONE_CHANGED_RETRY_REASON);
            expect(result?.status).toBe("sent");
            expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
            expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }));
        });

        it("re-addresses a manual retry when the client's phone changed", async () => {
            const { retryService, source, db, runAdmission } = changedPhone();

            const result = await retryService.retryById(source.branchId!, source.id);

            expectReaddressedDraft(source);
            expectReaddressedSend();
            expect(result).toMatchObject({ status: "sent", providerAcceptanceState: "accepted", attempts: 2 });
            expect(runAdmission.mock.calls.map(call => call[1])).toEqual([source.receiver, newReceiver, newReceiver]);
            expect(logRepository.startRetryAttempt.mock.calls[0]?.[3]).toBe(db);
            expect(messageSenderApprovalService.ensureApproved.mock.calls[0]?.[0]).toBe(source.branchId);
            expect(messageSenderApprovalService.ensureApproved.mock.calls[0]?.[1]).toBe(db);
        });

        type SourceClaimChange = Partial<Pick<MessageLogEntity, "status" | "nextRetryAt" | "updatedAt">>;

        const setFamilyWithStartedChild = (source: MessageLogEntity, sourceChange: SourceClaimChange | null) => {
            const child = Object.assign(createSmsRetryLog(source.templateKey, 78), {
                status: "pending", providerAcceptanceState: "started", providerCallStartedAt: new Date(0),
                variables: { retryOfLogId: String(source.id) },
            });
            const family = sourceChange === null ? [child] : [Object.assign(createSmsRetryLog(), structuredClone(source), sourceChange), child];
            // The contender appears after the manual preflight but before the branch-locked family read.
            logRepository.findRetryFamilyInBranch.mockImplementation(async (_branch, _id, tx) => tx ? family : [source]);
        };

        const staleSources: { label: string; change: SourceClaimChange | null }[] = [
            { label: "updatedAt changed", change: { updatedAt: new Date(0) } },
            { label: "nextRetryAt changed", change: { nextRetryAt: null } },
            { label: "status changed", change: { status: "pending" } },
            { label: "source missing", change: null },
        ];

        describe.each(["automatic", "manual"] as const)("%s claim on a changed phone", invocation => {
            it.each(staleSources)("reports a lost claim when $label", async ({ change }) => {
                const { retryService, source, db } = changedPhone();
                const originalError = source.errorMessage;
                setFamilyWithStartedChild(source, change);
                logRepository.startRetryAttempt.mockResolvedValueOnce({ kind: "lost" });

                if (invocation === "automatic") {
                    await expect(retryService.retry(source, invocation)).resolves.toBeNull();
                } else {
                    await expect(retryService.retryById(source.branchId!, source.id)).rejects.toMatchObject({
                        status: 409, response: { code: "REQUEST_CONFLICT" },
                    });
                }

                expect(logRepository.startRetryAttempt).toHaveBeenCalledTimes(1);
                expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.objectContaining({ receiver: newReceiver }), invocation, db);
                expect(logRepository.update).not.toHaveBeenCalled();
                expect(source.errorMessage).toBe(originalError);
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            });

            it("keeps delivery unconfirmed when an unchanged source has a started child", async () => {
                const { retryService, source, db } = changedPhone();
                setFamilyWithStartedChild(source, {});

                if (invocation === "automatic") {
                    await expect(retryService.retry(source, invocation)).resolves.toBe(source);
                    expect(source.errorMessage).toBe(CLIENT_PHONE_CHANGED_RETRY_REASON);
                    expect(logRepository.update).toHaveBeenCalledWith(source, db);
                } else {
                    await expect(retryService.retryById(source.branchId!, source.id)).rejects.toMatchObject({
                        status: 409, response: { code: "MESSAGE_RESEND_DELIVERY_UNCONFIRMED" },
                    });
                    expect(logRepository.update).not.toHaveBeenCalled();
                }

                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            });
        });

        it("reports a lost claim when deferral of a stale source moves no row", async () => {
            const { retryService, source, db } = changedPhone(() => defer());
            setFamilyWithStartedChild(source, { updatedAt: new Date(0) });
            db.message_log.updateMany.mockResolvedValue({ count: 0 });
            const { id, branchId, status, nextRetryAt, updatedAt, errorMessage } = source;

            await expect(retryService.retry(source, "automatic")).resolves.toBeNull();

            expect(db.message_log.updateMany).toHaveBeenCalledTimes(1);
            expect(db.message_log.updateMany).toHaveBeenCalledWith({
                where: { id, branchId, status, nextRetryAt, updatedAt }, data: { nextRetryAt: expect.any(Date) },
            });
            expect(source).toMatchObject({ errorMessage, nextRetryAt });
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        const carrierResult = (smsState: string, verdict = "failure", completeness: { exclusive?: boolean } = { exclusive: true }) => ({
            receiver: "01012345678", smsState, sendDate: null, verdict, ...completeness,
        });
        const carrierFailed = (...carrierResults: unknown[]): Partial<MessageLogEntity> => ({
            providerAcceptanceState: "accepted", carrierResultState: "failed", carrierResults,
        });
        const unknownCarrierResult = carrierResult("발송 완료");
        const knownFailureState = "통신사 기타 오류";
        const knownCarrierResult = carrierResult(knownFailureState);
        const incompleteCarrierResult = carrierResult(knownFailureState, "failure", { exclusive: false });
        const rejected: Partial<MessageLogEntity> = { providerAcceptanceState: "rejected" };
        const historyActor = "system:aligo-history";
        const noSubscriberReason = "발송 실패: 잘못된 번호";
        type EvidenceCase = { label: string; evidence: Partial<MessageLogEntity>; root?: Partial<MessageLogEntity> };
        const confirmed: EvidenceCase[] = [
            { label: "prepared before the provider call", evidence: { providerAcceptanceState: "prepared", providerCallStartedAt: null } },
            { label: "provider rejected", evidence: rejected },
            { label: "staff reconciliation", evidence: { providerAcceptanceState: "reconciled_not_delivered", providerReconciledBy: "staff-1" } },
            { label: "history reconciliation for a wrong number", evidence: { providerAcceptanceState: "reconciled_not_delivered",
                providerReconciledBy: historyActor, providerReconciliationReason: noSubscriberReason } },
            { label: "one known carrier failure", evidence: carrierFailed(knownCarrierResult) },
            { label: "carrier failures with only recognized tokens", evidence: carrierFailed(knownCarrierResult, carrierResult("결번")) },
            { label: "rejected child of a rejected root", evidence: rejected, root: rejected },
        ];
        const unconfirmed: EvidenceCase[] = [
            { label: "legacy with no start timestamp", evidence: { providerAcceptanceState: "legacy", providerCallStartedAt: null } },
            { label: "prepared with a start timestamp", evidence: { providerAcceptanceState: "prepared", providerCallStartedAt: new Date(0) } },
            { label: "a known carrier failure recorded without completeness", evidence: carrierFailed(carrierResult(knownFailureState, "failure", {})) },
            { label: "a known carrier failure marked incomplete", evidence: carrierFailed(incompleteCarrierResult) },
            { label: "a complete carrier failure followed by an incomplete one", evidence: carrierFailed(knownCarrierResult, incompleteCarrierResult) },
            { label: "carrier failure with an unrecognized state among known ones", evidence: carrierFailed(knownCarrierResult, unknownCarrierResult) },
            { label: "carrier failure with no failure verdict", evidence: carrierFailed(carrierResult("발송완료", "success")) },
            { label: "carrier failure with a malformed entry", evidence: carrierFailed(knownCarrierResult, { verdict: "success" }) },
            { label: "carrier failure mixed with success", evidence: carrierFailed(knownCarrierResult, carrierResult("발송완료", "success")) },
            { label: "carrier failure mixed with pending", evidence: carrierFailed(knownCarrierResult, carrierResult("전송중", "pending")) },
            { label: "carrier failure mixed with missing", evidence: carrierFailed(knownCarrierResult, {
                ...knownCarrierResult, smsState: null, sendDate: null, verdict: "missing",
            }) },
            { label: "carrier failure with a malformed receiver only", evidence: carrierFailed({ ...knownCarrierResult, receiver: 123 }) },
            { label: "provider acceptance without a failed carrier result", evidence: { providerAcceptanceState: "accepted" } },
            { label: "history reconciliation with an absent outcome", evidence: { providerAcceptanceState: "reconciled_not_delivered",
                providerReconciledBy: historyActor, providerReconciliationReason: "발송 실패: 응답 없음", errorMessage: noSubscriberReason } },
            { label: "reconciliation without an actor", evidence: { providerAcceptanceState: "reconciled_not_delivered", providerReconciledBy: null } },
            { label: "rejected child of a root with unrecognized carrier failure", evidence: rejected, root: carrierFailed(unknownCarrierResult) },
        ];
        const setEvidence = (source: MessageLogEntity, { evidence, root }: EvidenceCase) => {
            Object.assign(source, evidence);
            if (!root) return;
            const ancestor = Object.assign(createSmsRetryLog(source.templateKey, 76), root);
            source.variables = { ...source.variables, retryOfLogId: String(ancestor.id) };
            logRepository.findRetryFamilyInBranch.mockResolvedValue([ancestor, source]);
        };

        describe.each(["automatic", "manual"] as const)("%s re-addressing evidence", invocation => {
            it.each(confirmed)("sends to the current number after $label", async evidenceCase => {
                const { retryService, source, db } = changedPhone();
                setEvidence(source, evidenceCase);

                const result = invocation === "automatic" ? await retryService.retry(source, invocation)
                    : await retryService.retryById(source.branchId!, source.id);

                expect(result).toMatchObject({ receiver: newReceiver, status: "sent" });
                expect(logRepository.findRetryFamilyInBranch).toHaveBeenCalledWith(source.branchId, source.id, db);
                expectReaddressedSend();
            });

            it.each(unconfirmed)("does not re-address after $label", async evidenceCase => {
                const { retryService, source, db } = changedPhone();
                setEvidence(source, evidenceCase);
                const before = structuredClone(source);

                if (invocation === "automatic") {
                    await expect(retryService.retry(source, invocation)).resolves.toBe(source);
                    expect(source).toMatchObject({ errorMessage: CLIENT_PHONE_CHANGED_RETRY_REASON, nextRetryAt: null, attempts: before.attempts });
                    expect(logRepository.update).toHaveBeenCalledTimes(1);
                    expect(logRepository.update).toHaveBeenCalledWith(source, db);
                } else {
                    const error = await retryService.retryById(source.branchId!, source.id).catch((failure: unknown) => failure);
                    expect(error).toBeInstanceOf(ConflictException);
                    expect(mapRetryProblem(error)).toMatchObject({ status: 409, code: "MESSAGE_RESEND_DELIVERY_UNCONFIRMED" });
                    expect(source).toMatchObject(before);
                    expect(logRepository.update).not.toHaveBeenCalled();
                }
                expect(logRepository.findRetryFamilyInBranch).toHaveBeenCalledWith(source.branchId, source.id, db);
                expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            });

            it.each(unconfirmed)("keeps a same-number retry after $label", async evidenceCase => {
                const { retryService, source, db } = changedPhone(allow, "010-1234-5678");
                setEvidence(source, evidenceCase);
                aligoService.sendSms.mockResolvedValue(okResponse);

                const result = invocation === "automatic" ? await retryService.retry(source, invocation)
                    : await retryService.retryById(source.branchId!, source.id);

                expect(result).toMatchObject({ receiver: source.receiver, status: "sent" });
                expect(logRepository.findRetryFamilyInBranch).not.toHaveBeenCalledWith(source.branchId, source.id, db);
                expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }));
            });
        });

        it.each([
            { timing: "quiet hours end first", count: 1, untilRelease: 120_000, expectedDelay: 120_000 },
            { timing: "retry interval elapses first", count: 1, untilRelease: 600_000, expectedDelay: 300_000 },
            { timing: "retry interval is below one minute", count: 1, untilRelease: 600_000, retryDelay: 10_000, expectedDelay: 60_000 },
            { timing: "source claim was lost", count: 0, untilRelease: 600_000, expectedDelay: 300_000 },
        ])("defers a re-addressed automatic retry when $timing", async ({ count, untilRelease, retryDelay, expectedDelay }) => {
            const { retryService, source, db, runAdmission } = changedPhone(receiver => receiver === newReceiver ? defer() : allow());
            const now = releaseAt.getTime() - untilRelease;
            nowSpy.mockReturnValue(now);
            if (retryDelay !== undefined) jest.spyOn(retryService, "getRetryDelayMs").mockResolvedValue(retryDelay);
            db.message_log.updateMany.mockResolvedValue({ count });
            const { id, branchId, status, nextRetryAt, updatedAt, attempts, errorMessage } = source;

            const result = await retryService.retry(source, "automatic");

            expect(db.message_log.updateMany).toHaveBeenCalledTimes(1);
            expect(db.message_log.updateMany).toHaveBeenCalledWith({
                where: { id, branchId, status, nextRetryAt, updatedAt }, data: { nextRetryAt: new Date(now + expectedDelay) },
            });
            expect(result).toBe(count === 1 ? source : null);
            expect(source).toMatchObject({ status, attempts, errorMessage });
            expect(runAdmission.mock.calls.map(call => call[1])).toEqual([newReceiver]);
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each(["CANCEL", "ALLOW"] as const)("applies %s after a parked automatic retry comes due again", async action => {
            const quietDecision = jest.fn().mockImplementationOnce(defer).mockReturnValue({ action, reevaluateAt: null });
            const { retryService, source, db } = changedPhone(quietDecision);
            const now = releaseAt.getTime() - 600_000;
            nowSpy.mockReturnValue(now);

            await expect(retryService.retry(source, "automatic")).resolves.toBe(source);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();

            // Reload the guarded write as the scheduler would, before the original release time.
            const { nextRetryAt } = db.message_log.updateMany.mock.calls[0]![0].data;
            expect(nextRetryAt).toEqual(new Date(now + 300_000));
            Object.assign(source, { nextRetryAt, updatedAt: new Date(now) });
            nowSpy.mockReturnValue(nextRetryAt.getTime());
            const result = await retryService.retry(source, "automatic");

            const draft = expectReaddressedDraft(source);
            expect(quietDecision.mock.calls).toEqual([[newReceiver], [newReceiver], [newReceiver]]);
            if (action === "CANCEL") {
                expect(db.message_log.updateMany).toHaveBeenCalledWith({
                    where: { id: 78, branchId: source.branchId, providerAcceptanceState: "prepared",
                        providerAcceptanceKey: draft.providerAcceptanceKey, providerAcceptanceFingerprint: draft.providerAcceptanceFingerprint },
                    data: expect.objectContaining({ status: "failed", nextRetryAt: null, errorMessage: "message_quiet_hours:CANCEL" }),
                });
                expect(result).toMatchObject({ receiver: newReceiver, status: "failed", errorMessage: "message_quiet_hours:CANCEL" });
                expect(aligoService.sendSms).not.toHaveBeenCalled();
            } else {
                expect(result).toMatchObject({ receiver: newReceiver, status: "sent", providerAcceptanceState: "accepted", attempts: 2 });
                expectReaddressedSend();
            }
        });

        it("refuses a re-addressed manual retry when the new receiver is deferred", async () => {
            const { retryService, source, db, runAdmission } = changedPhone(receiver => receiver === newReceiver ? defer() : allow());

            await expect(retryService.retryById(source.branchId!, source.id)).rejects.toMatchObject({
                status: 409, response: { code: "REQUEST_CONFLICT" },
            });

            expect(runAdmission.mock.calls.map(call => call[1])).toEqual([source.receiver, newReceiver]);
            expect(db.message_log.updateMany).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("uses the existing recipient conflict when quiet hours begin between the two automatic checks", async () => {
            const quietDecision = jest.fn().mockImplementationOnce(allow).mockImplementationOnce(defer);
            const { retryService, source } = changedPhone(quietDecision);
            let storedRetry: MessageLogEntity;
            logRepository.findByIdInBranch.mockImplementation(async (_branch: string, id: number) => id === source.id ? source : storedRetry);
            logRepository.startRetryAttempt.mockImplementation((parent, draft) => {
                const started = persistRetryAttempt(parent, draft);
                storedRetry = started.log;
                return started;
            });

            await expect(retryService.retry(source, "automatic")).rejects.toMatchObject({
                status: 409, response: { code: "REQUEST_CONFLICT" },
            });
            expectReaddressedDraft(source);
            expect(quietDecision.mock.calls).toEqual([[newReceiver], [newReceiver]]);
            expect(logRepository.transitionQuietRetry).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each(["automatic", "manual"] as const)("records a quiet-hours cancellation of a re-addressed %s retry", async invocation => {
            const { retryService, source, db, runAdmission } = changedPhone(receiver =>
                receiver === newReceiver ? { action: "CANCEL", reevaluateAt: null } : allow());

            const result = invocation === "automatic" ? await retryService.retry(source, invocation)
                : await retryService.retryById(source.branchId!, source.id);

            const draft = expectReaddressedDraft(source);
            expect(db.message_log.updateMany).toHaveBeenCalledWith({
                where: { id: 78, branchId: source.branchId, providerAcceptanceState: "prepared",
                    providerAcceptanceKey: draft.providerAcceptanceKey, providerAcceptanceFingerprint: draft.providerAcceptanceFingerprint },
                data: expect.objectContaining({ status: "failed", nextRetryAt: null, errorMessage: "message_quiet_hours:CANCEL" }),
            });
            expect(result).toMatchObject({ receiver: newReceiver, status: "failed", errorMessage: "message_quiet_hours:CANCEL" });
            expect(logRepository.update).toHaveBeenCalledWith(source, db);
            expect(runAdmission.mock.calls.map(call => call[1])).toEqual(invocation === "automatic"
                ? [newReceiver, newReceiver] : [source.receiver, newReceiver, newReceiver]);
            expect(logRepository.transitionQuietRetry).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("takes the branch lock before starting an unchanged manual candidate", async () => {
            const { retryService, source, db, runAdmission } = harness({ quietDecision: allow });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue(okResponse);

            await expect(retryService.retryById(source.branchId!, source.id)).resolves.toMatchObject({ status: "sent", receiver: source.receiver });

            expect(runAdmission.mock.invocationCallOrder[0]).toBeLessThan(logRepository.startRetryAttempt.mock.invocationCallOrder[0]!);
            expect(runAdmission.mock.calls.map(call => [call[1], call[3]])).toEqual([
                [source.receiver, undefined], [source.receiver, db], [source.receiver, db],
            ]);
            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.objectContaining({ receiver: source.receiver }), "manual", db);
            expect(aligoService.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }));
        });

        it("still holds an unchanged manual candidate under DEFER for the stored receiver", async () => {
            const { retryService, source, db, runAdmission } = harness({ quietDecision: defer });
            let storedRetry: MessageLogEntity;
            logRepository.findByIdInBranch.mockImplementation(async (_branch: string, id: number) => id === source.id ? source : storedRetry);
            logRepository.startRetryAttempt.mockImplementation((parent, draft) => {
                const started = persistRetryAttempt(parent, draft);
                storedRetry = started.log;
                return started;
            });
            logRepository.transitionQuietRetry.mockImplementation(async (log: MessageLogEntity, hold: MessageQuietHold) => {
                storedRetry = Object.assign(createSmsRetryLog(), log, { nextRetryAt: hold.releaseAt,
                    variables: { ...log.variables, ...messageQuietHoldVariables(hold), retrySafety: "quiet-deferred" } });
            });

            await expect(retryService.retryById(source.branchId!, source.id)).resolves.toMatchObject({
                receiver: source.receiver, status: "pending", providerAcceptanceState: "prepared", nextRetryAt: releaseAt,
            });
            expect(runAdmission.mock.calls.map(call => call[1])).toEqual([source.receiver, source.receiver, source.receiver]);
            expect(logRepository.transitionQuietRetry).toHaveBeenCalledWith(expect.objectContaining({ receiver: source.receiver }),
                expect.objectContaining({ releaseAt }), false, db, undefined, "manual", "test-sender");
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("does not consume an attempt for an approval read failure on an unchanged manual candidate", async () => {
            const { retryService, source, db } = harness({ quietDecision: allow });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            const cause = new Error("approval read failed");
            messageSenderApprovalService.ensureApproved.mockRejectedValueOnce(cause);

            await expectApprovalUnavailable(retryService.retryById(source.branchId!, source.id), cause);
            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.objectContaining({ receiver: source.receiver }), "manual", db);
            expect(messageSenderApprovalService.ensureApproved).toHaveBeenCalledWith(source.branchId, db);
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("preserves a lost claim for an unchanged manual candidate inside the wrapper", async () => {
            const { retryService, source, db } = harness({ quietDecision: allow });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            logRepository.startRetryAttempt.mockResolvedValueOnce({ kind: "lost" });

            await expect(retryService.retryById(source.branchId!, source.id)).rejects.toMatchObject({ status: 409 });
            expect(messageSenderApprovalService.ensureApproved).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.objectContaining({ receiver: source.receiver }), "manual", db);
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("preserves quiet-hours cancellation for an unchanged manual candidate", async () => {
            const { retryService, source, db } = harness({ quietDecision: () => ({ action: "CANCEL", reevaluateAt: null }) });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            await expect(retryService.retryById(source.branchId!, source.id)).resolves.toMatchObject({
                receiver: source.receiver, status: "failed", errorMessage: "message_quiet_hours:CANCEL",
            });
            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.objectContaining({ receiver: source.receiver }), "manual", db);
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each([
            ["same phone", "01012345678"], ["reformatted phone", " +82 10-1234-5678 "],
            ["blank phone", "   "], ["invalid phone", "12345"], ["missing client", null],
        ] as const)("keeps the stored recipient and fingerprint for a manual candidate with %s", async (label, clientPhone) => {
            const { retryService, source, db } = harness({ clientPhone, quietDecision: allow });
            if (label === "missing client") db.client.findFirst.mockResolvedValueOnce(null);
            source.recipientPhone = "010-1234-5678";
            source.providerAcceptanceFingerprint = "original-fingerprint";
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue(okResponse);

            await retryService.retryById(source.branchId!, source.id);

            expect(logRepository.startRetryAttempt).toHaveBeenCalledWith(source, expect.objectContaining({ receiver: source.receiver,
                recipientPhone: source.recipientPhone, providerAcceptanceFingerprint: "original-fingerprint" }), "manual", db);
        });

        it.each([
            { name: "coverage-only task", job: { payload: { taskAutomationReference: { coverages: [{ id: "coverage" }] } } } },
            { name: "task seal", job: { payload: { agentAutomationSeal: { version: 1 } } } },
            { name: "ADMIN_DIRECT source", variables: { origin: "ADMIN_DIRECT" } },
            { name: "staff recipient bindings", variables: { manualRecipientBindings: "{}" } },
            { name: "manual job", job: { ruleId: `${MANUAL_SMS_RULE_PREFIX}test` } },
            { name: "caregiver template", job: { templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE } },
            { name: "employee recipient", job: { recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, employeeScheduleId: 19 } },
            { name: "record-link rule", job: { ruleId: SERVICE_RECORD_LINK_RULE_ID } },
            { name: "standalone receipt", job: { standaloneRequestId: "44444444-4444-4444-8444-444444444444" } },
            { name: "no job binding", noJob: true },
            { name: "no log client", noClient: true },
            { name: "no quiet-hours service", noQuiet: true },
        ])("keeps the stored receiver for a manual retry with $name after a client phone change", async fixture => {
            const { retryService, source } = harness({ clientPhone: newClientPhone, job: fixture.job,
                quietDecision: fixture.noQuiet ? undefined : allow });
            if (fixture.noJob) source.triggerJobId = null;
            if (fixture.noClient) source.clientId = null;
            if (fixture.variables) Object.assign(source.variables, fixture.variables);
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue(okResponse);

            await retryService.retryById(source.branchId!, source.id);

            expect(logRepository.startRetryAttempt.mock.calls[0]?.[1]).toMatchObject({ receiver: source.receiver });
        });

        it("keeps the legacy automatic supersede for a staff-sent log in the activation boundary", async () => {
            const { retryService, source } = changedPhone();
            source.variables["origin"] = "ADMIN_DIRECT";

            await expect(retryService.retry(source, "automatic")).resolves.toBe(source);

            expect(source).toMatchObject({ errorMessage: CLIENT_PHONE_CHANGED_RETRY_REASON, nextRetryAt: null });
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it.each(["accepted", "rejected"])("keeps the new number and inherited attempt count when the next automatic attempt is %s", async outcome => {
            const { retryService, source, runAdmission } = changedPhone();
            const reject = { ...newReceiverResponse, response: { result_code: -999, message: "일시적인 서버 장애", success_cnt: 0, error_cnt: 1 } };
            aligoService.sendSms.mockResolvedValueOnce(reject).mockResolvedValueOnce(outcome === "accepted" ? newReceiverResponse : reject);
            logRepository.startRetryAttempt.mockImplementationOnce(persistRetryAttempt).mockImplementationOnce((parent, draft) => {
                const started = persistRetryAttempt(parent, draft);
                return { ...started, log: Object.assign(started.log, { id: 79 }) };
            });

            const first = await retryService.retry(source, "automatic");
            const firstDraft = expectReaddressedDraft(source);
            expectReaddressedSend();
            expect(first).toMatchObject({ status: "failed", attempts: 2, providerAcceptanceState: "rejected", nextRetryAt: expect.any(Date) });
            nowSpy.mockReturnValue(first!.nextRetryAt!.getTime());

            const second = await retryService.retry(first!, "automatic");

            const [parent, draft] = logRepository.startRetryAttempt.mock.calls[1]! as [MessageLogEntity, MessageLogEntity];
            expect(parent).toBe(first);
            expect(draft).toMatchObject({ receiver: newReceiver, recipientPhone: newReceiver, attempts: 2,
                providerAcceptanceFingerprint: firstDraft.providerAcceptanceFingerprint, variables: { retryOfLogId: "78", retryAttempt: "3" } });
            expect(runAdmission.mock.calls.every(call => call[1] === newReceiver)).toBe(true);
            expect(aligoService.sendSms).toHaveBeenCalledTimes(2);
            expect(aligoService.sendSms).toHaveBeenLastCalledWith(expect.objectContaining({ receiver: newReceiver, message: source.messageBody }));
            expect(second).toMatchObject({ status: outcome === "accepted" ? "sent" : "failed", attempts: 3,
                providerAcceptanceState: outcome, nextRetryAt: null });
        });

        it.each(["partial", "uncertain", "delivered"])("does not retry a %s source after the client's phone changed", async state => {
            const { retryService, source } = changedPhone();
            if (state === "delivered") {
                source.markSent();
                source.providerAcceptanceState = "reconciled_delivered";
            } else {
                source.variables["retrySafety"] = state;
            }
            const retry = jest.spyOn(retryService, "retry");
            // Mirror findPendingRetriesSystemScope's status and due-time selection without querying a real DB.
            const schedulerRepo = { ...logRepository, findPendingRetriesSystemScope: jest.fn(async () =>
                [source].filter(log => log.status !== "sent" && log.nextRetryAt && log.nextRetryAt.getTime() <= Date.now())) };
            nowSpy.mockReturnValue(source.nextRetryAt?.getTime() ?? Date.now());
            const scheduler = new MessageRetrySchedulerService(schedulerRepo as never, retryService, { holdsLease: () => true } as never);

            await expect(retryService.retryById(source.branchId!, source.id)).rejects.toMatchObject({ status: 409 });
            await scheduler.retryFailedMessages();

            expect(schedulerRepo.findPendingRetriesSystemScope).toHaveBeenCalledTimes(1);
            expect(retry).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("supersedes an automatic retry of a job-bound log whose recipient flag is off: no retry row, no send", async () => {
            const { retryService, source, db } = harness({ clientEnabled: false });

            const result = await retryService.retry(source, "automatic");

            expect(result).toBe(source);
            expect(source).toMatchObject({ status: "failed", nextRetryAt: null });
            expect(source.errorMessage).toBe("sms_automation_safeguard:recipient");
            expect(logRepository.update).toHaveBeenCalledWith(source, db);
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("still lets an admin retryById of the same log proceed", async () => {
            const { retryService, source } = harness({ clientEnabled: false });
            logRepository.findByIdInBranch.mockResolvedValue(source);
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retryById(source.branchId!, source.id);

            expect(result.status).toBe("sent");
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        });

        it("retries normally when rule, recipient and branch all allow", async () => {
            const { retryService, source } = harness();
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            expect(result?.status).toBe("sent");
            expect(aligoService.sendSms).toHaveBeenCalledTimes(1);
        });

        it("supersedes an automatic retry of an AI-agent SMS log (outside the activation boundary) when the branch switch is off", async () => {
            const { retryService, source, db } = harness({
                applies: false, branchOn: false,
                job: { ruleId: "agent-sms:11111111-1111-1111-1111-111111111111", dedupeKey: "agent-sms:action-1", clientId: null },
            });

            const result = await retryService.retry(source, "automatic");

            expect(result).toBe(source);
            expect(source.errorMessage).toBe("sms_automation_safeguard:branch");
            expect(logRepository.update).toHaveBeenCalledWith(source);
            expect(db.message_trigger_rule.findFirst).not.toHaveBeenCalled();
            expect(logRepository.startRetryAttempt).not.toHaveBeenCalled();
            expect(aligoService.sendSms).not.toHaveBeenCalled();
        });

        it("leaves an automatic retry of an admin-direct job alone", async () => {
            const { retryService, source, db } = harness({
                applies: false, branchOn: false, clientEnabled: false,
                job: {
                    ruleId: "system:service_record_link", templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                    dedupeKey: "system:service_record_link:schedule:10:primary:manual:3f2b1c9e-0a4d-4b6e-9d11-5c7a8e2f4b10",
                },
            });
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            expect(result?.status).toBe("sent");
            expect(db.client.findFirst).not.toHaveBeenCalled();
        });

        it("does not consult the safeguard for a log with no job", async () => {
            const { retryService, source, db } = harness({ clientEnabled: false, applies: false });
            source.triggerJobId = null;
            aligoService.sendSms.mockResolvedValue(okResponse);

            const result = await retryService.retry(source, "automatic");

            expect(result?.status).toBe("sent");
            expect(db.message_trigger_job.findFirst).not.toHaveBeenCalled();
        });
    });

});


describe("TIME-2 branch SMS retry timing", () => {
    const branchId = "11111111-1111-1111-1111-111111111111";
    const rejection = { request: { receiver: "01012345678" }, response: { result_code: -999, message: "일시적인 서버 장애" } };
    const accepted = { request: { receiver: "01012345678" }, response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0 } };
    const policy = (interval: number | null | "corrupt" | "unavailable") => {
        const execute = jest.fn(async () => {
            if (interval === "unavailable") throw new Error("policy unavailable");
            return interval === null ? null : JSON.stringify({ ...defaultMessageAutomationPolicy(), smsRetryIntervalMinutes: interval });
        });
        const settings = new SystemSettingService({ execute } as never, {} as never);
        jest.spyOn(settings, "getMessageSettingsPolicyEnabled").mockResolvedValue(true);
        return settings;
    };
    const begin = async (log: MessageLogEntity) => {
        log.markProviderCallStarted(new Date(Date.now()));
        return log;
    };
    const retryHarness = (settings = policy(1), bound = true) => {
        const source = MessageLogEntity.create({ branchId, provider: "aligo_sms", templateKey: "client_greeting_sms",
            ...(bound ? { triggerJobId: "job-time-2" } : {}), receiver: "01012345678", messageBody: "timing fixture",
            variables: { retrySafety: "provider-rejected" } });
        Object.assign(source, { id: 77, status: "failed", attempts: 1, nextRetryAt: new Date("2026-11-03T21:00:00+09:00") });
        const checkpoints: { due: Date | null; state: string }[] = [];
        const logs = {
            findByIdInBranch: jest.fn(async (branch: string) => branch === branchId ? source : null),
            findRetryFamilyInBranch: jest.fn().mockResolvedValue([]),
            hasNewerServiceRecordSmsInBranch: jest.fn().mockResolvedValue(false),
            findPendingRetriesSystemScope: jest.fn().mockResolvedValue([source]),
            startRetryAttempt: jest.fn(async (_source: MessageLogEntity, draft: MessageLogEntity) => {
                checkpoints.push({ due: draft.nextRetryAt, state: draft.providerAcceptanceState });
                Object.assign(draft, { id: 78 });
                return { kind: "started", log: draft };
            }), update: jest.fn(),
        };
        const aligo = { sendSms: jest.fn().mockResolvedValue(rejection) };
        const activation = { runAutomaticRetryIfEnabled: jest.fn().mockResolvedValue({ applies: false, allowed: true }),
            readJobRuleRetryPermission: jest.fn().mockResolvedValue("on") };
        const beginProviderCall = jest.fn(begin);
        const retry: SmsRetryService = Reflect.construct(SmsRetryService, [logs, aligo, { ensureApproved: jest.fn() }, { beginProviderCall },
            activation, undefined, undefined, undefined, { checkJobById: jest.fn().mockResolvedValue({ allowed: true }) }, settings]);
        const scheduler = () => new MessageRetrySchedulerService(logs as never, retry, { holdsLease: () => true } as never, settings);
        return { source, logs, aligo, retry, checkpoints, scheduler, activation, beginProviderCall };
    };
    const deliveryHarness = (settings = policy(1), manualOwned = false) => {
        const job = MessageTriggerJobEntity.create({ branchId, ruleId: manualOwned ? "agent-sms:timing" : "rule-time-2",
            scheduledFor: new Date("2026-11-03T21:00:00+09:00"), recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: "01012345678", templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            dedupeKey: manualOwned ? "agent-sms:timing" : "time-2",
            payload: { memberId: "7", recipientName: "fixture", recipientPhone: "01012345678", templateVariables: { name: "fixture" } } });
        Object.assign(job, { id: "job-time-2" });
        const logs = { save: jest.fn(async (log: MessageLogEntity) => log), update: jest.fn() };
        const aligo = { sendSms: jest.fn().mockResolvedValue(rejection) };
        const delivery: SmsTriggerDeliveryService = Reflect.construct(SmsTriggerDeliveryService, [aligo,
            { getByKeyForBranch: jest.fn().mockResolvedValue({ content: "{{name}} fixture" }) }, logs,
            { prepare: (log: MessageLogEntity) => logs.save(log), beginProviderCall: begin },
            undefined, createLegacyAutomationDeliveryGate(), undefined, settings]);
        return { job, logs, aligo, delivery };
    };
    beforeEach(() => {
        jest.spyOn(Date, "now").mockReturnValue(new Date("2026-11-03T21:00:00+09:00").getTime());
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    it.each([[1, "2026-11-03T21:01:00+09:00"], [5, "2026-11-03T21:05:00+09:00"], [null, "2026-11-03T21:05:00+09:00"]] as const)(
        "initial rejection uses interval %s (missing settings default5)", async (interval, due) => {
            const { delivery, job, logs, aligo } = deliveryHarness(policy(interval));
            await expect(delivery.sendJob(job)).resolves.toBe(false);
            expect(aligo.sendSms).toHaveBeenCalledTimes(1);
            expect(logs.save.mock.calls[0]![0].nextRetryAt).toEqual(new Date(due));
        });
    it.each([[1, "2026-11-03T21:01:00+09:00"], [5, "2026-11-03T21:05:00+09:00"], [null, "2026-11-03T21:05:00+09:00"]] as const)(
        "automatic retry uses interval %s for prepared recovery and rejection", async (interval, due) => {
            const { retry, source, checkpoints, aligo } = retryHarness(policy(interval));
            const result = await retry.retry(source, "automatic");
            expect(checkpoints).toEqual([{ due: new Date(due), state: "prepared" }]);
            expect(result?.nextRetryAt).toEqual(new Date(due));
            expect(aligo.sendSms).toHaveBeenCalledTimes(1);
        });
    it.each(["corrupt", "unavailable", "missing-dependency"] as const)("initial delivery refuses %s before log/provider", async (failure) => {
        const h = deliveryHarness();
        Object.assign(h.delivery, { systemSettingService: failure === "missing-dependency" ? undefined : policy(failure) });
        await expect(h.delivery.sendJob(h.job)).rejects.toThrow();
        expect(h.logs.save).not.toHaveBeenCalled();
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it.each(["automatic", "manual"] as const)("%s retry refuses corrupt/unavailable policy before admission/provider", async (invocation) => {
        for (const invalid of ["corrupt", "unavailable"] as const) {
            const h = retryHarness(policy(invalid));
            await expect(h.retry.retry(h.source, invocation)).rejects.toThrow();
            expect(h.logs.startRetryAttempt).not.toHaveBeenCalled();
            expect(h.aligo.sendSms).not.toHaveBeenCalled();
        }
    });
    it("missing retry dependency fails closed before admission/provider", async () => {
        const h = retryHarness();
        Object.assign(h.retry, { systemSettingService: undefined });
        await expect(h.retry.retry(h.source, "manual")).rejects.toThrow();
        expect(h.logs.startRetryAttempt).not.toHaveBeenCalled();
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it.each([true, false])("explicit history bound=%s keeps prepared recovery then parks rejection", async (bound) => {
        const h = retryHarness(policy(1), bound);
        const result = await h.retry.retryById(branchId, h.source.id);
        expect(h.checkpoints).toEqual([{ due: new Date("2026-11-03T21:01:00+09:00"), state: "prepared" }]);
        expect(result.nextRetryAt).toBeNull();
        expect(result.variables["retrySafety"]).toBe("manual-provider-rejected");
        expect(h.aligo.sendSms).toHaveBeenCalledTimes(1);
    });
    it("preserves branch authorization on explicit history retry", async () => {
        const h = retryHarness();
        await expect(h.retry.retryById("other-branch", h.source.id)).rejects.toBeInstanceOf(NotFoundException);
        expect(h.logs.startRetryAttempt).not.toHaveBeenCalled();
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("keeps persisted future due when interval changes without an early send", async () => {
        const h = retryHarness(policy(1));
        h.source.nextRetryAt = new Date("2026-11-03T21:05:00+09:00");
        h.logs.findPendingRetriesSystemScope.mockImplementation(async () => h.source.nextRetryAt && h.source.nextRetryAt.getTime() <= Date.now() ? [h.source] : []);
        await h.scheduler().retryFailedMessages();
        expect(h.source.nextRetryAt).toEqual(new Date("2026-11-03T21:05:00+09:00"));
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("scheduler never submits direct manual-origin logs, including legacy due", async () => {
        const h = retryHarness(policy(1), false);
        h.source.variables["retrySafety"] = "manual-provider-rejected";
        h.source.nextRetryAt = null;
        await h.scheduler().retryFailedMessages();
        expect(h.source.nextRetryAt).toBeNull();
        h.source.nextRetryAt = new Date("2026-11-03T21:00:00+09:00");
        await h.scheduler().retryFailedMessages();
        expect(h.source.nextRetryAt).toBeNull();
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("preserves configured automatic retry for a general manual-owned agent job", async () => {
        const h = deliveryHarness(policy(1), true);
        await h.delivery.sendJob(h.job);
        expect(h.logs.save.mock.calls[0]![0].nextRetryAt).toEqual(new Date("2026-11-03T21:01:00+09:00"));
    });
    it("keeps max3 after third transient rejection with interval1", async () => {
        const h = retryHarness();
        h.source.attempts = 2;
        const result = await h.retry.retry(h.source, "automatic");
        expect(result?.attempts).toBe(3);
        expect(result?.canRetry()).toBe(false);
        expect(result?.nextRetryAt).toBeNull();
    });
    it("independent scheduler instances converge at attempt admission on provider1", async () => {
        const h = retryHarness();
        let admitted = false;
        let release!: () => void;
        let lost!: () => void;
        let entered!: () => void;
        const paused = new Promise<void>(resolve => { release = resolve; });
        const loser = new Promise<void>(resolve => { lost = resolve; });
        const provider = new Promise<void>(resolve => { entered = resolve; });
        h.logs.startRetryAttempt.mockImplementation(async (_source, draft) => {
            if (admitted) { lost(); return { kind: "lost" } as never; }
            admitted = true;
            Object.assign(draft, { id: 78 });
            return { kind: "started", log: draft };
        });
        h.aligo.sendSms.mockImplementation(async () => { entered(); await paused; return accepted; });
        const runs = [h.scheduler().retryFailedMessages(), h.scheduler().retryFailedMessages()];
        try {
            await Promise.all([provider, loser]);
            expect(h.logs.startRetryAttempt).toHaveBeenCalledTimes(2);
            expect(h.aligo.sendSms).toHaveBeenCalledTimes(1);
        } finally { release(); await Promise.all(runs); }
        expect(h.aligo.sendSms).toHaveBeenCalledTimes(1);
    });
    it.each(["partial", "uncertain"])("scheduler refuses %s while permitting definite rejection", async (safety) => {
        const refused = retryHarness();
        refused.source.variables["retrySafety"] = safety;
        await refused.scheduler().retryFailedMessages();
        expect(refused.aligo.sendSms).not.toHaveBeenCalled();
        const allowed = retryHarness();
        allowed.aligo.sendSms.mockResolvedValue(accepted);
        await allowed.scheduler().retryFailedMessages();
        expect(allowed.aligo.sendSms).toHaveBeenCalledTimes(1);
    });
    it.each(["corrupt", "unavailable"] as const)("scheduler preserves persisted state on %s timing policy", async (failure) => {
        const h = retryHarness(policy(failure));
        const stored = { status: h.source.status, due: h.source.nextRetryAt, attempts: h.source.attempts };
        await h.scheduler().retryFailedMessages();
        expect({ status: h.source.status, due: h.source.nextRetryAt, attempts: h.source.attempts }).toEqual(stored);
        expect(h.logs.update).not.toHaveBeenCalled();
        expect(h.logs.startRetryAttempt).not.toHaveBeenCalled();
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it.each([[1, "2026-11-03T21:01:00+09:00"], [5, "2026-11-03T21:05:00+09:00"]] as const)(
        "scheduler generic failure uses validated interval %s", async (interval, due) => {
            const h = retryHarness(policy(interval));
            h.logs.startRetryAttempt.mockRejectedValue(new Error("admission unavailable"));
            await h.scheduler().retryFailedMessages();
            expect(h.source.nextRetryAt).toEqual(new Date(due));
            expect(h.source.attempts).toBe(2);
            expect(h.logs.update).toHaveBeenCalledTimes(1);
            expect(h.aligo.sendSms).not.toHaveBeenCalled();
        });
    it("uses configured timing inside the automatic activation transaction", async () => {
        const h = retryHarness(policy(1));
        const transaction = { message_trigger_job: { findUnique: jest.fn().mockResolvedValue({
            id: h.source.triggerJobId, branchId, dedupeKey: "time-2", payload: {},
        }) } };
        h.activation.runAutomaticRetryIfEnabled.mockImplementation(async (_branch, _job, work) => ({
            applies: true, allowed: true, value: await work(transaction),
        }));
        const result = await h.retry.retry(h.source, "automatic");
        expect(h.checkpoints).toEqual([{ due: new Date("2026-11-03T21:01:00+09:00"), state: "prepared" }]);
        expect(result?.nextRetryAt).toEqual(new Date("2026-11-03T21:01:00+09:00"));
        expect(h.logs.startRetryAttempt).toHaveBeenCalledWith(h.source, expect.any(MessageLogEntity), "automatic", transaction);
        expect(h.aligo.sendSms).toHaveBeenCalledTimes(1);
    });

    it.each(["occurrence held", "lease lost"] as const)("defers an automatic retry without spending an attempt when %s", async reason => {
        const h = retryHarness();
        const transaction = {
            message_trigger_job: { findUnique: jest.fn().mockResolvedValue({
                id: h.source.triggerJobId, branchId, dedupeKey: "time-2", payload: {},
            }) },
            message_log: { delete: jest.fn(), update: jest.fn() },
        };
        h.activation.runAutomaticRetryIfEnabled.mockImplementation(async (_branch, _job, work) => ({
            applies: true, allowed: true, value: await work(transaction),
        }));
        const leaseHeld = jest.fn().mockReturnValue(true);
        if (reason === "lease lost") {
            const prepare = h.logs.startRetryAttempt.getMockImplementation()!;
            h.logs.startRetryAttempt.mockImplementation(async (source, draft) => {
                const result = await prepare(source, draft);
                leaseHeld.mockReturnValue(false);
                return result;
            });
        } else {
            h.beginProviderCall.mockRejectedValueOnce(new SmsOccurrenceBlockedError("held"));
        }
        await h.retry.retry(h.source, "automatic", leaseHeld);
        expect(h.beginProviderCall).toHaveBeenCalledTimes(reason === "lease lost" ? 0 : 1);
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
        expect(transaction.message_log.delete).toHaveBeenCalledWith({
            where: { id: 78, branchId, providerAcceptanceState: "prepared" },
        });
        expect(transaction.message_log.update).toHaveBeenCalledWith({
            where: { id: h.source.id, branchId, nextRetryAt: null },
            data: { nextRetryAt: new Date(Date.now() + 60_000) },
        });
        expect(h.source.attempts).toBe(1);
    });
    it("does not consume admission when policy lookup fails inside the activation transaction", async () => {
        const h = retryHarness(policy("unavailable"));
        const transaction = { message_trigger_job: { findUnique: jest.fn().mockResolvedValue({
            id: h.source.triggerJobId, branchId, dedupeKey: "time-2", payload: {},
        }) } };
        h.activation.runAutomaticRetryIfEnabled.mockImplementation(async (_branch, _job, work) => ({
            applies: true, allowed: true, value: await work(transaction),
        }));
        await expect(h.retry.retry(h.source, "automatic")).rejects.toThrow("timing policy is unavailable");
        expect(h.logs.startRetryAttempt).not.toHaveBeenCalled();
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("keeps the rejection timestamp base after a provider delay", async () => {
        const h = retryHarness(policy(1));
        h.aligo.sendSms.mockImplementation(async () => {
            jest.spyOn(Date, "now").mockReturnValue(new Date("2026-11-03T21:02:00+09:00").getTime());
            return rejection;
        });
        const result = await h.retry.retry(h.source, "automatic");
        expect(h.checkpoints).toEqual([{ due: new Date("2026-11-03T21:01:00+09:00"), state: "prepared" }]);
        expect(result?.nextRetryAt).toEqual(new Date("2026-11-03T21:03:00+09:00"));
    });
    it("preserves state if the generic catch cannot resolve a fresh validated interval", async () => {
        const h = retryHarness();
        const read = h.retry.getRetryDelayMs.bind(h.retry);
        // Quiet admission also reads configuration. Fail the recovery timing
        // lookup itself, after the initial validated timing and failed admission.
        const timing = jest.spyOn(h.retry, "getRetryDelayMs").mockImplementationOnce(read).mockRejectedValueOnce(new Error("read unavailable"));
        h.logs.startRetryAttempt.mockRejectedValue(new Error("admission unavailable"));
        const stored = { status: h.source.status, due: h.source.nextRetryAt, attempts: h.source.attempts };
        await h.scheduler().retryFailedMessages();
        expect({ status: h.source.status, due: h.source.nextRetryAt, attempts: h.source.attempts }).toEqual(stored);
        expect(h.logs.update).not.toHaveBeenCalled();
        expect(h.logs.startRetryAttempt).toHaveBeenCalledTimes(1);
        expect(timing).toHaveBeenCalledTimes(2);
        expect(h.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("requires the timing settings dependency in Nest for both services", () => {
        expect(Reflect.getMetadata("design:paramtypes", SmsRetryService)[9]).toBe(SystemSettingService);
        expect(Reflect.getMetadata(OPTIONAL_DEPS_METADATA, SmsRetryService)).not.toContain(9);
        expect(Reflect.getMetadata("design:paramtypes", SmsTriggerDeliveryService)[7]).toBe(SystemSettingService);
        expect(Reflect.getMetadata(OPTIONAL_DEPS_METADATA, SmsTriggerDeliveryService)).not.toContain(7);
    });
    it("only SMS retry cron becomes one minute and history reconciliation remains wired", async () => {
        expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, MessageRetrySchedulerService.prototype.retryFailedMessages)).toMatchObject({ cronTime: "* * * * *", timeZone: "Asia/Seoul" });
        expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, SmsCarrierCheckService.prototype.checkDueCarrierResults)).toMatchObject({ cronTime: "*/5 * * * *", timeZone: "Asia/Seoul" });
        expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, MessageAutomationIntentService.prototype.reconcilePendingIntents)).toMatchObject({ cronTime: "*/5 * * * *", timeZone: "Asia/Seoul" });
        const h = retryHarness();
        h.logs.findPendingRetriesSystemScope.mockResolvedValue([]);
        const reconcile = jest.fn().mockResolvedValue(undefined);
        await new MessageRetrySchedulerService(h.logs as never, h.retry, { holdsLease: () => true } as never, policy(1), { reconcile } as never).retryFailedMessages();
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(h.logs.findPendingRetriesSystemScope).toHaveBeenCalledTimes(1);
    });
});
