import { revokeRecordBundleMembers } from "application/policies/service-record-link-bundle.policy";
import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

import {
    INITIAL_FINALIZATION_REQUEST_PREFIX,
    INITIAL_PROVIDER_FAILURE_CODES,
    initialFinalizationRequestKey,
    initialFinalizationGenerationRequestKey,
    releaseTerminalInitialFinalizationKey,
    isInitialFinalizationRequestKeyFor,
    isInitialFinalizationWorkflowScopeForRevision,
} from "application/policies/service-record-initial-finalization.policy";
import { CreateAndSendServiceRecordSnapshotUsecase } from "application/usecases/eformsign-doc/create-and-send-service-record-snapshot.usecase";
import { PrismaService } from "infrastructure/database/prisma.service";
import { captureServiceRecordError } from "infrastructure/observability/service-record-sentry";
import {
    lockServiceRecordCaseForWrite,
    lockServiceRecordWriteSet,
} from "application/policies/service-record-write-lock.policy";
import {
    validateServiceRecordScheduleVector,
    type ServiceRecordPlannedSession,
} from "@babyjamjam/shared/utils/service-record-schedule";
import {
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "./service-record-lifecycle.service";
import { createEformsignWorkerPrincipal } from "./eformsign-credential-boundary.service";
import {
    EformsignDocumentJobService,
    sha256CanonicalJson,
} from "./eformsign-document-job.service";
import {
    SERVICE_RECORD_EDIT_REPOSITORY,
    type IServiceRecordEditRepository,
    type ServiceRecordEditJsonValue,
    type ServiceRecordRevisionDocumentState,
} from "domain/repositories/service-record-edit.repository.interface";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import {
    getCompletedClientServiceRecordDueAt,
    getServiceRecordKstDay,
    getServiceRecordTokenExpiresAt,
} from "domain/constants/service-record-link-message";
import { countableServiceRecordCaseWhere, openServiceRecordCaseWhere } from "domain/repositories/client-record-completion";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { clientRecordCompletionRuleApplies } from "domain/value-objects/service-status.vo";
import { readClientRecordCompletionLatch } from "infrastructure/database/utils/client-service-record-completion-latch";
import { isClientCompletionBeforeStart } from "./service-record-client-completion.service";
import { readServiceRecordCutoff } from "./service-record-cutoff";

const CASE_BATCH_SIZE = 10;
const IN_HOUSE_QUIET_PERIOD_MS = 10 * 60 * 1000;
const IN_HOUSE_RETRY_DELAY_MS = 60 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 6 * 60 * 60 * 1000;
const CLAIM_RETRY_BASE_DELAY_MS = 5 * 60 * 1000;
/**
 * Freezing an INITIAL generation writes the full record (every day's signature included) twice,
 * into the document state and the job. A long record does not fit Prisma's default 5 seconds.
 */
const GENERATION_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 30_000 } as const;
const FINALIZATION_STALE_MS = 20 * 60 * 1000;
const COMPLETED_DOCUMENT_STATUS_TYPES = ["003", "012", "022", "032", "050", "062", "072", "092"];
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A deleted client is kept as a tombstone (client.deletedAt set) because it
 * has history. Its retained case must never produce an outbound document, so
 * every automatic finalization read and claim carries this filter. A case with
 * no client row at all (clientId null) keeps its pre-tombstone behaviour.
 */
const CLIENT_NOT_TOMBSTONED: Prisma.service_record_caseWhereInput = {
    OR: [{ clientId: null }, { client: { is: { deletedAt: null } } }],
};
const CASE_BABY_NOT_RETIRED: Prisma.service_record_caseWhereInput = {
    OR: [{ babyId: null }, { baby: { is: { active: true } } }],
};
const CLIENT_TOMBSTONED: Prisma.service_record_caseWhereInput = {
    client: { is: { deletedAt: { not: null } } },
};

type InHouseCase = { id: string; branchId: string; clientId: number | null };

type FinalizationDaySnapshot = {
    id: string;
    scheduleId: number | null;
    caseSessionIndex: number | null;
    sessionIndex: number;
    employeeId: number | null;
    employeeNameSnapshot: string | null;
    formVersion: number;
    serviceDate: Date;
    answers: Prisma.JsonValue;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
    momApproval: string | null;
    clientSignature: string | null;
    clientSignedAt: Date | null;
    locked: boolean;
    submittedAt: Date | null;
};

type FinalizationAssignmentSnapshot = {
    id: string;
    scheduleId: number | null;
    employeeId: number | null;
    employeeNameSnapshot: string;
    startDate: Date;
    endDate: Date;
    /** The assignment's schedule; `replaced` marks a caregiver who was swapped out. */
    schedule?: { replaced: boolean } | null;
};

type FinalizationCaseSnapshot = {
    id: string;
    branchId: string;
    branchName: string | null;
    clientId: number | null;
    status: string;
    nextAttemptAt: Date | null;
    finalizationAttempts: number;
    formVersion: number;
    requiredSessionCount: number | null;
    startDate: Date | null;
    endDate: Date | null;
    plannedSessions: Prisma.JsonValue | null;
    currentRevisionId: string | null;
    currentUsableRevisionId: string | null;
    currentUsableDocumentVersion: number | null;
    momName: string | null;
    momBirth: string | null;
    babyName: string | null;
    babyBirth: string | null;
    deliveryType: string | null;
    babyWeight: string | null;
    completedAt: Date | null;
    finalizationDueAt: Date | null;
    finalizationStartedAt: Date | null;
    finalizedAt: Date | null;
    documentsCompletedAt: Date | null;
    client: {
        id: number;
        name: string;
        duration: number | null;
        startDate: Date | null;
        endDate: Date | null;
        serviceStatus: string | null;
    } | null;
    assignments: FinalizationAssignmentSnapshot[];
    days: FinalizationDaySnapshot[];
};

type FinalizationRevisionSnapshot = {
    id: string;
    revisionNumber: number;
    payload: Prisma.JsonValue;
};

function isoDate(value: Date | null | undefined): string | null {
    return value ? value.toISOString().slice(0, 10) : null;
}

function isoTimestamp(value: Date | null | undefined): string | null {
    return value?.toISOString() ?? null;
}

function randomGenerationId(): string {
    return randomUUID();
}

function payloadDocumentVersion(payload: Record<string, unknown> | null | undefined): number {
    const value = payload?.["documentVersion"];
    if (!Number.isInteger(value) || (value as number) < 1) {
        throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_SCOPE_CHANGED" });
    }
    return value as number;
}

/**
 * Parse only the persisted revised-case vector. The editor stores a flat,
 * complete vector; wrappers, legacy date arrays, and missing ownership fields
 * are intentionally rejected so finalization cannot freeze guessed input.
 */
function currentPlannedSessionVector(
    raw: Prisma.JsonValue | null,
    requiredSessionCount: number | null,
    calendar: KrBusinessDayCalendar,
): ServiceRecordPlannedSession[] | null {
    if (
        !Array.isArray(raw)
        || !Number.isInteger(requiredSessionCount)
        || requiredSessionCount === null
        || requiredSessionCount < 1
    ) {
        return null;
    }

    const entries: ServiceRecordPlannedSession[] = [];
    for (const value of raw) {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
        const row = value as Record<string, Prisma.JsonValue>;
        const sessionIndex = row["sessionIndex"];
        const serviceDate = row["serviceDate"];
        const originalDate = row["originalDate"];
        const assignmentId = row["assignmentId"];
        const scheduleId = row["scheduleId"];
        const employeeId = row["employeeId"];
        const provenanceVersion = row["provenanceVersion"];
        if (
            typeof sessionIndex !== "number"
            || !Number.isInteger(sessionIndex)
            || typeof serviceDate !== "string"
            || typeof originalDate !== "string"
            || typeof assignmentId !== "string"
            || assignmentId.trim().length === 0
            || typeof scheduleId !== "number"
            || !Number.isInteger(scheduleId)
            || scheduleId < 1
            || typeof employeeId !== "number"
            || !Number.isInteger(employeeId)
            || employeeId < 1
            || typeof provenanceVersion !== "string"
            || provenanceVersion.trim().length === 0
        ) {
            return null;
        }
        entries.push({
            sessionIndex,
            serviceDate,
            originalDate,
            assignmentId,
            scheduleId,
            employeeId,
            provenanceVersion,
        });
    }

    try {
        return validateServiceRecordScheduleVector(entries, requiredSessionCount, calendar, { persisted: true });
    } catch {
        return null;
    }
}

