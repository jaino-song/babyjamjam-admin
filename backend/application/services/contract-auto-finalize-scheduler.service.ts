import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { TERMINAL_STATUS_CODES } from "domain/constants/eformsign-doc-status.constants";
import { DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG } from "domain/entities/system-setting.entity";
import {
    EFORMSIGN_DOC_REPOSITORY,
    IEformsignDocRepository,
    ReviewStageContract,
} from "domain/repositories/eformsign-doc.repository.interface";
import { isoDateInKorea } from "domain/utils/business-days";
import { normalizeEformsignStatusCode } from "domain/utils/eformsign-status-code";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import {
    isTransientPrismaConnectivityError,
    summarizePrismaError,
} from "infrastructure/database/prisma-error.utils";
import { EformsignDocumentJobService } from "application/services/eformsign-document-job.service";
import { NotificationService } from "application/services/notification.service";
import { SystemSettingService } from "application/services/system-setting.service";
import { SchedulerExecutionGuard } from "./scheduler-execution.guard";
import { SchedulerLeaseService } from "./scheduler-lease.service";
import {
    CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS,
    evaluateAutoFinalize,
    resolveAutoFinalizeEndDate,
    isValidIsoDate,
} from "./contract-auto-finalize.policy";

export const CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE = "contract-auto-finalize-failed";
export const CONTRACT_AUTO_FINALIZE_CRON = "0 17 * * *";
export const CONTRACT_AUTO_FINALIZE_TIME_ZONE = "Asia/Seoul";
/** Owner decision 2026-12-30: contracts that ended before this date stay manual. */
export const CONTRACT_AUTO_FINALIZE_PRODUCTION_SINCE = "2026-12-26";

// Queue production is fast and documents run strictly serially, so the run
// budget still leaves room for a large same-day backlog without overlapping ticks.
const MAX_RUN_MS = 30 * 60 * 1000;
const DB_COOLDOWN_MS = 5 * 60 * 1000;

type NotificationTarget = Pick<ReviewStageContract, "documentId" | "branchId" | "customerName">;

/**
 * Daily producer for maternity contracts waiting at the provider review request
 * (070) or provider confirm step (060): at 17:00 KST on the contract's stored end date, enqueue the worker's
 * "검토 완료 확인" job with that end date prefilled. Missed runs catch up on a
 * later day. The existing document attempt counter remains the terminal
 * provider-failure budget; queue
 * retries and queue infrastructure failures do not consume it.
 * Contracts flagged expired are left for manual handling.
 */
@Injectable()
export class ContractAutoFinalizeSchedulerService {
    private readonly logger = new Logger(ContractAutoFinalizeSchedulerService.name);
    private readonly executionGuard = new SchedulerExecutionGuard({
        logger: this.logger,
        runningWarning: "[Contract Auto Finalize] Previous run is still active; skipping tick",
        staleRunError: "[Contract Auto Finalize] Previous run exceeded the max runtime",
        cooldownWarning: "[Contract Auto Finalize] Database connectivity issue detected",
        maxRunMs: MAX_RUN_MS,
        cooldownMs: DB_COOLDOWN_MS,
    });

    constructor(
        private readonly configService: ConfigService,
        @Inject(EFORMSIGN_DOC_REPOSITORY)
        private readonly eformsignDocRepository: IEformsignDocRepository,
        private readonly documentJobService: EformsignDocumentJobService,
        private readonly notificationService: NotificationService,
        private readonly schedulerLease: SchedulerLeaseService,
        private readonly systemSettingService?: SystemSettingService,
    ) {}

