import { createHash } from "node:crypto";
import { MessageTriggerEventType, MessageTriggerOffsetType, MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import type { MessageTriggerRuleEntity } from "domain/entities/message-trigger-rule.entity";
import type { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import type { MessageDispatchSelectedJob } from "domain/repositories/message-trigger-job.repository.interface";
import { buildSmsClientVariables } from "./sms-client-variables";
import { isClientServiceDateMessageRule, PAST_OCCURRENCE_GRACE_MS } from "domain/constants/message-automation-policy";
import { clientRecordCompletionRuleApplies, isManualStatus, SERVICE_STATUS } from "domain/value-objects/service-status.vo";

/** Pure recipe input shared by preview and the existing delivery-job materializer. */
export type MessageTriggerJobRecipe = Parameters<typeof MessageTriggerJobEntity.create>[0];

/** The ordinary materializer and task preview must apply the same live/past gate. */
export function isMessageRecipeWithinMaterializationWindow(
    job: Pick<MessageTriggerJobRecipe, "scheduledFor"> & Partial<Pick<MessageTriggerJobRecipe, "payload">>,
    rule: Pick<MessageTriggerRuleEntity, "offsetType">,
    includePast: boolean,
    now: Date,
): boolean {
    if (includePast || job.payload?.serviceRecordCompletion) return true;
    const scheduledFor = job.scheduledFor.getTime();
    return scheduledFor >= now.getTime() - PAST_OCCURRENCE_GRACE_MS
        && !(rule.offsetType === MessageTriggerOffsetType.IMMEDIATE && scheduledFor <= now.getTime());
}

/** A pre-start notice is no longer meaningful once the Korean service-start day arrives. */
export function shouldSkipClientPreStartCatchUp(
    rule: Pick<MessageTriggerRuleEntity, "eventType" | "offsetType">,
    client: Pick<ClientTriggerSource, "startDate">,
    now: Date,
): boolean {
    return rule.eventType === MessageTriggerEventType.SERVICE_START
        && rule.offsetType === MessageTriggerOffsetType.BEFORE_DAYS && client.startDate !== null
        && getKstCalendarDate(now, 0) >= getKstCalendarDate(client.startDate, 0);
}

export interface ClientTriggerSource {
    id: number;
    name: string;
    phone: string | null;
    type: string | null;
    startDate: Date | null;
    endDate: Date | null;
    serviceStatus?: string | null;
    serviceEndNoticeSentAt: Date | null;
    serviceRecordCompletedForDispatchAt?: Date;
    /**
     * True when the client's in-house service record is still open (completion state
     * "incomplete") and the booking is confirmed. Filled by every code that builds a
     * source; it is never defaulted. Only `isServiceEndNoticeHeldForRecord` reads it.
     */
    serviceRecordIncomplete: boolean;
    createdAt?: Date | null;
    duration?: number | null;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    area?: { bankAccountInfo: { bankName: string | null; accNum: string | null } | null } | null;
}

export interface EmployeeAssignmentScheduleSource {
    id: number;
    branchId: string | null;
    clientId: number;
    workAddress: string;
    startDate: Date;
    endDate: Date;
    replaced: boolean;
    /**
     * Deliberately absent from the fingerprint Pick below. Termination is checked
     * explicitly in the pre-send fence instead, because widening the fingerprint
     * would change every schedule's hash at once and cancel every already-pending
     * assignment job on its next dispatch.
     */
    terminatedAt: Date | null;
    primaryEmployeeId: number;
    secondaryEmployeeId: number | null;
    client: { id: number; name: string };
    primaryEmployee: { id: number; name: string; phone: string; deletedAt: Date | null } | null;
    secondaryEmployee: { id: number; name: string; phone: string; deletedAt: Date | null } | null;
}

type EmployeeAssignmentScheduleFingerprintSource = Pick<
    EmployeeAssignmentScheduleSource,
    | "id"
    | "branchId"
    | "clientId"
    | "workAddress"
    | "startDate"
    | "endDate"
    | "replaced"
    | "primaryEmployeeId"
    | "secondaryEmployeeId"
> & Partial<Pick<EmployeeAssignmentScheduleSource, "client">> & {
    // Deletion gates materialization, not the persisted source fingerprint.
    primaryEmployee?: { id: number; name: string; phone: string } | null;
    secondaryEmployee?: { id: number; name: string; phone: string } | null;
};

function employeeAssignmentEmployeeFingerprint(
    employee: EmployeeAssignmentScheduleFingerprintSource["primaryEmployee"],
): { id: number; name: string; phone: string } | null {
    if (!employee) return null;
    return { id: employee.id, name: employee.name, phone: employee.phone };
}

/**
 * A schedule has no version column. Persisting this opaque source fingerprint
 * in the assignment job lets the dispatcher reject a claimed job built from
 * any older schedule/assignment generation without copying address data into
 * the provider payload.
 */
export function employeeAssignmentScheduleFingerprint(
    schedule: EmployeeAssignmentScheduleFingerprintSource,
    recipientType: MessageTriggerRecipientType,
): string {
    return createHash("sha256").update(JSON.stringify({
        version: "employee-assignment-source-v1",
        recipientType,
        id: schedule.id,
        branchId: schedule.branchId,
        clientId: schedule.clientId,
        client: schedule.client
            ? { id: schedule.client.id, name: schedule.client.name }
            : null,
        workAddress: schedule.workAddress,
        startDate: schedule.startDate.toISOString(),
        endDate: schedule.endDate.toISOString(),
        replaced: schedule.replaced,
        primaryEmployeeId: schedule.primaryEmployeeId,
        secondaryEmployeeId: schedule.secondaryEmployeeId,
        primaryEmployee: employeeAssignmentEmployeeFingerprint(schedule.primaryEmployee),
        secondaryEmployee: employeeAssignmentEmployeeFingerprint(schedule.secondaryEmployee),
    })).digest("hex");
}

export function isBeforeServiceEndReminder(rule: Pick<MessageTriggerRuleEntity, "eventType" | "offsetType" | "templateKey">): boolean {
    return rule.eventType === MessageTriggerEventType.SERVICE_END
        && (rule.offsetType === MessageTriggerOffsetType.BEFORE_DAYS || rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_REMINDER);
}

/**
 * The facts that decide whether the automatic end notice waits for the service record.
 * At send time there is no source: pass `serviceRecordIncomplete` = (state "incomplete" and
 * booking confirmed) and `serviceRecordCompletedForDispatchAt` = (state "latched").
 */
export interface ServiceEndNoticeHoldFacts {
    serviceRecordIncomplete: boolean;
    /** The latch time of a source, or `true` when only the state "latched" is known (send time). */
    serviceRecordCompletedForDispatchAt?: Date | true | null;
    serviceStatus?: string | null;
    endDate: Date | null;
}

/**
 * True when completion would latch and send the end notice, and the record is still open:
 * no latch, an open record on a confirmed booking, no manual status, and an end date under
 * the completion rule. The build guard, the send-time check, the receipt-recovery probe and
 * the preview reason all call this, so they cannot drift apart. The caller decides whether
 * the job is an automatic SERVICE_END_NOTICE.
 */
export function isServiceEndNoticeHeldForRecord(facts: ServiceEndNoticeHoldFacts): boolean {
    return !facts.serviceRecordCompletedForDispatchAt
        && facts.serviceRecordIncomplete
        && !isManualStatus(facts.serviceStatus ?? null)
        && clientRecordCompletionRuleApplies(facts.endDate);
}

export function buildClientMessageRecipe(
    rule: MessageTriggerRuleEntity,
    client: ClientTriggerSource,
    now: Date,
    options: { manual?: boolean } = {},
): MessageTriggerJobRecipe | null {
    if (rule.recipientType !== MessageTriggerRecipientType.CLIENT) return null;
    if (!options.manual && client.serviceStatus === SERVICE_STATUS.TERMINATED && isClientServiceDateMessageRule(rule)) return null;
    if (!client.phone) return null;
    const anchorDate = getClientAnchorDate(rule.eventType, client);
    if (!anchorDate) return null;

    const completion = rule.eventType === MessageTriggerEventType.SERVICE_END ? client.serviceRecordCompletedForDispatchAt : undefined;
    if (completion && (isBeforeServiceEndReminder(rule)
        || (rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE && client.serviceEndNoticeSentAt))) return null;
    // The end notice carries the receipt link, so it waits for the service record: completion builds it.
    // A before-end rule is never held: with a latch it builds nothing, so completion could not send it later.
    if (rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE && !options.manual
        && !isBeforeServiceEndReminder(rule) && isServiceEndNoticeHeldForRecord(client)) return null;
    const scheduledFor = completion ?? computeScheduledFor(anchorDate, rule, now);
    const payload = {
        ...(completion ? { serviceRecordCompletion: true as const } : {}),
        clientId: client.id,
        clientName: client.name,
        memberId: client.id.toString(),
        recipientName: client.name,
        recipientPhone: client.phone,
        templateVariables: buildClientTemplateVariables(rule, client),
    };

    return {
        branchId: rule.branchId ?? undefined,
        ruleId: rule.id,
        scheduledFor,
        clientId: client.id,
        recipientType: rule.recipientType,
        recipientPhone: client.phone,
        templateKey: rule.templateKey,
        dedupeKey: buildMessageRecipeDedupeKey(rule.id, `client:${client.id}`, scheduledFor, rule.recipientType),
        payload,
    };
}

export function buildEmployeeAssignmentMessageRecipe(
    rule: MessageTriggerRuleEntity,
    schedule: EmployeeAssignmentScheduleSource,
    now: Date,
): MessageTriggerJobRecipe | null {
    const employee =
        rule.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE
            ? schedule.primaryEmployee
            : schedule.secondaryEmployee;
    if (!employee?.phone || employee.deletedAt) return null;

    const scheduledFor = new Date(now);
    const memberId = `employee:${employee.id}`;
    return {
        branchId: rule.branchId ?? undefined,
        ruleId: rule.id,
        scheduledFor,
        clientId: schedule.clientId,
        employeeScheduleId: schedule.id,
        recipientType: rule.recipientType,
        recipientPhone: employee.phone,
        templateKey: rule.templateKey,
        dedupeKey: `${rule.id}:schedule:${schedule.id}:employee:${employee.id}:${rule.recipientType}`,
        payload: {
            clientId: schedule.clientId,
            clientName: schedule.client.name,
            employeeId: employee.id,
            employeeName: employee.name,
            employeeScheduleFingerprint: employeeAssignmentScheduleFingerprint(schedule, rule.recipientType),
            memberId,
            recipientName: employee.name,
            recipientPhone: employee.phone,
            templateVariables: {
                employeeName: employee.name,
                clientName: schedule.client.name,
                serviceStartDate: formatMessageRecipeDate(schedule.startDate),
            },
        },
    };
}

export function buildClientTemplateVariables(
    rule: MessageTriggerRuleEntity,
    client: Omit<ClientTriggerSource, "id" | "serviceEndNoticeSentAt" | "serviceRecordIncomplete">,
): Record<string, string> {
    switch (rule.templateKey) {
        case MessageTriggerTemplateKey.PRICE_INFO:
            // PRICE_INFO is the only SMS template that renders price/bank fields,
            // so it is the only one that carries them into the job payload (data minimization).
            return buildSmsClientVariables(client);
        case MessageTriggerTemplateKey.SERVICE_INFO:
        case MessageTriggerTemplateKey.CLIENT_GREETING:
        case MessageTriggerTemplateKey.REMINDER:
        case MessageTriggerTemplateKey.THANKS:
        case MessageTriggerTemplateKey.SURVEY:
        case MessageTriggerTemplateKey.INFO:
        case MessageTriggerTemplateKey.SERVICE_END_NOTICE:
            return { name: client.name, clientName: client.name, phone: client.phone ?? "" };
        default:
            return {};
    }
}

function getClientAnchorDate(
    eventType: MessageTriggerEventType,
    client: Pick<ClientTriggerSource, "createdAt" | "startDate" | "endDate">,
): Date | null {
    switch (eventType) {
        case MessageTriggerEventType.CLIENT_CREATED:
            return client.createdAt ?? null;
        case MessageTriggerEventType.SERVICE_START:
            return client.startDate;
        case MessageTriggerEventType.SERVICE_END:
            return client.endDate;
        default:
            return null;
    }
}

export function computeScheduledFor(anchorDate: Date, rule: MessageTriggerRuleEntity, now: Date): Date {
    if (rule.offsetType === MessageTriggerOffsetType.IMMEDIATE) {
        return new Date(now);
    }

    let offsetDays = 0;
    if (rule.offsetType === MessageTriggerOffsetType.BEFORE_DAYS) {
        offsetDays = -rule.offsetDays;
    } else if (rule.offsetType === MessageTriggerOffsetType.AFTER_DAYS) {
        offsetDays = rule.offsetDays;
    }

    const targetDate = getKstCalendarDate(anchorDate, offsetDays);
    return new Date(`${targetDate}T${rule.sendTime}:00+09:00`);
}

export function getKstCalendarDate(referenceDate: Date, offsetDays: number): string {
    const formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    });
    const parts = new Map(
        formatter.formatToParts(referenceDate).map((part) => [part.type, part.value]),
    );
    const year = Number(parts.get("year"));
    const month = Number(parts.get("month"));
    const day = Number(parts.get("day"));
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + offsetDays);
    return [
        date.getUTCFullYear(),
        String(date.getUTCMonth() + 1).padStart(2, "0"),
        String(date.getUTCDate()).padStart(2, "0"),
    ].join("-");
}