function currentPlannedSessionsMatchDays(
    record: FinalizationCaseSnapshot,
    plannedSessions: ReadonlyArray<ServiceRecordPlannedSession>,
): boolean {
    if (record.days.length !== plannedSessions.length) return false;

    const daysByIndex = new Map<number, FinalizationDaySnapshot>();
    for (const day of record.days) {
        const index = day.caseSessionIndex;
        if (
            typeof index !== "number"
            || !Number.isInteger(index)
            || index < 1
            || daysByIndex.has(index)
        ) {
            return false;
        }
        daysByIndex.set(index, day);
    }

    return plannedSessions.every((planned) => {
        const day = daysByIndex.get(planned.sessionIndex);
        const assignment = record.assignments.find((candidate) => candidate.id === planned.assignmentId);
        if (
            !day
            || !assignment
            || day.caseSessionIndex !== planned.sessionIndex
            || !(day.serviceDate instanceof Date)
            || isoDate(day.serviceDate) !== planned.serviceDate
        ) {
            return false;
        }
        const matchesPlannedOwner = day.scheduleId === planned.scheduleId
            && (day.employeeId === null || day.employeeId === planned.employeeId)
            && assignment.scheduleId === planned.scheduleId
            && assignment.employeeId === planned.employeeId;
        return matchesPlannedOwner || isBackfilledBySuccessor(record, assignment, day);
    });
}

/**
 * The assignments a written day can belong to: those with the day's schedule,
 * narrowed by employee only when the day names one. Assignment and employee
 * records are record-only, so a day with no employee is identified by its
 * schedule alone. Twin of the row matching in backfillWriter and
 * persistedDayReasons in service-record-edit-preview.policy.ts.
 */
function assignmentsWrittenOnDay(
    record: FinalizationCaseSnapshot,
    day: FinalizationDaySnapshot,
): FinalizationAssignmentSnapshot[] {
    return record.assignments.filter((candidate) => (
        candidate.scheduleId === day.scheduleId
        && (day.employeeId === null || candidate.employeeId === day.employeeId)
    ));
}

/**
 * Write authority moves forward, so a later caregiver may backfill a session
 * the stored vector still attributes to an earlier, replaced one. Such a day
 * matches its slot when its writer is the single assignment of the case with
 * that schedule (and employee, when the day names one), the vector's owner was
 * replaced, and the writer is that owner's successor: its schedule id is
 * greater (autoincrement, so later). Stored assignment dates are record-only and may overlap, so they
 * never decide this. The service-date check in the caller still applies, and
 * any other disagreement stays a mismatch. Twin of isSuccessorOf in
 * service-record-edit-preview.policy.ts.
 */
function isBackfilledBySuccessor(
    record: FinalizationCaseSnapshot,
    plannedAssignment: FinalizationAssignmentSnapshot,
    day: FinalizationDaySnapshot,
): boolean {
    if (plannedAssignment.schedule?.replaced !== true) return false;
    if (day.scheduleId === null) return false;
    const writers = assignmentsWrittenOnDay(record, day);
    if (writers.length !== 1) return false;
    const writer = writers[0]!;
    return writer.employeeId !== null
        && writer.id !== plannedAssignment.id
        && writer.scheduleId !== null
        && plannedAssignment.scheduleId !== null
        && writer.scheduleId > plannedAssignment.scheduleId;
}

function revisionOriginalDateRows(payload: Prisma.JsonValue): Prisma.JsonValue[] | null {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const row = payload as Record<string, Prisma.JsonValue>;
    // plannedSessions is the immutable full 1..N vector. A revision's
    // sessions member intentionally contains only stored/edited rows while
    // later provider submissions are still unwritten.
    if (Object.prototype.hasOwnProperty.call(row, "plannedSessions")) {
        return Array.isArray(row["plannedSessions"]) ? row["plannedSessions"] : null;
    }
    return Array.isArray(row["sessions"]) ? row["sessions"] : null;
}

function isCompleteFinalizationSource(record: FinalizationCaseSnapshot, calendar: KrBusinessDayCalendar): boolean {
    if (!record.branchName?.trim()) return false;
    const required = record.requiredSessionCount;
    if (!Number.isInteger(required) || required === null || required < 1) return false;
    if (record.days.length !== required) return false;
    const plannedSessions = currentPlannedSessionVector(record.plannedSessions, required, calendar);
    if (!plannedSessions || !currentPlannedSessionsMatchDays(record, plannedSessions)) return false;
    const completeHeader = [
        record.momName,
        record.momBirth,
        record.babyName,
        record.babyBirth,
        record.deliveryType,
        record.babyWeight,
    ].every((value) => Boolean(value?.trim()));
    if (!completeHeader) return false;
    if (record.assignments.length === 0 || record.assignments.some((assignment) => (
        typeof assignment.id !== "string"
        || assignment.id.length === 0
        || !Number.isInteger(assignment.scheduleId)
        || (assignment.scheduleId ?? 0) < 1
        || !Number.isInteger(assignment.employeeId)
        || (assignment.employeeId ?? 0) < 1
        || !assignment.employeeNameSnapshot.trim()
        || !DATE_ONLY_PATTERN.test(isoDate(assignment.startDate) ?? "")
        || !DATE_ONLY_PATTERN.test(isoDate(assignment.endDate) ?? "")
        || assignment.startDate.getTime() > assignment.endDate.getTime()
    ))) return false;

    const seen = new Set<number>();
    for (const day of record.days) {
        const index = day.caseSessionIndex;
        const assignment = assignmentsWrittenOnDay(record, day)[0];
        if (
            typeof index !== "number"
            ||
            !Number.isInteger(index)
            || index < 1
            || index > required
            || seen.has(index)
            || !day.locked
            || day.momApproval !== "approved"
            || !day.submittedAt
            || !day.clientSignature?.trim()
            || !day.clientSignedAt
            || !assignment
            || !Number.isInteger(day.scheduleId)
            || (day.scheduleId ?? 0) < 1
            || (day.employeeId !== null && (!Number.isInteger(day.employeeId) || day.employeeId < 1))
            || !day.employeeNameSnapshot?.trim()
            || !Number.isInteger(day.formVersion)
            || day.formVersion < 1
        ) {
            return false;
        }
        seen.add(index);
    }
    return [...seen].sort((left, right) => left - right)
        .every((index, position) => index === position + 1);
}

function revisionOriginalDates(payload: Prisma.JsonValue): Map<number, string | null> {
    const sessions = revisionOriginalDateRows(payload);
    if (!sessions) return new Map();
    const result = new Map<number, string | null>();
    for (const item of sessions) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const row = item as Record<string, Prisma.JsonValue>;
        const index = row["sessionIndex"];
        if (typeof index !== "number" || !Number.isInteger(index) || index < 1) continue;
        result.set(index, typeof row["originalDate"] === "string" ? row["originalDate"] : null);
    }
    return result;
}