    @Cron(CONTRACT_AUTO_FINALIZE_CRON, { timeZone: CONTRACT_AUTO_FINALIZE_TIME_ZONE })
    async autoFinalizeDueContracts(): Promise<void> {
        if (!this.schedulerLease.holdsLease()) {
            return;
        }

        if (this.configService.get<string>("CONTRACT_AUTO_FINALIZE_ENABLED") !== "true") {
            return;
        }
        if (
            this.configService
                .get<string>("EFORMSIGN_DOCUMENT_JOBS_ACCEPTING_ENABLED")
                ?.trim()
                .toLowerCase() !== "true"
        ) {
            return;
        }
        const sinceDate = this.readSinceDate();
        if (!isValidIsoDate(sinceDate)) {
            // The activation date is the backlog fence. Running without it would
            // finalize every contract that ended before the feature existed.
            this.logger.error(
                "[Contract Auto Finalize] CONTRACT_AUTO_FINALIZE_SINCE is missing or not YYYY-MM-DD; refusing to run",
            );
            try {
                captureBackendError(new Error("Contract auto finalize activation date is invalid"), {
                    handled: true,
                    operation: "contract-auto-finalize:config",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            return;
        }
        const runToken = this.executionGuard.tryStart();
        if (!runToken) return;

        try {
            await this.processDueContracts(sinceDate);
        } catch (error) {
            try {
                captureBackendError(error instanceof Error ? error : new Error("Contract auto finalize scheduler tick failed"), {
                    handled: true,
                    operation: "contract-auto-finalize-scheduler:tick",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            if (isTransientPrismaConnectivityError(error)) {
                this.executionGuard.enterCooldown(summarizePrismaError(error));
                return;
            }
            this.logger.error(
                "[Contract Auto Finalize] Run failed",
                error instanceof Error ? error.stack : String(error),
            );
        } finally {
            this.executionGuard.finish(runToken);
        }
    }

    /**
     * CONTRACT_AUTO_FINALIZE_SINCE, or the owner's date when it is unset or blank under
     * NODE_ENV=production. A deploy does not ship the LightNode host's env file, so the
     * image carries the default. A malformed value is returned as is and still refuses.
     */
    private readSinceDate(): string | undefined {
        const configured = this.configService.get<string>("CONTRACT_AUTO_FINALIZE_SINCE");
        if (configured?.trim()) return configured;
        return this.configService.get<string>("NODE_ENV") === "production"
            ? CONTRACT_AUTO_FINALIZE_PRODUCTION_SINCE
            : configured;
    }

    /**
     * The end date tonight's run would complete this contract with, or null when it would
     * not take the contract. A nightly job asks before its first send, because the date it
     * was queued with can be out of date.
     */
    async findDueEndDate(documentId: string): Promise<string | null> {
        const sinceDate = this.readSinceDate();
        if (!isValidIsoDate(sinceDate)) return null;
        const [contract] = await this.eformsignDocRepository.findReviewStageContracts(documentId);
        if (!contract) return null;
        const config = contract.branchId ? await this.readBranchConfig(contract.branchId) : undefined;
        if (config?.enabled === false) return null;
        const verdict = evaluateAutoFinalize(contract, {
            sinceDate,
            todayKst: isoDateInKorea(),
            graceDays: config?.graceDays,
            maxAttempts: config?.maxAttempts,
        });
        return verdict.eligible ? resolveAutoFinalizeEndDate(contract) : null;
    }

    private async readBranchConfig(branchId: string) {
        return this.systemSettingService
            ? this.systemSettingService.getContractAutoFinalizeConfig(branchId)
            : DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG;
    }

    private async processDueContracts(sinceDate: string): Promise<void> {
        const todayKst = isoDateInKorea();
        const contracts = await this.eformsignDocRepository.findReviewStageContracts();
        const branchIds = [...new Set(contracts.map((contract) => contract.branchId).filter((id): id is string => Boolean(id)))];
        const configs = new Map(await Promise.all(branchIds.map(async (branchId) => [
            branchId,
            await this.readBranchConfig(branchId),
        ] as const)));

        const due: ReviewStageContract[] = [];
        let expiredCount = 0;
        let recordIncompleteCount = 0;
        for (const contract of contracts) {
            const config = contract.branchId ? configs.get(contract.branchId) : undefined;
            if (config?.enabled === false) {
                this.logger.debug(`[Contract Auto Finalize] Skipping ${contract.documentId}: branch auto-finalize disabled`);
                continue;
            }
            const verdict = evaluateAutoFinalize(contract, {
                sinceDate,
                todayKst,
                graceDays: config?.graceDays,
                maxAttempts: config?.maxAttempts,
            });
            if (verdict.eligible) {
                due.push(contract);
            } else if (verdict.reason === "expired") {
                expiredCount += 1;
            } else if (verdict.reason === "client-record-incomplete") {
                recordIncompleteCount += 1;
                this.logger.debug(
                    `[Contract Auto Finalize] Skipping ${contract.documentId}: client service record is not complete; will be evaluated again next run`,
                );
            } else if (verdict.reason === "no-end-date") {
                this.logger.warn(
                    `[Contract Auto Finalize] ${contract.documentId} has no recoverable contract end date; leaving for manual handling`,
                );
            }
        }
        if (expiredCount > 0) {
            this.logger.log(
                `[Contract Auto Finalize] ${expiredCount} contract(s) skipped: step deadline expired on eformsign; left for manual handling`,
            );
        }
        if (recordIncompleteCount > 0) {
            this.logger.log(
                `[Contract Auto Finalize] ${recordIncompleteCount} contract(s) held: client service record is not complete`,
            );
        }
        if (due.length === 0) return;

        this.logger.log(
            `[Contract Auto Finalize] ${due.length} contract(s) due (today ${todayKst}, since ${sinceDate})`,
        );

        // Strictly serial: a queue failure on one document must not stop the rest.
        let processedCount = 0;
        for (const contract of due) {
            if (!this.schedulerLease.holdsLease()) {
                this.logger.warn(
                    `[Contract Auto Finalize] scheduler lease lost mid-run; stopping after ${processedCount} items`,
                );
                break;
            }
            await this.enqueueFinalization(contract, todayKst);
            processedCount += 1;
        }
    }

    private async enqueueFinalization(
        contract: ReviewStageContract,
        todayKst: string,
    ): Promise<void> {
        const { documentId, branchId } = contract;
        if (!branchId) {
            this.logger.warn(
                `[Contract Auto Finalize] ${documentId} is eligible but has no authoritative branch; refusing to enqueue`,
            );
            return;
        }

        const endDate = resolveAutoFinalizeEndDate(contract);
        const requestKey = `auto_finalize:${documentId}:${todayKst}`;
        try {
            const result = await this.documentJobService.enqueueFinalizeDocument({
                branchId,
                requestKey,
                documentId,
                prefillEndDate: endDate ?? undefined,
                source: "auto_finalize",
                createdByUserId: null,
            });
            if (result.existing) {
                this.logger.log(
                    `[Contract Auto Finalize] Reused existing job ${result.job.id} for ${documentId} (status ${result.job.status})`,
                );
                return;
            }
            this.logger.log(
                `[Contract Auto Finalize] Enqueued ${documentId} (end date ${endDate}, request ${requestKey})`,
            );
        } catch (error) {
            try {
                captureBackendError(error instanceof Error ? error : new Error("Contract auto finalize scheduler enqueue failed"), {
                    handled: true,
                    operation: "contract-auto-finalize-scheduler:enqueue",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            // Queue infrastructure failure is not a provider terminal outcome:
            // leave the document's attempt budget untouched for the next tick.
            this.logger.error(
                `[Contract Auto Finalize] Failed to enqueue ${documentId}`,
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    private async resolveNotificationTarget(
        documentId: string,
    ): Promise<(NotificationTarget & { branchId: string }) | null> {
        const row = await this.eformsignDocRepository.findByDocumentIdUnscoped(documentId);
        if (!row) {
            this.logger.warn(`[Contract Auto Finalize] ${documentId} row was not found; cannot notify`);
            return null;
        }
        const { document, branchId } = row;
        const status = normalizeEformsignStatusCode(document.statusType);
        // A contract at 062 can still proceed to provider review.
        if (document.voidedAt || (status !== "062" && TERMINAL_STATUS_CODES.has(status))) return null;
        const metadata = await this.eformsignDocRepository.findCompletionHealMetadata(documentId);
        if (metadata?.permanentPurgeRequestedAt) return null;
        if (branchId === null) {
            this.logger.warn(`[Contract Auto Finalize] ${documentId} has no branch; cannot notify`);
            return null;
        }
        const recipientName = document.stepRecipientName.trim();
        const customerName = document.customerName?.trim()
            || (recipientName && recipientName !== "수신자" ? recipientName : null);
        return { documentId, branchId, customerName };
    }

    private async notifyExhausted(
        contract: NotificationTarget,
        reason: string,
        maxAttempts = CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS,
    ): Promise<void> {
        const { documentId, branchId } = contract;
        if (!branchId) {
            this.logger.warn(
                `[Contract Auto Finalize] ${documentId} exhausted its retries but has no branch; cannot notify`,
            );
            return;
        }
        const customerLabel = contract.customerName ?? "고객 미확인";
        // A refused end date is the same on every attempt; say what to fix, not only a code.
        const body = reason === "END_DATE_BEFORE_CONTRACT_START"
            ? `${customerLabel}님의 계약서 자동 검토 완료가 ${maxAttempts}회 모두 실패했어요. 종료일이 계약서에 적힌 시작일보다 빨라서 완료 처리하지 않았어요. 종료일을 확인해 주세요. (${reason})`
            : `${customerLabel}님의 계약서 자동 검토 완료가 ${maxAttempts}회 모두 실패했어요. 수동 확인이 필요합니다. (${reason})`;
        await this.sendFailureNotification(documentId, branchId, body);
    }

    private async sendFailureNotification(documentId: string, branchId: string, body: string): Promise<void> {
        try {
            await this.notificationService.sendToBranchUsers(
                branchId,
                "계약서 자동 완료 실패",
                body,
                {
                    type: CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE,
                    documentId,
                    url: `/contracts?documentId=${encodeURIComponent(documentId)}`,
                },
                { dedupe: { type: CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE, documentId } },
            );
        } catch (error) {
            this.reportNotificationError(
                error,
                `[Contract Auto Finalize] Failed to notify branch ${branchId} about ${documentId}`,
            );
        }
    }

    private reportNotificationError(error: unknown, message: string): void {
        try {
            captureBackendError(error instanceof Error ? error : new Error("Contract auto finalize scheduler notify failed"), {
                handled: true,
                operation: "contract-auto-finalize-scheduler:notify",
            });
        } catch {
            // Reporting must not interrupt background processing.
        }
        this.logger.error(message, error instanceof Error ? error.stack : String(error));
    }

    async recordTerminalFailure(
        documentId: string,
        reason: string,
        attempts: number | null,
    ): Promise<void> {
        if (attempts === null) return;
        try {
            const target = await this.resolveNotificationTarget(documentId);
            if (!target) return;
            const config = this.systemSettingService
                ? await this.systemSettingService.getContractAutoFinalizeConfig(target.branchId)
                : undefined;
            const maxAttempts = config?.maxAttempts ?? CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS;
            if (attempts < maxAttempts) return;
            await this.notifyExhausted(target, reason, maxAttempts);
        } catch (error) {
            this.reportNotificationError(
                error,
                `[Contract Auto Finalize] Failed to prepare exhaustion notification for ${documentId}`,
            );
        }
    }

    async recordParked(documentId: string, reason: string): Promise<void> {
        try {
            const target = await this.resolveNotificationTarget(documentId);
            if (!target) return;
            const customerLabel = target.customerName ?? "고객 미확인";
            await this.sendFailureNotification(
                documentId,
                target.branchId,
                `${customerLabel}님의 계약서 자동 검토 완료를 끝내지 못했어요. 자동으로 다시 시도하지 않으니 수동 확인이 필요합니다. (${reason})`,
            );
        } catch (error) {
            this.reportNotificationError(
                error,
                `[Contract Auto Finalize] Failed to prepare manual review notification for ${documentId}`,
            );
        }
    }
}
