import { ConflictException, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_MISSED_DATES_SMS_LOG_TEMPLATE_KEY,
    SERVICE_RECORD_REMINDER_RETRY_REFUSED_REASON as REASON,
} from "domain/constants/service-record-reminder-message";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import * as sentry from "infrastructure/observability/service-record-sentry";
import {
    addSubmittedDay, addToken, caseUuid, REMINDER_BRANCH_ID, utc, type Row,
} from "../fixtures/service-record-reminder-db.fixture";
import { reminderDispatch } from "../fixtures/service-record-reminder-dispatch.fixture";

// Friday 2026-12-11 09:05 Korea time; the missed day is Thursday 2026-12-10. The first send fails at the
// provider, the log is due again at 09:10.
const RUN_0905 = new Date("2026-12-11T00:05:00.000Z");
const FIRST_RETRY_DUE = new Date("2026-12-11T00:10:00.000Z");
const RETRY_AT = new Date("2026-12-11T00:11:00.000Z");
const NEXT_DAY_0905 = new Date("2026-12-12T00:05:00.000Z");

// Only Date is faked: the dispatcher awaits real promises and timers.
const fakeClock = (now: Date) => jest.useFakeTimers({
    now,
    doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame",
        "requestIdleCallback", "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
});

type World = ReturnType<typeof reminderDispatch>;

const TRANSIENT_REJECTION = (async (request: unknown) => ({
    request, response: { result_code: -500, message: "일시 오류", success_cnt: 0, error_cnt: 0 },
})) as never;

/** A world with a caregiver, a client, one open case, a live link, and both reminder rules retrying on failure. */
function newWorld(): World {
    const world = reminderDispatch();
    world.seedBasicWorld();
    for (const rule of world.tables["message_trigger_rule"]!) rule["retryOnFailure"] = true;
    // The queue fixture's approval double asserts it is called outside a transaction; the retry calls it inside one.
    world.f.approval.ensureApproved.mockImplementation(async () => undefined);
    return world;
}

/** Reminder B: the client ends today and two service days (12-09, 12-10) are missing. */
function endsToday(world: World): void {
    world.tables["client"]![0]!["endDate"] = utc("2026-12-11");
    for (const date of ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]) {
        addSubmittedDay(world.tables, caseUuid(1), date);
    }
}

/** Creates the world's reminder, queues it, and lets the provider reject its first send. */
async function firstSendFails(world: World): Promise<{ jobId: string; logId: number }> {
    await world.reminders.run(new Date());
    expect(world.created).toHaveLength(1);
    const job = world.enqueue(world.created[0]!);
    world.sent.mockImplementationOnce(TRANSIENT_REJECTION);
    await world.dispatch();
    expect(world.sent).toHaveBeenCalledTimes(1);
    const [log] = world.tables["message_log"]!;
    expect(log).toMatchObject({
        status: "failed", attempts: 1, providerAcceptanceState: "rejected", nextRetryAt: FIRST_RETRY_DUE, errorMessage: "일시 오류",
    });
    return { jobId: job["id"] as string, logId: log!["id"] as number };
}

const logRow = (world: World, id: number): Row => world.tables["message_log"]!.find((log) => log["id"] === id)!;
const jobRow = (world: World, id: string): Row => world.tables["message_trigger_job"]!.find((job) => job["id"] === id)!;
const sentTexts = (world: World) => world.sent.mock.calls.map(([request]) => (request as { message: string }).message);
const sentReceivers = (world: World) => world.sent.mock.calls.map(([request]) => (request as { receiver: string }).receiver);

/** What a report needs to show about a world: the job and every log row. */
function stateOf(world: World, jobId: string) {
    return {
        job: { status: jobRow(world, jobId)["status"], cancelReason: jobRow(world, jobId)["cancelReason"] },
        logs: world.tables["message_log"]!.map((log) => ({
            id: log["id"], status: log["status"], attempts: log["attempts"], errorMessage: log["errorMessage"] ?? null,
            nextRetryAt: log["nextRetryAt"] ?? null, providerAcceptanceState: log["providerAcceptanceState"],
        })),
    };
}

