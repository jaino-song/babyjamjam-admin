import { Logger } from "@nestjs/common";
import { agentAutomationCoverageRecordDigest, agentAutomationCoverageScope } from "application/agent/agent-automation-coverage";
import { agentAutomationScheduleIdentity } from "application/agent/agent-automation-consent";
import { AUTOMATION_CONSENT_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { SMS_DELIVERY_SNAPSHOT_VARIABLE } from "domain/constants/sms-delivery-snapshot";
import type { AgentAutomationCoverage, AgentAutomationScope } from "domain/entities/agent-automation-consent";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import * as sentry from "infrastructure/observability/service-record-sentry";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
    SERVICE_RECORD_REMINDER_SKIP_REASONS as REASONS,
} from "domain/constants/service-record-reminder-message";
import { OCCURRENCE_ALREADY_ACCEPTED } from "domain/entities/message-occurrence";
import {
    addBaby, addCase, addEmployee, addOwner, addSubmittedDay, addToken, caseUuid, hashOf, REMINDER_BRANCH_ID, REMINDER_CLIENT_CREATED_AT, REMINDER_SCHEDULE_INCARNATION_ID, utc, type Row,
} from "../fixtures/service-record-reminder-db.fixture";
import { realAuthority, reminderDispatch } from "../fixtures/service-record-reminder-dispatch.fixture";

// Friday 2026-12-11 09:05 Korea time; the missed day is Thursday 2026-12-10.
const RUN_0905 = new Date("2026-12-11T00:05:00.000Z");
const BABY_1 = "b0000000-0000-4000-8000-000000000001";
const BABY_2 = "b0000000-0000-4000-8000-000000000002";
const BUNDLE_LINK = "efl_bundle__" + Buffer.alloc(26).toString("base64url");
const URL_BASE = "https://m.admin.babyjamjam.com/service-record";
const SKIPPED = "메시지 발송 건너뜀: ";

// Only Date is faked: the dispatcher awaits real promises and timers.
const fakeClock = (now: Date) => jest.useFakeTimers({
    now,
    doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame",
        "requestIdleCallback", "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
});

type World = ReturnType<typeof reminderDispatch>;

// A reminder whose rule is off by send time is cancelled at the safeguard's rule level: no retry, nothing sent.
const RULE_OFF_OUTCOME = { status: "canceled", cancelReason: "sms_automation_safeguard:rule" };

/** The world's first created job, enqueued as due. */
async function createdAndQueued(world: World, index = 0): Promise<Row> {
    await world.reminders.run(new Date());
    expect(world.created.length).toBeGreaterThan(index);
    return world.enqueue(world.created[index]!);
}

/** Two active babies, both owned by caregiver 9 (or the second by `ownerOf2`), one link per case. */
function twins(world: World, ownerOf2 = 9) {
    const { tables } = world;
    addEmployee(tables);
    addEmployee(tables, { id: 12, name: "박보조", phone: "01099998888" });
    tables["client"]!.push({
        id: 10, branchId: tables["employee"]![0]!["branchId"], name: "김산모", serviceStatus: "active", startDate: utc("2026-12-01"),
        endDate: utc("2026-12-31"), bookingConfirmedAt: new Date("2026-11-20T00:00:00.000Z"), deletedAt: null,
        allowSaturdayService: false, allowSundayService: false, allowHolidayService: false, createdAt: REMINDER_CLIENT_CREATED_AT,
    });
    tables["employee_schedule"]!.push({
        incarnationId: REMINDER_SCHEDULE_INCARNATION_ID, id: 55, branchId: tables["employee"]![0]!["branchId"], clientId: 10, startDate: utc("2026-12-01"), endDate: utc("2026-12-31"),
        replaced: false, terminatedAt: null, primaryEmployeeId: 9, secondaryEmployeeId: 12,
    });
    addBaby(tables, BABY_1, 1);
    addBaby(tables, BABY_2, 2);
    addCase(tables, caseUuid(1), { babyId: BABY_1 });
    addCase(tables, caseUuid(2), { babyId: BABY_2 });
    addOwner(tables, BABY_1, 9);
    addOwner(tables, BABY_2, ownerOf2);
}

