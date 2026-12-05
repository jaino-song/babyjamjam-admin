import { randomUUID } from "node:crypto";
import { Prisma, type message_log } from "@prisma/client";

import { AdminAuditEventWriter } from "application/services/admin-audit-event.service";
import { MessageAutomationActivationService } from "application/services/message-automation-activation.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { MessageQuietHoursService } from "application/services/message-quiet-hours.service";
import { MessageRetrySchedulerService } from "application/services/message-retry-scheduler.service";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { SmsAutomationSafeguardService } from "application/services/sms-automation-safeguard.service";
import { buildSmsProviderAcceptanceFingerprint, SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { SmsRetryApprovalUnavailableError, SmsRetryService } from "application/services/sms-retry.service";
import {
    MessageTriggerEventType, MessageTriggerRecipientType, MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { defaultMessageAutomationPolicy, type MessageAutomationPolicyConfiguration } from "domain/entities/system-setting.entity";
import { MessageLogMapper } from "infrastructure/database/mapper/message-log.mapper";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";

import { createBranch, createClient, createMessageLog, createMessageTriggerJob, createMessageTriggerRule } from "../helpers/factories";
import { assertThrowawayTarget, closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";
import { messageAutomationBranchLockKey, waitUntilBlockedCount, withDeadline } from "./sms-wiring.local";

const MINUTE_MS = 60_000;
const QUIET_START = new Date("2026-11-03T13:00:00Z"); // 22:00 KST
const BEFORE_QUIET_END = new Date("2026-11-03T22:58:00Z");
const QUIET_END = new Date("2026-11-03T23:00:00Z"); // 08:00 KST
const BRANCH_LOCK_STATEMENT = /pg_advisory_xact_lock/;
// Copy of the module-private CLIENT_PHONE_CHANGED_RETRY_REASON in sms-retry.service.ts.
const CLIENT_PHONE_CHANGED_RETRY_REASON = "고객 전화번호가 변경되어 이전 번호로 자동 재발송하지 않았습니다";

describeReal("SMS re-addressed retry (PostgreSQL)", () => {
    let db: IntegrityPrisma;
    let tracker: RowTracker;
    let branchId: string;
    let parentSettingKey: string;
    let boundary: SmsProviderAcceptanceService;
    let phoneSequence = 0;
    const send = jest.fn<Promise<"accepted" | "rejected">, [string]>();

    beforeAll(async () => {
        assertThrowawayTarget();
        db = await createIntegrityPrisma();
    });

    afterAll(async () => {
        if (db) await closeIntegrityPrisma(db);
    });

    beforeEach(async () => {
        tracker = new RowTracker();
        branchId = "";
        parentSettingKey = "";
        send.mockReset().mockResolvedValue("accepted");
        branchId = (await createBranch(db.raw, tracker, { smsSenderApprovalStatus: "approved" })).id;
    });

    afterEach(async () => {
        jest.useRealTimers();
        if (!db || !branchId) return;
        await db.raw.message_occurrence_manual_attempt.deleteMany({ where: { branchId } });
        await db.raw.message_occurrence_claim.deleteMany({ where: { branchId } });
        if (parentSettingKey) await db.raw.system_setting.deleteMany({ where: { key: parentSettingKey } });
        await tracker.cleanup(db.raw);
    });

    async function wire(configuration: MessageAutomationPolicyConfiguration) {
        const logs = new SbMessageLogRepository(db.service);
        boundary = new SmsProviderAcceptanceService(logs);
        const lock = new MessageAutomationBranchLockService(db.service);
        const activation = new MessageAutomationActivationService(db.service, lock, new AdminAuditEventWriter(db.service));
        parentSettingKey = activation.getParentKey(branchId);
        await db.raw.system_setting.create({ data: { key: parentSettingKey, value: "true" } });
        const settings = {
            getMessageAutomationPolicyConfig: async () => ({ configuration, version: "readdressed-retry-test" }),
            getMessageSettingsPolicyEnabled: async (id: string) => id === branchId,
        };
        const provider = {
            sendSms: async (request: { receiver: string }) => {
                const outcome = await send(request.receiver);
                const accepted = outcome === "accepted";
                return {
                    request: { ...request, msgType: "SMS", testModeYn: "N" },
                    response: accepted
                        ? { result_code: 1, success_cnt: 1, error_cnt: 0, message: "접수됨", msg_id: 123 }
                        : { result_code: -101, success_cnt: 0, error_cnt: 1, message: "로그인 정보 불일치" },
                };
            },
        };
        const approval = new MessageSenderApprovalService(db.service);
        const quietHours = new MessageQuietHoursService(settings as never, logs, lock);
        const retry = new SmsRetryService(logs, provider as never, approval, boundary, activation, undefined, undefined,
            new SbMessageTriggerJobRepository(db.service), new SmsAutomationSafeguardService(db.service, activation),
            settings as never, quietHours);
        const scheduler = new MessageRetrySchedulerService(logs, retry, { holdsLease: () => true } as never, settings as never);
        return { scheduler, retry, approval };
    }

    function testPhone() {
        // Distinct synthetic phones for every fixture in this suite. Only the provider double sees them.
        const digits = `0100000${String(++phoneSequence).padStart(4, "0")}`;
        return { digits, formatted: `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}` };
    }

    function rejectedSource(tag: string, shape?: "mismatched-client" | "staff-sent") {
        return failedSource(tag, shape);
    }

    async function failedSource(tag: string, shape?: "mismatched-client" | "staff-sent" | { carrierSmsState: string; exclusive?: true }) {
        const carrierSmsState = typeof shape === "object" ? shape.carrierSmsState : undefined;
        const oldPhone = testPhone();
        const newPhone = testPhone();
        const client = await createClient(db.raw, tracker, {
            branchId, phone: oldPhone.formatted, phoneNormalized: oldPhone.digits, smsAutomationEnabled: true,
            serviceStatus: "active", startDate: new Date(Date.now() - 86_400_000),
            endDate: new Date(Date.now() + 86_400_000), bookingConfirmedAt: new Date(),
        });
        const rule = await createMessageTriggerRule(db.raw, tracker, {
            branchId, eventType: MessageTriggerEventType.SERVICE_START, templateKey: MessageTriggerTemplateKey.PRICE_INFO,
            isActive: true, retryOnFailure: true, targetClientStatus: "active",
        });
        const job = await createMessageTriggerJob(db.raw, tracker, { ruleId: rule.id }, {
            branchId, clientId: client.id, templateKey: rule.templateKey, recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: oldPhone.formatted, status: "failed", scheduledFor: new Date(),
            dedupeKey: `si-readdress-${tag}-${randomUUID()}`,
        });
        const prepared = await createMessageLog(db.raw, tracker, {
            branchId, clientId: client.id, triggerJobId: job.id, receiver: oldPhone.digits, recipientPhone: oldPhone.digits,
            templateKey: `${rule.templateKey.toLowerCase()}_sms`, messageBody: `SI readdress ${tag}`,
            providerAcceptanceState: "prepared", providerAcceptanceKey: randomUUID(), providerAcceptanceFingerprint: randomUUID(),
            variables: { fixtureTag: tag, ...(shape === "staff-sent" ? {
                // Keep the automatic job ownership and hit the staff-log check, not the ADMIN_DIRECT early return.
                manualRecipientBindings: JSON.stringify([{ kind: "CLIENT", id: client.id, phone: oldPhone.digits }]),
            } : {}) },
        });
        const started = await boundary.beginProviderCall(MessageLogMapper.toDomain(prepared));
        if (carrierSmsState === undefined) {
            send.mockResolvedValueOnce("rejected");
            expect(await send(started.receiver)).toBe("rejected");
            started.providerAcceptanceState = "rejected";
            started.status = "failed";
            started.errorMessage = "Fixture provider rejection";
            started.attempts = 1;
            started.lastAttemptAt = new Date();
            await boundary.persist(started);
        } else {
            const mid = randomUUID();
            expect(await send(started.receiver)).toBe("accepted");
            started.recordProviderResult({ accepted: true, providerMessageId: mid });
            started.status = "sent";
            started.scheduleCarrierCheck(new Date());
            await boundary.persist(started);
            const logs = new SbMessageLogRepository(db.service);
            await expect(logs.saveCarrierCheckResult({
                id: started.id, expectedMid: mid, state: "failed", checkedAt: new Date(),
                results: [{
                    receiver: started.receiver, smsState: carrierSmsState, sendDate: null, verdict: "failure",
                    ...(typeof shape === "object" && shape.exclusive ? { exclusive: true } : {}),
                }],
                failureMessage: "Fixture carrier failure",
            })).resolves.toBe("saved_status_failed");
        }
        send.mockClear();

        await db.raw.client.update({ where: { id: client.id }, data: { phone: newPhone.formatted, phoneNormalized: newPhone.digits } });
        // The real provider admission requires matching job/log clients. Introduce the stale binding after rejection.
        let clientId = client.id;
        if (shape === "mismatched-client") {
            const otherPhone = testPhone();
            clientId = (await createClient(db.raw, tracker, {
                branchId, phone: otherPhone.formatted, phoneNormalized: otherPhone.digits,
            })).id;
        }
        const source = await db.raw.message_log.update({
            where: { id: prepared.id },
            data: { clientId, nextRetryAt: carrierSmsState === undefined ? new Date(Date.now() - MINUTE_MS) : null },
        });
        return { source, newReceiver: newPhone.digits };
    }

    function reloadSource(source: message_log) {
        return db.raw.message_log.findUniqueOrThrow({ where: { id: source.id, branchId } });
    }

    function childrenOf(source: message_log) {
        // Each test owns its branch and seeds one log, so a broken lineage marker cannot hide a child.
        return db.raw.message_log.findMany({ where: { branchId, id: { not: source.id } } });
    }

    async function onlyChild(source: message_log) {
        const children = await childrenOf(source);
        expect(children).toHaveLength(1);
        const [child] = children;
        if (!child) throw new Error("Expected one retry child");
        expect(child.triggerJobId).toBe(source.triggerJobId);
        expect(child.variables).toMatchObject({ retryOfLogId: String(source.id) });
        return child;
    }

    async function expectSent(source: message_log, receiver: string) {
        const child = await onlyChild(source);
        const retryAttempt = source.attempts + 1;
        expect(child).toMatchObject({
            receiver, recipientPhone: receiver, status: "sent", providerAcceptanceState: "accepted", nextRetryAt: null,
            providerAcceptanceFingerprint: buildSmsProviderAcceptanceFingerprint({
                branchId, triggerJobId: source.triggerJobId, templateKey: source.templateKey, receiver, message: source.messageBody,
                variables: { ...MessageLogMapper.toDomain(source).variables, retryOfLogId: String(source.id),
                    retryAttempt: String(retryAttempt), retrySafety: "uncertain" },
                retryAttempt,
            }),
        });
        expect(send.mock.calls).toEqual([[receiver]]);
        expect((await reloadSource(source)).nextRetryAt).toBeNull();
        return child;
    }

    function quietPolicy(now: Date, retryMinutes = 5) {
        jest.useFakeTimers({ now, doNotFake: [
            "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask",
        ] });
        const configuration = defaultMessageAutomationPolicy();
        configuration.smsRetryIntervalMinutes = retryMinutes;
        configuration.quietHours.enabled = true;
        configuration.quietHours.recipientGroups = ["CLIENT"];
        return configuration;
    }

    async function expectParked(scheduler: MessageRetrySchedulerService, source: message_log, nextRetryAt: Date) {
        await expect(scheduler.retryFailedMessages()).resolves.toBeUndefined();
        expect(await childrenOf(source)).toHaveLength(0);
        expect(send).not.toHaveBeenCalled();
        expect(await reloadSource(source)).toMatchObject({ status: "failed", attempts: source.attempts, nextRetryAt });
    }

    async function queueBehindBranchLock<T>(start: () => Promise<T>, waiters: number, whileBlocked: () => Promise<void>) {
        let completion: Promise<PromiseSettledResult<T>[]> | undefined;
        try {
            await db.raw.$transaction(async holder => {
                await holder.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${messageAutomationBranchLockKey(branchId)}, 0))`;
                completion = Promise.allSettled([start()]);
                await waitUntilBlockedCount(db.raw, BRANCH_LOCK_STATEMENT, waiters);
                await whileBlocked();
            }, { timeout: 12_000 });
        } finally {
            // Release the holder before draining the waiters, even when the wait/assertion above fails.
            if (completion) await withDeadline(completion, 6_000, "Retries did not settle after releasing the branch lock");
        }
        const [result] = await (completion ?? []);
        if (!result) throw new Error("Expected work queued behind the branch lock");
        if (result.status === "rejected") throw result.reason;
        return result.value;
    }

    it("sends one automatic attempt to the current phone and does not send again", async () => {
        const { scheduler } = await wire(defaultMessageAutomationPolicy());
        const { source, newReceiver } = await rejectedSource("automatic");

        await scheduler.retryFailedMessages();
        const child = await expectSent(source, newReceiver);
        expect(child.variables).toMatchObject({ retryInvocation: "automatic" });
        await scheduler.retryFailedMessages();
        expect(send.mock.calls).toEqual([[newReceiver]]);
        expect(await childrenOf(source)).toEqual([child]);
    });

    it("sends one manual attempt to the current phone and claims the source", async () => {
        const { retry } = await wire(defaultMessageAutomationPolicy());
        const { source, newReceiver } = await rejectedSource("manual");

        const result = await retry.retryById(branchId, source.id);
        const child = await expectSent(source, newReceiver);
        expect(result).toMatchObject({ id: child.id, receiver: newReceiver, status: "sent" });
        expect(child.variables).toMatchObject({ retryInvocation: "manual" });
    });

    it("rejects a manual DEFER with 409 and leaves the entire failed source unchanged", async () => {
        const { retry } = await wire(quietPolicy(QUIET_START));
        const { source } = await rejectedSource("manual-defer");

        await expect(retry.retryById(branchId, source.id)).rejects.toMatchObject({ status: 409 });
        expect(await childrenOf(source)).toHaveLength(0);
        expect(await reloadSource(source)).toStrictEqual(source);
        expect(send).not.toHaveBeenCalled();
    });

    it("parks the source until the retry interval when the quiet window ends later", async () => {
        const configuration = quietPolicy(QUIET_START, 3);
        const { scheduler } = await wire(configuration);
        const { source } = await rejectedSource("defer-interval");

        await expectParked(scheduler, source, new Date(QUIET_START.getTime() + Math.max(configuration.smsRetryIntervalMinutes * MINUTE_MS, MINUTE_MS)));
    });

    it("parks the source until the quiet window ends when the interval would end later", async () => {
        const { scheduler } = await wire(quietPolicy(BEFORE_QUIET_END, 6));
        const { source } = await rejectedSource("defer-window-end");

        await expectParked(scheduler, source, QUIET_END);
    });

    it("records a refused child and seals the retry family when the parked policy changes to CANCEL", async () => {
        const configuration = quietPolicy(QUIET_START, 4);
        const { scheduler, retry } = await wire(configuration);
        const { source, newReceiver } = await rejectedSource("parked-cancel");
        const parkedAt = new Date(QUIET_START.getTime() + 4 * MINUTE_MS);
        await expectParked(scheduler, source, parkedAt);

        // Replace the policy decision in the same mutable configuration, still inside the window.
        // The next automatic pass must read the new action before starting the provider.
        configuration.quietHours.action = "CANCEL";
        jest.setSystemTime(parkedAt);
        await scheduler.retryFailedMessages();

        const refused = { status: "failed", nextRetryAt: null, errorMessage: "message_quiet_hours:CANCEL",
            variables: expect.objectContaining({ quietHoursDisposition: "CANCEL" }) };
        expect(await onlyChild(source)).toMatchObject({ ...refused, providerAcceptanceState: "prepared", receiver: newReceiver });
        expect(await reloadSource(source)).toMatchObject(refused);
        await expect(retry.retryById(branchId, source.id)).rejects.toMatchObject({ status: 409 });
        expect(send).not.toHaveBeenCalled();
    });

    it("sends one re-addressed attempt when the quiet window ends while parked", async () => {
        const { scheduler } = await wire(quietPolicy(BEFORE_QUIET_END, 6));
        const { source, newReceiver } = await rejectedSource("parked-release");
        await expectParked(scheduler, source, QUIET_END);

        const afterQuiet = new Date(QUIET_END.getTime() + MINUTE_MS);
        jest.setSystemTime(afterQuiet);
        await db.raw.message_log.update({ where: { id: source.id }, data: { nextRetryAt: afterQuiet } });
        await scheduler.retryFailedMessages();
        await expectSent(source, newReceiver);
    });

    it("does not re-park a source whose due time was cleared while automatic retry waited on the branch lock", async () => {
        const { scheduler, retry } = await wire(quietPolicy(QUIET_START));
        const { source } = await rejectedSource("defer-lost-claim");
        const retryCall = jest.spyOn(retry, "retry");
        try {
            await queueBehindBranchLock(() => scheduler.retryFailedMessages(), 1, async () => {
                // Change only next_retry_at, so updated_at alone cannot make the stale write lose.
                expect(await db.raw.$executeRaw`
                    UPDATE message_log SET next_retry_at = NULL WHERE id = ${source.id} AND branch_id = ${branchId}::uuid
                `).toBe(1);
            });
            expect(retryCall).toHaveBeenCalledTimes(1);
            // The scheduler handles service errors internally, so check the service result as well.
            await expect(retryCall.mock.results[0]?.value).resolves.toBeNull();
            expect(await childrenOf(source)).toHaveLength(0);
            expect(await reloadSource(source)).toStrictEqual({ ...source, nextRetryAt: null });
            expect(send).not.toHaveBeenCalled();
        } finally {
            retryCall.mockRestore();
        }
    });

    function queueRetryContenders<First, Second>(firstCall: () => Promise<First>, secondCall: () => Promise<Second>) {
        return queueBehindBranchLock(async () => {
            const first = Promise.allSettled([firstCall()]);
            await waitUntilBlockedCount(db.raw, BRANCH_LOCK_STATEMENT, 1);
            const second = Promise.allSettled([secondCall()]);
            const [[firstResult], [secondResult]] = await Promise.all([first, second]);
            return [firstResult, secondResult] as const;
        }, 2, () => Promise.resolve());
    }

    it("admits only the manual contender when manual waits on the branch lock first", async () => {
        const { scheduler, retry } = await wire(defaultMessageAutomationPolicy());
        const { source, newReceiver } = await rejectedSource("manual-first-race");
        const retryCall = jest.spyOn(retry, "retry");
        try {
            const [manual, automatic] = await queueRetryContenders(
                () => retry.retryById(branchId, source.id),
                () => scheduler.retryFailedMessages(),
            );

            expect(automatic).toEqual({ status: "fulfilled", value: undefined });
            const automaticCall = retryCall.mock.calls.findIndex(([, invocation]) => invocation === "automatic");
            const child = await expectSent(source, newReceiver);
            expect(manual).toMatchObject({ status: "fulfilled", value: { id: child.id } });
            expect(child.variables).toMatchObject({ retryInvocation: "manual" });
            await expect(retryCall.mock.results[automaticCall]?.value).resolves.toBeNull();
            expect((await reloadSource(source)).errorMessage).toBe("Fixture provider rejection");
        } finally {
            retryCall.mockRestore();
        }
    }, 30_000);

    it("admits only the automatic contender when automatic waits on the branch lock first", async () => {
        const { scheduler, retry } = await wire(defaultMessageAutomationPolicy());
        const { source, newReceiver } = await rejectedSource("automatic-first-race");
        const retryCall = jest.spyOn(retry, "retry");
        try {
            const [automatic, manual] = await queueRetryContenders(
                () => scheduler.retryFailedMessages(),
                () => retry.retryById(branchId, source.id),
            );

            expect(automatic).toEqual({ status: "fulfilled", value: undefined });
            const automaticCall = retryCall.mock.calls.findIndex(([, invocation]) => invocation === "automatic");
            const child = await expectSent(source, newReceiver);
            expect(manual).toMatchObject({
                status: "rejected", reason: { status: 409, response: { code: "REQUEST_CONFLICT" } },
            });
            expect(child.variables).toMatchObject({ retryInvocation: "automatic" });
            await expect(retryCall.mock.results[automaticCall]?.value).resolves.toMatchObject({ id: child.id });
        } finally {
            retryCall.mockRestore();
        }
    }, 30_000);

    it.each(["mismatched-client", "staff-sent"] as const)("supersedes a changed phone on a %s log without sending", async shape => {
        const { scheduler } = await wire(defaultMessageAutomationPolicy());
        const { source } = await rejectedSource(shape, shape);

        await scheduler.retryFailedMessages();
        expect(await childrenOf(source)).toHaveLength(0);
        expect(send).not.toHaveBeenCalled();
        expect(await reloadSource(source)).toMatchObject({
            status: "failed", nextRetryAt: null, errorMessage: CLIENT_PHONE_CHANGED_RETRY_REASON,
            attempts: source.attempts, receiver: source.receiver,
        });
    });

    it.each([
        { smsState: "발송 완료", confirmed: false },
        { smsState: "가입자없음", confirmed: true, exclusive: true as const },
    ])("uses the raw carrier state $smsState to decide whether a manual retry can re-address", async ({ smsState, confirmed, exclusive }) => {
        const { retry } = await wire(defaultMessageAutomationPolicy());
        const { source, newReceiver } = await failedSource("carrier-failed", { carrierSmsState: smsState, exclusive });

        if (confirmed) {
            const result = await retry.retryById(branchId, source.id);
            const child = await expectSent(source, newReceiver);
            expect(result).toMatchObject({ id: child.id, receiver: newReceiver, status: "sent" });
        } else {
            await expect(retry.retryById(branchId, source.id)).rejects.toMatchObject({
                status: 409, response: { code: "MESSAGE_RESEND_DELIVERY_UNCONFIRMED" },
            });
            expect(await childrenOf(source)).toEqual([]);
            expect(await reloadSource(source)).toEqual(source);
            expect(send).not.toHaveBeenCalled();
        }
    });

    it.each(["automatic", "manual"] as const)("rolls back the %s attempt after a SQL read failure and sends on the next try", async invocation => {
        const { scheduler, retry, approval } = await wire(defaultMessageAutomationPolicy());
        const { source, newReceiver } = await rejectedSource(`approval-error-${invocation}`);
        let sqlError: Error | undefined;
        // Fail a real statement on the interactive transaction client.
        const read = jest.spyOn(approval as unknown as {
            readState(id: string, tx: Prisma.TransactionClient): ReturnType<MessageSenderApprovalService["getState"]>;
        }, "readState").mockImplementationOnce(async (_id, tx) => {
            try {
                await tx.$queryRaw`SELECT 1/0`;
            } catch (error) {
                if (error instanceof Error) sqlError = error;
                throw error;
            }
            throw new Error("Expected PostgreSQL division by zero");
        });

        try {
            if (invocation === "manual") {
                const first = retry.retryById(branchId, source.id);
                await expect(first).rejects.toBeInstanceOf(SmsRetryApprovalUnavailableError);
                await expect(first).rejects.toMatchObject({ status: 503, cause: sqlError });
            } else {
                await expect(scheduler.retryFailedMessages()).resolves.toBeUndefined();
            }
            expect(read).toHaveBeenCalledTimes(1);
            const [readBranch, tx] = read.mock.calls[0] ?? [];
            expect(readBranch).toBe(branchId);
            expect(tx).not.toBe(db.service);
            expect(sqlError).toMatchObject({ code: "P2010", meta: expect.objectContaining({ code: "22012" }) });

            const stored = await reloadSource(source);
            expect(stored).toEqual(source);
            expect(stored.nextRetryAt!.getTime()).toBeLessThanOrEqual(Date.now());
            expect(await childrenOf(source)).toEqual([]);
            expect(send).not.toHaveBeenCalled();
        } finally {
            read.mockRestore();
        }

        if (invocation === "manual") {
            await expect(retry.retryById(branchId, source.id)).resolves.toMatchObject({ status: "sent", receiver: newReceiver });
        } else {
            await expect(scheduler.retryFailedMessages()).resolves.toBeUndefined();
        }
        const child = await expectSent(source, newReceiver);
        expect(child.variables).toMatchObject({ retryInvocation: invocation });
    });
});
