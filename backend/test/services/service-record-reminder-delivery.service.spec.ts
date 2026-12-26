import { Logger } from "@nestjs/common";
import * as sentry from "infrastructure/observability/service-record-sentry";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import { SERVICE_RECORD_REMINDER_SKIP_REASONS as REASONS } from "domain/constants/service-record-reminder-message";
import {
    addBaby, addCase, addEmployee, addOwner, addSubmittedDay, addToken, caseUuid, hashOf, utc, type Row,
} from "../fixtures/service-record-reminder-db.fixture";
import { reminderDispatch } from "../fixtures/service-record-reminder-dispatch.fixture";

// Friday 2026-12-11 09:05 Korea time; the missed day is Thursday 2026-12-10.
const RUN_0905 = new Date("2026-12-11T00:05:00.000Z");
const BABY_1 = "b0000000-0000-4000-8000-000000000001";
const BABY_2 = "b0000000-0000-4000-8000-000000000002";
const URL_BASE = "https://m.admin.babyjamjam.com/service-record";
const SKIPPED = "메시지 발송 건너뜀: ";

// Only Date is faked: the dispatcher awaits real promises and timers.
const fakeClock = (now: Date) => jest.useFakeTimers({
    now,
    doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame",
        "requestIdleCallback", "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
});

type World = ReturnType<typeof reminderDispatch>;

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
        allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
    });
    tables["employee_schedule"]!.push({
        id: 55, branchId: tables["employee"]![0]!["branchId"], clientId: 10, startDate: utc("2026-12-01"), endDate: utc("2026-12-31"),
        replaced: false, terminatedAt: null, primaryEmployeeId: 9, secondaryEmployeeId: 12,
    });
    addBaby(tables, BABY_1, 1);
    addBaby(tables, BABY_2, 2);
    addCase(tables, caseUuid(1), { babyId: BABY_1 });
    addCase(tables, caseUuid(2), { babyId: BABY_2 });
    addOwner(tables, BABY_1, 9);
    addOwner(tables, BABY_2, ownerOf2);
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

    // BLOCKER (see the report): the SMS occurrence ledger (message-occurrence-ledger.ts, outside this unit's
    // paths) keys an employee job by client, caregiver, template, event and a slot made of the schedule and
    // the rule only. A first accepted reminder therefore makes every later reminder of the same caregiver,
    // client and assignment end as OCCURRENCE_ALREADY_ACCEPTED, although the brief asks for one SMS per
    // missed day. This test states the wanted behaviour; `it.failing` passes while the blocker stands and
    // turns red when the ledger gives a reminder its date as part of the slot.
    it.failing("sends the reminder of a second missed day to the same caregiver (blocked by the occurrence ledger)", async () => {
        const world = reminderDispatch();
        world.seedBasicWorld();
        await createdAndQueued(world);
        await world.dispatch();
        expect(world.sent).toHaveBeenCalledTimes(1);

        jest.setSystemTime(new Date("2026-12-12T00:05:00.000Z"));
        const second = await createdAndQueued(world, 1);
        await world.dispatch();

        expect(second["status"]).toBe("sent");
        expect(world.sent).toHaveBeenCalledTimes(2);
    });
});
