import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";
import {
    isServiceRecordReminderRuleId,
    readServiceRecordReminderDate,
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
} from "domain/constants/service-record-reminder-message";
import { occurrenceLevels } from "domain/entities/message-occurrence";
import {
    admitOccurrence,
    resolveLogOccurrence,
    StaleMessageOccurrenceRecipient,
} from "infrastructure/database/repositories/message-occurrence-ledger";

const BRANCH = "88000000-0000-4000-8000-000000000001";
const PHONE = "01012345678";
const LINK_URL = "https://m.admin.babyjamjam.com/service-record/efl_linktoken0001";

type JobSpec = {
    ruleId: string;
    templateKey: string;
    recipientType?: string;
    payload?: Record<string, unknown>;
    ruleGroupId?: string | null;
    eventType?: string;
};

/** A transaction double that answers exactly the reads `resolveLogOccurrence` makes for one job. */
function setup(spec: JobSpec) {
    const job = {
        id: "job-1", branchId: BRANCH, ruleId: spec.ruleId, clientId: 10, employeeScheduleId: 55,
        recipientType: spec.recipientType ?? MessageTriggerRecipientType.PRIMARY_EMPLOYEE, templateKey: spec.templateKey,
        dedupeKey: `${spec.ruleId}:test`, recipientEmployeeId: null, recipientPhone: PHONE,
        payload: { employeeId: 9, recipientPhone: PHONE, templateVariables: {}, ...spec.payload },
    };
    const claims = new Map<string, { state: string; holder_log_id: number | null }>();
    const tx = {
        message_trigger_job: { findFirst: jest.fn(async () => job) },
        client: { findFirst: jest.fn(async () => ({ phone: PHONE })) },
        message_trigger_rule: {
            findFirst: jest.fn(async () => ({ id: spec.ruleId, groupId: spec.ruleGroupId ?? null, eventType: spec.eventType ?? "SERVICE_START", branchId: null })),
        },
        employee_schedule: { findFirst: jest.fn(async () => ({ id: 55, primaryEmployeeId: 9, secondaryEmployeeId: 12 })) },
        employee: { findFirst: jest.fn(async () => ({ phone: PHONE })) },
        service_record_token: { findMany: jest.fn(async () => [{ id: "t1", linkTokenHash: "efl_linktoken0001" }]) },
        message_log: { findMany: jest.fn(async () => []) },
        message_occurrence_manual_attempt: { findFirst: jest.fn(async () => null) },
        message_occurrence_claim: {
            update: jest.fn(async ({ where, data }: { where: { branchId_occurrenceKey: { occurrenceKey: string } }; data: { state: string } }) => {
                claims.get(where.branchId_occurrenceKey.occurrenceKey)!.state = data.state;
            }),
        },
        $executeRaw: jest.fn(async (sql: { values: unknown[] }) => {
            const key = String(sql.values[1]);
            if (!claims.has(key)) claims.set(key, { state: "released", holder_log_id: null });
            return 1;
        }),
        $queryRaw: jest.fn(async (sql: { values: unknown[] }) => {
            const key = String(sql.values[1]);
            const row = claims.get(key);
            return row ? [{ occurrence_key: key, ...row }] : [];
        }),
    };
    const log = { id: 1, branchId: BRANCH, provider: "aligo_sms", variables: {}, triggerJobId: "job-1", clientId: 10, receiver: PHONE };
    return { tx, job, claims, log };
}

const reminderA = (date: string | undefined, extra: Partial<JobSpec> = {}): JobSpec => ({
    ruleId: SERVICE_RECORD_REMINDER_RULE_ID, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER,
    payload: { templateVariables: date === undefined ? {} : { reminderDate: date } }, ...extra,
});
const reminderB = (date: string | undefined): JobSpec => ({
    ruleId: SERVICE_RECORD_MISSED_DATES_RULE_ID, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES,
    eventType: "SERVICE_END", payload: { templateVariables: date === undefined ? {} : { reminderDate: date } },
});

async function targetOf(spec: JobSpec) {
    const { tx, log } = setup(spec);
    const target = await resolveLogOccurrence(tx as never, log as never);
    expect(target).toBeDefined();
    return target!;
}
const lastKey = (target: Awaited<ReturnType<typeof targetOf>>) => occurrenceLevels(target.occurrence).at(-1)!.occurrenceKey;