/** The first failed log as the retry service reads it. */
async function sourceLogOf(world: World, id: number) {
    const log = await world.f.logs.findByIdInBranch(REMINDER_BRANCH_ID, id);
    expect(log).not.toBeNull();
    return log!;
}

/** A failed, provider-rejected first attempt of a job, built the way the repository stores a first attempt. */
function failedFirstAttempt({ jobId, templateKey }: { jobId: string; templateKey: string }): MessageLogEntity {
    const log = MessageLogEntity.create({
        branchId: REMINDER_BRANCH_ID, provider: "aligo_sms", templateKey, triggerJobId: jobId, receiver: "01000000011",
        clientId: 10, messageBody: "stored body", variables: {}, providerAcceptanceKey: `source-${jobId}`,
        providerAcceptanceFingerprint: `fingerprint-${jobId}`, providerAcceptanceState: "rejected",
    });
    log.status = "failed";
    log.attempts = 1;
    log.errorMessage = "일시 오류";
    return log;
}

async function expectConflict(promise: Promise<unknown>): Promise<void> {
    const error = await promise.then(() => null, (failure: unknown) => failure);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toEqual(codeOnlyProblemBody("REQUEST_CONFLICT"));
}

/** The source log of an automatic retry that was refused: failed, with the reminder reason, never due again, nothing else written. */
function expectRefusedAutomatic(world: World, logId: number, jobId: string, jobStatus = "failed"): void {
    expect(world.sent).toHaveBeenCalledTimes(1);
    expect(world.tables["message_log"]).toHaveLength(1);
    expect(logRow(world, logId)).toMatchObject({ status: "failed", errorMessage: REASON, nextRetryAt: null });
    expect(jobRow(world, jobId)["status"]).toBe(jobStatus);
}

/** A further scheduler pass finds nothing to do. */
async function expectNothingMoreDue(world: World): Promise<void> {
    expect(await world.f.logs.findPendingRetriesSystemScope()).toHaveLength(0);
    const before = JSON.stringify(world.tables["message_log"]);
    const calls = world.sent.mock.calls.length;
    await world.retryScheduler.retryFailedMessages();
    expect(world.sent.mock.calls.length).toBe(calls);
    expect(JSON.stringify(world.tables["message_log"])).toBe(before);
}

