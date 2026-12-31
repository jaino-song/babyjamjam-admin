import { enqueueContractEndDateSync } from "infrastructure/database/utils/enqueue-contract-end-date-sync";
import { HttpException, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import { buildTerminationSnapshot, compareTerminationSnapshot } from "application/policies/client-termination-snapshot.policy";
import {
    planTerminationSettlement,
    type CaseSettlementResult,
    type TerminationSettlementPlan,
} from "application/policies/client-termination-settlement.policy";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { codeOnlyProblemException } from "application/utils/problem-bodies";
import { applySessionCut, type SessionCutFields } from "domain/services/client-session-cut";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { getPrismaErrorCode, isTransientPrismaConnectivityError } from "infrastructure/database/prisma-error.utils";
import {
    appendTerminationResolutionMarker,
    readLatestTerminationState,
    readOpenTerminationMarkers,
    readTerminationSnapshotSource,
    type TerminationRequestedMarker,
    type TerminationScope,
} from "infrastructure/database/utils/client-termination-latch";
import { ClientTerminationSettleStore, type DueTerminationClient } from "infrastructure/database/utils/client-termination-settle.store";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { closeScheduleAllocation } from "./client-allocation.service";
import { recordContractInfoChangeInTransaction } from "./client-contract-info-change";
import { ClientEndDateChangeService } from "./client-end-date-change.service";
import { ClientNoteService } from "./client-note.service";
import { HolidayCalendarService } from "./holiday-calendar.service";
import { MessageAutomationBranchLockService } from "./message-automation-branch-lock.service";
import { ServiceRecordEndDateChangeService } from "./service-record-end-date-change.service";
import { ServiceRecordLifecycleService } from "./service-record-lifecycle.service";
import { ServiceRecordLinkService } from "./service-record-link.service";

const RETRY_ALERT_AGE_MS = 60 * 60_000;
const FAILURE_BACKOFF_MS = 15 * 60_000;
const DUE_CLIENT_LIMIT = 100;

const settlementFields = {
    endDate: true, duration: true, fullPrice: true, grant: true, actualPrice: true,
    originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
} as const;
const lockedClientFields = {
    ...settlementFields, serviceStatus: true, deletedAt: true,
    name: true, phone: true, address: true, birthday: true, startDate: true,
} as const;

type SettlementBasis = Exclude<TerminationSettlementPlan["outcome"], "RETRY_FINALIZING">;
type SkipReason = "client_deleted" | "client_not_terminated" | "edited_after_press" | "superseded";
type SettlementClientPayload = Pick<SessionCutFields, keyof SessionCutFields> & { endDate: string | null };

export type TerminationSettledBeforePayload = { client: SettlementClientPayload };
export type TerminationSettledAfterPayload = Omit<TerminationSettlementPlan, "outcome"> & {
    basis: SettlementBasis;
    client: SettlementClientPayload;
};

export type SettleClientOutcome =
    | { kind: "none" | "waiting" | "retry_finalizing" }
    | { kind: "skipped"; reason: SkipReason }
    | { kind: "settled"; basis: SettlementBasis };

type SettleTransactionResult = { outcome: SettleClientOutcome; closedScheduleIds?: number[] };

function settlementClientPayload(row: SessionCutFields & { endDate: Date | null }): SettlementClientPayload {
    return {
        endDate: row.endDate?.toISOString().slice(0, 10) ?? null,
        duration: row.duration, fullPrice: row.fullPrice, grant: row.grant, actualPrice: row.actualPrice,
        originalDuration: row.originalDuration, originalFullPrice: row.originalFullPrice,
        originalGrant: row.originalGrant, originalActualPrice: row.originalActualPrice,
    };
}

function writeTargetChanged(): ReturnType<typeof codeOnlyProblemException> {
    return codeOnlyProblemException("SERVICE_RECORD_WRITE_TARGET_CHANGED");
}

function isTransientSettleError(error: unknown): boolean {
    const code = getPrismaErrorCode(error);
    if (code === "P2034" || code === "P2028" || isTransientPrismaConnectivityError(error)) return true;
    if (!(error instanceof HttpException) || error.getStatus() !== 409) return false;
    const response = error.getResponse();
    return typeof response === "object" && response !== null && "code" in response
        && (response.code === "SERVICE_RECORD_WRITE_TARGET_CHANGED" || response.code === "CLIENT_END_DATE_CHANGE_STALE");
}

@Injectable()
export class ClientTerminationSettleService {
    private readonly logger = new Logger(ClientTerminationSettleService.name);
    private readonly nextAttemptAt = new Map<string, number>();
    private readonly alertedRetries = new Map<string, Set<string>>();

    constructor(
        private readonly store: ClientTerminationSettleStore,
        private readonly endDateChange: ClientEndDateChangeService,
        private readonly holidayCalendar: HolidayCalendarService,
        private readonly trimService: ServiceRecordEndDateChangeService,
        private readonly lifecycle: ServiceRecordLifecycleService,
        private readonly branchLock: MessageAutomationBranchLockService,
        private readonly links: ServiceRecordLinkService,
        @Optional() private readonly clientNoteService?: ClientNoteService,
        @Optional() private readonly configService?: ConfigService,
    ) {}

    async settleDue(now: Date): Promise<{ settled: number; skipped: number; waiting: number; retried: number; failed: number }> {
        const counts = { settled: 0, skipped: 0, waiting: 0, retried: 0, failed: 0 };
        const dueClients = await this.store.findDueTerminationClients(now, DUE_CLIENT_LIMIT);
        const selectedKeys = new Set<string>();
        for (const due of dueClients) {
            const key = `${due.branchId}:${due.clientId}`;
            selectedKeys.add(key);
            if ((this.nextAttemptAt.get(key) ?? 0) > now.getTime()) {
                counts.waiting++;
                continue;
            }

            try {
                const outcome = await this.settleClient({ branchId: due.branchId, clientId: due.clientId }, now);
                switch (outcome.kind) {
                    case "waiting":
                        counts.waiting++;
                        break;
                    case "retry_finalizing":
                        counts.retried++;
                        this.captureOverdueRetry(due, key, now, new Error("Service record still finalizing"));
                        break;
                    case "settled":
                    case "skipped":
                    case "none":
                        if (outcome.kind !== "none") counts[outcome.kind]++;
                        this.nextAttemptAt.delete(key);
                        this.alertedRetries.delete(key);
                        break;
                }
            } catch (error) {
                if (isTransientSettleError(error)) {
                    counts.retried++;
                    this.captureOverdueRetry(due, key, now, error);
                    continue;
                }

                counts.failed++;
                this.nextAttemptAt.set(key, now.getTime() + FAILURE_BACKOFF_MS);
                try {
                    if (await this.store.appendSettleFailedOnce(due, due.requestedId, "settlement_error", now)) {
                        this.captureFailure(due, error);
                    }
                } catch {
                    this.logger.error(`Failed to record termination settlement failure for marker ${due.requestedId}`);
                }
            }
        }
        if (dueClients.length < DUE_CLIENT_LIMIT) {
            for (const entries of [this.nextAttemptAt, this.alertedRetries]) {
                for (const key of entries.keys()) {
                    if (!selectedKeys.has(key)) entries.delete(key);
                }
            }
        }
        return counts;
    }

    async settleClient(scope: TerminationScope, now: Date): Promise<SettleClientOutcome> {
        const calendar = await this.holidayCalendar.forBranch(scope.branchId, { fresh: true });
        const result = await this.branchLock.runExclusive(scope.branchId, (tx) => this.settleInTransaction(tx, scope, now, calendar));
        for (const scheduleId of result.closedScheduleIds ?? []) {
            try {
                await this.links.revoke(scheduleId);
            } catch {
                this.logger.error(`Failed to clean up service-record link jobs for schedule ${scheduleId}`);
            }
        }
        return result.outcome;
    }

    private async settleInTransaction(
        tx: Prisma.TransactionClient, scope: TerminationScope, now: Date, calendar: KrBusinessDayCalendar,
    ): Promise<SettleTransactionResult> {
        const { branchId, clientId } = scope;
        const where = { id: clientId, branchId };
        const exists = await tx.client.findFirst({ where, select: { id: true } });
        if (exists) await lockServiceRecordWriteSet(tx, scope);

        const state = await readLatestTerminationState(tx, scope);
        const open = await readOpenTerminationMarkers(tx, scope);
        if (!open.length) return { outcome: { kind: "none" } };

        const client = exists && await tx.client.findFirst({ where, select: lockedClientFields });
        if (!client || client.deletedAt) {
            const newest = open[open.length - 1]!;
            return this.skip(tx, scope, now, open, "client_deleted", newest, Boolean(client));
        }
        if (!state || state.resolution) return this.skip(tx, scope, now, open, "superseded");

        const latest = state.requested;
        if (latest.closesAt > now) return { outcome: { kind: "waiting" } };
        if (client.serviceStatus !== SERVICE_STATUS.TERMINATED) {
            return this.skip(tx, scope, now, open, "client_not_terminated", latest);
        }

        const current = await readTerminationSnapshotSource(tx, scope);
        if (!current) return this.skip(tx, scope, now, open, "client_deleted", latest);
        const { changed, differences } = compareTerminationSnapshot(
            latest.snapshot, buildTerminationSnapshot(current.client, current.schedules),
        );
        if (changed) return this.skip(tx, scope, now, open, "edited_after_press", latest, true, differences);

        const casesBeforePress = Object.fromEntries(latest.cases.map((entry) => [entry.id, entry]));
        const loaded = await this.endDateChange.loadTerminationSettlementInput(tx, branchId, clientId, {
            calendar, actorUserId: latest.actorUserId, casesBeforePress,
        });
        if (!loaded) return this.skip(tx, scope, now, open, "client_deleted", latest);

        const { outcome: basis, ...plan } = planTerminationSettlement(loaded.input);
        if (basis === "RETRY_FINALIZING") return { outcome: { kind: "retry_finalizing" } };

        for (const marker of open) {
            if (marker.id !== latest.id) await this.appendSkipped(tx, scope, now, marker, "superseded");
        }

        const beforePayload: TerminationSettledBeforePayload = { client: settlementClientPayload(client) };
        let after = beforePayload.client;
        if (plan.endDate !== null) {
            const { endDate } = plan;
            const trim = plan.cases.filter((entry): entry is Extract<CaseSettlementResult, { result: "TRIMMED" }> =>
                entry.result === "TRIMMED");
            if (trim.length) {
                await this.trimService.applyTrimInTransaction(tx, {
                    ...scope, trim, actorUserId: latest.actorUserId, calendar, endDate,
                    previousEndDate: beforePayload.client.endDate,
                });
            }
            const updated = await tx.client.updateMany({
                where: { ...where, deletedAt: null, endDate: client.endDate, serviceStatus: SERVICE_STATUS.TERMINATED },
                data: { endDate: new Date(endDate) },
            });
            if (updated.count !== 1) throw writeTargetChanged();
            await enqueueContractEndDateSync(tx, { ...scope, previousEndDate: client.endDate });

            await this.syncCounts(tx, scope, calendar, plan.cases, casesBeforePress);

            const cut = plan.clientCount === null ? null : applySessionCut(client, plan.clientCount);
            if (cut) {
                const written = await tx.client.updateMany({ where: { ...where, deletedAt: null }, data: cut });
                if (written.count !== 1) throw writeTargetChanged();
            }
            await recordContractInfoChangeInTransaction(tx, this.clientNoteService, this.configService, branchId, clientId, client, latest.actorUserId);
            const written = await tx.client.findFirst({ where, select: settlementFields });
            if (!written) throw writeTargetChanged();
            after = settlementClientPayload(written);
        }

        const closedScheduleIds = await this.closeSchedules(tx, scope, open);
        const afterPayload = {
            ...plan, basis, client: after, cases: plan.cases.map((entry) => ({ ...entry })),
        } satisfies TerminationSettledAfterPayload;
        await appendTerminationResolutionMarker(tx, { ...scope, id: latest.id }, {
            kind: "settled", reason: basis, actorUserId: latest.actorUserId, createdAt: now, beforePayload, afterPayload,
        });
        return { outcome: { kind: "settled", basis }, closedScheduleIds };
    }

    private async syncCounts(
        tx: Prisma.TransactionClient, scope: TerminationScope, calendar: KrBusinessDayCalendar,
        cases: TerminationSettlementPlan["cases"], casesBeforePress: Record<string, { count: number | null }>,
    ): Promise<void> {
        // Completion dispatch is handled outside settlement. In particular, sync must never send a message.
        const deferCompletion = () => undefined;
        const synced = await this.lifecycle.ensureAllForClient(
            scope.clientId, tx, calendar, undefined, deferCompletion, { deferSessionCut: true, terminationGuard: false },
        );
        const syncedCounts = new Map(synced.map(({ id, requiredSessionCount }) => [id, requiredSessionCount]));
        for (const entry of cases) {
            if (entry.result === "NOT_COUNTED") continue;
            const required = entry.result === "TRIMMED" ? entry.after : entry.before;
            const current = syncedCounts.get(entry.caseId);
            if (current === undefined || current === required) continue;
            await tx.service_record_case.update({
                where: { ...scope, id: entry.caseId }, data: { requiredSessionCount: required },
            });
            await this.lifecycle.recompute(entry.caseId, tx, calendar, { preserveVersion: false, onFirstCompletion: deferCompletion });
        }
        for (const entry of cases) {
            if (entry.result !== "NOT_COUNTED") continue;
            const beforePress = casesBeforePress[entry.caseId];
            await tx.service_record_case.update({
                where: { ...scope, id: entry.caseId },
                data: { requiredSessionCount: beforePress ? beforePress.count : entry.before },
            });
        }
        await this.lifecycle.syncFinalizedPeriods(scope.clientId, tx, scope.branchId);
    }

    private async skip(
        tx: Prisma.TransactionClient, scope: TerminationScope, now: Date, open: TerminationRequestedMarker[],
        reason: SkipReason, latest?: TerminationRequestedMarker, close = true, differences?: string[],
    ): Promise<SettleTransactionResult> {
        for (const marker of open) {
            if (marker.id === latest?.id) {
                await this.appendSkipped(tx, scope, now, marker, reason, differences);
            } else {
                await this.appendSkipped(tx, scope, now, marker, "superseded");
            }
        }
        const closedScheduleIds = close ? await this.closeSchedules(tx, scope, open) : [];
        return { outcome: { kind: "skipped", reason }, closedScheduleIds };
    }

    private async appendSkipped(
        tx: Prisma.TransactionClient, scope: TerminationScope, now: Date, marker: TerminationRequestedMarker,
        reason: SkipReason, differences?: string[],
    ): Promise<void> {
        await appendTerminationResolutionMarker(tx, { ...scope, id: marker.id }, {
            kind: "skipped", reason, actorUserId: reason === "superseded" ? null : marker.actorUserId,
            createdAt: now, afterPayload: differences && { differences },
        });
    }

    private async closeSchedules(
        tx: Prisma.TransactionClient, scope: TerminationScope, markers: TerminationRequestedMarker[],
    ): Promise<number[]> {
        const ids = [...new Set(markers.flatMap(({ stampedScheduleIds }) => stampedScheduleIds))];
        for (const id of ids) await closeScheduleAllocation(tx, scope, id);
        return ids;
    }

    private captureOverdueRetry(due: DueTerminationClient, key: string, now: Date, error: unknown): void {
        if (now.getTime() - due.closesAt.getTime() < RETRY_ALERT_AGE_MS) return;
        const alerted = this.alertedRetries.get(key) ?? new Set<string>();
        if (alerted.has(due.requestedId)) return;
        alerted.add(due.requestedId);
        this.alertedRetries.set(key, alerted);
        this.captureFailure(due, error);
    }

    private captureFailure({ branchId, clientId, requestedId }: DueTerminationClient, error: unknown): void {
        try {
            captureBackendError(error, {
                handled: true,
                operation: "client-termination-settle",
                requestId: `branchId=${branchId},clientId=${clientId},requestedId=${requestedId}`,
            });
        } catch {
            this.logger.error(`Failed to capture termination settlement failure for marker ${requestedId}`);
        }
    }
}