describe("message occurrence ledger: caregiver reminders", () => {
    it("puts the missed day into the slot of reminder A, and the end date into the slot of reminder B", async () => {
        expect((await targetOf(reminderA("2026-12-10"))).occurrence.slot).toBe(
            "schedule:55:PRIMARY_EMPLOYEE:rule:system:service_record_reminder:date:2026-12-10",
        );
        expect((await targetOf(reminderB("2026-12-11"))).occurrence.slot).toBe(
            "schedule:55:PRIMARY_EMPLOYEE:rule:system:service_record_missed_dates:date:2026-12-11",
        );
    });

    it("two reminder A jobs of the same assignment and caregiver with different dates are different occurrences", async () => {
        const first = await targetOf(reminderA("2026-12-10"));
        const second = await targetOf(reminderA("2026-12-11"));
        expect(lastKey(first)).not.toBe(lastKey(second));
        expect(occurrenceLevels(first.occurrence).map((level) => level.occurrenceKey).slice(0, 2))
            .toEqual(occurrenceLevels(second.occurrence).map((level) => level.occurrenceKey).slice(0, 2));
    });

    it("the same date twice is the same occurrence", async () => {
        expect(lastKey(await targetOf(reminderA("2026-12-10")))).toBe(lastKey(await targetOf(reminderA("2026-12-10"))));
    });

    it("A and B for the same date are different occurrences", async () => {
        expect(lastKey(await targetOf(reminderA("2026-12-11")))).not.toBe(lastKey(await targetOf(reminderB("2026-12-11"))));
    });

    it("the secondary caregiver's reminder of the same day is its own occurrence", async () => {
        const primary = await targetOf(reminderA("2026-12-10"));
        const { tx, log } = setup(reminderA("2026-12-10", { recipientType: MessageTriggerRecipientType.SECONDARY_EMPLOYEE }));
        tx.employee_schedule.findFirst.mockResolvedValue({ id: 55, primaryEmployeeId: 9, secondaryEmployeeId: 12 });
        const secondaryJob = (await tx.message_trigger_job.findFirst());
        secondaryJob.payload.employeeId = 12;
        const secondary = await resolveLogOccurrence(tx as never, log as never);
        expect(secondary!.occurrence.slot).toBe("schedule:55:SECONDARY_EMPLOYEE:rule:system:service_record_reminder:date:2026-12-10");
        expect(lastKey(secondary!)).not.toBe(lastKey(primary));
    });

    it("after the first reminder is accepted, the same date is not admitted again and another date is", async () => {
        const { tx, log, claims } = setup(reminderA("2026-12-10"));
        const first = (await resolveLogOccurrence(tx as never, log as never))!;
        expect(await admitOccurrence(tx as never, 1, first)).toBe("admitted");
        claims.get(lastKey(first))!.state = "accepted";

        expect(await admitOccurrence(tx as never, 2, first)).toBe("accepted");

        const nextDay = setup(reminderA("2026-12-11"));
        const nextTarget = (await resolveLogOccurrence(nextDay.tx as never, nextDay.log as never))!;
        // The same claim table: the day-two occurrence has a different key, so it is free.
        for (const [key, value] of claims) nextDay.claims.set(key, value);
        expect(await admitOccurrence(nextDay.tx as never, 3, nextTarget)).toBe("admitted");

        const endDay = setup(reminderB("2026-12-10"));
        const endTarget = (await resolveLogOccurrence(endDay.tx as never, endDay.log as never))!;
        for (const [key, value] of claims) endDay.claims.set(key, value);
        expect(await admitOccurrence(endDay.tx as never, 4, endTarget)).toBe("admitted");
    });

    it.each([
        ["no date", undefined],
        ["a date in another format", "12/10/2026"],
        ["a month that does not exist", "2026-13-10"],
        ["a day that does not exist", "2026-02-30"],
        ["an empty date", ""],
    ])("%s: throws and the job is not sent", async (_name, date) => {
        const { tx, log } = setup(reminderA(date));
        await expect(resolveLogOccurrence(tx as never, log as never)).rejects.toBeInstanceOf(StaleMessageOccurrenceRecipient);
    });

    it("a payload that is not an object or has no template variables has no date", async () => {
        expect(readServiceRecordReminderDate(null)).toBeNull();
        expect(readServiceRecordReminderDate({})).toBeNull();
        expect(readServiceRecordReminderDate({ templateVariables: { reminderDate: 20261210 } })).toBeNull();
        expect(readServiceRecordReminderDate({ templateVariables: { reminderDate: "2026-12-10" } })).toBe("2026-12-10");
        expect(isServiceRecordReminderRuleId(SERVICE_RECORD_REMINDER_RULE_ID)).toBe(true);
        expect(isServiceRecordReminderRuleId(SERVICE_RECORD_MISSED_DATES_RULE_ID)).toBe(true);
        expect(isServiceRecordReminderRuleId(SERVICE_RECORD_LINK_RULE_ID)).toBe(false);
    });
});

describe("message occurrence ledger: every other job keeps its slot", () => {
    it("a caregiver rule job (not a reminder) keeps the dateless rule slot, even with a reminder date in its payload", async () => {
        const target = await targetOf({
            ruleId: "rule-caregiver", templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE,
            payload: { templateVariables: { reminderDate: "2026-12-10" } },
        });
        expect(target.occurrence.slot).toBe("schedule:55:PRIMARY_EMPLOYEE:rule:rule-caregiver");
    });

    it("a caregiver rule job in a rule group keeps the group slot", async () => {
        const target = await targetOf({ ruleId: "rule-caregiver", templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, ruleGroupId: "group-1" });
        expect(target.occurrence.slot).toBe("schedule:55:PRIMARY_EMPLOYEE:group:group-1");
    });

    it("the link rule job keeps its generation slot", async () => {
        const target = await targetOf({
            ruleId: SERVICE_RECORD_LINK_RULE_ID, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            payload: { buttonUrl: LINK_URL },
        });
        expect(target.occurrence.slot).toBe("schedule:55:gen:t1");
    });

    it("a client rule job keeps the rule slot", async () => {
        const target = await targetOf({
            ruleId: "rule-client", templateKey: MessageTriggerTemplateKey.SERVICE_INFO, recipientType: MessageTriggerRecipientType.CLIENT,
        });
        expect(target.occurrence.slot).toBe("rule:rule-client");
    });
});
