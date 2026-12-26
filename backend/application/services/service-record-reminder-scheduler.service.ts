import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { SchedulerLeaseService } from "./scheduler-lease.service";
import { ServiceRecordReminderRuleService } from "./service-record-reminder-rule.service";
import { ServiceRecordReminderService } from "./service-record-reminder.service";

/**
 * Starts the caregiver reminder run. It runs every ten minutes from 09:00 to 11:50 Korea time, not
 * once: a run that failed or a deploy during the 09:00 window is picked up by the next tick, and a
 * job that already exists for a key is never created again, so extra ticks are harmless.
 */
@Injectable()
export class ServiceRecordReminderSchedulerService {
    private readonly logger = new Logger(ServiceRecordReminderSchedulerService.name);

    constructor(
        private readonly rules: ServiceRecordReminderRuleService,
        private readonly reminders: ServiceRecordReminderService,
        private readonly schedulerLease: SchedulerLeaseService,
    ) {}

    @Cron("*/10 9-11 * * *", { timeZone: "Asia/Seoul" })
    async createDueReminders(): Promise<void> {
        if (!this.schedulerLease.holdsLease()) return;
        try {
            await this.rules.ensureRules();
            const result = await this.reminders.run();
            if (result.created > 0) {
                this.logger.log(`[Service Record Reminder] Created ${result.created} reminder jobs for ${result.today}`);
            }
        } catch (error) {
            this.reportFailure(error);
        }
    }

    private reportFailure(error: unknown): void {
        try {
            captureBackendError(error instanceof Error ? error : new Error("Service record reminder run failed"), {
                handled: true,
                operation: "service-record-reminder:schedule",
            });
        } catch {
            // Reporting must not interrupt background processing.
        }
        this.logger.error("[Service Record Reminder] Run failed", error instanceof Error ? error.stack : String(error));
    }
}
