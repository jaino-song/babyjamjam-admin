import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { getPrismaErrorCode, isTransientPrismaConnectivityError } from "infrastructure/database/prisma-error.utils";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { ClientTerminationSettleService } from "./client-termination-settle.service";
import { SchedulerExecutionGuard } from "./scheduler-execution.guard";
import { SchedulerLeaseService } from "./scheduler-lease.service";

const MAX_RUN_MS = 10 * 60 * 1000;
const DB_COOLDOWN_MS = 5 * 60 * 1000;

@Injectable()
export class ClientTerminationSettleSchedulerService {
    private readonly logger = new Logger(ClientTerminationSettleSchedulerService.name);
    private readonly executionGuard = new SchedulerExecutionGuard({
        logger: this.logger,
        runningWarning: "[Client Termination Settle] Previous run is still active; skipping tick",
        staleRunError: "[Client Termination Settle] Previous run exceeded the max runtime",
        cooldownWarning: "[Client Termination Settle] Database connectivity issue detected",
        maxRunMs: MAX_RUN_MS,
        cooldownMs: DB_COOLDOWN_MS,
    });

    constructor(
        private readonly settleService: ClientTerminationSettleService,
        private readonly schedulerLease: SchedulerLeaseService,
    ) {}

    @Cron("* * * * *", { timeZone: "Asia/Seoul" })
    async settleDueTerminations(): Promise<void> {
        if (!this.schedulerLease.holdsLease()) return;
        const runToken = this.executionGuard.tryStart();
        if (!runToken) return;

        try {
            const counts = await this.settleService.settleDue(new Date());
            if (Object.values(counts).some((count) => count > 0)) {
                this.logger.log(`[Client Termination Settle] ${JSON.stringify(counts)}`);
            }
        } catch (error) {
            try {
                captureBackendError(error, { handled: true, operation: "client-termination-settle-scheduler:tick" });
            } catch {
                this.logger.error("[Client Termination Settle] Failed to report scheduler error");
            }
            if (isTransientPrismaConnectivityError(error)) {
                this.executionGuard.enterCooldown(getPrismaErrorCode(error) ?? "transient Prisma connectivity failure");
                return;
            }
            this.logger.error("[Client Termination Settle] Run failed");
        } finally {
            this.executionGuard.finish(runToken);
        }
    }
}