function twinBundle(world: World) {
    twins(world);
    const { tables } = world;
    tables["client"]![0]!["fetalConfirmation"] = "CONFIRMED";
    const scope = { branchId: REMINDER_BRANCH_ID, clientId: 10, scheduleId: 55, employeeId: 9 };
    tables["service_record_link_bundle"]!.push({
        ...scope, id: "bundle", scheduleIncarnationId: REMINDER_SCHEDULE_INCARNATION_ID, active: true,
        revokedAt: null, lockedAt: null, failedAttempts: 0, createdAt: utc("2026-12-01"),
        expectedPhoneHash: hashOf("01012345678"), linkToken: BUNDLE_LINK,
    });
    tables["service_record_team_slot"]!.push({ id: "slot", active: true });
    for (const [index, babyId] of [BABY_1, BABY_2].entries()) {
        const assignment = tables["service_record_baby_assignment"]!.find((row) => row["babyId"] === babyId)!;
        assignment["teamSlotId"] = "slot";
        tables["service_record_link_bundle_member"]!.push({
            ...scope, bundleId: "bundle", babyId, caseId: caseUuid(index + 1), assignmentVersion: 1,
            assignmentId: assignment["id"], revokedAt: null, expiresAt: utc("2026-12-09"),
        });
    }
}

