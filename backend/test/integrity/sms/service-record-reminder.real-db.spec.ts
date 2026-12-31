import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { AgentAutomationAuthorityService } from "application/agent/agent-automation-authority.service";
import { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { AgentAutomationDeliveryGateService } from "application/services/agent-automation-delivery-gate.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { AligoDefaultSenderPolicyService } from "application/services/aligo-default-sender-policy.service";
import { ClientAutomationSourceReader } from "application/services/client-automation-source.reader";
import { MessageAutomationActivationService } from "application/services/message-automation-activation.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { MessageQuietHoursService } from "application/services/message-quiet-hours.service";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { MessageTemplateAutomationLockService } from "application/services/message-template-automation-lock.service";
import { MessageTriggerDeliveryService } from "application/services/message-trigger-delivery.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { createServiceRecordLinkBundleService } from "application/services/service-record-token.service";
import { ServiceRecordReminderDeliveryEnricher } from "application/services/service-record-reminder-delivery-enricher.service";
import { ServiceRecordReminderRuleService } from "application/services/service-record-reminder-rule.service";
import { ServiceRecordReminderService, ServiceRecordReminderUnitReader } from "application/services/service-record-reminder.service";
import { recordLinkHash, recordLinkPhone } from "application/services/service-record-link-group-source";
import { SmsAutomationSafeguardService } from "application/services/sms-automation-safeguard.service";
import { SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { SmsTriggerDeliveryService } from "application/services/sms-trigger-delivery.service";
import { SmsTriggerPayloadEnricherRegistry } from "application/services/sms-trigger-payload-enricher.registry";
import { SystemSettingService } from "application/services/system-setting.service";
import { GetSettingUsecase, UpdateSettingUsecase } from "application/usecases/system-setting";
import { MessageTriggerRecipientType } from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
    serviceRecordReminderDedupeKey,
} from "domain/constants/service-record-reminder-message";
import { SYSTEM_TEMPLATE_REGISTRY, type SystemTemplateKey } from "domain/constants/system-template-registry";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { SbMessageTriggerRuleBranchOverrideRepository } from "infrastructure/database/repositories/sb.message-trigger-rule-branch-override.repository";
import { SbMessageTriggerRuleRepository } from "infrastructure/database/repositories/sb.message-trigger-rule.repository";
import { SbSystemSettingRepository } from "infrastructure/database/repositories/sb.system-setting.repository";
import { createBranch, createClient, createEmployee, createEmployeeSchedule } from "../helpers/factories";
import { closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";

// Friday 2026-12-11 09:05 Korea time: Thursday 12/10 is the missed day. A day later (Saturday 09:05) it is Friday 12/11.
const MORNING_1 = new Date("2026-12-11T00:05:00.000Z");
const MORNING_2 = new Date("2026-12-12T00:05:00.000Z");
const URL_BASE = "https://m.admin.babyjamjam.com/service-record";
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describeReal("caregiver missed-record reminders on PostgreSQL", () => {
    let db: IntegrityPrisma;
    let tracker: RowTracker;
    let branchId: string;
    const sendSms = jest.fn(async (request: { receiver: string; message?: string }) => ({
        request: { ...request, msgType: "LMS", testModeYn: "N" },
        response: { result_code: 1, success_cnt: 1, error_cnt: 0, message: "accepted", msg_id: 42 },
    }));

    beforeAll(async () => { db = await createIntegrityPrisma(); });

    beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "hrtime", "performance"] });
        jest.setSystemTime(MORNING_1);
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
        await db.raw.message_trigger_job.deleteMany({ where: { branchId } });
        await db.raw.message_trigger_rule_branch_override.deleteMany({ where: { branchId } });
        await db.raw.service_record_token.deleteMany({ where: { branchId } });
        await db.raw.system_setting.deleteMany({ where: { key: { startsWith: `branch:${branchId}:` } } });
        await tracker.cleanup(db.raw);
    });

    afterAll(async () => { if (db) await closeIntegrityPrisma(db); });

    /** The real reminder service, enricher, delivery and dispatcher over the real database; only the SMS provider is a fake. */
    function wire() {
        const database = db.service;
        const lock = new MessageAutomationBranchLockService(database);
        const activation = new MessageAutomationActivationService(database, lock, {} as never);
        const approval = new MessageSenderApprovalService(database);
        const logs = new SbMessageLogRepository(database);
        const jobs = new SbMessageTriggerJobRepository(database);
        const rules = new SbMessageTriggerRuleRepository(database);
        const overrides = new SbMessageTriggerRuleBranchOverrideRepository(database);
        const settingRepo = new SbSystemSettingRepository(database);
        const settings = new SystemSettingService(new GetSettingUsecase(settingRepo), new UpdateSettingUsecase(settingRepo),
            undefined, activation, rules, jobs, logs, lock);
        const templates = { getByKeyForBranch: async (_branch: string, key: SystemTemplateKey) => ({
            id: key, content: SYSTEM_TEMPLATE_REGISTRY[key].defaultContent, updatedAt: new Date(0),
        }) };
        const config = new ConfigService({});
        const calendar = { forBranch: async () => KR_BUILTIN_CALENDAR } as never;
        const reader = new ServiceRecordReminderUnitReader(database, calendar);
        const registry = new SmsTriggerPayloadEnricherRegistry();
        const enricher = new ServiceRecordReminderDeliveryEnricher(registry, reader, database, templates as never, config,
            createServiceRecordLinkBundleService(database));
        enricher.onModuleInit();
        const sources = new ClientAutomationSourceReader(database, rules, overrides, approval, settings, activation);
        const sender = new AligoDefaultSenderPolicyService({ getDefaultSenderPolicy: () => ({ availability: "unavailable" }) } as never);
        const authority = new AgentAutomationJobAuthorityService(
            new AgentAutomationAuthorityService(new AgentAutomationRecordStoreService(lock)), sources, sender);
        const gate = new AgentAutomationDeliveryGateService(database, lock, authority);
        const acceptance = new SmsProviderAcceptanceService(logs);
        const quiet = new MessageQuietHoursService(settings, logs, lock);
        const safeguard = new SmsAutomationSafeguardService(database, activation);
        const delivery = new SmsTriggerDeliveryService({ sendSms } as never, templates as never, logs, acceptance, registry, gate, rules,
            settings, undefined, quiet, jobs, sender, database, config);
        const trigger = new MessageTriggerService(database, new MessageTriggerDeliveryService(delivery), approval, rules, jobs, logs,
            templates as never, new MessageTemplateAutomationLockService(database), settings, overrides, activation, lock, sources, gate,
            undefined, safeguard);
        const ruleService = new ServiceRecordReminderRuleService(database, new MessageTemplateAutomationLockService(database), activation);
        // Only this test's branch is walked, so no other row of the shared test database is touched.
        const branches = { findAllActive: async () => [{ id: branchId, name: "무결성 지점" }] };
        const reminders = new ServiceRecordReminderService(branches as never, jobs, ruleService, reader);
        return { trigger, reminders, ruleService };
    }

    /** A client with one open record case, an assignment, a caregiver with a usable link, and no submitted record. */
    async function seed() {
        const employee = await createEmployee(db.raw, tracker, { branchId, smsAutomationEnabled: true });
        const client = await createClient(db.raw, tracker, {
            branchId, name: "무결성 산모", serviceStatus: "active", startDate: day("2026-12-01"), endDate: day("2026-12-31"),
            bookingConfirmedAt: day("2026-11-20"),
        });
        const schedule = await createEmployeeSchedule(db.raw, tracker, { clientId: client.id, primaryEmployeeId: employee.id }, {
            branchId, startDate: day("2026-12-01"), endDate: day("2026-12-31"),
        });
        const record = await db.raw.service_record_case.create({ data: {
            branchId, clientId: client.id, startDate: day("2026-12-01"), endDate: day("2026-12-31"), requiredSessionCount: 20,
            status: "IN_PROGRESS", momName: client.name,
        } });
        await db.raw.service_record_assignment.create({ data: {
            branchId, serviceRecordCaseId: record.id, scheduleId: schedule.id, employeeId: employee.id,
            employeeNameSnapshot: employee.name, startDate: schedule.startDate, endDate: schedule.endDate,
        } });
        const linkToken = `efl_reminder${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        await db.raw.service_record_token.create({ data: {
            branchId, scheduleId: schedule.id, employeeId: employee.id, serviceRecordCaseId: record.id, linkTokenHash: linkToken,
            expectedPhoneHash: recordLinkHash(recordLinkPhone(employee.phone)!), expiresAt: new Date("2027-12-31T00:00:00.000Z"),
        } });
        return { employee, client, schedule, record, linkToken };
    }

    const jobsOf = (ruleId: string) => db.raw.message_trigger_job.findMany({ where: { branchId, ruleId }, orderBy: { createdAt: "asc" } });
    const sentMessage = (call: number) => (sendSms.mock.calls[call]![0] as { message: string }).message;

    it("creates one job per missed day on consecutive mornings, sends each once with the link, and creates nothing twice", async () => {
        const world = wire();
        const { employee, client, schedule, linkToken } = await seed();
        await world.ruleService.ensureRules();

        // Morning 1: Thursday 12/10 has no submitted record.
        expect(await world.reminders.run(new Date())).toMatchObject({ today: "2026-12-11", created: 1, alreadyExisted: 0, errors: [] });
        const [first] = await jobsOf(SERVICE_RECORD_REMINDER_RULE_ID);
        expect(first).toMatchObject({
            status: "pending", clientId: client.id, employeeScheduleId: schedule.id, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: "SERVICE_RECORD_REMINDER", scheduledFor: MORNING_1,
            dedupeKey: serviceRecordReminderDedupeKey({ clientId: client.id, scheduleId: schedule.id, employeeId: employee.id, date: "2026-12-10" }),
        });
        expect(first!.payload).toMatchObject({ employeeId: employee.id, templateVariables: { reminderDate: "2026-12-10", reminderKind: "missed_day" } });

        // A second run on the same morning creates nothing.
        expect(await world.reminders.run(new Date())).toMatchObject({ created: 0, alreadyExisted: 1, errors: [] });
        expect(await jobsOf(SERVICE_RECORD_REMINDER_RULE_ID)).toHaveLength(1);

        await world.trigger.dispatchDueJobs();
        expect(sendSms).toHaveBeenCalledTimes(1);
        expect(String((sendSms.mock.calls[0]![0] as { receiver: string }).receiver).replace(/\D/g, "")).toBe(employee.phoneNormalized);
        expect(sentMessage(0)).toContain("12월 10일(목) 제공기록지가 아직 제출되지 않았습니다.");
        expect(sentMessage(0)).toContain(`${URL_BASE}/${linkToken}`);
        expect(await db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: first!.id } })).toMatchObject({ status: "sent" });

        // Dispatching again sends nothing more.
        await world.trigger.dispatchDueJobs();
        expect(sendSms).toHaveBeenCalledTimes(1);

        // Morning 2: Friday 12/11 is the next missed day; the first reminder's accepted occurrence must not block it.
        jest.setSystemTime(MORNING_2);
        expect(await world.reminders.run(new Date())).toMatchObject({ today: "2026-12-12", created: 1, alreadyExisted: 0, errors: [] });
        expect(await world.reminders.run(new Date())).toMatchObject({ created: 0, alreadyExisted: 1, errors: [] });
        const rows = await jobsOf(SERVICE_RECORD_REMINDER_RULE_ID);
        expect(rows).toHaveLength(2);
        expect(rows[1]).toMatchObject({
            status: "pending",
            dedupeKey: serviceRecordReminderDedupeKey({ clientId: client.id, scheduleId: schedule.id, employeeId: employee.id, date: "2026-12-11" }),
        });

        await world.trigger.dispatchDueJobs();
        expect(sendSms).toHaveBeenCalledTimes(2);
        expect(sentMessage(1)).toContain("12월 11일(금) 제공기록지가 아직 제출되지 않았습니다.");
        expect(sentMessage(1)).toContain(`${URL_BASE}/${linkToken}`);
        expect(await db.raw.message_trigger_job.findMany({ where: { branchId, ruleId: SERVICE_RECORD_REMINDER_RULE_ID }, orderBy: { createdAt: "asc" } }))
            .toEqual([expect.objectContaining({ status: "sent" }), expect.objectContaining({ status: "sent", cancelReason: null })]);

        // One accepted occurrence per reminder date, each keyed by its own date.
        const accepted = await db.raw.message_occurrence_claim.findMany({ where: { branchId, state: "accepted", slot: { contains: ":date:" } } });
        expect(accepted.map((claim) => claim.slot).sort()).toEqual([
            `schedule:${schedule.id}:PRIMARY_EMPLOYEE:rule:${SERVICE_RECORD_REMINDER_RULE_ID}:date:2026-12-10`,
            `schedule:${schedule.id}:PRIMARY_EMPLOYEE:rule:${SERVICE_RECORD_REMINDER_RULE_ID}:date:2026-12-11`,
        ]);

        // A later run and dispatch the same morning changes nothing.
        await world.trigger.dispatchDueJobs();
        expect(sendSms).toHaveBeenCalledTimes(2);
        expect(await jobsOf(SERVICE_RECORD_MISSED_DATES_RULE_ID)).toHaveLength(0);
    });

    it("does not send a reminder for a day whose record was submitted before the job ran", async () => {
        const world = wire();
        const { record, schedule, employee } = await seed();
        await world.ruleService.ensureRules();
        await db.raw.service_record_day.create({ data: {
            branchId, scheduleId: schedule.id, serviceRecordCaseId: record.id, caseSessionIndex: 1, sessionIndex: 1, employeeId: employee.id,
            serviceDate: day("2026-12-10"), submittedAt: new Date("2026-12-10T10:00:00.000Z"),
        } });

        expect(await world.reminders.run(new Date())).toMatchObject({ created: 0, errors: [] });
        await world.trigger.dispatchDueJobs();

        expect(await jobsOf(SERVICE_RECORD_REMINDER_RULE_ID)).toHaveLength(0);
        expect(sendSms).not.toHaveBeenCalled();
    });
});
