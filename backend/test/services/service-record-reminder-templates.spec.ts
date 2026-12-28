import { renderServiceRecordLinks } from "@babyjamjam/shared/message/service-record-links";
import {
    MESSAGE_TRIGGER_TEMPLATE_CATALOG,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { MESSAGE_TRIGGER_AUTOMATIC_VARIABLE_KEYS } from "domain/constants/message-trigger-variable-sources";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
    serviceRecordMissedDatesDedupeKey,
    serviceRecordReminderDedupeKey,
} from "domain/constants/service-record-reminder-message";
import { SMS_TEMPLATE_DELIVERY } from "domain/constants/sms-template-delivery";
import { SYSTEM_TEMPLATE_REGISTRY, SystemTemplateKey } from "domain/constants/system-template-registry";
import { SystemTemplateEntity } from "domain/entities/system-template.entity";
import { SystemTemplateService } from "application/services/system-template.service";
import { GetAllSystemTemplatesUseCase } from "application/usecases/system-template";
import type { ISystemTemplateRepository } from "domain/repositories/system-template.repository.interface";
import {
    MESSAGE_TRIGGER_TEMPLATE_KEYS,
    SMS_TRIGGER_TEMPLATE_KEYS,
    SMS_TRIGGER_TO_SYSTEM_TEMPLATE,
    CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS as SHARED_CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS,
} from "../../../packages/shared/src/types/message";
import {
    SYSTEM_TEMPLATE_DELIVERY_MODES_BY_KEY,
    SYSTEM_TEMPLATE_KEYS,
} from "../../../packages/shared/src/types/system-template";
import { MESSAGE_TEMPLATE_LABELS } from "../../../packages/shared/src/message/presentation";
import { CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS } from "domain/constants/message-trigger-catalog";

// The owner's own wording (PLAN 3.4, 2026-12-26), kept here line by line, blank lines included.
const REMINDER_BODY = [
    "{{branchName}}",
    "",
    "{{employeeName}} 관리사님, {{clientName}} 산모님의 {{missedDate}} 제공기록지가 아직 제출되지 않았습니다.",
    "",
    "제출되지 않은 서비스 제공기록 회차를 아래 링크에서 작성해 주세요.",
    "만약 산모님과의 협의로 서비스를 쉬신 날이라면 그대로 두셔도 됩니다.",
    "",
    "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.",
    "",
    "감사합니다.",
    "",
    "제공기록지 링크",
    "{{serviceRecordUrl}}",
].join("\n");

const MISSED_DATES_BODY = [
    "{{branchName}}",
    "",
    "{{employeeName}} 관리사님, 오늘은 {{clientName}} 산모님의 서비스 종료일입니다.",
    "",
    "아직 제출되지 않은 날짜가 있습니다.",
    "{{missedDates}}",
    "",
    "서비스 제공기록 링크에서 빠진 날짜의 기록을 모두 작성해 주세요.",
    "",
    "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.",
    "",
    "감사합니다.",
    "",
    "제공기록지 링크",
    "{{serviceRecordUrl}}",
].join("\n");

const LINK_ONE = "https://record.example.test/r/token-one";
const LINK_TWO = "https://record.example.test/r/token-two";

// Expected full texts for the sample values: branch 개발QA점, caregiver QA-관리사, client 한서윤.
const REMINDER_ONE_LINK = [
    "개발QA점",
    "",
    "QA-관리사 관리사님, 한서윤 산모님의 12월 10일(목) 제공기록지가 아직 제출되지 않았습니다.",
    "",
    "제출되지 않은 서비스 제공기록 회차를 아래 링크에서 작성해 주세요.",
    "만약 산모님과의 협의로 서비스를 쉬신 날이라면 그대로 두셔도 됩니다.",
    "",
    "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.",
    "",
    "감사합니다.",
    "",
    "제공기록지 링크",
    LINK_ONE,
].join("\n");