function hasCompleteRevisionOriginalDates(
    payload: Prisma.JsonValue,
    requiredSessionCount: number,
    expectedIndexes: ReadonlySet<number>,
): boolean {
    const sessions = revisionOriginalDateRows(payload);
    if (!sessions || sessions.length !== requiredSessionCount) return false;
    const seen = new Set<number>();
    for (const item of sessions) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const row = item as Record<string, Prisma.JsonValue>;
        const index = row["sessionIndex"];
        const originalDate = row["originalDate"];
        if (
            typeof index !== "number"
            || !Number.isInteger(index)
            || !expectedIndexes.has(index)
            || seen.has(index)
            || typeof originalDate !== "string"
            || !DATE_ONLY_PATTERN.test(originalDate)
        ) return false;
        seen.add(index);
    }
    return seen.size === expectedIndexes.size;
}

/** The INITIAL regeneration API exposes its readiness reason as the sole conflict code. */
export function initialFinalizationConflict(code: string): ConflictException {
    return new ConflictException({ code });
}

@Injectable()
export class ServiceRecordFinalizationService {
    private readonly logger = new Logger(ServiceRecordFinalizationService.name);
    /** A failed claim rolls back, so the row keeps no trace of it; without this it reruns every minute. */
    private readonly claimBackoff = new Map<string, { failures: number; retryAt: number }>();

    constructor(
        private readonly prisma: PrismaService,
        private readonly lifecycleService: ServiceRecordLifecycleService,
        private readonly createSnapshotUsecase: CreateAndSendServiceRecordSnapshotUsecase,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional()
        private readonly documentJobService?: EformsignDocumentJobService,
        @Optional()
        @Inject(SERVICE_RECORD_EDIT_REPOSITORY)
        private readonly editRepository?: IServiceRecordEditRepository,
    ) {}

    async backfillCompletedClients(referenceDate = new Date()): Promise<number> {
        return this.lifecycleService.backfillCompletedClients(referenceDate);
    }

    async processDueCases(referenceDate = new Date(), limit = CASE_BATCH_SIZE): Promise<number> {
        await this.recoverStaleFinalizations(referenceDate);
        await this.completeReviewedCases(limit * 5);
        await this.promoteEligibleCases(referenceDate, limit * 5);
        await this.closeInHouseCases(referenceDate);
        let cutoff: Date | null;
        try {
            cutoff = await readServiceRecordCutoff(this.prisma);
        } catch (error) {
            this.logger.error("Service record finalization could not read the in-house cutoff");
            captureServiceRecordError(error, { operation: "auto-finalize", handled: true });
            return 0;
        }
        const readPage = (cursor?: string) => this.prisma.service_record_case.findMany({
            where: {
                ...(cutoff ? { createdAt: { lt: cutoff } } : {}),
                snapshotChunks: { none: { status: "MANUAL_REVIEW" } },
                AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED],
                OR: [
                    { status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE },
                    {
                        status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                        nextAttemptAt: { lte: referenceDate },
                    },
                ],
            },
            select: {
                id: true,
                branchId: true,
                clientId: true,
                client: { select: { endDate: true } },
                completedAt: true,
                finalizationAttempts: true,
                status: true,
                nextAttemptAt: true,
                finalizationStartedAt: true,
                lastError: true,
            },
            orderBy: [{ finalizationDueAt: "asc" }, { updatedAt: "asc" }, { id: "asc" }],
            ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
            take: limit,
        });
        const candidates: Awaited<ReturnType<typeof readPage>> = [];
        let cursor: string | undefined;
        // Deferred clients must not fill the batch and starve due cases behind them.
        while (candidates.length < limit) {
            const page = await readPage(cursor);
            for (const record of page) {
                if ((this.claimBackoff.get(record.id)?.retryAt ?? 0) > referenceDate.getTime()) continue;
                if (await this.isCompletionDue(this.prisma, record, referenceDate)) {
                    candidates.push(record);
                    if (candidates.length === limit) break;
                }
            }
            if (page.length < limit) break;
            cursor = page.at(-1)?.id;
        }

        let finalizedCount = 0;
        for (const candidate of candidates) {
            try {
                let claim: Awaited<ReturnType<ServiceRecordFinalizationService["claimFinalizationCase"]>>;
                try {
                    claim = await this.claimFinalizationCase(candidate.id, candidate.branchId, referenceDate);
                    this.claimBackoff.delete(candidate.id);
                } catch (error) {
                    this.deferClaim(candidate.id, referenceDate);
                    this.logger.error({ message: "Service record finalization claim failed", caseId: candidate.id });
                    captureServiceRecordError(error, { operation: "auto-finalize", handled: true, caseId: candidate.id });
                    continue;
                }
                if (!claim.claimed) continue;

                // Last look before the outbound call: the client can be deleted
                // between the claim and the send. Give the claim back untouched so
                // the case is neither failed (which would retry into a send) nor
                // left in FINALIZING.
                if (await this.isClientTombstoned(candidate.id)) {
                    await this.releaseClaim(candidate);
                    continue;
                }

                try {
                    const result = await this.createSnapshotUsecase.executeCase(
                        candidate.branchId,
                        candidate.id,
                        createEformsignWorkerPrincipal(candidate.branchId),
                    );
                    if (result.chunkCount < 1 || result.documentIds.length !== result.chunkCount) {
                        throw new Error("Snapshot finalization returned an incomplete document set");
                    }
                    await this.prisma.$transaction(async (tx) => {
                        const updated = await tx.service_record_case.updateMany({
                            where: {
                                id: candidate.id,
                                status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
                            },
                            data: {
                                status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
                                finalizedAt: new Date(),
                                nextAttemptAt: null,
                                lastError: null,
                                version: { increment: 1 },
                            },
                        });
                        if (updated.count !== 1) {
                            throw new Error("Service record finalization claim was lost");
                        }
                        const revokedAt = new Date();
                        await tx.service_record_token.updateMany({
                            where: {
                                serviceRecordCaseId: candidate.id,
                                active: true,
                            },
                            data: { active: false, revokedAt },
                        });
                        await revokeRecordBundleMembers(tx, { branchId: candidate.branchId, caseId: candidate.id }, revokedAt);
                    });
                    finalizedCount += 1;
                    this.logger.log(
                        `Service record finalized: case=${candidate.id}, documents=${result.documentIds.join(",")}`,
                    );
                } catch (error) {
                    await this.recordFailure(
                        candidate.id,
                        claim.attempts,
                        error,
                    );
                }
            } catch (error) {
                this.logger.error({ message: "Service record finalization candidate failed", caseId: candidate.id });
                captureServiceRecordError(error, { operation: "auto-finalize", handled: true, caseId: candidate.id });
            }
        }

