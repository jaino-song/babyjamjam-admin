import { MessageTriggerEventType as Event, MessageTriggerOffsetType as Offset, MessageTriggerRecipientType as Recipient, MessageTriggerTemplateKey as Template } from "domain/constants/message-trigger-catalog";
import { MessageTriggerRuleEntity } from "domain/entities/message-trigger-rule.entity";
import {
    buildClientMessageRecipe, buildEmployeeAssignmentMessageRecipe, isServiceEndNoticeHeldForRecord,
    type ClientTriggerSource, type EmployeeAssignmentScheduleSource,
} from "./message-trigger-recipes";

const now = new Date("2026-09-17T03:04:05.000Z");
function rule(template = Template.SERVICE_INFO, recipient = Recipient.CLIENT) {
    return MessageTriggerRuleEntity.reconstitute("rule-1", "branch-1", "합성 규칙", true,
        Event.SERVICE_START, Offset.BEFORE_DAYS, 7, recipient, template, now, now);
}
const client: ClientTriggerSource = {
    id: 11, name: "합성 고객", phone: "01000000011", type: null,
    startDate: new Date("2026-09-24T23:00:00.000Z"), endDate: null,
    serviceEndNoticeSentAt: null, serviceRecordIncomplete: false, createdAt: now,
};
const schedule: EmployeeAssignmentScheduleSource = {
    id: 22, branchId: "branch-1", clientId: 11, workAddress: "합성 주소",
    startDate: new Date("2026-09-20T00:00:00.000Z"), endDate: new Date("2026-09-30T00:00:00.000Z"),
    replaced: false, terminatedAt: null, primaryEmployeeId: 31, secondaryEmployeeId: 32,
    client: { id: 11, name: "합성 고객" },
    primaryEmployee: { id: 31, name: "합성 담당1", phone: "01000000031", deletedAt: null },
    secondaryEmployee: { id: 32, name: "합성 담당2", phone: "01000000032", deletedAt: null },
};