const REMINDER_TWO_LINKS = [
    "개발QA점",
    "",
    "QA-관리사 관리사님, 한서윤 산모님의 12월 10일(목) 제공기록지가 아직 제출되지 않았습니다.",
    "",
    "제출되지 않은 서비스 제공기록 회차를 아래 링크에서 작성해 주세요.",
    "만약 산모님과의 협의로 서비스를 쉬신 날이라면 그대로 두셔도 됩니다.",
    "",
    "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.",
    "",
    "감사합니다.",
    "",
    "제공기록지 링크",
    "첫째와 둘째의 기록지를 각각 작성해 주세요.",
    "",
    "첫째 아기 제공기록지",
    LINK_ONE,
    "",
    "둘째 아기 제공기록지",
    LINK_TWO,
].join("\n");

const MISSED_DATES_ONE_LINK = [
    "개발QA점",
    "",
    "QA-관리사 관리사님, 오늘은 한서윤 산모님의 서비스 종료일입니다.",
    "",
    "아직 제출되지 않은 날짜가 있습니다.",
    "12월 10일(목), 12월 12일(토)",
    "",
    "서비스 제공기록 링크에서 빠진 날짜의 기록을 모두 작성해 주세요.",
    "",
    "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.",
    "",
    "감사합니다.",
    "",
    "제공기록지 링크",
    LINK_ONE,
].join("\n");

const MISSED_DATES_TWO_LINKS = [
    "개발QA점",
    "",
    "QA-관리사 관리사님, 오늘은 한서윤 산모님의 서비스 종료일입니다.",
    "",
    "아직 제출되지 않은 날짜가 있습니다.",
    "12월 10일(목), 12월 12일(토)",
    "",
    "서비스 제공기록 링크에서 빠진 날짜의 기록을 모두 작성해 주세요.",
    "",
    "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.",
    "",
    "감사합니다.",
    "",
    "제공기록지 링크",
    "첫째와 둘째의 기록지를 각각 작성해 주세요.",
    "",
    "첫째 아기 제공기록지",
    LINK_ONE,
    "",
    "둘째 아기 제공기록지",
    LINK_TWO,
].join("\n");

const SAMPLE = { branchName: "개발QA점", employeeName: "QA-관리사", clientName: "한서윤" };
const MISSED_DATE = "12월 10일(목)";
const MISSED_DATES = "12월 10일(목), 12월 12일(토)";

const BOTH_KEYS = [
    SystemTemplateKey.SERVICE_RECORD_REMINDER,
    SystemTemplateKey.SERVICE_RECORD_MISSED_DATES,
] as const;

function render(key: (typeof BOTH_KEYS)[number], links: string[]) {
    const missed = key === SystemTemplateKey.SERVICE_RECORD_REMINDER
        ? { missedDate: MISSED_DATE }
        : { missedDates: MISSED_DATES };
    return renderServiceRecordLinks({
        template: SYSTEM_TEMPLATE_REGISTRY[key].defaultContent,
        variables: { ...SAMPLE, ...missed },
        householdBabyCount: links.length,
        members: links.map((url, index) => ({ activeRank: index + 1, url })),
    });
}

