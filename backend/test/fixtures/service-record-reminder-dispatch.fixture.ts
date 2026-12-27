import { randomUUID } from "node:crypto";
import { AgentAutomationAuthorityService } from "application/agent/agent-automation-authority.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { AgentAutomationDeliveryGateService } from "application/services/agent-automation-delivery-gate.service";
import { MessageRetrySchedulerService } from "application/services/message-retry-scheduler.service";
import { SmsRetryService } from "application/services/sms-retry.service";
import { SmsAutomationSafeguardService } from "application/services/sms-automation-safeguard.service";
import { SmsTriggerDeliveryService } from "application/services/sms-trigger-delivery.service";
import { SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { SmsTriggerPayloadEnricherRegistry } from "application/services/sms-trigger-payload-enricher.registry";
import { MessageTriggerDeliveryService } from "application/services/message-trigger-delivery.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ServiceRecordLinkBundleService } from "application/services/service-record-link-bundle.service";
import { ServiceRecordReminderDeliveryEnricher } from "application/services/service-record-reminder-delivery-enricher.service";
import { ServiceRecordReminderRuleService } from "application/services/service-record-reminder-rule.service";
import { ServiceRecordReminderService, ServiceRecordReminderUnitReader } from "application/services/service-record-reminder.service";
import { SERVICE_RECORD_MISSED_DATES_RULE_ID, SERVICE_RECORD_REMINDER_RULE_ID } from "domain/constants/service-record-reminder-message";
import { SYSTEM_TEMPLATE_REGISTRY, SystemTemplateKey } from "domain/constants/system-template-registry";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { memoryQueue } from "./message-quiet-queue.fixture";
import {
    addClient, addEmployee, addSchedule, addCase, addToken, caseUuid, createReminderDb, emptyReminderTables, REMINDER_BRANCH_ID,
    type Row,
} from "./service-record-reminder-db.fixture";

/**
 * The real reminder service, enricher, safeguard, delivery and dispatcher over the in-memory
 * message queue. Only the database, the clock (Date, set by the spec) and the SMS provider are fakes.
 */
export const REMINDER_DEFAULT_URL_BASE = "https://m.admin.babyjamjam.com/service-record";

/** The real agent authority services over a record store that holds no record at all. */
export function realAuthority(records: { readLineageEvidence: (...args: never[]) => Promise<unknown> } = {
    readLineageEvidence: async () => ({ batch: { authorities: [], coverages: [] }, creationSubjects: [] }),
}) {
    const sender = { read: () => ({ availability: "available", identityDigest: "a".repeat(64) }) };
    return new AgentAutomationJobAuthorityService(new AgentAutomationAuthorityService(records as never), {} as never, sender as never);
}

export function reminderDispatch(options: {
    templates?: Partial<Record<SystemTemplateKey, string>>;
    /** The job authority the delivery gate asks; by default the real services with no agent record of any kind. */
    authority?: { checkAutomaticJob: (...args: never[]) => Promise<unknown> };
} = {}) {
    const f = memoryQueue();
    const { tables, db } = f;
    for (const name of Object.keys(emptyReminderTables())) tables[name] ??= [];
    // The queue fixture's own synthetic client is not part of this world.
    tables["client"]!.length = 0;
    const fake = createReminderDb(tables);
    for (const name of ["client", "employee", "employee_schedule", "client_baby", "service_record_assignment",
        "service_record_baby_assignment", "service_record_case", "service_record_day", "service_record_token",
        "service_record_link_bundle", "service_record_link_bundle_member"]) {
        (db as unknown as Record<string, unknown>)[name] = fake[name];
    }

    // The service-record write locks every job with a client takes before the provider call: each
    // `SELECT ... FOR UPDATE` finds its one row here; everything else goes to the queue fixture.
    const queueQueryRaw = db.$queryRaw as unknown as (sql: { sql: string }) => Promise<unknown[]>;
    (db as unknown as { $queryRaw: unknown }).$queryRaw = jest.fn(async (sql: { sql: string }) => {
        const text = sql?.sql ?? "";
        if (/FOR UPDATE/.test(text) && /FROM "(client|service_record_case|employee_schedule|employee|service_record_assignment|service_record_day|eformsign_doc)"/.test(text)) {
            return [{ id: 1 }];
        }
        return queueQueryRaw(sql);
    });

    // The two global rows, active, as ensureRules() creates them.
    for (const [id, templateKey, eventType] of [
        [SERVICE_RECORD_REMINDER_RULE_ID, "SERVICE_RECORD_REMINDER", "SERVICE_START"],
        [SERVICE_RECORD_MISSED_DATES_RULE_ID, "SERVICE_RECORD_MISSED_DATES", "SERVICE_END"],
    ] as const) {
        tables["message_trigger_rule"]!.push({ id, branchId: null, isActive: true, deletedAt: null, templateKey, eventType,
            groupId: null, targetClientStatus: "all", retryOnFailure: false });
    }

    const templateBodies = new Map<string, string>();
    f.templates.getByKeyForBranch = jest.fn(async (_branchId: string, key: SystemTemplateKey) => ({
        id: `template-${key}`,
        content: templateBodies.get(key) ?? options.templates?.[key] ?? SYSTEM_TEMPLATE_REGISTRY[key].defaultContent,
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    })) as never;

    const config = { get: jest.fn((_key: string, fallback?: string) => fallback) };
    const holiday = { forBranch: jest.fn().mockResolvedValue(KR_BUILTIN_CALENDAR) };
    const reader = new ServiceRecordReminderUnitReader(db as never, holiday as never);
    const registry = new SmsTriggerPayloadEnricherRegistry();
    const enricher = new ServiceRecordReminderDeliveryEnricher(registry, reader, db as never, f.templates as never, config as never,
        new ServiceRecordLinkBundleService(db as never, async () => null));
    enricher.onModuleInit();

    const gate = new AgentAutomationDeliveryGateService(db as never, f.lock, (options.authority ?? realAuthority()) as never);
    const sms = new SmsTriggerDeliveryService(f.aligo as never, f.templates as never, f.logs, new SmsProviderAcceptanceService(f.logs), registry,
        gate, undefined, f.settings, undefined, f.quiet, f.jobs, f.sender as never, db as never, config as never);
    const safeguard = new SmsAutomationSafeguardService(db as never, f.activation);
    // The queue's own `f.retry` has neither the reminder enricher nor the safeguard: this one has both.
    const retry = new SmsRetryService(f.logs, f.aligo as never, f.approval as never, f.acceptance, f.activation, undefined, sms, f.jobs,
        safeguard, f.settings, f.quiet, f.sender as never, undefined, registry);
    const retryScheduler = new MessageRetrySchedulerService(f.logs, retry, { holdsLease: () => true } as never, f.settings);
    const dispatcher = new MessageTriggerService(db as never, new MessageTriggerDeliveryService(sms), f.approval as never, { findByIdIncludingGlobal: async () => null } as never,
        f.jobs, f.logs, f.templates as never, {} as never, f.settings, undefined, f.activation, f.lock, undefined, gate, undefined, safeguard);
    const internals = dispatcher as unknown as Record<string, jest.Mock | (() => unknown)>;
    jest.spyOn(internals as never, "hasTriggerSchema" as never).mockResolvedValue(true as never);
    // Maintenance sweeps that have nothing to do with a reminder.
    for (const sweep of ["reclaimStaleProcessingJobs", "recoverApprovedBranches", "processStaleRuleRebuilds", "sweepReceiptRecovery"]) {
        jest.spyOn(internals as never, sweep as never).mockResolvedValue(undefined as never);
    }
    jest.spyOn(f.jobs, "cancelOrphanedPending").mockResolvedValue(0);

    const rules = new ServiceRecordReminderRuleService(db as never, {} as never, f.activation);
    const created: MessageTriggerJobEntity[] = [];
    const jobsPort = {
        insertPendingIfAbsent: jest.fn(async (job: MessageTriggerJobEntity) => {
            if (created.some((existing) => existing.dedupeKey === job.dedupeKey)) return { created: false, job };
            created.push(job);
            return { created: true, job };
        }),
    };
    const branches = { findAllActive: jest.fn().mockResolvedValue([{ id: REMINDER_BRANCH_ID, name: "서울지점" }]) };
    const reminders = new ServiceRecordReminderService(branches as never, jobsPort as never, rules, reader);

    /** Writes a created job into the queue table the way the repository's insert would, due now. */
    const enqueue = (job: MessageTriggerJobEntity, overrides: Row = {}): Row => {
        const row: Row = {
            id: randomUUID(), branchId: job.branchId, ruleId: job.ruleId, status: "pending", scheduledFor: job.scheduledFor, sentAt: null,
            canceledAt: null, cancelReason: null, clientId: job.clientId, employeeScheduleId: job.employeeScheduleId,
            recipientType: job.recipientType, recipientPhone: job.recipientPhone, templateKey: job.templateKey, dedupeKey: job.dedupeKey,
            payload: structuredClone(job.payload), attempts: 0, nextAttemptAt: null, claimToken: null, processingDeadlineAt: null,
            createdAt: new Date(Date.now()), updatedAt: new Date(Date.now()), canceledByUser: false, recipientEmployeeId: null,
            standaloneRequestId: null, ...overrides,
        };
        tables["message_trigger_job"]!.push(row);
        return row;
    };

    /** Runs the minute dispatcher over the pending rows of the table. */
    const dispatch = async (): Promise<void> => {
        const due = async () => {
            const result: MessageTriggerJobEntity[] = [];
            for (const row of tables["message_trigger_job"]!.filter((candidate) => candidate["status"] === "pending")) {
                const job = await f.jobs.findByIdInBranch(REMINDER_BRANCH_ID, row["id"] as string);
                if (job) result.push(job);
            }
            return result;
        };
        jest.spyOn(f.jobs, "findDueDispatchBranchIds").mockResolvedValue([REMINDER_BRANCH_ID]);
        jest.spyOn(f.jobs, "consumeDispatchSlotsAndFindDueJobs").mockImplementation(async () => due());
        await dispatcher.dispatchDueJobs();
    };

    /** A world with one active client, a caregiver and a live link of the caregiver for one open case. */
    const seedBasicWorld = (linkToken = "efl_testtoken0001") => {
        addEmployee(tables);
        addEmployee(tables, { id: 12, name: "박보조", phone: "01099998888" });
        addClient(tables);
        addSchedule(tables);
        addCase(tables, caseUuid(1));
        addToken(tables, linkToken, { serviceRecordCaseId: caseUuid(1) });
    };

    return { f, tables, db, reader, registry, enricher, sms, safeguard, retry, retryScheduler, dispatcher, rules, reminders, created, jobsPort, enqueue, dispatch,
        seedBasicWorld, config, templateBodies, sent: f.aligo.sendSms, row: (id: string) => tables["message_trigger_job"]!.find((r) => r["id"] === id)! };
}
