import { Prisma } from "@prisma/client";
import { parseAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import {
    getClientAutomationIntentDedupeKey,
    getClientDateAutomationIntentDedupeKey,
    type ClientDateAutomationScope,
    getEmployeeAutomationIntentDedupeKey,
    getScheduleAutomationIntentDedupeKey,
    EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
    MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
    MESSAGE_AUTOMATION_INTENT_RULE_ID,
    MessageAutomationIntentKind,
} from "domain/constants/message-automation-intent";
import {
    MessageTriggerEventType,
    MessageTriggerOffsetType,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { runSystemScope } from "infrastructure/tenant/run-system-scope";
import type { AgentAutomationTaskCommitReference } from "domain/entities/agent-automation-consent";

interface PersistIntentParams {
    branchId: string;
    clientId: number | null;
    employeeId?: number;
    employeeScheduleId: number | null;
    recipientType: MessageTriggerRecipientType;
    templateKey: MessageTriggerTemplateKey;
    dedupeKey: string;
    kind: MessageAutomationIntentKind;
    includePast: boolean;
    suppressGreeting: boolean;
    intentAt: Date;
    replaceExisting: boolean;
    dateScope?: ClientDateAutomationScope;
    refreshServiceRecordLink?: boolean;
    taskOrigin?: boolean;
    taskAutomationReference?: AgentAutomationTaskCommitReference;
}

export function readTemplateVariables(payload: Prisma.JsonValue): Record<string, string> {
    if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
    const variables = payload["templateVariables"];
    if (!variables || Array.isArray(variables) || typeof variables !== "object") return {};
    return Object.fromEntries(
        Object.entries(variables).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
    );
}

/**
 * Return undefined for a legacy payload with no carrier, null for an
 * explicitly supplied but invalid carrier, and the strict parsed value for
 * a valid task-origin reference. Keeping these cases separate lets legacy
 * ordinary intents continue to reconcile while malformed task intents fail
 * closed.
 */
export function readTaskAutomationReference(
    payload: Prisma.JsonValue,
): AgentAutomationTaskCommitReference | null | undefined {
    if (!payload || Array.isArray(payload) || typeof payload !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(payload, "taskAutomationReference")) return undefined;
    return parseAgentAutomationTaskCommitReference(payload["taskAutomationReference"]);
}

export async function persistClientMessageAutomationIntent(
    transaction: Prisma.TransactionClient,
    params: {
        branchId: string;
        clientId: number;
        includePast: boolean;
        suppressGreeting: boolean;
        intentAt: Date;
        taskOrigin?: boolean;
        taskAutomationReference?: AgentAutomationTaskCommitReference;
    },
): Promise<void> {
    await persistMessageAutomationIntent(transaction, {
        ...params,
        employeeScheduleId: null,
        recipientType: MessageTriggerRecipientType.CLIENT,
        templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        dedupeKey: getClientAutomationIntentDedupeKey(params.branchId, params.clientId),
        kind: "client",
        replaceExisting: false,
        taskOrigin: params.taskOrigin,
        taskAutomationReference: params.taskAutomationReference,
    });
}

export async function persistClientDateMessageAutomationIntent(
    transaction: Prisma.TransactionClient,
    params: { branchId: string; clientId: number; confirmation: string; dateScope: ClientDateAutomationScope; intentAt: Date },
): Promise<void> {
    if (!params.confirmation) throw new Error("Date intent requires an immutable confirmation key");
    await persistMessageAutomationIntent(transaction, {
        ...params,
        employeeScheduleId: null,
        recipientType: MessageTriggerRecipientType.CLIENT,
        templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        dedupeKey: getClientDateAutomationIntentDedupeKey(params.branchId, params.clientId, params.confirmation),
        kind: "client_dates",
        includePast: false,
        suppressGreeting: false,
        replaceExisting: false,
    });
}

export async function persistScheduleMessageAutomationIntent(
    transaction: Prisma.TransactionClient,
    params: {
        branchId: string;
        clientId: number;
        scheduleId: number;
        includePast: boolean;
        intentAt: Date;
        replaceExisting?: boolean;
        refreshServiceRecordLink?: boolean;
        confirmation?: string;
        taskOrigin?: boolean;
        taskAutomationReference?: AgentAutomationTaskCommitReference;
    },
): Promise<void> {
    if (params.refreshServiceRecordLink && (!params.confirmation || params.taskOrigin || params.replaceExisting)) {
        throw new Error("Date-link intent requires an independent confirmation without task or replacement flags");
    }
    await persistMessageAutomationIntent(transaction, {
        branchId: params.branchId,
        clientId: params.clientId,
        employeeScheduleId: params.scheduleId,
        recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
        templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        dedupeKey: `${getScheduleAutomationIntentDedupeKey(params.branchId, params.scheduleId)}${params.confirmation ? `:dates:${params.confirmation}` : ""}`,
        kind: "schedule",
        includePast: params.includePast,
        suppressGreeting: false,
        intentAt: params.intentAt,
        replaceExisting: params.replaceExisting ?? false,
        refreshServiceRecordLink: params.refreshServiceRecordLink,
        taskOrigin: params.taskOrigin,
        taskAutomationReference: params.taskAutomationReference,
    });
}

export async function persistEmployeeProfileRefreshMessageAutomationIntent(
    transaction: Prisma.TransactionClient,
    params: {
        branchId: string;
        employeeId: number;
        intentAt: Date;
    },
): Promise<void> {
    await persistMessageAutomationIntent(transaction, {
        branchId: params.branchId,
        clientId: null,
        employeeId: params.employeeId,
        employeeScheduleId: null,
        recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
        templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        dedupeKey: getEmployeeAutomationIntentDedupeKey(params.branchId, params.employeeId),
        kind: "employee",
        includePast: true,
        suppressGreeting: false,
        intentAt: params.intentAt,
        replaceExisting: false,
    });
}

async function persistMessageAutomationIntent(
    transaction: Prisma.TransactionClient,
    params: PersistIntentParams,
): Promise<void> {
    if (params.replaceExisting && params.employeeScheduleId !== null) {
        await transaction.message_trigger_job.updateMany({
            where: {
                branchId: params.branchId,
                employeeScheduleId: params.employeeScheduleId,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
                status: "pending",
                canceledByUser: false,
            },
            data: {
                status: "canceled",
                canceledAt: params.intentAt,
                cancelReason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
                nextAttemptAt: null,
            },
        });
    }

    // The recovery-marker rule is created once. Skip the write when it exists (a write that returns the row
    // reads as a message change to the realtime hint). The first creation is an atomic
    // `createMany({ skipDuplicates })`, i.e. INSERT ... ON CONFLICT DO NOTHING: `upsert({ update: {} })` is a
    // read then an insert in Prisma, so concurrent first creators raise P2002 and abort the caller's
    // transaction (25P02). `createManyAndReturn` returns only the rows it inserted: a losing creator gets `[]`
    // (success, no hint), while the real creator gets the row back with `branchId: null`, which the hint reads
    // as "every branch". A count-only `createMany` would be attributed to the caller's own branch although the
    // marker is shared, so `select` keeps `branchId`.
    // Only these two statements run in system scope: the marker is a fixed-id, branchless row written lazily
    // from inside a branch request, which the tenant extension would reject (`branch_mutation`) under enforce
    // and roll the caller's transaction back. They stay on the caller's `transaction` (see
    // eslint.system-scope.allowlist.mjs).
    await runSystemScope(async () => {
        const existingMarkerRule = await transaction.message_trigger_rule.findUnique({
            where: { id: MESSAGE_AUTOMATION_INTENT_RULE_ID, deletedAt: null },
            select: { id: true },
        });
        if (existingMarkerRule) return;
        await transaction.message_trigger_rule.createManyAndReturn({
            select: { id: true, branchId: true },
            data: [{
                id: MESSAGE_AUTOMATION_INTENT_RULE_ID,
                branchId: null,
                name: "메시지 자동화 생성 복구 표식",
                isActive: false,
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                offsetDays: 0,
                recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
                isDefault: false,
                jobsStale: false,
            }],
            skipDuplicates: true,
        });
    });
    const taskAutomationReference = params.taskAutomationReference
        ? JSON.parse(JSON.stringify(params.taskAutomationReference)) as Prisma.InputJsonObject
        : undefined;
    const payload = {
        ...(params.clientId === null ? {} : { clientId: params.clientId }),
        ...(params.employeeId === undefined ? {} : { employeeId: params.employeeId }),
        memberId: `${params.kind}:${params.employeeId ?? params.clientId}`,
        recipientName: "메시지 자동화 복구",
        recipientPhone: "",
        templateVariables: {
            intentKind: params.kind,
            includePast: String(params.includePast),
            suppressGreeting: String(params.suppressGreeting),
            replaceExisting: String(params.replaceExisting),
            ...(params.dateScope ? { dateScope: JSON.stringify(params.dateScope) } : {}),
            ...(params.refreshServiceRecordLink ? { refreshServiceRecordLink: "true" } : {}),
            ...(params.taskOrigin ? { taskOrigin: "true" } : {}),
        },
        ...(taskAutomationReference ? { taskAutomationReference } : {}),
    } satisfies Prisma.InputJsonObject;
    // `branchId` joins the unique `dedupeKey` (Prisma's extended unique where) so the write is branch-pinned
    // for the tenant extension; every dedupe key already embeds this branch id, so it matches the same row.
    await transaction.message_trigger_job.upsert({
        where: { dedupeKey: params.dedupeKey, branchId: params.branchId },
        create: {
            branchId: params.branchId,
            ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID,
            status: "failed",
            scheduledFor: params.intentAt,
            cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
            canceledByUser: false,
            clientId: params.clientId,
            employeeScheduleId: params.employeeScheduleId,
            recipientType: params.recipientType,
            recipientPhone: null,
            templateKey: params.templateKey,
            dedupeKey: params.dedupeKey,
            payload,
            attempts: 0,
            nextAttemptAt: params.intentAt,
        },
        update: params.kind === "client_dates" || params.refreshServiceRecordLink ? {} : {
            status: "failed",
            claimToken: null,
            scheduledFor: params.intentAt,
            sentAt: null,
            canceledAt: null,
            cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
            canceledByUser: false,
            clientId: params.clientId,
            employeeScheduleId: params.employeeScheduleId,
            recipientType: params.recipientType,
            recipientPhone: null,
            templateKey: params.templateKey,
            payload,
            attempts: 0,
            nextAttemptAt: params.intentAt,
        },
    });
}