describe("caregiver missed-record reminder templates", () => {
    it("lists both templates in group provider with the approved names, descriptions and variables", async () => {
        const repository = { findAll: async () => [] } as unknown as ISystemTemplateRepository;
        const unused = {} as never;
        const service = new SystemTemplateService(
            new GetAllSystemTemplatesUseCase(repository),
            unused, unused, unused, unused, unused, unused, unused, unused, unused,
        );

        const all = await service.getAll();
        const byKey = new Map(all.map((template) => [template.templateKey, template]));

        const reminder = byKey.get(SystemTemplateKey.SERVICE_RECORD_REMINDER);
        const missedDates = byKey.get(SystemTemplateKey.SERVICE_RECORD_MISSED_DATES);
        expect(reminder).toMatchObject({
            name: "제공기록지 미작성 알림",
            group: "provider",
            groupLabel: "제공인력 대상",
            description: "기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송",
            content: REMINDER_BODY,
        });
        expect(missedDates).toMatchObject({
            name: "제공기록지 미제출 날짜 안내",
            group: "provider",
            groupLabel: "제공인력 대상",
            description: "서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송",
            content: MISSED_DATES_BODY,
        });

        const summary = (template: typeof reminder) => template!.requiredVariables.map(
            ({ key, label, required }) => [key, label, required],
        );
        expect(summary(reminder)).toEqual([
            ["employeeName", "관리사님 성함", true],
            ["clientName", "산모님 성함", true],
            ["missedDate", "미제출 날짜", true],
            ["branchName", "지점명", false],
            ["serviceRecordUrl", "제공기록지 링크", false],
            ["serviceRecordLinks", "아기별 제공기록지 링크 목록", false],
        ]);
        expect(summary(missedDates)).toEqual([
            ["employeeName", "관리사님 성함", true],
            ["clientName", "산모님 성함", true],
            ["missedDates", "미제출 날짜 목록", true],
            ["branchName", "지점명", false],
            ["serviceRecordUrl", "제공기록지 링크", false],
            ["serviceRecordLinks", "아기별 제공기록지 링크 목록", false],
        ]);
        expect(reminder!.requiredVariables[2]!.description).toContain("12월 10일(목)");
        expect(missedDates!.requiredVariables[2]!.description).toContain("12월 10일(목), 12월 12일(토)");
    });

    it.each(BOTH_KEYS)("%s default body is the owner's wording, character for character", (key) => {
        expect(SYSTEM_TEMPLATE_REGISTRY[key].defaultContent).toBe(
            key === SystemTemplateKey.SERVICE_RECORD_REMINDER ? REMINDER_BODY : MISSED_DATES_BODY,
        );
    });

    it("renders reminder A with one link to the full expected text", () => {
        const result = render(SystemTemplateKey.SERVICE_RECORD_REMINDER, [LINK_ONE]);
        expect(result).toEqual({ ok: true, content: REMINDER_ONE_LINK, buttonUrl: LINK_ONE });
    });

    it("renders reminder A with two links to the labelled per-baby list", () => {
        const result = render(SystemTemplateKey.SERVICE_RECORD_REMINDER, [LINK_ONE, LINK_TWO]);
        expect(result).toEqual({ ok: true, content: REMINDER_TWO_LINKS, buttonUrl: null });
    });

    it("renders reminder B with one link to the full expected text", () => {
        const result = render(SystemTemplateKey.SERVICE_RECORD_MISSED_DATES, [LINK_ONE]);
        expect(result).toEqual({ ok: true, content: MISSED_DATES_ONE_LINK, buttonUrl: LINK_ONE });
    });

    it("renders reminder B with two links to the labelled per-baby list", () => {
        const result = render(SystemTemplateKey.SERVICE_RECORD_MISSED_DATES, [LINK_ONE, LINK_TWO]);
        expect(result).toEqual({ ok: true, content: MISSED_DATES_TWO_LINKS, buttonUrl: null });
    });

    it.each(BOTH_KEYS)("%s rendered text stays under the carrier limit and has no placeholder left", (key) => {
        for (const links of [[LINK_ONE], [LINK_ONE, LINK_TWO]]) {
            const result = render(key, links);
            expect(result.ok).toBe(true);
            if (!result.ok) continue;
            expect(result.content).not.toContain("{{");
            // renderServiceRecordLinks refuses above 2000 carrier bytes; UTF-8 is the stricter count.
            expect(Buffer.byteLength(result.content, "utf8")).toBeLessThanOrEqual(2000);
        }
    });

    it("declares required variables only that the automatic sources can supply", () => {
        for (const key of BOTH_KEYS) {
            const supplied = new Set(MESSAGE_TRIGGER_AUTOMATIC_VARIABLE_KEYS[key as unknown as MessageTriggerTemplateKey]);
            const missing = SYSTEM_TEMPLATE_REGISTRY[key].requiredVariables
                .filter((variable) => variable.required && !supplied.has(variable.key))
                .map((variable) => variable.key);
            expect(missing).toEqual([]);
        }
    });
});

