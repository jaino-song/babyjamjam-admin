import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
} from "domain/constants/service-record-reminder-message";
import {
    ServiceRecordReminderRuleService,
    SERVICE_RECORD_REMINDER_RULES,
} from "application/services/service-record-reminder-rule.service";
import type { MessageAutomationActivationService } from "application/services/message-automation-activation.service";
import { MessageTemplateAutomationLockService } from "application/services/message-template-automation-lock.service";
import type { MessageAutomationDatabase } from "domain/repositories/message-automation-database.repository.interface";
import type { PrismaService } from "infrastructure/database/prisma.service";

type RuleRow = Record<string, unknown> & { id: string; branchId: string | null; isActive: boolean };

const BRANCH_ID = "11111111-1111-4111-8111-111111111111";

function setup(options: { rules?: RuleRow[]; overrides?: Array<{ branchId: string; ruleId: string; isActive: boolean }>; parentEnabled?: boolean } = {}) {
    const rules = new Map((options.rules ?? []).map((rule) => [rule.id, rule]));
    const overrides = options.overrides ?? [];
    const transaction = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        message_trigger_rule: {
            findUnique: jest.fn(({ where }: { where: { id: string; deletedAt?: null } }) =>
                Promise.resolve(rules.get(where.id) ?? null)),
            create: jest.fn(({ data }: { data: RuleRow }) => {
                rules.set(data.id, data);
                return Promise.resolve(data);
            }),
            update: jest.fn(),
            upsert: jest.fn(),
        },
        message_trigger_rule_branch_override: {
            findUnique: jest.fn(({ where }: { where: { branchId_ruleId: { branchId: string; ruleId: string } } }) =>
                Promise.resolve(overrides.find((row) =>
                    row.branchId === where.branchId_ruleId.branchId && row.ruleId === where.branchId_ruleId.ruleId) ?? null)),
        },
    };
    const prisma = {
        ...transaction,
        $transaction: jest.fn((work: (tx: typeof transaction) => unknown) => work(transaction)),
    };
    const activation = {
        getTriggerDispatchEnabled: jest.fn().mockResolvedValue(options.parentEnabled ?? true),
    };
    const service = new ServiceRecordReminderRuleService(
        prisma as unknown as MessageAutomationDatabase,
        new MessageTemplateAutomationLockService(prisma as unknown as PrismaService),
        activation as unknown as MessageAutomationActivationService,
    );
    return { service, rules, transaction, prisma, activation };
}

describe("ServiceRecordReminderRuleService.ensureRules", () => {
    it("creates both global rows once with the nominal event, 09:00 and the primary caregiver", async () => {
        const { service, rules, transaction } = setup();

        await service.ensureRules();
        await service.ensureRules();

        expect(transaction.message_trigger_rule.create).toHaveBeenCalledTimes(2);
        expect([...rules.keys()].sort()).toEqual([
            SERVICE_RECORD_MISSED_DATES_RULE_ID,
            SERVICE_RECORD_REMINDER_RULE_ID,
        ]);
        expect(rules.get(SERVICE_RECORD_REMINDER_RULE_ID)).toMatchObject({
            branchId: null,
            name: "제공기록지 미작성 알림",
            isActive: true,
            eventType: "SERVICE_START",
            offsetType: "SAME_DAY",
            offsetDays: 0,
            sendTime: "09:00",
            recipientType: "PRIMARY_EMPLOYEE",
            templateKey: "SERVICE_RECORD_REMINDER",
            isDefault: false,
            jobsStale: false,
        });
        expect(rules.get(SERVICE_RECORD_MISSED_DATES_RULE_ID)).toMatchObject({
            branchId: null,
            name: "제공기록지 미제출 날짜 안내",
            isActive: true,
            eventType: "SERVICE_END",
            offsetType: "SAME_DAY",
            offsetDays: 0,
            sendTime: "09:00",
            recipientType: "PRIMARY_EMPLOYEE",
            templateKey: "SERVICE_RECORD_MISSED_DATES",
            isDefault: false,
            jobsStale: false,
        });
    });

    it("does not overwrite an existing row, even one an operator switched off", async () => {
        const existing = {
            id: SERVICE_RECORD_REMINDER_RULE_ID,
            branchId: null,
            isActive: false,
            name: "operator renamed",
            sendTime: "10:30",
        };
        const { service, rules, transaction } = setup({ rules: [existing] });

        await service.ensureRules();

        expect(rules.get(SERVICE_RECORD_REMINDER_RULE_ID)).toBe(existing);
        expect(existing).toMatchObject({ isActive: false, name: "operator renamed", sendTime: "10:30" });
        expect(transaction.message_trigger_rule.create).toHaveBeenCalledTimes(1);
        expect(transaction.message_trigger_rule.create).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ id: SERVICE_RECORD_MISSED_DATES_RULE_ID }) }),
        );
        expect(transaction.message_trigger_rule.update).not.toHaveBeenCalled();
        expect(transaction.message_trigger_rule.upsert).not.toHaveBeenCalled();
    });

    it("treats a duplicate-row error from a second instance as the row being there", async () => {
        const { service, transaction } = setup();
        transaction.message_trigger_rule.create.mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" }),
        );

        await expect(service.ensureRules()).resolves.toBeUndefined();
        // The second rule is still attempted after the first one raced.
        expect(transaction.message_trigger_rule.create).toHaveBeenCalledTimes(2);
    });

    it("does not hide any other error", async () => {
        const { service, transaction } = setup();
        transaction.message_trigger_rule.create.mockRejectedValueOnce(new Error("connection lost"));

        await expect(service.ensureRules()).rejects.toThrow("connection lost");
    });

    it("defines exactly the two rules of the brief, with no new event type", () => {
        expect(SERVICE_RECORD_REMINDER_RULES.map(({ id, eventType, offsetType }) => [id, eventType, offsetType])).toEqual([
            [SERVICE_RECORD_REMINDER_RULE_ID, "SERVICE_START", "SAME_DAY"],
            [SERVICE_RECORD_MISSED_DATES_RULE_ID, "SERVICE_END", "SAME_DAY"],
        ]);
    });
});