describe("shared message recipes for preview and materialization", () => {
    it.each([Recipient.PRIMARY_EMPLOYEE, Recipient.SECONDARY_EMPLOYEE])("skips deleted assignment recipient %s without suppressing the live recipient", (recipient) => {
        const deletedSchedule = {
            ...schedule,
            primaryEmployee: { id: 31, name: "삭제 담당1", phone: "01000000031", deletedAt: now },
            secondaryEmployee: { id: 32, name: "삭제 담당2", phone: "01000000032", deletedAt: now },
        };
        expect(buildEmployeeAssignmentMessageRecipe(rule(Template.EMPLOYEE_ASSIGNED, recipient), deletedSchedule, now)).toBeNull();
        expect(buildEmployeeAssignmentMessageRecipe(rule(Template.EMPLOYEE_ASSIGNED, recipient), schedule, now)).not.toBeNull();
    });
    it("uses the existing Korea calendar offset and carries only relevant client variables", () => {
        const source = rule();
        source.sendTime = "09:30";
        const recipe = buildClientMessageRecipe(source, client, now)!;
        expect(recipe.scheduledFor.toISOString()).toBe("2026-09-18T00:30:00.000Z");
        expect(recipe.dedupeKey).toBe("rule-1:client:11:CLIENT:2026-09-18T00:30:00.000Z");
        expect(recipe.payload.templateVariables).toEqual({ name: client.name, clientName: client.name, phone: client.phone });
        expect(recipe).not.toHaveProperty("id");
        expect(recipe).not.toHaveProperty("status");
    });

    it("uses the supplied planning clock for immediate recipes", () => {
        const source = rule(Template.CLIENT_GREETING);
        source.eventType = Event.CLIENT_CREATED;
        source.offsetType = Offset.IMMEDIATE;
        expect(buildClientMessageRecipe(source, client, now)!.scheduledFor).toEqual(now);
        expect(buildClientMessageRecipe(source, { ...client, createdAt: null }, now)).toBeNull();
    });

    it("requires source inputs and leaves stamp proof to the occurrence ledger", () => {
        expect(buildClientMessageRecipe(rule(), { ...client, phone: null }, now)).toBeNull();
        expect(buildClientMessageRecipe(rule(), { ...client, startDate: null }, now)).toBeNull();
        expect(buildClientMessageRecipe(rule(Template.SERVICE_END_NOTICE), { ...client, serviceEndNoticeSentAt: now }, now)).not.toBeNull();
    });

    it.each([
        [Event.SERVICE_START, Offset.BEFORE_DAYS, 7, Template.SERVICE_INFO],
        [Event.SERVICE_END, Offset.SAME_DAY, 0, Template.SERVICE_END_NOTICE],
        [Event.SERVICE_END, Offset.SAME_DAY, 0, Template.SURVEY],
    ] as const)("suppresses the %s %s %i %s automatic recipe for terminated clients", (event, offset, days, template) => {
        const source = MessageTriggerRuleEntity.reconstitute("rule-1", "branch-1", "합성 규칙", true,
            event, offset, days, Recipient.CLIENT, template, now, now);
        const datedClient = { ...client, endDate: new Date("2026-09-30T00:00:00Z") };
        expect(buildClientMessageRecipe(source, { ...datedClient, serviceStatus: "active" }, now)).not.toBeNull();
        expect(buildClientMessageRecipe(source, { ...datedClient, serviceStatus: "terminated" }, now)).toBeNull();
    });

    it("keeps primary and secondary assignment recipients and source fingerprints separate", () => {
        const primary = buildEmployeeAssignmentMessageRecipe(rule(Template.EMPLOYEE_ASSIGNED, Recipient.PRIMARY_EMPLOYEE), schedule, now)!;
        const secondary = buildEmployeeAssignmentMessageRecipe(rule(Template.EMPLOYEE_ASSIGNED, Recipient.SECONDARY_EMPLOYEE), schedule, now)!;
        expect(primary.recipientPhone).toBe("01000000031");
        expect(secondary.recipientPhone).toBe("01000000032");
        expect(primary.dedupeKey).toBe("rule-1:schedule:22:employee:31:PRIMARY_EMPLOYEE");
        expect(secondary.dedupeKey).toBe("rule-1:schedule:22:employee:32:SECONDARY_EMPLOYEE");
        expect(primary.scheduledFor).toEqual(now);
        expect(primary.payload.employeeScheduleFingerprint).not.toBe(secondary.payload.employeeScheduleFingerprint);
        const changed = buildEmployeeAssignmentMessageRecipe(rule(Template.EMPLOYEE_ASSIGNED, Recipient.PRIMARY_EMPLOYEE),
            { ...schedule, client: { ...schedule.client, name: "정정 고객" } }, now)!;
        expect(changed.payload.employeeScheduleFingerprint).not.toBe(primary.payload.employeeScheduleFingerprint);
        expect(buildEmployeeAssignmentMessageRecipe(rule(Template.EMPLOYEE_ASSIGNED, Recipient.SECONDARY_EMPLOYEE),
            { ...schedule, secondaryEmployee: null }, now)).toBeNull();
    });

    describe("the automatic end notice waits for an open service record", () => {
        const endRule = (template = Template.SERVICE_END_NOTICE, offset = Offset.SAME_DAY, days = 0) => MessageTriggerRuleEntity.reconstitute(
            "rule-end", "branch-1", "합성 종료 규칙", true, Event.SERVICE_END, offset, days, Recipient.CLIENT, template, now, now);
        const base: ClientTriggerSource = { ...client, endDate: new Date("2026-12-26T00:00:00.000Z"), serviceStatus: "active" };
        const latch = new Date("2026-12-26T09:30:00.000Z");
        const cases = [true, false].flatMap((field) => [true, false].flatMap((manual) => [
            "2026-11-30", "2026-12-01",
        ].flatMap((end) => [null, "terminated", "replacement_requested", "active"].flatMap((status) => [true, false].map((latched) => ({
            field, manual, end, status, latched,
            held: field && !manual && end === "2026-12-01" && (status === null || status === "active") && !latched,
        }))))));

        it.each(cases)("field $field manual $manual end $end status $status latch $latched", ({ field, manual, end, status, latched, held }) => {
            const source: ClientTriggerSource = { ...base, endDate: new Date(`${end}T00:00:00.000Z`), serviceStatus: status,
                serviceRecordIncomplete: field, ...(latched ? { serviceRecordCompletedForDispatchAt: latch } : {}) };
            const recipe = buildClientMessageRecipe(endRule(), source, now, manual ? { manual: true } : {});
            if (held) {
                expect(recipe).toBeNull();
                return;
            }
            // Not held: the end-date job, or (terminated, automatic) none as before, or the latch-time job.
            if (status === "terminated" && !manual) {
                expect(recipe).toBeNull();
            } else if (latched) {
                expect(recipe!.scheduledFor).toEqual(latch);
                expect(recipe!.payload.serviceRecordCompletion).toBe(true);
            } else {
                expect(recipe!.scheduledFor.toISOString().slice(0, 10)).toBe(end);
                expect(recipe!.payload.serviceRecordCompletion).toBeUndefined();
            }
        });

        it("leaves the before-end reminder and other templates unchanged while the record is open", () => {
            const open = { ...base, serviceRecordIncomplete: true };
            for (const template of [Template.SERVICE_END_REMINDER, Template.SURVEY]) {
                expect(buildClientMessageRecipe(endRule(template), open, now)).toEqual(buildClientMessageRecipe(endRule(template), base, now));
                expect(buildClientMessageRecipe(endRule(template), open, now)).not.toBeNull();
            }
            // A before-end rule is never held, whatever its template: with a latch it builds nothing at completion.
            const reminder = endRule(Template.SERVICE_END_NOTICE, Offset.BEFORE_DAYS, 1);
            expect(buildClientMessageRecipe(reminder, open, now)).toEqual(buildClientMessageRecipe(reminder, base, now));
            expect(buildClientMessageRecipe(reminder, open, now)).not.toBeNull();
            expect(buildClientMessageRecipe(rule(), { ...open, startDate: client.startDate }, now)).not.toBeNull();
        });

        it("builds the latched client's end notice at the latch time as before", () => {
            const recipe = buildClientMessageRecipe(endRule(), { ...base, serviceRecordIncomplete: true, serviceRecordCompletedForDispatchAt: latch }, now)!;
            expect(recipe.scheduledFor).toEqual(latch);
            expect(buildClientMessageRecipe(endRule(), { ...base, serviceRecordCompletedForDispatchAt: latch, serviceEndNoticeSentAt: now }, now)).toBeNull();
        });

        it("builds the end-date job for a client without a record case", () => {
            const recipe = buildClientMessageRecipe(endRule(), base, now)!;
            expect(recipe.scheduledFor.toISOString().slice(0, 10)).toBe("2026-12-26");
            expect(recipe.templateKey).toBe(Template.SERVICE_END_NOTICE);
        });

        it("decides from one pure function that a send-time latch of true also lifts", () => {
            const facts = { serviceRecordIncomplete: true, serviceStatus: "active", endDate: new Date("2026-12-26T00:00:00.000Z") };
            expect(isServiceEndNoticeHeldForRecord(facts)).toBe(true);
            expect(isServiceEndNoticeHeldForRecord({ ...facts, serviceRecordCompletedForDispatchAt: true })).toBe(false);
            expect(isServiceEndNoticeHeldForRecord({ ...facts, endDate: null })).toBe(false);
        });
    });
});
