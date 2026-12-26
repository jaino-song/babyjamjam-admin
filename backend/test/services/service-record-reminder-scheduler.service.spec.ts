import { Logger } from "@nestjs/common";
import { ServiceRecordReminderSchedulerService } from "application/services/service-record-reminder-scheduler.service";
import * as sentry from "infrastructure/observability/service-record-sentry";

function setup(holdsLease = true) {
    const order: string[] = [];
    const rules = { ensureRules: jest.fn(async () => { order.push("ensureRules"); }) };
    const reminders = { run: jest.fn(async () => { order.push("run"); return { today: "2026-12-10", created: 2, alreadyExisted: 0, errors: [] }; }) };
    const lease = { holdsLease: jest.fn(() => holdsLease) };
    const scheduler = new ServiceRecordReminderSchedulerService(rules as never, reminders as never, lease as never);
    return { scheduler, rules, reminders, lease, order };
}

describe("ServiceRecordReminderSchedulerService", () => {
    beforeEach(() => {
        jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    it("does nothing without the scheduler lease", async () => {
        const { scheduler, rules, reminders } = setup(false);

        await scheduler.createDueReminders();

        expect(rules.ensureRules).not.toHaveBeenCalled();
        expect(reminders.run).not.toHaveBeenCalled();
    });

    it("ensures the rule rows and then runs the reminders", async () => {
        const { scheduler, order } = setup();

        await scheduler.createDueReminders();

        expect(order).toEqual(["ensureRules", "run"]);
    });

    it("reports an error and does not throw out of the cron", async () => {
        const { scheduler, reminders } = setup();
        const failure = new Error("database down");
        reminders.run.mockRejectedValueOnce(failure);
        const capture = jest.spyOn(sentry, "captureBackendError").mockImplementation(() => undefined);

        await expect(scheduler.createDueReminders()).resolves.toBeUndefined();

        expect(capture).toHaveBeenCalledWith(failure, { handled: true, operation: "service-record-reminder:schedule" });
    });

    it("does not run the reminders when the rule rows could not be ensured, and still does not throw", async () => {
        const { scheduler, rules, reminders } = setup();
        rules.ensureRules.mockRejectedValueOnce(new Error("lock timeout"));
        jest.spyOn(sentry, "captureBackendError").mockImplementation(() => undefined);

        await expect(scheduler.createDueReminders()).resolves.toBeUndefined();

        expect(reminders.run).not.toHaveBeenCalled();
    });

    it("keeps going when reporting itself fails", async () => {
        const { scheduler, reminders } = setup();
        reminders.run.mockRejectedValueOnce(new Error("boom"));
        jest.spyOn(sentry, "captureBackendError").mockImplementation(() => { throw new Error("sentry down"); });

        await expect(scheduler.createDueReminders()).resolves.toBeUndefined();
    });

    it("is scheduled every ten minutes from 09:00 to 11:50 Korea time", () => {
        const metadata = Reflect.getMetadataKeys(ServiceRecordReminderSchedulerService.prototype.createDueReminders)
            .map((key) => Reflect.getMetadata(key, ServiceRecordReminderSchedulerService.prototype.createDueReminders));
        expect(JSON.stringify(metadata)).toContain("*/10 9-11 * * *");
        expect(JSON.stringify(metadata)).toContain("Asia/Seoul");
    });
});