describe("ServiceRecordReminderRuleService start-up", () => {
    it("creates both rows once when the application starts", async () => {
        const { service, rules } = setup();

        await service.onApplicationBootstrap();

        expect([...rules.keys()].sort()).toEqual([SERVICE_RECORD_MISSED_DATES_RULE_ID, SERVICE_RECORD_REMINDER_RULE_ID]);
    });

    it("logs a failure and does not stop the application from starting", async () => {
        const { service, transaction } = setup();
        transaction.message_trigger_rule.create.mockRejectedValue(new Error("database not ready"));
        const logged = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

        await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();

        expect(logged).toHaveBeenCalledWith(expect.stringContaining("start-up"), expect.stringContaining("database not ready"));
        logged.mockRestore();
    });
});

describe("ServiceRecordReminderRuleService.isRuleEnabledForBranch", () => {
    const activeRule = (id: string): RuleRow => ({ id, branchId: null, isActive: true });

    it("is on when the rule is active and the branch has no override", async () => {
        const { service } = setup({ rules: [activeRule(SERVICE_RECORD_REMINDER_RULE_ID)] });
        await expect(service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_REMINDER_RULE_ID)).resolves.toBe(true);
    });

    it("is off for a branch whose override turns the rule off, and still on for another branch", async () => {
        const { service } = setup({
            rules: [activeRule(SERVICE_RECORD_REMINDER_RULE_ID), activeRule(SERVICE_RECORD_MISSED_DATES_RULE_ID)],
            overrides: [{ branchId: BRANCH_ID, ruleId: SERVICE_RECORD_REMINDER_RULE_ID, isActive: false }],
        });

        await expect(service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_REMINDER_RULE_ID)).resolves.toBe(false);
        await expect(service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_MISSED_DATES_RULE_ID)).resolves.toBe(true);
        await expect(
            service.isRuleEnabledForBranch("22222222-2222-4222-8222-222222222222", SERVICE_RECORD_REMINDER_RULE_ID),
        ).resolves.toBe(true);
    });

    it("is off when the global rule is off, even if the branch override says on", async () => {
        const { service } = setup({
            rules: [{ ...activeRule(SERVICE_RECORD_REMINDER_RULE_ID), isActive: false }],
            overrides: [{ branchId: BRANCH_ID, ruleId: SERVICE_RECORD_REMINDER_RULE_ID, isActive: true }],
        });
        await expect(service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_REMINDER_RULE_ID)).resolves.toBe(false);
    });

    it("is off when the rule row is absent or belongs to a branch", async () => {
        const absent = setup();
        await expect(absent.service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_REMINDER_RULE_ID)).resolves.toBe(false);

        const branchOwned = setup({ rules: [{ id: SERVICE_RECORD_REMINDER_RULE_ID, branchId: BRANCH_ID, isActive: true }] });
        await expect(branchOwned.service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_REMINDER_RULE_ID)).resolves.toBe(false);
    });

    it("is off when the branch's automation parent switch is off", async () => {
        const { service, activation } = setup({ rules: [activeRule(SERVICE_RECORD_REMINDER_RULE_ID)], parentEnabled: false });
        await expect(service.isRuleEnabledForBranch(BRANCH_ID, SERVICE_RECORD_REMINDER_RULE_ID)).resolves.toBe(false);
        expect(activation.getTriggerDispatchEnabled).toHaveBeenCalledWith(BRANCH_ID, undefined);
    });
});
