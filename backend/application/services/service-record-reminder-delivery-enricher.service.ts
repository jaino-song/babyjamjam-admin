import { serviceRecordBundleTokenFromUrl } from "@babyjamjam/shared/message/service-record-links";
import { Inject, Injectable, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import { SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS } from "application/policies/service-record-link-bundle.policy";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { isServiceRecordTokenPastLife, serviceRecordTokenLifeFacts } from "application/policies/service-record-token-life.policy";
import { isMissedDay, missedDaysBefore } from "application/policies/service-record-missed-day.policy";
import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_KIND,
    SERVICE_RECORD_REMINDER_KIND_VARIABLE,
    SERVICE_RECORD_REMINDER_LINKS_VARIABLE,
    SERVICE_RECORD_REMINDER_RULE_ID,
    readServiceRecordReminderDate,
    SERVICE_RECORD_REMINDER_SKIP_REASONS,
    serviceRecordMissedDatesDedupeKey,
    serviceRecordReminderDatesText,
    serviceRecordReminderDedupeKey,
    type ServiceRecordReminderKind,
} from "domain/constants/service-record-reminder-message";
import { SMS_TEMPLATE_DELIVERY } from "domain/constants/sms-template-delivery";
import type { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import {
    MESSAGE_AUTOMATION_DATABASE,
    type MessageAutomationDatabase,
} from "domain/repositories/message-automation-database.repository.interface";
import { isoDateInKorea } from "domain/utils/business-days";
import { SystemTemplateService } from "./system-template.service";
import { resolveServiceRecordCaseTarget } from "./service-record-case-target";
import { ServiceRecordLinkBundleService } from "./service-record-link-bundle.service";
import { serviceRecordGroupUrl } from "./service-record-link-group.service";
import { recordLinkHash, recordLinkPhone } from "./service-record-link-group-source";
import {
    addIsoDays,
    ServiceRecordReminderUnitReader,
    type ServiceRecordReminderUnit,
} from "./service-record-reminder.service";
import {
    SmsTriggerDeliverySkipError,
    type SmsTriggerPayloadEnricher,
    SmsTriggerPayloadEnricherRegistry,
} from "./sms-trigger-payload-enricher.registry";

const { INVALID_JOB, NOT_TODAY, CLIENT_UNAVAILABLE, ASSIGNMENT_CHANGED, DAY_SUBMITTED, RECORD_COMPLETE, NO_MISSED_DATES, END_DATE_CHANGED, NO_LINK, TEMPLATE_BLANK } =
    SERVICE_RECORD_REMINDER_SKIP_REASONS;

/** Only values with this prefix are raw link tokens that the SMS URL can be rebuilt from. */
const RAW_LINK_PREFIX = "efl_";

interface ReminderLinkMember {
    activeRank: number | null;
    url: string;
}

interface ReminderCheck {
    kind: ServiceRecordReminderKind;
    unit: ServiceRecordReminderUnit;
    today: string;
    /** B only: the missed days before today, as they are now. */
    missedDates: string[];
}

/** What a job carries: one url (no rank is stored for it) or the labelled members of a caregiver with several links. */
interface StoredReminderLinks {
    ranked: boolean;
    members: ReminderLinkMember[];
}

/** The same count and the same `(activeRank, url)` pairs; a single stored url has no rank, so only its url is compared. */
function sameLinks(stored: StoredReminderLinks, current: readonly ReminderLinkMember[]): boolean {
    if (stored.members.length !== current.length) return false;
    const key = ({ activeRank, url }: ReminderLinkMember) => stored.ranked ? `${activeRank}\u0000${url}` : url;
    const left = stored.members.map(key).sort();
    const right = current.map(key).sort();
    return left.every((value, index) => value === right[index]);
}

function skip(reason: string): never {
    throw new SmsTriggerDeliverySkipError(reason);
}

/**
 * The send-time recheck of the two caregiver reminders, run by the delivery's preparation step.
 *
 * `enrich` cancels a reminder whose reason is gone, and otherwise writes into the job's payload the
 * values that are only known now: B's list of missed days and the caregiver's existing link(s). It
 * never issues, reissues, resets or extends a link. The delivery persists the payload it changes
 * (every automatic job is bound to a digest of its payload), so nothing here may change a job
 * after preparation.
 */
@Injectable()
export class ServiceRecordReminderDeliveryEnricher implements SmsTriggerPayloadEnricher, OnModuleInit {
    constructor(
        private readonly registry: SmsTriggerPayloadEnricherRegistry,
        private readonly reader: ServiceRecordReminderUnitReader,
        @Inject(MESSAGE_AUTOMATION_DATABASE) private readonly prisma: MessageAutomationDatabase,
        private readonly systemTemplates: SystemTemplateService,
        private readonly config: ConfigService,
        private readonly bundles: ServiceRecordLinkBundleService,
    ) {}

    onModuleInit(): void {
        this.registry.register(MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER, this);
        this.registry.register(MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES, this);
    }

    async enrich(job: MessageTriggerJobEntity): Promise<void> {
        const now = new Date();
        const check = await this.recheck(job, now);
        await this.assertTemplateNotBlank(job);
        const links = await this.findLinks(this.prisma, check.unit, now);
        if (!links) skip(NO_LINK);

        const variables = job.payload.templateVariables;
        if (check.kind === SERVICE_RECORD_REMINDER_KIND.MISSED_DATES) {
            variables["missedDates"] = serviceRecordReminderDatesText(check.missedDates);
        }
        if (links.length === 1) {
            const [{ url }] = links as [ReminderLinkMember];
            delete variables[SERVICE_RECORD_REMINDER_LINKS_VARIABLE];
            variables["serviceRecordUrl"] = url;
            job.payload.buttonUrl = url;
        } else {
            delete variables["serviceRecordUrl"];
            job.payload.buttonUrl = null;
            variables[SERVICE_RECORD_REMINDER_LINKS_VARIABLE] = JSON.stringify({
                householdBabyCount: check.unit.householdBabyCount,
                members: links,
            });
        }
    }

    /**
     * Same cancel checks as `enrich`, without rebuilding the list or the links and without changing the job.
     * The links the job already carries must be the links that are usable now: a link that was reset is a
     * different row, so the text that holds the old one must not go out.
     */
    async validateStagedSnapshot(job: MessageTriggerJobEntity, transaction?: Prisma.TransactionClient): Promise<void> {
        const stored = this.storedLinks(job);
        if (!stored) skip(NO_LINK);
        if (transaction && stored.members.some(({ url }) => serviceRecordBundleTokenFromUrl(url))) {
            const { branchId, clientId, scheduleId, employeeId } = this.parse(job);
            await lockServiceRecordWriteSet(transaction, { branchId, clientId, scheduleIds: [scheduleId], employeeIds: [employeeId] });
        }
        const now = new Date();
        const db = transaction ?? this.prisma;
        const { unit } = await this.recheck(job, now, db);
        const links = await this.findLinks(db, unit, now);
        if (!links || !sameLinks(stored, links)) skip(NO_LINK);
    }

    /** The links `enrich` wrote into the job: one url, or the labelled members; null when none can be read. */
    private storedLinks(job: MessageTriggerJobEntity): StoredReminderLinks | null {
        const variables = job.payload?.templateVariables ?? {};
        const several = variables[SERVICE_RECORD_REMINDER_LINKS_VARIABLE];
        if (several) {
            try {
                const parsed = JSON.parse(several) as { members?: unknown };
                const members = Array.isArray(parsed.members) ? parsed.members as Array<Partial<ReminderLinkMember>> : [];
                if (members.length < 2 || members.some(({ activeRank, url }) => !Number.isSafeInteger(activeRank) || typeof url !== "string")) return null;
                return { ranked: true, members: members.map(({ activeRank, url }) => ({ activeRank: activeRank as number, url: url as string })) };
            } catch {
                return null;
            }
        }
        const url = variables["serviceRecordUrl"];
        return typeof url === "string" && url !== "" && job.payload.buttonUrl === url
            ? { ranked: false, members: [{ activeRank: null, url }] } : null;
    }

    private async recheck(job: MessageTriggerJobEntity, now: Date, db: Prisma.TransactionClient = this.prisma): Promise<ReminderCheck> {
        const { kind, date, branchId, clientId, scheduleId, employeeId } = this.parse(job);
        const today = isoDateInKorea(now);
        // A reminder belongs to the morning it was made for; there are no late reminders.
        if (isoDateInKorea(job.scheduledFor) !== today) skip(NOT_TODAY);

        const client = await db.client.findFirst({
            where: { id: clientId, branchId },
            select: { deletedAt: true, serviceStatus: true },
        });
        if (!client || client.deletedAt !== null || client.serviceStatus === "terminated") skip(CLIENT_UNAVAILABLE);
        const schedule = await db.employee_schedule.findFirst({
            where: { id: scheduleId, branchId, clientId },
            select: { replaced: true, terminatedAt: true },
        });
        if (!schedule || schedule.replaced || schedule.terminatedAt !== null) skip(ASSIGNMENT_CHANGED);

        const read = await this.reader.read(branchId, now, { scheduleIds: [scheduleId], db });
        const unit = read.units.find((candidate) => candidate.scheduleId === scheduleId && candidate.client.id === clientId
            && candidate.employee.id === employeeId && candidate.recipientType === job.recipientType);
        if (!unit) skip(read.scheduleIdsWithOpenCases.has(scheduleId) ? ASSIGNMENT_CHANGED : RECORD_COMPLETE);
        // The SMS goes to the number on the job: it must still be the caregiver's number.
        const phone = recordLinkPhone(unit.employee.phone);
        if (!phone || phone !== recordLinkPhone(job.recipientPhone) || phone !== recordLinkPhone(job.payload.recipientPhone)) {
            skip(ASSIGNMENT_CHANGED);
        }

        if (kind === SERVICE_RECORD_REMINDER_KIND.MISSED_DAY) {
            if (!isMissedDay(unit.input, date)) skip(DAY_SUBMITTED);
            return { kind, unit, today, missedDates: [] };
        }
        // B is the end-date reminder: the end date it was made for must still be the client's end date.
        if (unit.clientEndDate !== date) skip(END_DATE_CHANGED);
        const missedDates = missedDaysBefore(unit.input, today);
        if (missedDates.length === 0) skip(NO_MISSED_DATES);
        return { kind, unit, today, missedDates };
    }

    /** The job must be one this code made: its rule, template, key, day and caregiver agree with each other. */
    private parse(job: MessageTriggerJobEntity): {
        kind: ServiceRecordReminderKind; date: string; branchId: string; clientId: number; scheduleId: number; employeeId: number;
    } {
        const variables = job.payload?.templateVariables ?? {};
        const kind = variables[SERVICE_RECORD_REMINDER_KIND_VARIABLE];
        const date = readServiceRecordReminderDate(job.payload);
        const employeeId = job.payload?.employeeId;
        const missedDay = job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER
            && job.ruleId === SERVICE_RECORD_REMINDER_RULE_ID && kind === SERVICE_RECORD_REMINDER_KIND.MISSED_DAY;
        const missedDates = job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES
            && job.ruleId === SERVICE_RECORD_MISSED_DATES_RULE_ID && kind === SERVICE_RECORD_REMINDER_KIND.MISSED_DATES;
        if (!(missedDay || missedDates) || !job.branchId || job.clientId === null || job.employeeScheduleId === null
            || typeof employeeId !== "number" || date === null
            || (job.recipientType !== MessageTriggerRecipientType.PRIMARY_EMPLOYEE
                && job.recipientType !== MessageTriggerRecipientType.SECONDARY_EMPLOYEE)) skip(INVALID_JOB);

        const identity = { clientId: job.clientId, scheduleId: job.employeeScheduleId, employeeId };
        try {
            const expectedKey = missedDay
                ? serviceRecordReminderDedupeKey({ ...identity, date })
                : serviceRecordMissedDatesDedupeKey({ ...identity, endDate: date });
            // A reminder is for the morning of the day it names (A: the day after the missed day, B: the end date).
            const jobDay = isoDateInKorea(job.scheduledFor);
            if (job.dedupeKey !== expectedKey || jobDay !== (missedDay ? addIsoDays(date, 1) : date)) skip(INVALID_JOB);
        } catch (error) {
            if (error instanceof SmsTriggerDeliverySkipError) throw error;
            skip(INVALID_JOB);
        }
        return {
            kind: missedDay ? SERVICE_RECORD_REMINDER_KIND.MISSED_DAY : SERVICE_RECORD_REMINDER_KIND.MISSED_DATES,
            date, branchId: job.branchId!, clientId: job.clientId!, scheduleId: job.employeeScheduleId!, employeeId,
        };
    }

    private async assertTemplateNotBlank(job: MessageTriggerJobEntity): Promise<void> {
        const key = SMS_TEMPLATE_DELIVERY[job.templateKey as MessageTriggerTemplateKey]?.systemTemplateKey;
        if (!key || !job.branchId) skip(INVALID_JOB);
        const template = await this.systemTemplates.getByKeyForBranch(job.branchId, key);
        if (!template.content?.trim()) skip(TEMPLATE_BLANK);
    }

    /**
     * The caregiver's existing link of every case of the unit, or null when one case has none. A link
     * row counts when its value is a raw token (`efl_`), it is active, not revoked, not locked, has
     * attempts left, expects the caregiver's current phone and is not past its life.
     */
    private async findLinks(db: Prisma.TransactionClient, unit: ServiceRecordReminderUnit, now: Date): Promise<ReminderLinkMember[] | null> {
        const phone = recordLinkPhone(unit.employee.phone);
        if (!phone || unit.cases.length === 0) return null;
        const { branchId, scheduleId } = unit;
        const caseIds = unit.cases.map(({ caseId }) => caseId);
        const bundle = await this.bundles.findReminderLink(db, {
            branchId, scheduleId, clientId: unit.client.id, employeeId: unit.employee.id,
        }, phone, caseIds, now);
        if (bundle) return [{ activeRank: null, url: serviceRecordGroupUrl(this.config, bundle) }];

        const rows = await db.service_record_token.findMany({
            where: {
                branchId, scheduleId, employeeId: unit.employee.id,
                active: true, revokedAt: null, lockedAt: null,
                linkTokenHash: { startsWith: RAW_LINK_PREFIX },
                OR: [{ serviceRecordCaseId: { in: caseIds } }, { serviceRecordCaseId: null }],
            },
            orderBy: [{ createdAt: "desc" }],
            select: { serviceRecordCaseId: true, linkTokenHash: true, expectedPhoneHash: true, failedAttempts: true, expiresAt: true },
        });
        const expectedPhoneHash = recordLinkHash(phone);
        const usable = rows.filter((row) => row.expectedPhoneHash === expectedPhoneHash
            && row.failedAttempts < SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS);
        // An older single-baby link has no case id: it belongs to the client's single case.
        const singleCaseId = usable.some((row) => row.serviceRecordCaseId === null)
            ? await this.singleCaseId(db, unit)
            : null;

        const members: ReminderLinkMember[] = [];
        for (const record of unit.cases) {
            const facts = serviceRecordTokenLifeFacts(
                { status: record.status, completedAt: record.completedAt, finalizedAt: record.finalizedAt,
                    babyId: record.babyId, baby: { active: record.babyActive } },
                unit.client,
            );
            const link = usable.find((row) => (row.serviceRecordCaseId === record.caseId
                || (row.serviceRecordCaseId === null && singleCaseId === record.caseId))
                && !isServiceRecordTokenPastLife(row, facts, now.getTime()));
            if (!link) return null;
            members.push({ activeRank: record.activeRank, url: serviceRecordGroupUrl(this.config, link.linkTokenHash) });
        }
        // Several links are told apart by the baby's rank; without one the list cannot be labelled.
        if (members.length > 1 && members.some(({ activeRank }) => activeRank === null)) return null;
        return members.sort((left: ReminderLinkMember, right: ReminderLinkMember) => (left.activeRank ?? 0) - (right.activeRank ?? 0));
    }

    private async singleCaseId(db: Prisma.TransactionClient, unit: ServiceRecordReminderUnit): Promise<string | null> {
        const target = await resolveServiceRecordCaseTarget(db, { branchId: unit.branchId, clientId: unit.client.id });
        return target.kind === "resolved" ? target.caseId : null;
    }
}
