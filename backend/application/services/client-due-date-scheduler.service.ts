import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { PrismaService } from "infrastructure/database/prisma.service";
import { computeServiceStatus } from "domain/value-objects/service-status.vo";
import { ClientAutomationSourceChangedError, MessageTriggerService } from "./message-trigger.service";
import { MessageAutomationIntentService } from "./message-automation-intent.service";
import { SchedulerExecutionGuard } from "./scheduler-execution.guard";
import { SchedulerLeaseService } from "./scheduler-lease.service";
import { ServiceRecordLifecycleService } from "./service-record-lifecycle.service";
import {
    isTransientPrismaConnectivityError,
    summarizePrismaError,
} from "infrastructure/database/prisma-error.utils";

const KOREA_TIME_ZONE = "Asia/Seoul";
const START_DATE_COPY_LEAD_DAYS = 7;
const MAX_RUN_MS = 5 * 60 * 1000;
const DB_COOLDOWN_MS = 5 * 60 * 1000;

const KST_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
    timeZone: KOREA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});

@Injectable()
export class ClientDueDateSchedulerService {
    private readonly logger = new Logger(ClientDueDateSchedulerService.name);
    private readonly executionGuard = new SchedulerExecutionGuard({
        logger: this.logger,
        runningWarning: "[Client Due Date] Previous due-date sync is still running; skipping tick",
        staleRunError: "[Client Due Date] Previous due-date sync exceeded the max runtime",
        cooldownWarning: "[Client Due Date] Database connectivity issue detected during due-date sync",
        maxRunMs: MAX_RUN_MS,
        cooldownMs: DB_COOLDOWN_MS,
    });

    constructor(
        private readonly prisma: PrismaService,
        private readonly schedulerLease: SchedulerLeaseService,
        @Optional() private readonly triggerService?: MessageTriggerService,
        @Optional() private readonly serviceRecordLifecycleService?: ServiceRecordLifecycleService,
        @Optional() private readonly messageAutomationIntentService?: MessageAutomationIntentService,
    ) {}