describe("every list that must know the two reminder keys", () => {
    it.each(BOTH_KEYS)("%s is in the backend registry, the shared key list and the delivery-mode map", (key) => {
        expect(Object.keys(SYSTEM_TEMPLATE_REGISTRY)).toContain(key);
        expect(SYSTEM_TEMPLATE_KEYS).toContain(key);
        expect(SYSTEM_TEMPLATE_DELIVERY_MODES_BY_KEY[key]).toBe("sms");
    });

    it("keeps the shared key list identical to the backend registry key list", () => {
        expect([...SYSTEM_TEMPLATE_KEYS].sort()).toEqual(Object.keys(SYSTEM_TEMPLATE_REGISTRY).sort());
    });

    it.each(BOTH_KEYS)("%s is in the trigger catalog, the SMS delivery config and the shared trigger lists", (key) => {
        const triggerKey = key as unknown as MessageTriggerTemplateKey;
        expect(Object.values(MessageTriggerTemplateKey)).toContain(triggerKey);
        expect(MESSAGE_TRIGGER_TEMPLATE_CATALOG[triggerKey]).toMatchObject({
            key,
            name: SYSTEM_TEMPLATE_REGISTRY[key].name,
            providers: { sms: { templateKey: key } },
        });
        expect(SMS_TEMPLATE_DELIVERY[triggerKey]).toMatchObject({ systemTemplateKey: key });
        expect(MESSAGE_TRIGGER_TEMPLATE_KEYS).toContain(key);
        expect(SMS_TRIGGER_TEMPLATE_KEYS).toContain(key);
        expect(SMS_TRIGGER_TO_SYSTEM_TEMPLATE[key]).toBe(key);
        expect(MESSAGE_TEMPLATE_LABELS[key]).toBe(SYSTEM_TEMPLATE_REGISTRY[key].name);
    });

    it("keeps the two reminders out of the generic rule builder, as the dedicated link template is", () => {
        for (const key of BOTH_KEYS) {
            expect(CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS).not.toContain(key);
            expect(SHARED_CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS).not.toContain(key);
        }
    });

    it("gives the two reminders distinct delivery identities", () => {
        const configs = BOTH_KEYS.map((key) => SMS_TEMPLATE_DELIVERY[key as unknown as MessageTriggerTemplateKey]!);
        for (const field of ["smsLogTemplateKey", "automationKey", "triggerType", "title"] as const) {
            expect(new Set(configs.map((config) => config[field])).size).toBe(2);
        }
    });

    it("lists a SystemTemplateEntity default for both keys with no database row", async () => {
        const entities = await new GetAllSystemTemplatesUseCase({ findAll: async () => [] } as unknown as ISystemTemplateRepository).execute();
        for (const key of BOTH_KEYS) {
            const entity = entities.find((candidate: SystemTemplateEntity) => candidate.templateKey === key);
            expect(entity?.content).toBe(SYSTEM_TEMPLATE_REGISTRY[key].defaultContent);
        }
    });
});

describe("reminder rule ids and dedupe keys", () => {
    it("names the two system rules", () => {
        expect(SERVICE_RECORD_REMINDER_RULE_ID).toBe("system:service_record_reminder");
        expect(SERVICE_RECORD_MISSED_DATES_RULE_ID).toBe("system:service_record_missed_dates");
    });

    it("builds the reminder A key per client, schedule, caregiver and missed date", () => {
        expect(serviceRecordReminderDedupeKey({ clientId: 12, scheduleId: 34, employeeId: 56, date: "2026-12-10" })).toBe(
            "system:service_record_reminder:client:12:schedule:34:employee:56:date:2026-12-10",
        );
    });

    it("builds the reminder B key per client, schedule, caregiver and end date", () => {
        expect(serviceRecordMissedDatesDedupeKey({ clientId: 12, scheduleId: 34, employeeId: 56, endDate: "2026-12-31" })).toBe(
            "system:service_record_missed_dates:client:12:schedule:34:employee:56:end:2026-12-31",
        );
    });

    it("refuses a date that is not YYYY-MM-DD", () => {
        expect(() => serviceRecordReminderDedupeKey({ clientId: 1, scheduleId: 2, employeeId: 3, date: "2026-12-10T00:00:00Z" })).toThrow();
        expect(() => serviceRecordMissedDatesDedupeKey({ clientId: 1, scheduleId: 2, employeeId: 3, endDate: "12/31" })).toThrow();
    });
});