export function buildMessageRecipeDedupeKey(
    ruleId: string,
    sourceKey: string,
    scheduledFor: Date,
    recipientType: MessageTriggerRecipientType,
): string {
    return `${ruleId}:${sourceKey}:${recipientType}:${scheduledFor.toISOString()}`;
}

/** Recover the source slot even when catch-up or a debug move changed the delivery time. */
export function clientMessageOriginalSlot(job: Pick<MessageTriggerJobEntity,
    "ruleId" | "clientId" | "employeeScheduleId" | "recipientType" | "dedupeKey" | "payload">): { key: string; time: string } | null {
    if (job.clientId === null || job.employeeScheduleId !== null || job.recipientType !== MessageTriggerRecipientType.CLIENT) return null;
    const prefix = `${job.ruleId}:client:${job.clientId}:${job.recipientType}:`;
    if (!job.dedupeKey.startsWith(prefix)) return null;
    const time = job.payload.catchUp?.originalScheduledFor ?? job.dedupeKey.slice(prefix.length);
    if (typeof time !== "string" || !Number.isFinite(Date.parse(time)) || new Date(time).toISOString() !== time) return null;
    return { key: `${prefix}${time}`, time };
}

export function formatMessageRecipeDate(date: Date | null): string {
    if (!date) return "";
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

/** SQL true is reusable only for the same anchor/policy and a non-rewound clock. */
export function isSelectedMessageJobExpired(
    job: MessageDispatchSelectedJob,
    pastExpiryHours: number,
    now: Date,
    quietReleaseAt?: Date,
): boolean {
    const selection = job.dispatchSelection;
    const anchor = Math.max(job.scheduledFor.getTime(), quietReleaseAt?.getTime() ?? job.scheduledFor.getTime());
    if (!Number.isFinite(anchor)) return true;
    if (selection?.expired === true
        && selection.anchor.getTime() === anchor
        && selection.pastExpiryHours === pastExpiryHours
        && selection.selectedAt.getTime() <= now.getTime()) return true;
    // A false or stale SQL decision, and entity-only legacy adapters, always
    // use the fresh claim-time cutoff. Equality retains the existing expiry.
    return anchor <= now.getTime() - pastExpiryHours * 3_600_000;
}