describe("caregiver reminders through dispatchDueJobs()", () => {
    beforeEach(() => {
        fakeClock(RUN_0905);
        jest.spyOn(sentry, "captureBackendError").mockImplementation((() => undefined) as never);
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

    const sentMessage = (world: World, call = 0) => (world.sent.mock.calls[call]![0] as { message: string }).message;

    describe("a due reminder is sent", () => {
        it("sends one existing bundle URL with lapsed open members and deduplicates custom placeholders", async () => {
            const world = reminderDispatch({ templates: {
                [SystemTemplateKey.SERVICE_RECORD_REMINDER]: "{{employeeName}}\n{{serviceRecordUrl}}\n{{serviceRecordLinks}}\n{{buttonUrl}}",
            } });
            twinBundle(world);
            addToken(world.tables, "efl_previous_first", { serviceRecordCaseId: caseUuid(1) });
            addToken(world.tables, "efl_previous_second", { serviceRecordCaseId: caseUuid(2) });
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.sent).toHaveBeenCalledWith(expect.objectContaining({ confidential: true }));
            expect(sentMessage(world).match(/https?:\/\/\S+/g)).toEqual([`${URL_BASE}/${BUNDLE_LINK}`]);
        });

        it("refuses a bundle that lost an open member and can still remind for its remaining open sibling", async () => {
            const world = reminderDispatch();
            twinBundle(world);
            const row = await createdAndQueued(world);
            const job = await world.f.jobs.findByIdInBranch(REMINDER_BRANCH_ID, row["id"] as string);
            expect(job).not.toBeNull();
            await world.enricher.enrich(job!);

            world.tables["service_record_link_bundle_member"]![0]!["revokedAt"] = new Date();
            await expect(world.enricher.validateStagedSnapshot(job!)).rejects.toMatchObject({ reason: REASONS.NO_LINK });
            world.tables["service_record_case"]![0]!["completedAt"] = new Date();
            await expect(world.enricher.validateStagedSnapshot(job!)).resolves.toBeUndefined();
        });

        it("cancels the prepared reminder before carrier handoff if the bundle was retired meanwhile", async () => {
            const world = reminderDispatch();
            twinBundle(world);
            const row = await createdAndQueued(world);
            const validate = world.enricher.validateStagedSnapshot.bind(world.enricher);
            jest.spyOn(world.enricher, "validateStagedSnapshot").mockImplementationOnce(async (job, tx) => {
                world.tables["service_record_link_bundle"]![0]!["revokedAt"] = new Date();
                await validate(job, tx);
            });

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row).toMatchObject({ status: "canceled", cancelReason: `${SKIPPED}${REASONS.NO_LINK}` });
            expect(world.tables["message_log"]).toEqual([expect.objectContaining({ status: "failed", nextRetryAt: null })]);
        });

        it("reaches the provider call with the full expected text and one link, and ends sent (never treated as a record-link group, payload passes the delivery gate)", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.sent.mock.calls[0]![0]).toMatchObject({ receiver: "01012345678" });
            expect(sentMessage(world)).toBe([
                "서울지점", "",
                "이관리 관리사님, 김산모 산모님의 12월 10일(목) 제공기록지가 아직 제출되지 않았습니다.", "",
                "제출되지 않은 서비스 제공기록 회차를 아래 링크에서 작성해 주세요.",
                "만약 산모님과의 협의로 서비스를 쉬신 날이라면 그대로 두셔도 됩니다.", "",
                "모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.", "",
                "감사합니다.", "",
                "제공기록지 링크",
                `${URL_BASE}/efl_testtoken0001`,
            ].join("\n"));
            expect(row["status"]).toBe("sent");
            expect(row["cancelReason"]).toBeNull();
        });

        it("twins with one caregiver get both labelled links", async () => {
            const world = reminderDispatch();
            twins(world);
            addToken(world.tables, "efl_babyone0001", { serviceRecordCaseId: caseUuid(1) });
            addToken(world.tables, "efl_babytwo0002", { serviceRecordCaseId: caseUuid(2) });
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            const message = sentMessage(world);
            expect(message).toContain(`${URL_BASE}/efl_babyone0001`);
            expect(message).toContain(`${URL_BASE}/efl_babytwo0002`);
            expect(message.indexOf("efl_babyone0001")).toBeLessThan(message.indexOf("efl_babytwo0002"));
        });

        it("an older link with no case id on a single-baby client is found and used", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            world.tables["service_record_token"]!.length = 0;
            addToken(world.tables, "efl_oldlink000001", { serviceRecordCaseId: null });
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_oldlink000001`);
        });

        it("a link whose date has passed but whose case is open is used", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            world.tables["service_record_token"]![0]!["expiresAt"] = new Date("2026-12-05T00:00:00.000Z");
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_testtoken0001`);
        });
    });

    describe("reminder A and the client's end date", () => {
        it("an end date that moved to a later day than the missed day does not stop the reminder of a missed day inside the period", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            expect(row["ruleId"]).toBe(SERVICE_RECORD_REMINDER_RULE_ID);
            world.tables["client"]![0]!["endDate"] = utc("2026-12-20");

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);
        });
    });

    describe("a reminder with no usable link is skipped", () => {
        it.each([
            ["no link row", (tables: Record<string, Row[]>) => { tables["service_record_token"]!.length = 0; }],
            ["a value without the efl_ prefix", (tables: Record<string, Row[]>) => { tables["service_record_token"]![0]!["linkTokenHash"] = "plain-token-0001"; }],
            ["a revoked link", (tables: Record<string, Row[]>) => { tables["service_record_token"]![0]!["revokedAt"] = new Date("2026-12-09T00:00:00.000Z"); }],
            ["an inactive link", (tables: Record<string, Row[]>) => { tables["service_record_token"]![0]!["active"] = false; }],
            ["a locked link", (tables: Record<string, Row[]>) => { tables["service_record_token"]![0]!["lockedAt"] = new Date("2026-12-09T00:00:00.000Z"); }],
            ["a link with its attempts spent", (tables: Record<string, Row[]>) => { tables["service_record_token"]![0]!["failedAttempts"] = 5; }],
            ["a link for another phone", (tables: Record<string, Row[]>) => { tables["service_record_token"]![0]!["expectedPhoneHash"] = hashOf("01055554444"); }],
        ])("%s: skipped with the missing-link reason, nothing sent", async (_name, mutate) => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            mutate(world.tables);
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.NO_LINK}`);
            expect(REASONS.NO_LINK).toBe("제공기록지 링크가 없어 알림을 보내지 않았습니다");
            // A skip is not a failure: no retry, no receipt-recovery columns.
            expect(row).toMatchObject({ attempts: 0, nextAttemptAt: null, canceledByUser: false });
            expect(world.tables["message_log"]!.filter((log) => log["status"] === "failed")).toHaveLength(0);
        });

        it("twins with one caregiver and only one of the two links: skipped", async () => {
            const world = reminderDispatch();
            twins(world);
            addToken(world.tables, "efl_babyone0001", { serviceRecordCaseId: caseUuid(1) });
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.NO_LINK}`);
        });
    });

    describe("a reminder whose reason is gone by send time is skipped", () => {
        const expectSkipped = (world: World, row: Row, reason: string) => {
            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${reason}`);
            expect(row).toMatchObject({ attempts: 0, nextAttemptAt: null });
        };

        it("the day was submitted meanwhile", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            await world.dispatch();
            expectSkipped(world, row, REASONS.DAY_SUBMITTED);
        });

        it("the record was completed meanwhile", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["service_record_case"]![0]!["completedAt"] = new Date("2026-12-11T00:01:00.000Z");
            await world.dispatch();
            expectSkipped(world, row, REASONS.RECORD_COMPLETE);
        });

        it("the client was terminated meanwhile", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["client"]![0]!["serviceStatus"] = "terminated";
            await world.dispatch();
            expectSkipped(world, row, REASONS.CLIENT_UNAVAILABLE);
        });

        it("the assignment was replaced meanwhile", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["employee_schedule"]![0]!["replaced"] = true;
            await world.dispatch();
            expectSkipped(world, row, REASONS.ASSIGNMENT_CHANGED);
        });

        it("the assignment was terminated meanwhile", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["employee_schedule"]![0]!["terminatedAt"] = new Date("2026-12-11T00:01:00.000Z");
            await world.dispatch();
            expectSkipped(world, row, REASONS.ASSIGNMENT_CHANGED);
        });

        it("the assignment no longer exists: the SMS safeguard's recipient check, which runs at the claim before any reminder check, cancels it", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["employee_schedule"]!.length = 0;
            await world.dispatch();
            expect(world.sent).not.toHaveBeenCalled();
            expect(row).toMatchObject({ status: "canceled", cancelReason: "sms_automation_safeguard:recipient", attempts: 0 });
        });

        it("the caregiver of the assignment changed meanwhile", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["employee_schedule"]![0]!["primaryEmployeeId"] = 12;
            await world.dispatch();
            expectSkipped(world, row, REASONS.ASSIGNMENT_CHANGED);
        });

        it.each([
            ["the caregiver's phone changed after the job was created", (world: World, row: Row) => { void row; world.tables["employee"]![0]!["phone"] = "01077776666"; }],
            ["the phone on the job row no longer matches the caregiver's", (_world: World, row: Row) => { row["recipientPhone"] = "01077776666"; }],
            ["the phone in the job payload no longer matches the caregiver's", (_world: World, row: Row) => {
                (row["payload"] as { recipientPhone: string }).recipientPhone = "01077776666";
            }],
        ])("%s: skipped as a changed assignment, the provider is not called", async (_name, change) => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            change(world, row);
            await world.dispatch();
            expectSkipped(world, row, REASONS.ASSIGNMENT_CHANGED);
        });

        it("the job is older than today", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            // 23 h 59 min later: inside the dispatcher's own 24-hour expiry, but already the next Korea day.
            jest.setSystemTime(new Date("2026-12-12T00:04:00.000Z"));
            await world.dispatch();
            expectSkipped(world, row, REASONS.NOT_TODAY);
        });

        it("the stored template body is blank", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.templateBodies.set(SystemTemplateKey.SERVICE_RECORD_REMINDER, "   ");
            await world.dispatch();
            expectSkipped(world, row, REASONS.TEMPLATE_BLANK);
        });
    });

    describe("reminder B at the end date", () => {
        const endsToday = (world: World, submitted: string[]) => {
            world.tables["client"]![0]!["endDate"] = utc("2026-12-11");
            for (const date of submitted) addSubmittedDay(world.tables, caseUuid(1), date);
        };
        const allButTwo = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"];

        it("a list that shrank is sent with the shorter list", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            endsToday(world, allButTwo);
            const row = await createdAndQueued(world);
            expect(world.created[0]!.payload.templateVariables["missedDates"]).toBe("12월 9일(수), 12월 10일(목)");
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-09");

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            const message = sentMessage(world);
            expect(message).toContain("12월 10일(목)");
            expect(message).not.toContain("12월 9일(수)");
            expect(message).toContain("오늘은 김산모 산모님의 서비스 종료일입니다.");
        });

        it.each([
            ["later", "2026-12-14"],
            ["earlier", "2026-12-10"],
        ])("the client's end date moved %s after the job was made: skipped with the end-date reason, the provider is not called", async (_name, movedTo) => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            endsToday(world, allButTwo);
            const row = await createdAndQueued(world);
            expect(row["ruleId"]).toBe(SERVICE_RECORD_MISSED_DATES_RULE_ID);
            world.tables["client"]![0]!["endDate"] = utc(movedTo);

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.END_DATE_CHANGED}`);
            expect(row).toMatchObject({ attempts: 0, nextAttemptAt: null });
        });

        it("an empty list is skipped", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            endsToday(world, allButTwo);
            const row = await createdAndQueued(world);
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-09");
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.NO_MISSED_DATES}`);
        });
    });

    describe("the gates that keep applying", () => {
        it("the caregiver's automatic SMS turned off is blocked by the real safeguard", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["employee"]![0]!["smsAutomationEnabled"] = false;

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).not.toBe("sent");
        });

        it("the secondary caregiver's automatic SMS turned off is blocked too", async () => {
            const world = reminderDispatch();
            twins(world, 12);
            addToken(world.tables, "efl_babytwo0002", { serviceRecordCaseId: caseUuid(2), employeeId: 12, expectedPhoneHash: hashOf("01099998888") });
            // Baby 1 has its record; only the secondary caregiver's baby is missing.
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            const row = await createdAndQueued(world);
            expect(row["recipientType"]).toBe("SECONDARY_EMPLOYEE");
            world.tables["employee"]!.find((employee) => employee["id"] === 12)!["smsAutomationEnabled"] = false;

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).not.toBe("sent");
        });

        it("the secondary caregiver with the automatic SMS on is sent their own link", async () => {
            const world = reminderDispatch();
            twins(world, 12);
            addToken(world.tables, "efl_babytwo0002", { serviceRecordCaseId: caseUuid(2), employeeId: 12, expectedPhoneHash: hashOf("01099998888") });
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            const row = await createdAndQueued(world);

            await world.dispatch();

            expect(row["status"]).toBe("sent");
            expect(world.sent.mock.calls[0]![0]).toMatchObject({ receiver: "01099998888" });
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_babytwo0002`);
        });
    });

    describe("one reminder per missed day (the SMS occurrence ledger)", () => {
        it("sends the reminder of a second missed day to the same caregiver", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const first = await createdAndQueued(world);
            await world.dispatch();
            expect(first["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);

            // Saturday 09:05: yesterday, Friday 12/11, is the next missed service day.
            jest.setSystemTime(new Date("2026-12-12T00:05:00.000Z"));
            const second = await createdAndQueued(world, 1);
            await world.dispatch();

            expect(second["status"]).toBe("sent");
            expect(second["cancelReason"]).toBeNull();
            expect(world.sent).toHaveBeenCalledTimes(2);
            expect(sentMessage(world, 0)).toContain("12월 10일(목)");
            expect(sentMessage(world, 1)).toContain("12월 11일(금)");
        });

        it("does not send the same day's reminder twice: a new job for an already accepted date ends cancelled as already accepted", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const first = await createdAndQueued(world);
            await world.dispatch();
            expect(first["status"]).toBe("sent");

            // The first row is gone (the database's own dedupe key no longer stops a new row), the accepted
            // occurrence stays in the ledger.
            world.tables["message_trigger_job"]!.splice(world.tables["message_trigger_job"]!.indexOf(first), 1);
            const again = world.enqueue(world.created[0]!);
            await world.dispatch();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(again["status"]).toBe("canceled");
            expect(again["cancelReason"]).toBe(OCCURRENCE_ALREADY_ACCEPTED);
        });

        it("a copy of a sent reminder under another dedupe key is refused by the send-time check before it reaches the ledger", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const first = await createdAndQueued(world);
            await world.dispatch();
            expect(first["status"]).toBe("sent");

            const copy = world.enqueue({ ...world.created[0]!, dedupeKey: `${world.created[0]!.dedupeKey}:again` } as never);
            await world.dispatch();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(copy["status"]).toBe("canceled");
            expect(copy["cancelReason"]).toBe(`${SKIPPED}${REASONS.INVALID_JOB}`);
        });
    });

    describe("a reminder whose rule was switched off after the job was created", () => {
        const switchOff = (world: World, ruleId: string) => {
            world.tables["message_trigger_rule_branch_override"]!.push({ branchId: REMINDER_BRANCH_ID, ruleId, isActive: false });
        };

        it.each([
            ["reminder A", SERVICE_RECORD_REMINDER_RULE_ID],
            ["reminder B", SERVICE_RECORD_MISSED_DATES_RULE_ID],
        ])("%s: the branch's switch-off keeps the job from being sent", async (_name, ruleId) => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            if (ruleId === SERVICE_RECORD_MISSED_DATES_RULE_ID) world.tables["client"]![0]!["endDate"] = utc("2026-12-11");
            const row = await createdAndQueued(world);
            expect(row["ruleId"]).toBe(ruleId);
            switchOff(world, ruleId);

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect({ status: row["status"], cancelReason: row["cancelReason"] }).toEqual(RULE_OFF_OUTCOME);
        });

        it("the secondary caregiver's reminder ends the same way", async () => {
            const world = reminderDispatch();
            twins(world, 12);
            addToken(world.tables, "efl_babytwo0002", { serviceRecordCaseId: caseUuid(2), employeeId: 12, expectedPhoneHash: hashOf("01099998888") });
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            const row = await createdAndQueued(world);
            expect(row["recipientType"]).toBe("SECONDARY_EMPLOYEE");
            switchOff(world, SERVICE_RECORD_REMINDER_RULE_ID);

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect({ status: row["status"], cancelReason: row["cancelReason"] }).toEqual(RULE_OFF_OUTCOME);
        });

        it("a global rule switched off ends the same way", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            world.tables["message_trigger_rule"]!.find((rule) => rule["id"] === SERVICE_RECORD_REMINDER_RULE_ID)!["isActive"] = false;

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect({ status: row["status"], cancelReason: row["cancelReason"] }).toEqual(RULE_OFF_OUTCOME);
        });
    });

    describe("resending a reminder that needs setup (the rebuild step)", () => {
        it.each([
            ["reminder A", SERVICE_RECORD_REMINDER_RULE_ID],
            ["reminder B", SERVICE_RECORD_MISSED_DATES_RULE_ID],
        ])("%s: sends the stored reminder as it is: the rebuild step neither rebuilds nor cancels it", async (_name, ruleId) => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            if (ruleId === SERVICE_RECORD_MISSED_DATES_RULE_ID) world.tables["client"]![0]!["endDate"] = utc("2026-12-11");
            const row = await createdAndQueued(world);
            expect(row["ruleId"]).toBe(ruleId);
            Object.assign(row, { status: "needs_setup", cancelReason: "필수 정보 누락 (test)" });
            // The fake queue only claims pending rows; the resend claim is the one place it is stood in for.
            const claim = jest.spyOn(world.f.jobs, "claimNeedsSetupWithRuleFence").mockImplementation(async () => {
                Object.assign(row, { status: "processing", claimToken: "resend-claim-token", processingDeadlineAt: new Date(Date.now() + 600_000) });
                return "resend-claim-token";
            });
            const rebuild = jest.spyOn(world.dispatcher as never, "rebuildClaimedJobFromRecipe" as never);

            const result = await world.dispatcher.resendNeedsSetupJob(REMINDER_BRANCH_ID, row["id"] as string);

            expect(claim).toHaveBeenCalledTimes(1);
            expect(rebuild).not.toHaveBeenCalled();
            expect(result).toMatchObject({ status: "sent" });
            expect(row["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_testtoken0001`);
        });
    });

    describe("the AI-agent authority gate (the real authority services)", () => {
        const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

        /** Coverage of the assignment's ordinary employee-assignment scope, loaded only for exactly that scope as the real store does. */
        const coverageOfAnotherKind = () => {
            const scope: AgentAutomationScope = {
                branchId: REMINDER_BRANCH_ID, clientId: 10,
                clientIdentity: agentBindingHash({ version: 1, resource: "client", id: 10, createdAt: REMINDER_CLIENT_CREATED_AT.toISOString() }),
                kind: "employee-assignment", ruleId: id(3), scheduleId: 55,
                scheduleIdentity: agentAutomationScheduleIdentity(REMINDER_SCHEDULE_INCARNATION_ID), recipientType: "primary-employee",
            };
            const coverage: AgentAutomationCoverage = {
                kind: "coverage", version: 1, id: id(100), scope: agentAutomationCoverageScope(scope), sequence: 1, previousId: null,
                origin: { kind: "task", userId: id(11), actionId: id(6), taskId: id(7), taskRevision: 2, consentEventId: id(12) },
                mutationDigest: "a".repeat(64), grandfatheredScopes: [], recordedAt: "2026-11-05T12:00:00.000Z", recordDigest: "",
            };
            coverage.recordDigest = agentAutomationCoverageRecordDigest(coverage);
            const records = {
                readLineageEvidence: jest.fn(async (_tx: unknown, requested: AgentAutomationScope) => ({
                    batch: {
                        authorities: [],
                        coverages: agentBindingHash(coverage.scope) === agentBindingHash(agentAutomationCoverageScope(requested)) ? [coverage] : [],
                    },
                    creationSubjects: [],
                })),
            };
            return { authority: realAuthority(records as never), records, ownScope: scope };
        };

        it("an assignment covered by an agent task (another kind) still gets its reminder", async () => {
            const { authority, records, ownScope } = coverageOfAnotherKind();
            const world = reminderDispatch({ authority: authority as never });
            world.seedBasicWorld();
            const row = await createdAndQueued(world);
            // The covering record is real for its own scope.
            expect((await records.readLineageEvidence(undefined, ownScope)).batch.coverages).toHaveLength(1);
            records.readLineageEvidence.mockClear();

            await world.dispatch();

            expect(records.readLineageEvidence).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: "service-record-reminder" }));
            expect(row["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);
        });

        it("a job with another system rule id is refused by the gate and ends cancelled with the gate's reason; nothing is sent", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            world.tables["message_trigger_rule"]!.push({ id: "system:review-other", branchId: null, isActive: true, deletedAt: null,
                templateKey: "SERVICE_RECORD_REMINDER", eventType: "SERVICE_START", groupId: null, targetClientStatus: "all", retryOnFailure: false });
            await world.reminders.run(new Date());
            const row = world.enqueue({ ...world.created[0]!, ruleId: "system:review-other" } as never);

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(AUTOMATION_CONSENT_CANCEL_REASON);
        });

        it("the other-rule job of a replaced assignment still ends with the gate's reason (the reminder check is only for the two reminder rules)", async () => {
            const world = reminderDispatch();
            world.seedBasicWorld();
            world.tables["message_trigger_rule"]!.push({ id: "system:review-other", branchId: null, isActive: true, deletedAt: null,
                templateKey: "SERVICE_RECORD_REMINDER", eventType: "SERVICE_START", groupId: null, targetClientStatus: "all", retryOnFailure: false });
            await world.reminders.run(new Date());
            const row = world.enqueue({ ...world.created[0]!, ruleId: "system:review-other" } as never);
            world.tables["employee_schedule"]![0]!["replaced"] = true;

            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(AUTOMATION_CONSENT_CANCEL_REASON);
        });
    });

    describe("a reminder prepared and then held by quiet hours", () => {
        // Quiet hours 09:00-09:30 Korea time: the reminder is prepared at 09:05, held, and released at 09:30 the same day.
        const RELEASE = new Date("2026-12-11T00:30:00.000Z");

        async function heldReminder() {
            const world = reminderDispatch();
            world.seedBasicWorld();
            world.f.configuration.quietHours = { ...world.f.configuration.quietHours, enabled: true, start: "09:00", end: "09:30" };
            world.f.configure(world.f.configuration);
            const enrich = jest.spyOn(world.enricher, "enrich");
            const validate = jest.spyOn(world.enricher, "validateStagedSnapshot");
            const row = await createdAndQueued(world);
            await world.dispatch();
            return { world, row, enrich, validate };
        }
        const stagedSnapshot = (row: Row) => (row["payload"] as { templateVariables: Record<string, string> }).templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE];

        it("is prepared with enrich, kept with its snapshot and not sent while held", async () => {
            const { world, row, enrich, validate } = await heldReminder();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row).toMatchObject({ status: "pending", cancelReason: null, nextAttemptAt: RELEASE });
            expect(stagedSnapshot(row)).toEqual(expect.any(String));
            expect(enrich).toHaveBeenCalledTimes(1);
            expect(validate).not.toHaveBeenCalled();
        });

        it("after release, a staged reminder is checked with validateStagedSnapshot and not enriched again, then sent with its first text", async () => {
            const { world, row, enrich, validate } = await heldReminder();
            const firstSnapshot = stagedSnapshot(row);

            jest.setSystemTime(RELEASE);
            await world.dispatch();

            expect(enrich).toHaveBeenCalledTimes(1);
            expect(validate).toHaveBeenCalledTimes(1);
            expect(row["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(sentMessage(world)).toContain("12월 10일(목) 제공기록지가 아직 제출되지 않았습니다.");
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_testtoken0001`);
            expect(stagedSnapshot(row)).toBe(firstSnapshot);
        });

        it("the day was submitted while it was held: validateStagedSnapshot cancels it with the skip reason, nothing is sent", async () => {
            const { world, row, validate } = await heldReminder();
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");

            jest.setSystemTime(RELEASE);
            await world.dispatch();

            expect(validate).toHaveBeenCalledTimes(1);
            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.DAY_SUBMITTED}`);
        });

        it("the link was revoked while it was held: validateStagedSnapshot cancels it with the missing-link reason", async () => {
            const { world, row } = await heldReminder();
            world.tables["service_record_token"]![0]!["revokedAt"] = new Date("2026-12-11T00:10:00.000Z");

            jest.setSystemTime(RELEASE);
            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.NO_LINK}`);
        });

        it("the link was reset while it was held (a new usable link, the stored text has the old one): skipped with the missing-link reason", async () => {
            const { world, row } = await heldReminder();
            world.tables["service_record_token"]![0]!["revokedAt"] = new Date("2026-12-11T00:10:00.000Z");
            addToken(world.tables, "efl_resetlink0002", { serviceRecordCaseId: caseUuid(1), createdAt: new Date("2026-12-11T00:10:00.000Z") });

            jest.setSystemTime(RELEASE);
            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.NO_LINK}`);
        });

        async function heldTwins() {
            const world = reminderDispatch();
            twins(world);
            addToken(world.tables, "efl_babyone0001", { serviceRecordCaseId: caseUuid(1) });
            addToken(world.tables, "efl_babytwo0002", { serviceRecordCaseId: caseUuid(2) });
            world.f.configuration.quietHours = { ...world.f.configuration.quietHours, enabled: true, start: "09:00", end: "09:30" };
            world.f.configure(world.f.configuration);
            const row = await createdAndQueued(world);
            await world.dispatch();
            expect(row).toMatchObject({ status: "pending", nextAttemptAt: RELEASE });
            return { world, row };
        }

        it("twins whose two links are unchanged are sent with both links after release", async () => {
            const { world, row } = await heldTwins();

            jest.setSystemTime(RELEASE);
            await world.dispatch();

            expect(row["status"]).toBe("sent");
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_babyone0001`);
            expect(sentMessage(world)).toContain(`${URL_BASE}/efl_babytwo0002`);
        });

        it("twins with one of the two links reset while held: skipped with the missing-link reason", async () => {
            const { world, row } = await heldTwins();
            world.tables["service_record_token"]![1]!["revokedAt"] = new Date("2026-12-11T00:10:00.000Z");
            addToken(world.tables, "efl_babytwo0003", { serviceRecordCaseId: caseUuid(2), createdAt: new Date("2026-12-11T00:10:00.000Z") });

            jest.setSystemTime(RELEASE);
            await world.dispatch();

            expect(world.sent).not.toHaveBeenCalled();
            expect(row["status"]).toBe("canceled");
            expect(row["cancelReason"]).toBe(`${SKIPPED}${REASONS.NO_LINK}`);
        });
    });
});