    @Cron("0 * * * *", { timeZone: KOREA_TIME_ZONE })
    async syncUpcomingDueDatesToStartDates(): Promise<void> {
        if (!this.schedulerLease.holdsLease()) {
            return;
        }

        const runToken = this.executionGuard.tryStart();
        if (!runToken) {
            return;
        }

        try {
            const count = await this.copyUpcomingDueDatesToStartDates();
            if (count > 0) {
                this.logger.log(`[Client Due Date] Copied dueDate to startDate for ${count} clients`);
            }
        } catch (error) {
            try {
                captureBackendError(error instanceof Error ? error : new Error("Client due date scheduler tick failed"), {
                    handled: true,
                    operation: "client-due-date-scheduler:tick",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            if (isTransientPrismaConnectivityError(error)) {
                this.executionGuard.enterCooldown(summarizePrismaError(error));
                return;
            }

            this.logger.error(
                "[Client Due Date] Failed to copy dueDate to startDate",
                error instanceof Error ? error.stack : String(error),
            );
        } finally {
            this.executionGuard.finish(runToken);
        }
    }

    async copyUpcomingDueDatesToStartDates(referenceDate = new Date()): Promise<number> {
        const kstToday = this.getKstDateOnly(referenceDate, 0);
        const upcomingDueDate = this.getKstDateOnly(referenceDate, START_DATE_COPY_LEAD_DAYS);
        const candidates = await this.prisma.client.findMany({
            where: {
                deletedAt: null,
                dueDate: {
                    gte: kstToday,
                    lte: upcomingDueDate,
                },
                startDate: null,
            },
            select: {
                id: true, branchId: true, dueDate: true,
                serviceStatus: true, endDate: true, bookingConfirmedAt: true,
            },
        });

        let updatedCount = 0;
        for (const client of candidates) {
            if (!this.schedulerLease.holdsLease()) {
                this.logger.warn(
                    `[Client Due Date] scheduler lease lost mid-run; stopping after ${updatedCount} clients`,
                );
                break;
            }
            // The lifecycle sync reads the branch calendar through the root
            // client, so it is resolved before the owning transaction takes a
            // connection. The transaction is about to set startDate to dueDate.
            const calendar = await this.serviceRecordLifecycleService
                ?.resolveCalendarBeforeTransaction(client.id, { startDate: client.dueDate });
            // 날짜와 상태를 함께 CAS한다. 사전 조회 이후 수동 상태나 예약·종료일이
            // 바뀌었다면 건너뛰고 다음 실행에서 새 입력으로 다시 계산한다.
            const statusInputs = {
                serviceStatus: client.serviceStatus,
                endDate: client.endDate,
                bookingConfirmedAt: client.bookingConfirmedAt,
            };
            const dateAndStatus = {
                startDate: client.dueDate,
                serviceStatus: computeServiceStatus(
                    client.serviceStatus,
                    client.dueDate,
                    client.endDate,
                    client.bookingConfirmedAt,
                    referenceDate,
                ),
            };
            const result = this.serviceRecordLifecycleService || this.messageAutomationIntentService
                ? await this.prisma.$transaction(async (tx) => {
                    const updated = await tx.client.updateMany({
                        where: {
                            id: client.id,
                            dueDate: client.dueDate,
                            startDate: null,
                            ...statusInputs,
                        },
                        data: dateAndStatus,
                    });
                    if (updated.count > 0) {
                        if (this.serviceRecordLifecycleService) {
                            await this.serviceRecordLifecycleService.ensureAllForClient(client.id, tx, calendar);
                        }
                        if (this.messageAutomationIntentService && client.branchId && client.dueDate) {
                            await this.messageAutomationIntentService.persistClientIntent(tx, {
                                branchId: client.branchId,
                                clientId: client.id,
                                includePast: false,
                                suppressGreeting: false,
                                intentAt: client.dueDate,
                            });
                        }
                    }
                    return updated;
                })
                : await this.prisma.client.updateMany({
                    where: {
                        id: client.id,
                        dueDate: client.dueDate,
                        startDate: null,
                        ...statusInputs,
                    },
                    data: dateAndStatus,
                });

            if (result.count === 0) {
                continue;
            }

            updatedCount += result.count;
            if (client.branchId) {
                await this.syncTriggerRules(client.branchId, client.id);
            }
        }

        return updatedCount;
    }

    private async syncTriggerRules(branchId: string, clientId: number): Promise<void> {
        if (!this.triggerService && !this.messageAutomationIntentService) {
            return;
        }

        try {
            if (this.messageAutomationIntentService) {
                await this.messageAutomationIntentService.fulfillClientIntent({
                    branchId,
                    clientId,
                    includePast: false,
                    suppressGreeting: false,
                });
                return;
            }
            await this.triggerService!.syncClientRulesForClient(branchId, clientId, false);
        } catch (error) {
            if (error instanceof ClientAutomationSourceChangedError) {
                this.logger.warn(`[Client Due Date] ${error.message}`);
                return;
            }
            try {
                captureBackendError(error instanceof Error ? error : new Error("Client due date scheduler sync rules failed"), {
                    handled: true,
                    operation: "client-due-date-scheduler:sync-rules",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            this.logger.error(
                `[Client Due Date] Failed to sync trigger rules for client ${clientId}`,
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    private getKstDateOnly(referenceDate: Date, offsetDays: number): Date {
        const parts = new Map(
            KST_DATE_FORMATTER.formatToParts(referenceDate).map((part) => [part.type, part.value]),
        );
        const year = Number(parts.get("year"));
        const month = Number(parts.get("month"));
        const day = Number(parts.get("day"));
        const date = new Date(Date.UTC(year, month - 1, day));
        date.setUTCDate(date.getUTCDate() + offsetDays);
        return date;
    }
}