        return finalizedCount;
    }

    private deferClaim(caseId: string, referenceDate: Date): void {
        const failures = (this.claimBackoff.get(caseId)?.failures ?? 0) + 1;
        const delayMs = Math.min(CLAIM_RETRY_BASE_DELAY_MS * (2 ** (failures - 1)), MAX_RETRY_DELAY_MS);
        this.claimBackoff.set(caseId, { failures, retryAt: referenceDate.getTime() + delayMs });
    }

    private async isCompletionDue(
        db: Prisma.TransactionClient,
        record: {
            id: string;
            branchId: string;
            clientId: number | null;
            completedAt: Date | null;
            client?: { endDate: Date | null } | null;
        },
        referenceDate: Date,
    ): Promise<boolean> {
        if (typeof record.clientId !== "number") return true;
        const scope = { branchId: record.branchId, clientId: record.clientId };
        const latch = await readClientRecordCompletionLatch(db, scope);
        if (latch) {
            const payload = latch.afterPayload;
            const value = payload && typeof payload === "object" && !Array.isArray(payload)
                ? payload["completedAt"]
                : null;
            const completedAt = typeof value === "string" ? Date.parse(value) : NaN;
            // Backfill can write the latch days after the actual completion.
            return Number.isFinite(completedAt)
                && getCompletedClientServiceRecordDueAt(new Date(completedAt)) <= referenceDate;
        }

        const endDate = record.client?.endDate ?? null;
        if (!record.completedAt || !endDate || !clientRecordCompletionRuleApplies(endDate)) return true;
        if (getServiceRecordTokenExpiresAt(endDate) <= referenceDate) return true;

        const openSibling = await db.service_record_case.findFirst({
            where: {
                ...scope,
                id: { not: record.id },
                AND: [countableServiceRecordCaseWhere(), openServiceRecordCaseWhere()],
            },
            select: { id: true },
        });
        if (openSibling !== null) return false;
        return !(await isClientCompletionBeforeStart(db, scope));
    }

    private async isClientTombstoned(caseId: string): Promise<boolean> {
        const tombstoned = await this.prisma.service_record_case.count({
            where: { id: caseId, ...CLIENT_TOMBSTONED },
        });
        return tombstoned > 0;
    }

    /**
     * Undo a FINALIZING claim taken moments ago, restoring the state the case
     * was selected in. Only touches a case still in FINALIZING.
     */
    private async releaseClaim(candidate: {
        id: string;
        finalizationAttempts: number;
        status: string;
        nextAttemptAt: Date | null;
        finalizationStartedAt: Date | null;
        lastError: string | null;
    }): Promise<void> {
        await this.prisma.service_record_case.updateMany({
            where: { id: candidate.id, status: SERVICE_RECORD_CASE_STATUS.FINALIZING },
            data: {
                status: candidate.status,
                nextAttemptAt: candidate.nextAttemptAt,
                finalizationAttempts: candidate.finalizationAttempts,
                finalizationStartedAt: candidate.finalizationStartedAt,
                lastError: candidate.lastError,
                version: { increment: 1 },
            },
        });
        this.logger.warn(
            `Skipped service record finalization for a deleted client: case=${candidate.id}`,
        );
    }

    /**
     * Claim a finalization case under the same client -> employees -> case
     * ordering used by provider and administrator writers. The compatibility
     * fallback keeps existing narrow unit doubles working; a real Prisma
     * transaction always takes the complete lock surface and rereads the case
     * after waiting before changing its lifecycle state.
     */
    private async claimFinalizationCase(
        caseId: string,
        branchId: string,
        referenceDate: Date,
    ): Promise<{ claimed: boolean; attempts: number; blockedGeneration?: boolean }> {
        // Eligibility validates the persisted planned vector against the
        // branch calendar. Read it fresh before the transaction opens.
        const calendar = await this.holidayCalendar.forBranch(branchId, { fresh: true });
        return this.prisma.$transaction(async (tx) => {
            const caseDelegate = tx.service_record_case as unknown as {
                findUnique?: (args: unknown) => Promise<{
                    id: string;
                    branchId: string;
                    clientId: number | null;
                    completedAt: Date | null;
                    status: string;
                    nextAttemptAt: Date | null;
                    finalizationAttempts: number;
                    client?: { deletedAt: Date | null; endDate: Date | null } | null;
                    baby?: { active: boolean } | null;
                } | null>;
            } | undefined;
            if (typeof caseDelegate?.findUnique !== "function") {
                const claimed = await tx.service_record_case.updateMany({
                    where: {
                        id: caseId,
                        AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED],
                        OR: [
                            { status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE },
                            {
                                status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                                nextAttemptAt: { lte: referenceDate },
                            },
                        ],
                    },
                    data: {
                        status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
                        finalizationStartedAt: new Date(),
                        finalizationAttempts: { increment: 1 },
                        nextAttemptAt: null,
                        lastError: null,
                        version: { increment: 1 },
                    },
                });
                return { claimed: claimed.count === 1, attempts: claimed.count === 1 ? 1 : 0 };
            }

            const discovered = await caseDelegate.findUnique({
                where: { id: caseId },
                select: {
                    id: true,
                    branchId: true,
                    clientId: true,
                    status: true,
                    nextAttemptAt: true,
                    finalizationAttempts: true,
                },
            });
            if (
                !discovered
                || discovered.branchId !== branchId
                || (
                    discovered.status === SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED
                    && discovered.nextAttemptAt !== null
                    && discovered.nextAttemptAt.getTime() > referenceDate.getTime()
                )
                || (
                    discovered.status !== SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE
                    && discovered.status !== SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED
                )
            ) {
                return { claimed: false, attempts: 0 };
            }

            if (discovered.clientId !== null) {
                await lockServiceRecordWriteSet(tx, {
                    branchId,
                    clientId: discovered.clientId,
                    caseId: discovered.id,
                });
            } else {
                const locked = await lockServiceRecordCaseForWrite(tx, branchId, discovered.id);
                if (typeof tx.$queryRaw === "function" && !locked) {
                    return { claimed: false, attempts: 0 };
                }
            }

            const cutoff = await readServiceRecordCutoff(tx);
            if (cutoff) {
                const registration = await tx.service_record_case.findUniqueOrThrow({
                    where: { id: caseId },
                    select: { createdAt: true },
                });
                if (registration.createdAt >= cutoff) return { claimed: false, attempts: 0 };
            }

            const current = await caseDelegate.findUnique({
                where: { id: caseId },
                select: {
                    id: true,
                    branchId: true,
                    clientId: true,
                    status: true,
                    nextAttemptAt: true,
                    finalizationAttempts: true,
                    completedAt: true,
                    client: { select: { deletedAt: true, endDate: true } },
                    baby: { select: { active: true } },
                },
            });
            if (
                !current
                // Reread under the lock: a client deleted while this run waited
                // for the lock must not be finalized, and nothing is changed.
                || (current.client?.deletedAt ?? null) !== null
                || current.baby?.active === false
                || current.branchId !== branchId
                || (
                    current.status === SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED
                    && current.nextAttemptAt !== null
                    && current.nextAttemptAt.getTime() > referenceDate.getTime()
                )
                || (
                    current.status !== SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE
                    && current.status !== SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED
                )
            ) {
                return { claimed: false, attempts: 0 };
            }
            // Recheck under the client write lock before claiming or freezing an INITIAL generation.
            if (!await this.isCompletionDue(tx, current, referenceDate)) {
                return { claimed: false, attempts: 0 };
            }

            // A real finalization transaction rereads the complete source
            // after the common lock set. This is the eligibility fence for
            // both legacy snapshots and immutable revised generations.
            const source = await this.readFinalizationCase(tx, caseId);
            if (!source || source.branchId !== branchId || source.clientId !== current.clientId) {
                return { claimed: false, attempts: 0 };
            }
            if (source.currentRevisionId !== null) {
                if (!isCompleteFinalizationSource(source, calendar)) {
                    // READY can be stale after a later provider edit. Let the
                    // existing lifecycle policy recalculate it while this
                    // transaction still owns the case/client lock.
                    if (current.status === SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE) {
                        await this.lifecycleService.recompute(caseId, tx, calendar);
                    }
                    return { claimed: false, attempts: 0, blockedGeneration: true };
                }
                await this.freezeInitialFinalizationGeneration(tx, source, calendar);
                // INITIAL 생성은 worker의 저장 행 기반 repository 승인 후 실행한다.
                // 스케줄러는 동결만 수행하고 case를 직접 claim하지 않는다.
                return {
                    claimed: false,
                    attempts: current.finalizationAttempts,
                    blockedGeneration: true,
                };
            }

            const claimed = await tx.service_record_case.updateMany({
                where: {
                    id: caseId,
                    branchId,
                    AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED],
                    OR: [
                        { status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE },
                        {
                            status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                            nextAttemptAt: { lte: referenceDate },
                        },
                    ],
                },
                data: {
                    status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
                    finalizationStartedAt: new Date(),
                    finalizationAttempts: { increment: 1 },
                    nextAttemptAt: null,
                    lastError: null,
                    version: { increment: 1 },
                },
            });
            return {
                claimed: claimed.count === 1,
                attempts: claimed.count === 1 ? current.finalizationAttempts + 1 : 0,
            };
        }, GENERATION_TRANSACTION_OPTIONS);
    }

    /**
     * Read the current source only after the caller owns the complete
     * client/employee/case lock set. The finalization scheduler must never
     * derive a generation payload from the pre-lock candidate query.
     */
    private async readFinalizationCase(
        tx: Prisma.TransactionClient,
        caseId: string,
    ): Promise<FinalizationCaseSnapshot | null> {
        const delegate = tx.service_record_case as unknown as {
            findUnique?: (args: unknown) => Promise<FinalizationCaseSnapshot | null>;
        } | undefined;
        if (typeof delegate?.findUnique !== "function") return null;
        const row = await delegate.findUnique({
            where: { id: caseId, AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED] },
            select: {
                id: true,
                branchId: true,
                branch: { select: { name: true } },
                clientId: true,
                status: true,
                nextAttemptAt: true,
                finalizationAttempts: true,
                formVersion: true,
                requiredSessionCount: true,
                startDate: true,
                endDate: true,
                plannedSessions: true,
                currentRevisionId: true,
                currentUsableRevisionId: true,
                currentUsableDocumentVersion: true,
                momName: true,
                momBirth: true,
                babyName: true,
                babyBirth: true,
                deliveryType: true,
                babyWeight: true,
                completedAt: true,
                finalizationDueAt: true,
                finalizationStartedAt: true,
                finalizedAt: true,
                documentsCompletedAt: true,
                client: {
                    select: {
                        id: true,
                        name: true,
                        duration: true,
                        startDate: true,
                        endDate: true,
                        serviceStatus: true,
                    },
                },
                assignments: {
                    select: {
                        id: true,
                        scheduleId: true,
                        employeeId: true,
                        employeeNameSnapshot: true,
                        startDate: true,
                        endDate: true,
                        schedule: { select: { replaced: true } },
                    },
                    orderBy: [{ startDate: "asc" }, { id: "asc" }],
                },
                days: {
                    select: {
                        id: true,
                        scheduleId: true,
                        caseSessionIndex: true,
                        sessionIndex: true,
                        employeeId: true,
                        employeeNameSnapshot: true,
                        formVersion: true,
                        serviceDate: true,
                        answers: true,
                        etcService: true,
                        notes: true,
                        paymentConfirmed: true,
                        momApproval: true,
                        clientSignature: true,
                        clientSignedAt: true,
                        locked: true,
                        submittedAt: true,
                    },
                    orderBy: [{ caseSessionIndex: "asc" }, { sessionIndex: "asc" }, { id: "asc" }],
                },
            },
        });
        if (!row) return null;
        const branch = (row as unknown as { branch?: { name?: unknown } | null }).branch;
        return {
            ...(row as unknown as Omit<FinalizationCaseSnapshot, "branchName">),
            branchName: typeof branch?.name === "string" ? branch.name : null,
        };
    }

    /** 상태를 기준으로 새 INITIAL 세대를 만들고 같은 요청의 재전송을 재사용한다. */
    async regenerateInitialFinalization(
        branchId: string,
        input: { revisionId: string; documentStateId: string; expectedGeneration: string },
    ): Promise<{ state: ServiceRecordRevisionDocumentState; jobId: string; status: string }> {
        if (!this.editRepository || !this.documentJobService) {
            throw initialFinalizationConflict("SERVICE_RECORD_REVISION_GENERATION_UNAVAILABLE");
        }
        const target = await this.editRepository.findRevisionDocumentStateForBranch(
            branchId, input.revisionId, input.documentStateId,
        );
        if (!target) throw new NotFoundException({ code: "RESOURCE_NOT_FOUND" });
        if (target.operation !== "record_snapshot" || !isInitialFinalizationWorkflowScopeForRevision(target.workflowScope, input.revisionId)) {
            throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_STATE_NOT_READY");
        }
        const calendar = await this.holidayCalendar.forBranch(branchId, { fresh: true });
        return this.prisma.$transaction(async tx => {
            await lockServiceRecordWriteSet(tx, { branchId, clientId: target.clientId, caseId: target.serviceRecordCaseId });
            const source = await this.readFinalizationCase(tx, target.serviceRecordCaseId);
            if (!source || source.branchId !== branchId || source.clientId !== target.clientId
                || source.currentRevisionId !== input.revisionId || target.generation !== input.expectedGeneration) {
                throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_REVISION_CHANGED");
            }
            const newest = await tx.service_record_revision_document_state.findFirst({
                where: { branchId, clientId: target.clientId, serviceRecordCaseId: source.id,
                    revisionId: input.revisionId, operation: "record_snapshot",
                    workflowScope: { path: ["generationKind"], equals: "INITIAL_FINALIZATION" } },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            });
            const scope = newest?.workflowScope;
            if (newest && scope && typeof scope === "object" && !Array.isArray(scope)
                && scope["regeneratedFromGeneration"] === input.expectedGeneration
                && target.operation === "record_snapshot") {
                const key = scope["requestKey"];
                if (!isInitialFinalizationRequestKeyFor(input.revisionId, key)) {
                    throw initialFinalizationConflict("SERVICE_RECORD_REVISION_GENERATION_SCOPE_CHANGED");
                }
                const job = await this.documentJobService!.findByRequestKeyInTransaction(tx, key);
                if (!job || job.payload?.["generation"] !== newest.generation
                    || job.payload?.["documentStateId"] !== newest.id) {
                    throw initialFinalizationConflict("SERVICE_RECORD_REVISION_GENERATION_SCOPE_CHANGED");
                }
                this.assertFrozenGenerationJob(job, source, input.revisionId, job.requestKey);
                const state = await this.editRepository!.findRevisionDocumentStateForBranch(branchId, input.revisionId, newest.id, { tx });
                if (!state) throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_STATE_NOT_FOUND");
                return { state, jobId: job.id, status: job.status };
            }
            if (!newest || newest.id !== input.documentStateId || newest.generation !== input.expectedGeneration) {
                throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_GENERATION_CHANGED");
            }
            const readiness = await releaseTerminalInitialFinalizationKey(tx, source.id, input.revisionId);
            if (!readiness.ready) {
                const reason = readiness.reason === readiness.state?.lastErrorCode
                    && !INITIAL_PROVIDER_FAILURE_CODES.has(readiness.reason)
                    ? "SERVICE_RECORD_INITIAL_STATE_NOT_READY" : readiness.reason;
                throw initialFinalizationConflict(reason);
            }
            const result = await this.freezeInitialFinalizationGeneration(tx, source, calendar, input.expectedGeneration);
            if (!result) throw initialFinalizationConflict("SERVICE_RECORD_REVISION_GENERATION_UNAVAILABLE");
            const changed = await tx.service_record_case.updateMany({
                where: { id: source.id, branchId, currentRevisionId: input.revisionId },
                data: { status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED, nextAttemptAt: null, version: { increment: 1 } },
            });
            if (changed.count !== 1) throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_REVISION_CHANGED");
            return result;
        }, GENERATION_TRANSACTION_OPTIONS);
    }

    /**
     * Freeze a complete revised source exactly once. The durable job payload
     * is the generation input; retries resolve the request key and reuse that
     * payload without reading or rebuilding from the mutable case again.
     */
    private async freezeInitialFinalizationGeneration(
        tx: Prisma.TransactionClient,
        source: FinalizationCaseSnapshot,
        calendar: KrBusinessDayCalendar,
        regeneratedFromGeneration?: string,
    ): Promise<{ state: ServiceRecordRevisionDocumentState; jobId: string; status: string } | void> {
        const revisionId = source.currentRevisionId;
        if (!revisionId || !source.clientId) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_SOURCE_UNAVAILABLE" });
        }
        if (!isCompleteFinalizationSource(source, calendar)) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_SOURCE_UNAVAILABLE" });
        }
        if (!this.documentJobService) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_UNAVAILABLE" });
        }

        if (regeneratedFromGeneration === undefined) {
            const jobs = await tx.eformsign_document_job.findMany({
                where: { branchId: source.branchId, clientId: source.clientId, jobType: "create_document", source: "auto_finalize",
                    AND: [{ payload: { path: ["revisionId"], equals: revisionId } },
                        { payload: { path: ["generationKind"], equals: "INITIAL_FINALIZATION" } }] },
            });
            if (jobs.length) {
                for (const job of jobs) {
                    this.assertFrozenGenerationJob({ ...job, payload: job.payload as Record<string, unknown> | null }, source, revisionId, job.requestKey);
                }
                return;
            }
        }
        const newest = await tx.service_record_revision_document_state?.findFirst?.({
            where: { branchId: source.branchId, clientId: source.clientId, serviceRecordCaseId: source.id,
                revisionId, operation: "record_snapshot", workflowScope: { path: ["generationKind"], equals: "INITIAL_FINALIZATION" } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { generation: true, workflowScope: true },
        });
        const scope = newest?.workflowScope;
        const newestRequestKey = scope && typeof scope === "object" && !Array.isArray(scope) ? scope["requestKey"] : null;
        const requestKey = initialFinalizationRequestKey(revisionId);
        const existingRequestKey = isInitialFinalizationRequestKeyFor(revisionId, newestRequestKey)
            ? newestRequestKey : requestKey;
        const existing = regeneratedFromGeneration === undefined
            ? await this.documentJobService.findByRequestKeyInTransaction(tx, existingRequestKey) : null;
        if (existing) {
            if (newest && existing.payload?.["generation"] !== newest.generation) {
                throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_SCOPE_CHANGED" });
            }
            const existingPayload = existing.payload;
            const existingGeneration = existingPayload?.["generation"];
            const existingImmutablePayload = existingPayload?.["immutablePayload"];
            if (
                typeof existingGeneration === "string"
                && existingGeneration.length > 0
                && existingImmutablePayload
                && typeof existingImmutablePayload === "object"
                && !Array.isArray(existingImmutablePayload)
            ) {
                const existingDocumentVersion = payloadDocumentVersion(existingPayload);
                const existingState = await this.ensureInitialFinalizationState(
                    tx,
                    source,
                    revisionId,
                    existingGeneration,
                    existingImmutablePayload as Record<string, unknown>,
                    existingRequestKey,
                    existingDocumentVersion,
                );
                if (existingState && existingState.documentVersion !== existingDocumentVersion) {
                    throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_SCOPE_CHANGED" });
                }
            }
            this.assertFrozenGenerationJob(existing, source, revisionId, existingRequestKey);
            return;
        }

        const revisionDelegate = tx.service_record_revision as unknown as {
            findUnique?: (args: unknown) => Promise<FinalizationRevisionSnapshot | null>;
        } | undefined;
        if (typeof revisionDelegate?.findUnique !== "function") {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_SOURCE_UNAVAILABLE" });
        }
        const revision = await revisionDelegate.findUnique({
            where: { id: revisionId },
            select: { id: true, revisionNumber: true, payload: true },
        });
        if (!revision || revision.id !== revisionId || revision.revisionNumber < 1) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_SOURCE_UNAVAILABLE" });
        }
        const required = source.requiredSessionCount;
        const expectedIndexes = new Set(
            source.days
                .map((day) => day.caseSessionIndex)
                .filter((index): index is number => typeof index === "number"),
        );
        if (
            required === null
            || !Number.isInteger(required)
            || required < 1
            || expectedIndexes.size !== required
            || !hasCompleteRevisionOriginalDates(revision.payload, required, expectedIndexes)
        ) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_SOURCE_UNAVAILABLE" });
        }

        const generation = randomGenerationId();
        const generationRequestKey = regeneratedFromGeneration === undefined ? requestKey
            : initialFinalizationGenerationRequestKey(revisionId, generation);
        const immutablePayload = this.buildInitialFinalizationPayload(source, revision, generation);
        const payloadFingerprint = sha256CanonicalJson(immutablePayload);
        if (!this.editRepository) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_UNAVAILABLE" });
        }
        const documentState = await this.ensureInitialFinalizationState(
            tx,
            source,
            revisionId,
            generation,
            immutablePayload,
            generationRequestKey,
            undefined,
            regeneratedFromGeneration,
        );
        if (!documentState) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_UNAVAILABLE" });
        }
        const documentVersion = await this.editRepository.allocateServiceRecordRevisionDocumentVersionInTransaction(
            { tx },
            {
                branchId: source.branchId,
                clientId: source.clientId,
                serviceRecordCaseId: source.id,
                revisionId,
                documentStateId: documentState.id,
                generation,
                expectedDocumentVersion: null,
            },
        );
        const plannedSessionDates = source.days
            .map((day) => ({
                sessionIndex: day.caseSessionIndex!,
                serviceDate: isoDate(day.serviceDate)!,
            }))
            .sort((left, right) => left.sessionIndex - right.sessionIndex);
        const context = {
            branchId: source.branchId,
            clientId: source.clientId,
            serviceRecordCaseId: source.id,
            revisionId,
            revisionNumber: revision.revisionNumber,
            businessFingerprint: payloadFingerprint,
            plannedSessionCount: source.requiredSessionCount,
            plannedSessionDates,
            documentSyncStatus: "capability_unverified" as const,
            lifecycleStatus: source.status,
            formVersion: source.formVersion,
        };
        const payload = {
            kind: "service_record_revision" as const,
            generationKind: "INITIAL_FINALIZATION" as const,
            generation,
            revisionId,
            revisionNumber: revision.revisionNumber,
            context,
            immutablePayload,
            payloadFingerprint,
            completeness: "complete" as const,
            manualReviewRequired: true,
            documentVersion,
            snapshotReference: generationRequestKey,
            documentStateId: documentState.id,
        };

        let result: Awaited<ReturnType<EformsignDocumentJobService["enqueueInTransaction"]>>;
        try {
            result = await this.documentJobService.enqueueInTransaction(tx, {
                branchId: source.branchId,
                clientId: source.clientId,
                documentId: null,
                jobType: "create_document",
                source: "auto_finalize",
                requestKey: generationRequestKey,
                activeKey: `${INITIAL_FINALIZATION_REQUEST_PREFIX}${source.id}`,
                payload,
                payloadFingerprint,
                // The provider worker is the generation principal. The user who
                // confirmed the revision remains in the immutable revision row.
                createdByUserId: null,
            });
        } catch (error) {
            if (regeneratedFromGeneration !== undefined && error instanceof Error
                && ["EFORMSIGN_DOCUMENT_JOB_KEY_CONFLICT", "EFORMSIGN_DOCUMENT_JOB_IDEMPOTENCY_MISMATCH"].includes(error.message)) {
                throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_ACTIVE_KEY_CONFLICT");
            }
            throw error;
        }
        if (result.existing) {
            if (regeneratedFromGeneration !== undefined) {
                throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_ACTIVE_KEY_CONFLICT");
            }
            this.assertFrozenGenerationJob(result.job, source, revisionId, generationRequestKey);
        }
        if (regeneratedFromGeneration !== undefined) {
            const state = await this.editRepository.findRevisionDocumentStateForBranch(source.branchId, revisionId, documentState.id, { tx });
            if (!state) throw initialFinalizationConflict("SERVICE_RECORD_INITIAL_STATE_NOT_FOUND");
            return { state, jobId: result.job.id, status: result.job.status };
        }
        return { state: { ...documentState, documentVersion }, jobId: result.job.id, status: result.job.status };
    }

    /**
     * Keep the provider job and the operation-state row tied to the same
     * immutable generation.  The finalizer already owns the caller
     * transaction and has locked the client/case source; this method never
     * opens a nested transaction or reads mutable rows. The worker authorizes
     * INITIAL generation from these stored rows before creating documents.
     */
    private async ensureInitialFinalizationState(
        tx: Prisma.TransactionClient,
        source: FinalizationCaseSnapshot,
        revisionId: string,
        generation: string,
        immutablePayload: Record<string, unknown>,
        requestKey: string,
        documentVersion?: number | null,
        regeneratedFromGeneration?: string,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        if (!this.editRepository || source.clientId === null) return null;
        return this.editRepository.createRevisionDocumentStateInTransaction({ tx }, {
            branchId: source.branchId,
            clientId: source.clientId,
            serviceRecordCaseId: source.id,
            revisionId,
            operation: "record_snapshot",
            generation,
            immutableInput: immutablePayload as unknown as ServiceRecordEditJsonValue,
            inputFingerprint: sha256CanonicalJson(immutablePayload),
            documentVersion,
            workflowScope: {
                requestKey,
                generationKind: "INITIAL_FINALIZATION",
                formVersion: source.formVersion,
                ...(regeneratedFromGeneration === undefined ? {} : { regeneratedFromGeneration }),
            },
            step: "capability_unverified",
            status: "capability_unverified",
            lastErrorCode: "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
        });
    }

    private buildInitialFinalizationPayload(
        source: FinalizationCaseSnapshot,
        revision: FinalizationRevisionSnapshot,
        generation: string,
    ): Record<string, unknown> {
        const originalDates = revisionOriginalDates(revision.payload);
        const sessions = source.days
            .map((day) => {
                const sessionIndex = day.caseSessionIndex!;
                return {
                    sourceRowId: day.id,
                    sessionIndex,
                    serviceDate: isoDate(day.serviceDate),
                    originalDate: originalDates.get(sessionIndex) ?? null,
                    scheduleId: day.scheduleId,
                    employeeId: day.employeeId,
                    employeeNameSnapshot: day.employeeNameSnapshot,
                    formVersion: day.formVersion,
                    answers: day.answers,
                    etcService: day.etcService,
                    notes: day.notes,
                    paymentConfirmed: day.paymentConfirmed,
                    momApproval: day.momApproval,
                    clientSignature: day.clientSignature,
                    clientSignedAt: isoTimestamp(day.clientSignedAt),
                    locked: day.locked,
                    submittedAt: isoTimestamp(day.submittedAt),
                };
            })
            .sort((left, right) => left.sessionIndex - right.sessionIndex);
        return {
            kind: "service_record_initial_finalization_input",
            generation,
            branchId: source.branchId,
            branchName: source.branchName,
            caseId: source.id,
            clientId: source.clientId,
            revisionId: revision.id,
            revisionNumber: revision.revisionNumber,
            formVersion: source.formVersion,
            requiredSessionCount: source.requiredSessionCount,
            startDate: isoDate(source.startDate),
            endDate: isoDate(source.endDate),
            header: {
                momName: source.momName,
                momBirth: source.momBirth,
                babyName: source.babyName,
                babyBirth: source.babyBirth,
                deliveryType: source.deliveryType,
                babyWeight: source.babyWeight,
            },
            lifecycle: {
                status: source.status,
                completedAt: isoTimestamp(source.completedAt),
                finalizationDueAt: isoTimestamp(source.finalizationDueAt),
                finalizationStartedAt: isoTimestamp(source.finalizationStartedAt),
                finalizedAt: isoTimestamp(source.finalizedAt),
                documentsCompletedAt: isoTimestamp(source.documentsCompletedAt),
            },
            client: source.client
                ? {
                    id: source.client.id,
                    name: source.client.name,
                    duration: source.client.duration,
                    startDate: isoDate(source.client.startDate),
                    endDate: isoDate(source.client.endDate),
                    serviceStatus: source.client.serviceStatus,
                }
                : null,
            assignments: source.assignments.map((assignment) => ({
                assignmentId: assignment.id,
                scheduleId: assignment.scheduleId,
                employeeId: assignment.employeeId,
                employeeNameSnapshot: assignment.employeeNameSnapshot,
                startDate: isoDate(assignment.startDate),
                endDate: isoDate(assignment.endDate),
            })),
            plannedSessions: source.plannedSessions,
            sessions,
            // Keep the immutable editor payload alongside the fresh provider
            // rows so a later worker never has to reconstruct the revision.
            sourceRevisionPayload: revision.payload,
        };
    }

    private assertFrozenGenerationJob(
        job: {
            requestKey: string;
            branchId: string;
            clientId: number | null;
            jobType: string;
            payloadFingerprint: string | null;
            payload: Record<string, unknown> | null;
        },
        source: FinalizationCaseSnapshot,
        revisionId: string,
        requestKey: string,
    ): void {
        const payload = job.payload;
        const context = payload?.["context"];
        const contextRecord = context && typeof context === "object" && !Array.isArray(context)
            ? context as Record<string, unknown>
            : null;
        const immutablePayload = payload?.["immutablePayload"];
        if (
            !isInitialFinalizationRequestKeyFor(revisionId, requestKey)
            || job.requestKey !== requestKey
            || job.branchId !== source.branchId
            || job.clientId !== source.clientId
            || job.jobType !== "create_document"
            || job.payloadFingerprint !== payload?.["payloadFingerprint"]
            || !payload
            || payload["kind"] !== "service_record_revision"
            || payload["generationKind"] !== "INITIAL_FINALIZATION"
            || payload["revisionId"] !== revisionId
            || payload["completeness"] !== "complete"
            || payload["manualReviewRequired"] !== true
            || !Number.isInteger(payload["documentVersion"])
            || (payload["documentVersion"] as number) < 1
            || typeof payload["payloadFingerprint"] !== "string"
            || !/^[0-9a-f]{64}$/i.test(payload["payloadFingerprint"])
            || typeof payload["generation"] !== "string"
            || payload["generation"].length === 0
            || typeof immutablePayload !== "object"
            || immutablePayload === null
            || Array.isArray(immutablePayload)
            || !contextRecord
            || contextRecord["branchId"] !== source.branchId
            || contextRecord["clientId"] !== source.clientId
            || contextRecord["serviceRecordCaseId"] !== source.id
            || contextRecord["revisionId"] !== revisionId
            || contextRecord["businessFingerprint"] !== payload["payloadFingerprint"]
            || payload["snapshotReference"] !== requestKey
            || sha256CanonicalJson(immutablePayload) !== payload["payloadFingerprint"]
        ) {
            throw new ConflictException({ code: "SERVICE_RECORD_REVISION_GENERATION_SCOPE_CHANGED" });
        }
    }

    private async recoverStaleFinalizations(referenceDate: Date): Promise<void> {
        const staleBefore = new Date(referenceDate.getTime() - FINALIZATION_STALE_MS);
        const recovered = await this.prisma.service_record_case.updateMany({
            where: {
                status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
                AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED],
                finalizationStartedAt: { lte: staleBefore },
                snapshotChunks: {
                    none: {
                        status: "CREATE_REQUESTED",
                        createAttemptedAt: { gt: staleBefore },
                    },
                },
            },
            data: {
                status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                nextAttemptAt: referenceDate,
                lastError: "Recovered stale finalization claim",
                version: { increment: 1 },
            },
        });
        if (recovered.count > 0) {
            this.logger.warn(`Recovered ${recovered.count} stale service-record finalization claim(s)`);
        }
    }

    private async completeReviewedCases(limit: number): Promise<void> {
        const cases = await this.prisma.service_record_case.findMany({
            where: {
                status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
                AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED],
                eformsignDocs: {
                    some: { documentKind: "service_record_snapshot" },
                    none: {
                        documentKind: "service_record_snapshot",
                        statusType: { notIn: COMPLETED_DOCUMENT_STATUS_TYPES },
                    },
                },
            },
            select: {
                branchId: true,
                eformsignDocs: {
                    where: { documentKind: "service_record_snapshot" },
                    select: { documentId: true },
                },
            },
            take: limit,
        });
        for (const record of cases) {
            const triggerDocumentId = record.eformsignDocs[0]?.documentId;
            if (!triggerDocumentId) continue;
            await this.lifecycleService.completeServiceRecordSnapshotIfReady({
                branchId: record.branchId,
                documentId: triggerDocumentId,
            });
        }
    }

    private async promoteEligibleCases(referenceDate: Date, limit: number): Promise<void> {
        const candidates = await this.prisma.service_record_case.findMany({
            where: {
                AND: [CLIENT_NOT_TOMBSTONED, CASE_BABY_NOT_RETIRED],
                OR: [
                    { status: SERVICE_RECORD_CASE_STATUS.WAITING_FOR_END },
                    {
                        finalizationDueAt: { lte: referenceDate },
                        status: {
                            in: [
                                SERVICE_RECORD_CASE_STATUS.SCHEDULED,
                                SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                            ],
                        },
                    },
                ],
            },
            select: { id: true },
            orderBy: { finalizationDueAt: "asc" },
            take: limit,
        });
        for (const candidate of candidates) {
            await this.lifecycleService.recompute(candidate.id);
        }
    }

    private async closeInHouseCases(now: Date): Promise<number> {
        let cutoff: Date | null;
        try {
            cutoff = await readServiceRecordCutoff(this.prisma);
        } catch (error) {
            this.logger.error("Service record in-house close could not read the cutoff");
            captureServiceRecordError(error, { operation: "auto-finalize", handled: true });
            return 0;
        }
        if (cutoff === null) return 0;

        let candidates: InHouseCase[];
        try {
            candidates = await this.findInHouseCloseCandidates(this.prisma, cutoff, now);
        } catch (error) {
            this.logger.error("Service record in-house close could not read candidates");
            captureServiceRecordError(error, { operation: "auto-finalize", handled: true });
            return 0;
        }
        let closed = 0;
        for (const { id, branchId, clientId } of candidates) {
            try {
                const calendar = await this.holidayCalendar.forBranch(branchId, { fresh: true });
                const didClose = await this.prisma.$transaction(async (tx) => {
                    if (clientId !== null) {
                        await lockServiceRecordWriteSet(tx, { branchId, clientId, caseId: id });
                    } else if (!await lockServiceRecordCaseForWrite(tx, branchId, id)) {
                        throw new Error("Service record in-house close could not lock the case");
                    }

                    const lockedCutoff = await readServiceRecordCutoff(tx);
                    if (lockedCutoff === null) return false;
                    const target = { id, branchId, clientId };
                    if (!(await this.findInHouseCloseCandidates(tx, lockedCutoff, now, target)).length) return false;

                    await this.lifecycleService.recompute(id, tx, calendar, { preserveVersion: true });
                    if (!(await this.findInHouseCloseCandidates(tx, lockedCutoff, now, target)).length) return false;

                    const updated = await tx.service_record_case.updateMany({
                        where: { id, status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE },
                        data: {
                            status: SERVICE_RECORD_CASE_STATUS.COMPLETED,
                            finalizedAt: now,
                            documentsCompletedAt: now,
                            nextAttemptAt: null,
                            lastError: null,
                            version: { increment: 1 },
                        },
                    });
                    if (updated.count !== 1) throw new Error("Service record in-house close lost its ready case");
                    await tx.service_record_token.updateMany({
                        where: { serviceRecordCaseId: id, active: true },
                        data: { active: false, revokedAt: now },
                    });
                    await revokeRecordBundleMembers(tx, { branchId, caseId: id }, now);
                    return true;
                });
                if (didClose) closed += 1;
            } catch (error) {
                this.logger.error({ message: "Service record in-house close failed", caseId: id });
                captureServiceRecordError(error, { operation: "auto-finalize", handled: true, caseId: id });
                try {
                    await this.prisma.service_record_case.updateMany({
                        where: {
                            id,
                            status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
                            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
                        },
                        data: { nextAttemptAt: new Date(now.getTime() + IN_HOUSE_RETRY_DELAY_MS) },
                    });
                } catch (backoffError) {
                    this.logger.error({ message: "Service record in-house close backoff failed", caseId: id });
                    captureServiceRecordError(backoffError, { operation: "auto-finalize", handled: true, caseId: id });
                }
            }
        }
        return closed;
    }

    private findInHouseCloseCandidates(tx: Prisma.TransactionClient, cutoff: Date, now: Date, target?: InHouseCase) {
        const { kstDate, kstDayStart } = getServiceRecordKstDay(now);
        const today = kstDate.toISOString().slice(0, 10);
        const quietSince = new Date(now.getTime() - IN_HOUSE_QUIET_PERIOD_MS);
        // The quiet period correlates each candidate with its branch's cases for
        // the same client, or with just its own days when it has no client.
        return tx.$queryRaw<InHouseCase[]>(Prisma.sql`
            SELECT record.id, record.branch_id AS "branchId", record.client_id AS "clientId"
            FROM service_record_case record
            WHERE record.created_at >= ${cutoff}
              AND record.status = ${SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE}
              AND record.completed_at IS NOT NULL
              AND record.end_date < ${today}::date
              AND record.completed_at < ${kstDayStart}
              AND NOT EXISTS (
                  SELECT 1 FROM service_record_day day
                  WHERE day.service_record_case_id = record.id
                    AND day.locked = TRUE
                    AND day.period_mismatch_kept_at IS NULL
                    AND day.service_date >= ${today}::date
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM service_record_case household_case
                  JOIN service_record_day day ON day.service_record_case_id = household_case.id
                  WHERE day.updated_at > ${quietSince}
                    AND (
                        household_case.id = record.id
                        OR (household_case.branch_id = record.branch_id AND household_case.client_id = record.client_id)
                    )
              )
              AND (record.client_id IS NULL OR EXISTS (
                  SELECT 1 FROM client WHERE client.id = record.client_id AND client.deleted_at IS NULL
              ))
              AND (record.baby_id IS NULL OR EXISTS (
                  SELECT 1 FROM client_baby baby
                  WHERE baby.id = record.baby_id AND baby.branch_id = record.branch_id
                    AND baby.client_id = record.client_id AND baby.active = TRUE
              ))
              AND (record.next_attempt_at IS NULL OR record.next_attempt_at <= ${now})
              ${target ? Prisma.sql`
                  AND record.id = ${target.id}::uuid
                  AND record.branch_id = ${target.branchId}::uuid
                  AND record.client_id IS NOT DISTINCT FROM ${target.clientId}::integer
              ` : Prisma.empty}
            ORDER BY record.next_attempt_at ASC NULLS FIRST, record.completed_at ASC, record.id ASC
            LIMIT ${CASE_BATCH_SIZE}
        `);
    }

    private async recordFailure(
        serviceRecordCaseId: string,
        attempt: number,
        error: unknown,
    ): Promise<void> {
        captureServiceRecordError(error, {
            operation: "auto-finalize",
            handled: true,
            caseId: serviceRecordCaseId,
            retryCount: attempt,
        });
        const manualReview = await this.prisma.service_record_snapshot_chunk.count({
            where: { serviceRecordCaseId, status: "MANUAL_REVIEW" },
        });
        const delayMs = Math.min(
            5 * 60 * 1000 * (2 ** Math.max(0, attempt - 1)),
            MAX_RETRY_DELAY_MS,
        );
        const message = error instanceof Error ? error.message : String(error);
        await this.prisma.service_record_case.updateMany({
            where: {
                id: serviceRecordCaseId,
                status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
            },
            data: {
                status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                nextAttemptAt: manualReview > 0 ? null : new Date(Date.now() + delayMs),
                lastError: message.slice(0, 2000),
                version: { increment: 1 },
            },
        });
        this.logger.error(
            `Service record finalization failed: case=${serviceRecordCaseId}, attempt=${attempt}, manualReview=${manualReview > 0}`,
            error instanceof Error ? error.stack : String(error),
        );
    }
}
