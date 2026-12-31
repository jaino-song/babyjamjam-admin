import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { isMissedDay, missedDaysBefore, type MissedDayInput } from "application/policies/service-record-missed-day.policy";
import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_DATE_VARIABLE,
    SERVICE_RECORD_REMINDER_KIND,
    SERVICE_RECORD_REMINDER_KIND_VARIABLE,
    SERVICE_RECORD_REMINDER_RULE_ID,
    serviceRecordMissedDatesDedupeKey,
    serviceRecordReminderDateText,
    serviceRecordReminderDatesText,
    serviceRecordReminderDedupeKey,
    type ServiceRecordReminderKind,
} from "domain/constants/service-record-reminder-message";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { BRANCH_REPOSITORY, type IBranchRepository } from "domain/repositories/branch.repository.interface";
import { countableServiceRecordCaseWhere, openServiceRecordCaseWhere } from "domain/repositories/client-record-completion";
import {
    MESSAGE_AUTOMATION_DATABASE,
    type MessageAutomationDatabase,
} from "domain/repositories/message-automation-database.repository.interface";
import {
    IMessageTriggerJobRepository,
    MESSAGE_TRIGGER_JOB_REPOSITORY,
} from "domain/repositories/message-trigger-job.repository.interface";
import { isoDateInKorea } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";
import { clientCalendarDate, computeServiceStatus, SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { HolidayCalendarService } from "./holiday-calendar.service";
import { isCountedServiceRecordDay } from "./service-record-client-completion.service";
import { recordLinkPhone } from "./service-record-link-group-source";
import { ServiceRecordReminderRuleService, type ServiceRecordReminderRuleId } from "./service-record-reminder-rule.service";

const KST_OFFSET = "+09:00";

/** One open countable record case of a unit, with the facts the missed-day policy and the link check need. */
export interface ServiceRecordReminderCase {
    caseId: string;
    babyId: string | null;
    /** One-based rank among the client's active babies; null for a case with no baby yet. */
    activeRank: number | null;
    status: string;
    completedAt: Date | null;
    finalizedAt: Date | null;
    babyActive: boolean;
    startDate: string | null;
    endDate: string | null;
    required: number | null;
    submittedDates: string[];
}

/** A current assignment and one of its caregivers. */
export interface ServiceRecordReminderUnit {
    branchId: string;
    scheduleId: number;
    client: {
        id: number;
        name: string;
        endDate: Date;
        serviceStatus: string | null;
    };
    /** Korea calendar date of the client's end date. */
    clientEndDate: string;
    employee: { id: number; name: string; phone: string | null; smsAutomationEnabled: boolean };
    recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE | MessageTriggerRecipientType.SECONDARY_EMPLOYEE;
    householdBabyCount: number;
    cases: ServiceRecordReminderCase[];
    /** The missed-day policy input; its calendar is the client's own service calendar. */
    input: MissedDayInput;
}

/** The current assignments that have at least one open countable record case. */
export interface ServiceRecordReminderUnitRead {
    units: ServiceRecordReminderUnit[];
    /** Every schedule that has an open countable case, whether or not a unit could be made of it. */
    scheduleIdsWithOpenCases: Set<number>;
}

export function addIsoDays(date: string, days: number): string {
    const moved = new Date(`${date}T00:00:00Z`);
    moved.setUTCDate(moved.getUTCDate() + days);
    return moved.toISOString().slice(0, 10);
}

/** 09:00 Korea time of a Korea calendar date. */
export function koreaNineOClock(date: string): Date {
    return new Date(`${date}T09:00:00${KST_OFFSET}`);
}

const isoDate = (value: Date): string => value.toISOString().slice(0, 10);

/**
 * Reads the units of the caregiver reminders: per branch, a bounded number of queries. It decides
 * nothing about sending; the job creation and the send-time recheck both start from this read.
 */
@Injectable()
export class ServiceRecordReminderUnitReader {
    constructor(
        @Inject(MESSAGE_AUTOMATION_DATABASE) private readonly prisma: MessageAutomationDatabase,
        private readonly holidayCalendar: HolidayCalendarService,
    ) {}

    async read(
        branchId: string,
        now: Date,
        options: { scheduleIds?: readonly number[]; db?: Prisma.TransactionClient } = {},
    ): Promise<ServiceRecordReminderUnitRead> {
        const db = options.db ?? this.prisma;
        const scheduleFilter = options.scheduleIds ? { in: [...options.scheduleIds] } : { not: null };
        const assignments = await db.service_record_assignment.findMany({
            where: {
                branchId,
                scheduleId: scheduleFilter,
                serviceRecordCase: { is: { branchId, AND: [countableServiceRecordCaseWhere(), openServiceRecordCaseWhere()] } },
            },
            select: {
                scheduleId: true,
                serviceRecordCase: {
                    select: {
                        id: true, clientId: true, babyId: true, startDate: true, endDate: true, requiredSessionCount: true,
                        status: true, completedAt: true, finalizedAt: true, baby: { select: { active: true } },
                    },
                },
            },
        });
        const casesBySchedule = new Map<number, Array<(typeof assignments)[number]["serviceRecordCase"]>>();
        for (const { scheduleId, serviceRecordCase } of assignments) {
            if (scheduleId === null) continue;
            casesBySchedule.set(scheduleId, [...(casesBySchedule.get(scheduleId) ?? []), serviceRecordCase]);
        }
        const scheduleIdsWithOpenCases = new Set(casesBySchedule.keys());
        if (scheduleIdsWithOpenCases.size === 0) return { units: [], scheduleIdsWithOpenCases };

        const schedules = await db.employee_schedule.findMany({
            where: { branchId, id: { in: [...scheduleIdsWithOpenCases] }, replaced: false, terminatedAt: null },
            select: { id: true, clientId: true, startDate: true, endDate: true, primaryEmployeeId: true, secondaryEmployeeId: true },
        });
        const clientIds = [...new Set(schedules.map(({ clientId }) => clientId))];
        const [clients, babies, employees, days] = await Promise.all([
            db.client.findMany({
                where: { branchId, id: { in: clientIds }, deletedAt: null },
                select: {
                    id: true, name: true, serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true,
                    allowSaturdayService: true, allowSundayService: true, allowHolidayService: true,
                },
            }),
            db.client_baby.findMany({
                where: { branchId, clientId: { in: clientIds }, active: true },
                orderBy: [{ ordinal: "asc" }, { id: "asc" }],
                select: { id: true, clientId: true },
            }),
            db.employee.findMany({
                where: {
                    branchId, deletedAt: null,
                    id: { in: [...new Set(schedules.flatMap(({ primaryEmployeeId, secondaryEmployeeId }) =>
                        secondaryEmployeeId === null ? [primaryEmployeeId] : [primaryEmployeeId, secondaryEmployeeId]))] },
                },
                select: { id: true, name: true, phone: true, smsAutomationEnabled: true },
            }),
            db.service_record_day.findMany({
                where: {
                    branchId, submittedAt: { not: null },
                    serviceRecordCaseId: { in: [...new Set(assignments.map(({ serviceRecordCase }) => serviceRecordCase.id))] },
                },
                select: { serviceRecordCaseId: true, serviceDate: true, caseSessionIndex: true },
            }),
        ]);
        const multiBabyClientIds = new Set(
            clientIds.filter((id) => babies.filter(({ clientId }) => clientId === id).length > 1),
        );
        const owners = multiBabyClientIds.size === 0 ? [] : await db.service_record_baby_assignment.findMany({
            where: {
                branchId, scheduleId: { in: schedules.filter(({ clientId }) => multiBabyClientIds.has(clientId)).map(({ id }) => id) },
                activeOwner: true, endedAt: null,
            },
            select: { scheduleId: true, babyId: true, employeeId: true },
        });

        const calendar = await this.holidayCalendar.forBranch(branchId);
        const clientsById = new Map(clients.map((client) => [client.id, client]));
        const employeesById = new Map(employees.map((employee) => [employee.id, employee]));
        const units: ServiceRecordReminderUnit[] = [];

        for (const schedule of schedules) {
            const client = clientsById.get(schedule.clientId);
            if (!client || !client.endDate) continue;
            // Not evaluated: before booking, before the start date, terminated.
            const status = computeServiceStatus(client.serviceStatus, client.startDate, client.endDate, client.bookingConfirmedAt, now);
            if (status === SERVICE_STATUS.PRE_BOOKING || status === SERVICE_STATUS.WAITING || status === SERVICE_STATUS.TERMINATED) continue;

            // Built on first use: a calendar that cannot answer for one client fails that client's unit only.
            let clientCalendar: ReturnType<typeof withClientServiceDays> | undefined;
            const clientBabies = babies.filter(({ clientId }) => clientId === client.id);
            const rankByBaby = new Map(clientBabies.map(({ id }, index) => [id, index + 1]));
            const multiBaby = multiBabyClientIds.has(client.id);
            const ownerByBaby = new Map(owners.filter(({ scheduleId }) => scheduleId === schedule.id)
                .map(({ babyId, employeeId }) => [babyId, employeeId]));

            // A household with several babies: each caregiver answers for the babies they own. A case with
            // no baby yet or no active owner belongs to nobody and is not evaluated.
            const casesByEmployee = new Map<number, Array<(typeof assignments)[number]["serviceRecordCase"]>>();
            for (const record of casesBySchedule.get(schedule.id) ?? []) {
                const employeeId = multiBaby
                    ? (record.babyId === null ? undefined : ownerByBaby.get(record.babyId))
                    : schedule.primaryEmployeeId;
                if (employeeId === undefined) continue;
                casesByEmployee.set(employeeId, [...(casesByEmployee.get(employeeId) ?? []), record]);
            }

            for (const [employeeId, records] of casesByEmployee) {
                const recipientType = employeeId === schedule.primaryEmployeeId ? MessageTriggerRecipientType.PRIMARY_EMPLOYEE
                    : employeeId === schedule.secondaryEmployeeId ? MessageTriggerRecipientType.SECONDARY_EMPLOYEE : null;
                const employee = employeesById.get(employeeId);
                if (!recipientType || !employee) continue;

                const cases: ServiceRecordReminderCase[] = records.map((record) => {
                    const required = record.requiredSessionCount;
                    const period = { startDate: record.startDate, endDate: record.endDate };
                    return {
                        caseId: record.id,
                        babyId: record.babyId,
                        activeRank: record.babyId === null ? null : rankByBaby.get(record.babyId) ?? null,
                        status: record.status,
                        completedAt: record.completedAt,
                        finalizedAt: record.finalizedAt,
                        babyActive: record.baby?.active === true,
                        startDate: record.startDate ? isoDate(record.startDate) : null,
                        endDate: record.endDate ? isoDate(record.endDate) : null,
                        required,
                        // What the completion check counts as a day of this case, and has been submitted.
                        submittedDates: days
                            .filter((day) => day.serviceRecordCaseId === record.id
                                && isCountedServiceRecordDay(day, period, required ?? 0))
                            .map((day) => isoDate(day.serviceDate)),
                    };
                });
                units.push({
                    branchId,
                    scheduleId: schedule.id,
                    client: { id: client.id, name: client.name, endDate: client.endDate, serviceStatus: client.serviceStatus },
                    clientEndDate: clientCalendarDate(client.endDate),
                    employee: {
                        id: employee.id, name: employee.name, phone: employee.phone,
                        smsAutomationEnabled: employee.smsAutomationEnabled,
                    },
                    recipientType,
                    householdBabyCount: clientBabies.length,
                    cases,
                    input: {
                        cases,
                        assignmentStartDate: isoDate(schedule.startDate),
                        assignmentEndDate: isoDate(schedule.endDate),
                        isServiceDay: (date) => (clientCalendar ??= withClientServiceDays(calendar, client)).isBusinessDay(date),
                    },
                });
            }
        }
        return { units, scheduleIdsWithOpenCases };
    }
}

export interface ServiceRecordReminderRunResult {
    today: string;
    created: number;
    /** A job for the same key already existed (any status) and was left alone. */
    alreadyExisted: number;
    errors: Array<{ branchId: string; scheduleId?: number; clientId?: number; error: unknown }>;
}

/**
 * Creates the two caregiver reminder jobs of one morning. Idempotent: a job is inserted only when
 * no row with its dedupe key exists, so a second run, a cancelled or a sent job is left as it is.
 */
@Injectable()
export class ServiceRecordReminderService {
    private readonly logger = new Logger(ServiceRecordReminderService.name);

    constructor(
        @Inject(BRANCH_REPOSITORY) private readonly branches: IBranchRepository,
        @Inject(MESSAGE_TRIGGER_JOB_REPOSITORY) private readonly jobs: IMessageTriggerJobRepository,
        private readonly rules: ServiceRecordReminderRuleService,
        private readonly reader: ServiceRecordReminderUnitReader,
    ) {}

    async run(now: Date = new Date()): Promise<ServiceRecordReminderRunResult> {
        const today = isoDateInKorea(now);
        const result: ServiceRecordReminderRunResult = { today, created: 0, alreadyExisted: 0, errors: [] };
        for (const branch of await this.branches.findAllActive()) {
            try {
                await this.runBranch(branch, now, today, result);
            } catch (error) {
                this.fail(result, { branchId: branch.id, error });
            }
        }
        return result;
    }

    private async runBranch(
        branch: { id: string; name: string },
        now: Date,
        today: string,
        result: ServiceRecordReminderRunResult,
    ): Promise<void> {
        const enabled = new Map<ServiceRecordReminderRuleId, boolean>([
            [SERVICE_RECORD_REMINDER_RULE_ID, await this.rules.isRuleEnabledForBranch(branch.id, SERVICE_RECORD_REMINDER_RULE_ID)],
            [SERVICE_RECORD_MISSED_DATES_RULE_ID, await this.rules.isRuleEnabledForBranch(branch.id, SERVICE_RECORD_MISSED_DATES_RULE_ID)],
        ]);
        if (![...enabled.values()].some(Boolean)) return;

        const { units } = await this.reader.read(branch.id, now);
        const yesterday = addIsoDays(today, -1);
        for (const unit of units) {
            try {
                // Not evaluated: no usable phone, automatic SMS off.
                const phone = recordLinkPhone(unit.employee.phone);
                if (!phone || unit.employee.smsAutomationEnabled !== true) continue;

                const endsToday = unit.clientEndDate === today;
                if (!endsToday && enabled.get(SERVICE_RECORD_REMINDER_RULE_ID) && isMissedDay(unit.input, yesterday)) {
                    await this.insert(result, this.buildJob(branch, unit, phone, now, today, SERVICE_RECORD_REMINDER_KIND.MISSED_DAY,
                        yesterday, serviceRecordReminderDateText(yesterday)));
                }
                if (endsToday && enabled.get(SERVICE_RECORD_MISSED_DATES_RULE_ID)) {
                    const missed = missedDaysBefore(unit.input, today);
                    if (missed.length > 0) {
                        await this.insert(result, this.buildJob(branch, unit, phone, now, today, SERVICE_RECORD_REMINDER_KIND.MISSED_DATES,
                            today, serviceRecordReminderDatesText(missed)));
                    }
                }
            } catch (error) {
                this.fail(result, { branchId: branch.id, scheduleId: unit.scheduleId, clientId: unit.client.id, error });
            }
        }
    }

    private buildJob(
        branch: { id: string; name: string },
        unit: ServiceRecordReminderUnit,
        phone: string,
        now: Date,
        today: string,
        kind: ServiceRecordReminderKind,
        date: string,
        dateText: string,
    ): MessageTriggerJobEntity {
        const identity = { clientId: unit.client.id, scheduleId: unit.scheduleId, employeeId: unit.employee.id };
        const missedDay = kind === SERVICE_RECORD_REMINDER_KIND.MISSED_DAY;
        // 09:00, or the time of this run when it is later: a branch can expire a job within an hour.
        const scheduledFor = new Date(Math.max(koreaNineOClock(today).getTime(), now.getTime()));
        return MessageTriggerJobEntity.create({
            branchId: branch.id,
            ruleId: missedDay ? SERVICE_RECORD_REMINDER_RULE_ID : SERVICE_RECORD_MISSED_DATES_RULE_ID,
            scheduledFor,
            clientId: unit.client.id,
            employeeScheduleId: unit.scheduleId,
            recipientType: unit.recipientType,
            recipientPhone: phone,
            templateKey: missedDay
                ? MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER
                : MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES,
            dedupeKey: missedDay
                ? serviceRecordReminderDedupeKey({ ...identity, date })
                : serviceRecordMissedDatesDedupeKey({ ...identity, endDate: date }),
            // No recipientEmployeeId and no recordLinkGroup: either would make the dispatcher treat the job as a
            // twin link group and cancel it.
            payload: {
                clientId: unit.client.id,
                clientName: unit.client.name,
                employeeId: unit.employee.id,
                employeeName: unit.employee.name,
                scheduleId: unit.scheduleId,
                memberId: `employee:${unit.employee.id}`,
                recipientName: unit.employee.name,
                recipientPhone: phone,
                templateVariables: {
                    branchName: branch.name,
                    employeeName: unit.employee.name,
                    clientName: unit.client.name,
                    ...(missedDay ? { missedDate: dateText } : { missedDates: dateText }),
                    [SERVICE_RECORD_REMINDER_KIND_VARIABLE]: kind,
                    [SERVICE_RECORD_REMINDER_DATE_VARIABLE]: date,
                },
            },
        });
    }

    private async insert(result: ServiceRecordReminderRunResult, job: MessageTriggerJobEntity): Promise<void> {
        const { created } = await this.jobs.insertPendingIfAbsent(job);
        if (created) result.created += 1;
        else result.alreadyExisted += 1;
    }

    private fail(result: ServiceRecordReminderRunResult, failure: ServiceRecordReminderRunResult["errors"][number]): void {
        result.errors.push(failure);
        try {
            captureBackendError(failure.error instanceof Error ? failure.error : new Error("Service record reminder failed"), {
                handled: true,
                operation: "service-record-reminder:run",
            });
        } catch {
            // Reporting must not interrupt the run.
        }
        this.logger.error(
            `[Service Record Reminder] Failed for branch ${failure.branchId}${failure.clientId === undefined ? "" : ` client ${failure.clientId}`}`,
            failure.error instanceof Error ? failure.error.stack : String(failure.error),
        );
    }
}