describe("a failed caregiver reminder SMS is re-sent only while it is still right to send", () => {
    beforeEach(() => {
        fakeClock(RUN_0905);
        jest.spyOn(sentry, "captureBackendError").mockImplementation((() => undefined) as never);
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    });
    afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

    describe("automatic retry, nothing changed", () => {
        it("sends once more to the same receiver with the same text; the log, the retry row and the job end as reported", async () => {
            const world = newWorld();
            const { jobId, logId } = await firstSendFails(world);
            const firstText = sentTexts(world)[0]!;

            jest.setSystemTime(RETRY_AT);
            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(2);
            expect(sentReceivers(world)).toEqual(["01012345678", "01012345678"]);
            expect(sentTexts(world)[1]).toBe(firstText);
            expect(firstText).toContain("12월 10일(목) 제공기록지가 아직 제출되지 않았습니다.");
            const state = stateOf(world, jobId);
            // The source stays the failed first attempt; the retry row carries the second attempt and is sent.
            expect(state.logs).toHaveLength(2);
            expect(state.logs[0]).toMatchObject({ id: logId, status: "failed", attempts: 1, nextRetryAt: null });
            expect(state.logs[1]).toMatchObject({ status: "sent", attempts: 2, nextRetryAt: null, errorMessage: null, providerAcceptanceState: "accepted" });
            expect(world.tables["message_log"]![1]).toMatchObject({ triggerJobId: jobId, receiver: "01012345678", messageBody: firstText });
            // After a successful retry the job stays failed, as for every rule.
            expect(state.job.status).toBe("failed");
            await expectNothingMoreDue(world);
        });
    });

    describe("automatic retry, refused", () => {
        const reasons: Array<[string, (world: World, jobId: string, logId: number) => void, Date?]> = [
            ["the day was submitted meanwhile", (world) => { addSubmittedDay(world.tables, caseUuid(1), "2026-12-10"); }],
            ["the case was completed", (world) => { world.tables["service_record_case"]![0]!["completedAt"] = new Date("2026-12-11T00:07:00.000Z"); }],
            ["the client was terminated", (world) => { world.tables["client"]![0]!["serviceStatus"] = "terminated"; }],
            ["the assignment was replaced", (world) => { world.tables["employee_schedule"]![0]!["replaced"] = true; }],
            ["the caregiver of the assignment changed", (world) => { world.tables["employee_schedule"]![0]!["primaryEmployeeId"] = 12; }],
            ["the caregiver's phone changed", (world) => { world.tables["employee"]![0]!["phone"] = "01077776666"; }],
            ["the link was revoked", (world) => { world.tables["service_record_token"]![0]!["revokedAt"] = new Date("2026-12-11T00:07:00.000Z"); }],
            ["the link was reset: a new usable link exists, the stored text holds the old one", (world) => {
                world.tables["service_record_token"]![0]!["revokedAt"] = new Date("2026-12-11T00:07:00.000Z");
                addToken(world.tables, "efl_resetlink0002", { serviceRecordCaseId: caseUuid(1), createdAt: new Date("2026-12-11T00:07:00.000Z") });
            }],
            ["it is the next Korea day", () => undefined, NEXT_DAY_0905],
            ["the job was canceled", (world, jobId) => { Object.assign(jobRow(world, jobId), { status: "canceled", cancelReason: "취소" }); }],
            ["the stored body differs from what the job renders", (world, _jobId, logId) => { logRow(world, logId)["messageBody"] += " "; }],
            ["the template was edited after the first send", (world) => {
                world.templateBodies.set(SystemTemplateKey.SERVICE_RECORD_REMINDER, "{{employeeName}} 관리사님, 다른 문구입니다.\n{{serviceRecordLinks}}");
            }],
            ["the registry has no enricher for the key", (world) => { jest.spyOn(world.registry, "get").mockReturnValue(null); }],
            ["the check throws an unexpected error", (world) => {
                jest.spyOn(world.enricher, "validateStagedSnapshot").mockRejectedValue(new Error("unexpected failure"));
            }],
        ];

        it.each(reasons.map(([name, change, at]) => ({ name, change, at: at ?? RETRY_AT })))("$name: nothing is sent, no retry row, the log fails with the reason and is not due again", async ({ change, at }) => {
            const world = newWorld();
            const { jobId, logId } = await firstSendFails(world);
            change(world, jobId, logId);
            const jobStatus = jobRow(world, jobId)["status"] as string;
            jest.setSystemTime(at);

            await world.retryScheduler.retryFailedMessages();

            expectRefusedAutomatic(world, logId, jobId, jobStatus);
            await expectNothingMoreDue(world);
        });
    });

    describe("a log without a job", () => {
        it("through the scheduler it ends with the unbound reason, as before", async () => {
            const world = newWorld();
            const { logId } = await firstSendFails(world);
            logRow(world, logId)["triggerJobId"] = null;
            jest.setSystemTime(RETRY_AT);

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(logRow(world, logId)).toMatchObject({
                status: "failed", nextRetryAt: null,
                errorMessage: "발송 작업 소유자를 확인할 수 없어 자동 재전송을 중단했습니다. 필요하면 명시적으로 다시 요청해 주세요.",
            });
        });

        it("through retry(log, automatic) directly it ends with the reminder reason", async () => {
            const world = newWorld();
            const { logId } = await firstSendFails(world);
            logRow(world, logId)["triggerJobId"] = null;
            jest.setSystemTime(RETRY_AT);

            const result = await world.retry.retry(await sourceLogOf(world, logId), "automatic");

            expect(result).toMatchObject({ id: logId, status: "failed", errorMessage: REASON, nextRetryAt: null });
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toHaveLength(1);
            expect(logRow(world, logId)).toMatchObject({ status: "failed", errorMessage: REASON, nextRetryAt: null });
        });
    });

    describe("reminder B (the list of missed days at the end date)", () => {
        async function listFails() {
            const world = newWorld();
            endsToday(world);
            const failed = await firstSendFails(world);
            expect(world.tables["message_log"]![0]!["templateKey"]).toBe(SERVICE_RECORD_MISSED_DATES_SMS_LOG_TEMPLATE_KEY);
            expect(sentTexts(world)[0]).toContain("12월 9일(수), 12월 10일(목)");
            return { world, ...failed };
        }

        it("one of the two listed days was submitted meanwhile: re-sent with the first list", async () => {
            const { world, jobId } = await listFails();
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-09");
            jest.setSystemTime(RETRY_AT);

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(2);
            expect(sentTexts(world)[1]).toBe(sentTexts(world)[0]);
            expect(sentTexts(world)[1]).toContain("12월 9일(수), 12월 10일(목)");
            expect(world.tables["message_log"]![1]).toMatchObject({ status: "sent", triggerJobId: jobId });
        });

        it("both listed days were submitted: refused", async () => {
            const { world, jobId, logId } = await listFails();
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-09");
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            jest.setSystemTime(RETRY_AT);

            await world.retryScheduler.retryFailedMessages();

            expectRefusedAutomatic(world, logId, jobId);
        });
    });

    describe("reminder B and the client's end date moving before a same-day re-send", () => {
        it.each([
            ["later", "2026-12-14"],
            ["earlier", "2026-12-10"],
        ])("the end date moved %s: the automatic re-send is refused through the real retry gate, nothing is sent", async (_name, movedTo) => {
            const world = newWorld();
            endsToday(world);
            const { jobId, logId } = await firstSendFails(world);
            world.tables["client"]![0]!["endDate"] = utc(movedTo);
            jest.setSystemTime(RETRY_AT);

            await world.retryScheduler.retryFailedMessages();

            expectRefusedAutomatic(world, logId, jobId);
            await expectNothingMoreDue(world);
        });

        it("the end date moved: the manual 재전송 is a code-only conflict, nothing is sent", async () => {
            const world = newWorld();
            endsToday(world);
            const { logId } = await firstSendFails(world);
            world.tables["client"]![0]!["endDate"] = utc("2026-12-14");
            jest.setSystemTime(RETRY_AT);
            const before = structuredClone(world.tables["message_log"]);

            await expectConflict(world.retry.retryById(REMINDER_BRANCH_ID, logId));

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toEqual(before);
        });
    });

    describe("manual 재전송 (retryById)", () => {
        it("nothing changed: sent again with the same receiver and text", async () => {
            const world = newWorld();
            const { jobId, logId } = await firstSendFails(world);
            jest.setSystemTime(RETRY_AT);

            const result = await world.retry.retryById(REMINDER_BRANCH_ID, logId);

            expect(result).toMatchObject({ status: "sent", attempts: 2 });
            expect(world.sent).toHaveBeenCalledTimes(2);
            expect(sentTexts(world)[1]).toBe(sentTexts(world)[0]);
            expect(sentReceivers(world)).toEqual(["01012345678", "01012345678"]);
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(jobRow(world, jobId)["status"]).toBe("failed");
        });

        it.each([
            ["the day was submitted meanwhile", (world: World) => { addSubmittedDay(world.tables, caseUuid(1), "2026-12-10"); }],
            ["the job was canceled", (world: World, jobId: string) => { Object.assign(jobRow(world, jobId), { status: "canceled", cancelReason: "취소" }); }],
        ])("%s: a code-only conflict, the provider is not called, the log is unchanged, no retry row", async (_name, change) => {
            const world = newWorld();
            const { jobId, logId } = await firstSendFails(world);
            change(world, jobId);
            jest.setSystemTime(RETRY_AT);
            const before = structuredClone(world.tables["message_log"]);

            await expectConflict(world.retry.retryById(REMINDER_BRANCH_ID, logId));

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toEqual(before);
            expect(world.tables["message_log"]).toHaveLength(1);
        });

        it("a log with no client id runs without a transaction at the later place: the first check still refuses it", async () => {
            const world = newWorld();
            const { logId } = await firstSendFails(world);
            logRow(world, logId)["clientId"] = null;
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            jest.setSystemTime(RETRY_AT);
            const before = structuredClone(world.tables["message_log"]);

            await expectConflict(world.retry.retryById(REMINDER_BRANCH_ID, logId));

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toEqual(before);
        });
    });

    describe("a retry held by quiet hours", () => {
        // Quiet from 09:07 to 09:30: the retry due at 09:10 is held and released at 09:30 the same day.
        const RELEASE = new Date("2026-12-11T00:30:00.000Z");

        /**
         * The log of a reminder carries no `employeeId` variable, and the recipient check that a held retry goes
         * through (`assertQuietRetryRecipients`) then compares the receiver with the CLIENT's phone: see the
         * "as the log is stored" tests below. These tests give the log the caregiver's id so that the hold and
         * the release can be reached at all.
         */
        async function heldRetry(quiet: { start: string; end: string } = { start: "09:07", end: "09:30" }) {
            const world = newWorld();
            const failed = await firstSendFails(world);
            (logRow(world, failed.logId)["variables"] as Record<string, string>)["employeeId"] = "9";
            world.f.configuration.quietHours = { ...world.f.configuration.quietHours, enabled: true, ...quiet };
            world.f.configure(world.f.configuration);
            jest.setSystemTime(RETRY_AT);
            await world.retryScheduler.retryFailedMessages();
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toHaveLength(2);
            const held = world.tables["message_log"]![1]!;
            expect(held).toMatchObject({ status: "pending", providerAcceptanceState: "prepared", providerCallStartedAt: null });
            return { world, held, ...failed };
        }

        it("released the same day with nothing changed: sent", async () => {
            const { world, held, jobId } = await heldRetry();
            jest.setSystemTime(RELEASE);

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(2);
            expect(sentTexts(world)[1]).toBe(sentTexts(world)[0]);
            expect(logRow(world, held["id"] as number)).toMatchObject({ status: "sent", attempts: 2 });
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(jobRow(world, jobId)["status"]).toBe("failed");
        });

        it("the day was submitted during the hold: refused at release with the reason, the provider is not called", async () => {
            const { world, held } = await heldRetry();
            addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
            jest.setSystemTime(RELEASE);

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(logRow(world, held["id"] as number)).toMatchObject({ status: "failed", errorMessage: REASON, nextRetryAt: null });
            await expectNothingMoreDue(world);
        });

        it("held past midnight: refused at release with the reminder reason (not today), not by another gate", async () => {
            const { world, held } = await heldRetry({ start: "09:07", end: "08:00" });
            expect(held["nextRetryAt"]).toEqual(new Date("2026-12-11T23:00:00.000Z"));
            jest.setSystemTime(new Date("2026-12-11T23:00:00.000Z"));

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(logRow(world, held["id"] as number)).toMatchObject({ status: "failed", errorMessage: REASON, nextRetryAt: null });
            await expectNothingMoreDue(world);
        });

        describe("as the log is stored (no caregiver id on the log)", () => {
            async function insideQuietWindow(quiet: { start: string; end: string }) {
                const world = newWorld();
                const failed = await firstSendFails(world);
                world.f.configuration.quietHours = { ...world.f.configuration.quietHours, enabled: true, ...quiet };
                world.f.configure(world.f.configuration);
                jest.setSystemTime(RETRY_AT);
                await world.retryScheduler.retryFailedMessages();
                return { world, ...failed };
            }

            it("a retry due inside the window is not held and not sent: the recipient check refuses it and the scheduler reschedules the log", async () => {
                const { world, logId } = await insideQuietWindow({ start: "09:07", end: "09:30" });

                expect(world.sent).toHaveBeenCalledTimes(1);
                expect(world.tables["message_log"]).toHaveLength(1);
                expect(logRow(world, logId)).toMatchObject({ status: "failed", attempts: 2, nextRetryAt: new Date("2026-12-11T00:16:00.000Z") });
                expect(logRow(world, logId)["errorMessage"]).not.toBe(REASON);
            });

            it("after the window the retry goes out the same day", async () => {
                const { world } = await insideQuietWindow({ start: "09:07", end: "09:30" });
                jest.setSystemTime(new Date("2026-12-11T00:31:00.000Z"));

                await world.retryScheduler.retryFailedMessages();

                expect(world.sent).toHaveBeenCalledTimes(2);
                expect(sentTexts(world)[1]).toBe(sentTexts(world)[0]);
            });

            it("after a window that ends the next morning it is refused with the reminder reason (not today)", async () => {
                const { world, jobId, logId } = await insideQuietWindow({ start: "09:07", end: "08:00" });
                jest.setSystemTime(new Date("2026-12-11T23:01:00.000Z"));

                await world.retryScheduler.retryFailedMessages();

                expectRefusedAutomatic(world, logId, jobId);
                expect(logRow(world, logId)["attempts"]).toBe(2);
            });
        });
    });

    describe("a change that happens after the first check is caught at each later place", () => {
        it("the automatic boundary: no retry row, the source log fails with the reason and is not due again", async () => {
            const world = newWorld();
            const { jobId, logId } = await firstSendFails(world);
            jest.setSystemTime(RETRY_AT);
            const boundary = world.f.activation.runAutomaticRetryIfEnabled.bind(world.f.activation);
            const spy = jest.spyOn(world.f.activation, "runAutomaticRetryIfEnabled").mockImplementation(async (...args) => {
                addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
                return boundary(...args);
            });

            await world.retryScheduler.retryFailedMessages();

            expect(spy).toHaveBeenCalledTimes(1);
            expectRefusedAutomatic(world, logId, jobId);
            await expectNothingMoreDue(world);
        });

        it("the manual path: the code-only conflict and no retry row (the change is made when the quiet-hours admission opens)", async () => {
            const world = newWorld();
            const { logId } = await firstSendFails(world);
            jest.setSystemTime(RETRY_AT);
            const admission = world.f.quiet.runAdmission.bind(world.f.quiet);
            let changed = false;
            const spy = jest.spyOn(world.f.quiet, "runAdmission").mockImplementation((async (...args: Parameters<typeof admission>) => {
                if (!changed) { changed = true; addSubmittedDay(world.tables, caseUuid(1), "2026-12-10"); }
                return admission(...args);
            }) as never);
            const before = structuredClone(world.tables["message_log"]);

            await expectConflict(world.retry.retryById(REMINDER_BRANCH_ID, logId));

            expect(spy).toHaveBeenCalled();
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toEqual(before);
            expect(world.tables["message_log"]).toHaveLength(1);
        });

        /** Wraps the retry-row start so that the change is made right after the retry row exists. */
        function changeAfterRetryStarted(world: World) {
            const start = world.f.logs.startRetryAttempt.bind(world.f.logs);
            return jest.spyOn(world.f.logs, "startRetryAttempt").mockImplementation((async (...args: Parameters<typeof start>) => {
                const result = await start(...args);
                addSubmittedDay(world.tables, caseUuid(1), "2026-12-10");
                return result;
            }) as never);
        }

        it("the admission of an automatic retry: the retry row is superseded with the reason, the provider is not called", async () => {
            const world = newWorld();
            const { jobId, logId } = await firstSendFails(world);
            jest.setSystemTime(RETRY_AT);
            const spy = changeAfterRetryStarted(world);

            await world.retryScheduler.retryFailedMessages();

            expect(spy).toHaveBeenCalledTimes(1);
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(logRow(world, logId)).toMatchObject({ status: "failed", nextRetryAt: null });
            expect(world.tables["message_log"]![1]).toMatchObject({ status: "failed", errorMessage: REASON, nextRetryAt: null });
            expect(jobRow(world, jobId)["status"]).toBe("failed");
            await expectNothingMoreDue(world);
        });

        it("the admission of a manual retry: the retry row is superseded with the reason, the provider is not called", async () => {
            const world = newWorld();
            const { logId } = await firstSendFails(world);
            jest.setSystemTime(RETRY_AT);
            const spy = changeAfterRetryStarted(world);

            const result = await world.retry.retryById(REMINDER_BRANCH_ID, logId);

            expect(spy).toHaveBeenCalledTimes(1);
            expect(result).toMatchObject({ status: "failed", errorMessage: REASON });
            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(world.tables["message_log"]![1]).toMatchObject({ status: "failed", errorMessage: REASON, nextRetryAt: null });
        });
    });

    describe("every other log goes through as before, with the registry present", () => {
        it("an ordinary log is retried and sent", async () => {
            const world = newWorld();
            Object.assign(world.tables["client"]![0]!, { smsAutomationEnabled: true, phone: "01000000011" });
            const rule: Row = { id: randomUUID(), branchId: null, isActive: true, deletedAt: null, templateKey: "INFO",
                eventType: "SERVICE_START", groupId: null, targetClientStatus: "all", retryOnFailure: true };
            world.tables["message_trigger_rule"]!.push(rule);
            const job = await world.f.jobs.create(MessageTriggerJobEntity.create({
                branchId: REMINDER_BRANCH_ID, ruleId: rule["id"] as string, clientId: 10, templateKey: MessageTriggerTemplateKey.INFO,
                dedupeKey: "ordinary:retry", scheduledFor: new Date(), recipientType: MessageTriggerRecipientType.CLIENT,
                recipientPhone: "01000000011",
                payload: { memberId: "", recipientName: "synthetic", recipientPhone: "01000000011", messageBody: "ordinary body", templateVariables: {} },
            }));
            const source = await world.f.logs.save(failedFirstAttempt({ jobId: job.id, templateKey: "info_sms" }));
            source.nextRetryAt = FIRST_RETRY_DUE;
            await world.f.logs.update(source);
            jest.setSystemTime(RETRY_AT);

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).toHaveBeenCalledTimes(1);
            expect(sentTexts(world)).toEqual(["stored body"]);
            expect(world.tables["message_log"]).toHaveLength(2);
            expect(world.tables["message_log"]![1]).toMatchObject({ status: "sent", templateKey: "info_sms" });
        });

        it("a caregiver-link log that is not allowed to retry ends as before: not due again, nothing sent, no new row", async () => {
            const world = newWorld();
            const rule: Row = { id: randomUUID(), branchId: null, isActive: true, deletedAt: null, templateKey: "SERVICE_RECORD_LINK",
                eventType: "SERVICE_START", groupId: null, targetClientStatus: "all", retryOnFailure: true };
            world.tables["message_trigger_rule"]!.push(rule);
            const job = await world.f.jobs.create(MessageTriggerJobEntity.create({
                branchId: REMINDER_BRANCH_ID, ruleId: rule["id"] as string, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                dedupeKey: "link:retry", scheduledFor: new Date(), recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                recipientPhone: "01012345678",
                payload: { memberId: "", recipientName: "이관리", recipientPhone: "01012345678", messageBody: "link body", templateVariables: {} },
            }));
            const source = await world.f.logs.save(failedFirstAttempt({ jobId: job.id, templateKey: "service_record_link_sms" }));
            Object.assign(source, { clientId: null, nextRetryAt: FIRST_RETRY_DUE });
            await world.f.logs.update(source);
            jest.setSystemTime(RETRY_AT);

            await world.retryScheduler.retryFailedMessages();

            expect(world.sent).not.toHaveBeenCalled();
            expect(world.tables["message_log"]).toHaveLength(1);
            expect(world.tables["message_log"]![0]).toMatchObject({ status: "failed", nextRetryAt: null, errorMessage: "일시 오류" });
        });
    });
});
