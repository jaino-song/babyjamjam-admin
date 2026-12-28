import { Inject, Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
    MessageTriggerEventType,
    MessageTriggerOffsetType,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_MISSED_DATES_SMS_TITLE,
    SERVICE_RECORD_REMINDER_RULE_ID,
    SERVICE_RECORD_REMINDER_SMS_TITLE,
} from "domain/constants/service-record-reminder-message";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import { isRuleActiveForBranch } from "domain/utils/message-trigger-rule-activation";
import {
    MESSAGE_AUTOMATION_DATABASE,
    MessageAutomationDatabase,
} from "domain/repositories/message-automation-database.repository.interface";
import { MessageAutomationActivationService } from "./message-automation-activation.service";
import { MessageTemplateAutomationLockService } from "./message-template-automation-lock.service";

export type ServiceRecordReminderRuleId =
    | typeof SERVICE_RECORD_REMINDER_RULE_ID
    | typeof SERVICE_RECORD_MISSED_DATES_RULE_ID;

interface ServiceRecordReminderRuleDefinition {
    id: ServiceRecordReminderRuleId;
    name: string;
    systemTemplateKey: SystemTemplateKey;
    templateKey: MessageTriggerTemplateKey;
    // Nominal values: the generic date-rule engine ignores global rows, so they only label the row.
    eventType: MessageTriggerEventType;
    offsetType: MessageTriggerOffsetType;
}

export const SERVICE_RECORD_REMINDER_RULES: readonly ServiceRecordReminderRuleDefinition[] = [
    {
        id: SERVICE_RECORD_REMINDER_RULE_ID,
        name: SERVICE_RECORD_REMINDER_SMS_TITLE,
        systemTemplateKey: SystemTemplateKey.SERVICE_RECORD_REMINDER,
        templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER,
        eventType: MessageTriggerEventType.SERVICE_START,
        offsetType: MessageTriggerOffsetType.SAME_DAY,
    },
    {
        id: SERVICE_RECORD_MISSED_DATES_RULE_ID,
        name: SERVICE_RECORD_MISSED_DATES_SMS_TITLE,
        systemTemplateKey: SystemTemplateKey.SERVICE_RECORD_MISSED_DATES,
        templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES,
        eventType: MessageTriggerEventType.SERVICE_END,
        offsetType: MessageTriggerOffsetType.SAME_DAY,
    },
];

/**
 * Keeps the two global rule rows of the caregiver missed-record reminders in place.
 * It creates no job and sends nothing; the reminder job that uses these rows lives elsewhere.
 */
@Injectable()
export class ServiceRecordReminderRuleService implements OnApplicationBootstrap {
    private readonly logger = new Logger(ServiceRecordReminderRuleService.name);

    constructor(
        @Inject(MESSAGE_AUTOMATION_DATABASE)
        private readonly prisma: MessageAutomationDatabase,
        private readonly automationLock: MessageTemplateAutomationLockService,
        private readonly activation: MessageAutomationActivationService,
    ) {}

    /** Creates the rows at start-up. A failure is logged and never stops the application; the daily run retries it. */
    async onApplicationBootstrap(): Promise<void> {
        try {
            await this.ensureRules();
        } catch (error) {
            this.logger.error(
                "[Service Record Reminder] Could not create the reminder rule rows at start-up",
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    /** Creates each global rule row when it is absent; an existing row is never touched. */
    async ensureRules(): Promise<void> {
        for (const definition of SERVICE_RECORD_REMINDER_RULES) {
            await this.ensureRule(definition);
        }
    }

    /**
     * Whether the rule is on for the branch: the branch's automation parent switch is on, the
     * global rule exists and is active, and the branch has not turned it off in its override.
     */
    async isRuleEnabledForBranch(
        branchId: string,
        ruleId: ServiceRecordReminderRuleId,
        transaction?: Prisma.TransactionClient,
    ): Promise<boolean> {
        const db = transaction ?? this.prisma;
        if (!(await this.activation.getTriggerDispatchEnabled(branchId, transaction))) return false;
        const rule = await db.message_trigger_rule.findUnique({
            where: { id: ruleId, deletedAt: null },
            select: { branchId: true, isActive: true },
        });
        if (!rule || rule.branchId !== null) return false;
        const override = await db.message_trigger_rule_branch_override.findUnique({
            where: { branchId_ruleId: { branchId, ruleId } },
            select: { isActive: true },
        });
        return isRuleActiveForBranch(rule.isActive, override?.isActive);
    }

    private async ensureRule(definition: ServiceRecordReminderRuleDefinition): Promise<void> {
        try {
            await this.createRuleIfAbsent(definition);
        } catch (error) {
            // Another instance created the same row first: the row exists, which is what was asked for.
            if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
        }
    }

    private async createRuleIfAbsent(definition: ServiceRecordReminderRuleDefinition): Promise<void> {
        await this.automationLock.runExclusive(definition.systemTemplateKey, async (transaction) => {
            // Only write when the rule is absent (serialised by the lock above, so no create race):
            // `update: {}` would still return the row and read as a change to the realtime hint.
            const existing = await transaction.message_trigger_rule.findUnique({
                where: { id: definition.id },
                select: { id: true },
            });
            if (existing) return;

            await transaction.message_trigger_rule.create({
                data: {
                    id: definition.id,
                    branchId: null,
                    name: definition.name,
                    isActive: true,
                    eventType: definition.eventType,
                    offsetType: definition.offsetType,
                    offsetDays: 0,
                    sendTime: "09:00",
                    recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                    templateKey: definition.templateKey,
                    isDefault: false,
                    jobsStale: false,
                },
            });
        });
    }
}
