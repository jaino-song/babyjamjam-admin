import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import {
    EFORMSIGN_DISPATCH_INTENT_STATUS,
    EformsignDispatchIntentEntity,
    type EformsignDispatchAction,
    type EformsignDispatchIntentStatus,
} from "domain/entities/eformsign-dispatch-intent.entity";
import {
    type IEformsignDispatchIntentRepository,
    type PrepareEformsignDispatchIntentInput,
    type ReconcileEformsignDispatchIntentInput,
    type OperatorDispatchIntentReconciliation,
} from "domain/repositories/eformsign-dispatch-intent.repository.interface";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { PrismaService } from "infrastructure/database/prisma.service";

import { CANCELLED_PROGRESS_STEP, MANUAL_RESOLVED_PROGRESS_STEP, SUPERSEDED_PROGRESS_STEP, parseManualClaim } from "domain/entities/eformsign-document-job.entity";
import { ContractRecoveryError, EMBEDDED_CONTRACT_CREATE_EXPOSED } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { lockAuthorityScope } from "../utils/eformsign-contract-authority";
import { assertLinkedIntent, lockedAuthorityJob } from "../utils/eformsign-contract-authority-release";

type IntentRow = Prisma.eformsign_dispatch_intentGetPayload<Record<string, never>>;

const isUniqueConstraintError = (error: unknown): boolean =>
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

const sameNullable = <T>(left: T | null | undefined, right: T | null | undefined): boolean =>
    (left ?? null) === (right ?? null);

const reconciliationConflict = () => new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));

function isExposedDraft(row: IntentRow): boolean {
    return row.action === "create_draft" && row.uncertainReason === EMBEDDED_CONTRACT_CREATE_EXPOSED;
}

function hasPostClaimInvestigation(reason: string | null, claimEnd: number, recordedAt: number): boolean {
    // The existing operator reason carries the UTC timestamp and provider-console findings.
    const timestamp = /^investigated_at=(\S+)\s+\S/.exec(reason?.trim() ?? "")?.[1];
    if (!timestamp) return false;
    const investigatedAt = Date.parse(timestamp);
    return investigatedAt > claimEnd && investigatedAt <= recordedAt
        && new Date(investigatedAt).toISOString() === timestamp;
}

@Injectable()
export class SbEformsignDispatchIntentRepository implements IEformsignDispatchIntentRepository {
    constructor(private readonly prisma: PrismaService) {}

    async prepare(input: PrepareEformsignDispatchIntentInput): Promise<EformsignDispatchIntentEntity> {
        const existing = await this.prisma.eformsign_dispatch_intent.findUnique({
            where: { businessKey: input.businessKey },
        });
        if (existing) {
            return this.assertIdentity(existing, input);
        }

        try {
            const created = await this.prisma.eformsign_dispatch_intent.create({
                data: {
                    branchId: input.branchId,
                    clientId: input.clientId ?? null,
                    localDocumentId: input.localDocumentId ?? null,
                    assignmentId: input.assignmentId ?? null,
                    providerDocumentId: input.providerDocumentId ?? null,
                    templateId: input.templateId ?? null,
                    action: input.action,
                    generation: input.generation,
                    businessKey: input.businessKey,
                    fingerprint: input.fingerprint,
                    status: EFORMSIGN_DISPATCH_INTENT_STATUS.PREPARED,
                },
            });
            return this.toDomain(created);
        } catch (error) {
            if (!isUniqueConstraintError(error)) throw error;
            const concurrent = await this.prisma.eformsign_dispatch_intent.findUnique({
                where: { businessKey: input.businessKey },
            });
            if (!concurrent) throw error;
            return this.assertIdentity(concurrent, input);
        }
    }

    async claim(
        intentId: string,
        branchId: string,
    ): Promise<{ intent: EformsignDispatchIntentEntity; claimed: boolean } | null> {
        const current = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        if (!current) return null;

        const nextAttemptCount = current.attemptCount + 1;
        const claimed = await this.prisma.eformsign_dispatch_intent.updateMany({
            where: {
                id: intentId,
                branchId,
                attemptCount: current.attemptCount,
                status: {
                    in: [
                        EFORMSIGN_DISPATCH_INTENT_STATUS.PREPARED,
                        EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_NOT_DELIVERED,
                    ],
                },
            },
            data: {
                status: EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED,
                attemptCount: { increment: 1 },
                startedAt: new Date(),
                uncertainAt: null,
                uncertainReason: null,
                reconciledAt: null,
                reconciledOutcome: null,
                reconciledByUserId: null,
                reconciliationReason: null,
            },
        });
        const row = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        const claimedByThisAttempt = claimed.count === 1
            && row?.status === EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED
            && row.attemptCount === nextAttemptCount;
        return row ? { intent: this.toDomain(row), claimed: claimedByThisAttempt } : null;
    }

    async markAccepted(
        intentId: string,
        branchId: string,
        attemptCount: number,
        providerDocumentId: string,
        providerReceipt?: unknown,
    ): Promise<EformsignDispatchIntentEntity | null> {
        const normalizedProviderDocumentId = providerDocumentId.trim();
        if (!normalizedProviderDocumentId) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        const current = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        if (!current) return null;
        if (
            current.providerDocumentId
            && current.providerDocumentId !== normalizedProviderDocumentId
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        if (
            current.status !== EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED
            && current.status !== EFORMSIGN_DISPATCH_INTENT_STATUS.UNCERTAIN
        ) {
            // An accepted/reconciled row is terminal and must not be overwritten by
            // a late response from another attempt. Prepared/non-delivery rows are
            // similarly owned by the next claim.
            return this.toDomain(current);
        }
        if (current.attemptCount !== attemptCount) {
            return this.toDomain(current);
        }

        const updated = await this.prisma.eformsign_dispatch_intent.updateMany({
            where: {
                id: intentId,
                branchId,
                attemptCount,
                status: {
                    in: [
                        EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED,
                        EFORMSIGN_DISPATCH_INTENT_STATUS.UNCERTAIN,
                    ],
                },
            },
            data: {
                status: EFORMSIGN_DISPATCH_INTENT_STATUS.ACCEPTED,
                providerDocumentId: normalizedProviderDocumentId,
                providerAcceptedAt: new Date(),
                uncertainAt: null,
                uncertainReason: null,
                ...(providerReceipt === undefined
                    ? {}
                    : { providerReceipt: providerReceipt as Prisma.InputJsonValue }),
            },
        });
        const row = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        if (!row) return null;
        if (updated.count === 0 && row.status === EFORMSIGN_DISPATCH_INTENT_STATUS.ACCEPTED) {
            if (row.providerDocumentId && row.providerDocumentId !== normalizedProviderDocumentId) {
                throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }
        }
        return this.toDomain(row);
    }

    async markUncertain(
        intentId: string,
        branchId: string,
        attemptCount: number,
        reason: string,
        providerDocumentId?: string | null,
    ): Promise<EformsignDispatchIntentEntity | null> {
        const current = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        if (!current) return null;
        if (
            providerDocumentId
            && current.providerDocumentId
            && providerDocumentId.trim() !== current.providerDocumentId
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        if (current.status !== EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED) {
            return this.toDomain(current);
        }
        if (current.attemptCount !== attemptCount) {
            return this.toDomain(current);
        }

        const updated = await this.prisma.eformsign_dispatch_intent.updateMany({
            where: {
                id: intentId,
                branchId,
                attemptCount,
                status: EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED,
            },
            data: {
                status: EFORMSIGN_DISPATCH_INTENT_STATUS.UNCERTAIN,
                uncertainAt: new Date(),
                uncertainReason: reason.trim().slice(0, 500),
                ...(providerDocumentId?.trim() ? { providerDocumentId: providerDocumentId.trim() } : {}),
            },
        });
        const row = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        return row ? this.toDomain(row) : updated.count > 0 ? null : this.toDomain(current);
    }

    async releaseBeforeSend(
        intentId: string,
        branchId: string,
        attemptCount: number,
        reason: string,
    ): Promise<EformsignDispatchIntentEntity | null> {
        const current = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        if (!current) return null;
        if (current.status !== EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED) {
            return this.toDomain(current);
        }
        if (current.attemptCount !== attemptCount) {
            return this.toDomain(current);
        }

        await this.prisma.eformsign_dispatch_intent.updateMany({
            where: {
                id: intentId,
                branchId,
                attemptCount,
                status: EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED,
            },
            data: {
                status: EFORMSIGN_DISPATCH_INTENT_STATUS.PREPARED,
                uncertainReason: `pre_send:${reason.trim()}`.slice(0, 500),
                startedAt: null,
            },
        });
        const row = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        return row ? this.toDomain(row) : null;
    }

    async reconcile(input: ReconcileEformsignDispatchIntentInput): Promise<EformsignDispatchIntentEntity | null> {
        return this.reconcileIntent(this.prisma, input);
    }

    async reconcileForOperator(input: OperatorDispatchIntentReconciliation): Promise<EformsignDispatchIntentEntity | null> {
        if (input.outcome === "delivered" && !input.jobId) return this.reconcile(input);
        const requestedAt = Date.now();
        try {
            return await this.prisma.$transaction(async tx => {
                const peek = await tx.eformsign_dispatch_intent.findFirst({
                    where: { id: input.intentId, branchId: input.branchId },
                });
                if (!peek) return null;
                if (input.outcome === "not_delivered" && isExposedDraft(peek)) {
                    return this.reconcileExposedDraft(tx, input, peek, requestedAt);
                }
                if (peek.action !== "create" || peek.clientId === null) {
                    if (input.jobId) throw reconciliationConflict();
                    return this.reconcileIntent(tx, input);
                }

                // Match the worker and enqueue lock order. Recheck the linked attempt
                // before recording the operator's attestation in the dispatch ledger.
                const [authority] = await lockAuthorityScope(tx, input.branchId, [peek.clientId]);
                if (!authority || authority.creationIntentId !== peek.id) {
                    if (input.jobId) throw reconciliationConflict();
                    return this.reconcileIntent(tx, input);
                }
                if (input.outcome !== "not_delivered" || input.jobId !== authority.creationJobId
                    || input.attemptCount === undefined || input.providerDocumentId) throw reconciliationConflict();
                const job = await lockedAuthorityJob(tx, authority);
                const client = await tx.client.findUnique({ where: { id: peek.clientId }, select: { eDocId: true } });
                if (!client || client.eDocId !== authority.priorDocumentId
                    || !["creation_pending", "creation_uncertain", "reserved"].includes(authority.phase)
                    || authority.providerDocumentId !== null || authority.humanIntentId
                    || (authority.claimExpiresAt && authority.claimExpiresAt.getTime() > Date.now())
                    || !["failed", "requires_attention"].includes(job.status) || job.leaseToken !== null || job.documentId !== null
                    || parseManualClaim(job.progressStep)
                    || [CANCELLED_PROGRESS_STEP, SUPERSEDED_PROGRESS_STEP, MANUAL_RESOLVED_PROGRESS_STEP].includes(job.progressStep ?? "")) throw reconciliationConflict();

                await tx.$queryRaw(Prisma.sql`SELECT id FROM eformsign_dispatch_intent
                    WHERE id = ${peek.id}::uuid FOR UPDATE`);
                const intent = await tx.eformsign_dispatch_intent.findUnique({ where: { id: peek.id } });
                if (!intent || intent.attemptCount < 1 || intent.attemptCount !== input.attemptCount
                    || !["uncertain", "reconciled_not_delivered"].includes(intent.status)
                    || intent.providerDocumentId !== null || intent.providerAcceptedAt !== null || intent.providerReceipt !== null) throw reconciliationConflict();
                assertLinkedIntent(authority, job, intent, "create");
                return this.reconcileIntent(tx, input);
            });
        } catch (error) {
            if (error instanceof ContractRecoveryError) throw reconciliationConflict();
            throw error;
        }
    }

    private async reconcileExposedDraft(
        tx: Prisma.TransactionClient, input: OperatorDispatchIntentReconciliation, peek: IntentRow, requestedAt: number,
    ): Promise<EformsignDispatchIntentEntity | null> {
        if (peek.clientId === null || input.providerDocumentId) throw reconciliationConflict();

        // Use the same client -> authority -> job -> intent order as recovery and retirement.
        const [authority] = await lockAuthorityScope(tx, input.branchId, [peek.clientId]);
        if (!authority || authority.draftIntentId !== peek.id
            || (input.jobId !== undefined && input.jobId !== authority.creationJobId)) throw reconciliationConflict();
        const job = await lockedAuthorityJob(tx, authority);
        await tx.$queryRaw(Prisma.sql`SELECT id FROM eformsign_dispatch_intent
            WHERE id = ${peek.id}::uuid AND branch_id = ${input.branchId}::uuid FOR UPDATE`);
        const intent = await tx.eformsign_dispatch_intent.findFirst({ where: { id: peek.id, branchId: input.branchId } });
        if (!intent || !isExposedDraft(intent)) throw reconciliationConflict();
        assertLinkedIntent(authority, job, intent, "create_draft");

        const claimEnd = authority.claimExpiresAt?.getTime();
        if (claimEnd === undefined || !intent.uncertainAt
            || intent.uncertainAt.getTime() >= claimEnd) throw reconciliationConflict();
        if (claimEnd > requestedAt) {
            throw new ConflictException(codeOnlyProblemBody("DOCUMENT_DISPATCH_IN_PROGRESS"));
        }
        const reason = input.reason.trim().slice(0, 500);
        if (authority.phase !== "creation_uncertain" || authority.providerDocumentId !== null
            || authority.humanIntentId !== null || !["failed", "requires_attention"].includes(job.status)
            || job.leaseToken !== null || job.documentId !== null || parseManualClaim(job.progressStep)
            || [CANCELLED_PROGRESS_STEP, SUPERSEDED_PROGRESS_STEP, MANUAL_RESOLVED_PROGRESS_STEP].includes(job.progressStep ?? "")
            || intent.attemptCount !== 1 || input.attemptCount !== intent.attemptCount
            || !["uncertain", "reconciled_not_delivered"].includes(intent.status)
            || intent.providerDocumentId !== null || intent.providerAcceptedAt !== null || intent.providerReceipt !== null
            || !hasPostClaimInvestigation(reason, claimEnd, requestedAt)) throw reconciliationConflict();

        if (intent.status === "reconciled_not_delivered" && intent.reconciledAt && intent.reconciledByUserId
            && hasPostClaimInvestigation(intent.reconciliationReason, claimEnd, intent.reconciledAt.getTime())) {
            return this.toDomain(intent);
        }
        return this.reconcileIntent(tx, { ...input, reason }, intent);
    }

    private async reconcileIntent(
        tx: Prisma.TransactionClient, input: ReconcileEformsignDispatchIntentInput, lockedExposedDraft?: IntentRow,
    ): Promise<EformsignDispatchIntentEntity | null> {
        const row = lockedExposedDraft ?? await tx.eformsign_dispatch_intent.findFirst({
            where: { id: input.intentId, branchId: input.branchId },
        });
        if (!row) return null;
        if (input.outcome === "not_delivered" && isExposedDraft(row) && !lockedExposedDraft) throw reconciliationConflict();

        if (
            input.providerDocumentId
            && row.providerDocumentId
            && input.providerDocumentId.trim() !== row.providerDocumentId
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        if (
            input.outcome === "not_delivered"
            && (
                row.status === EFORMSIGN_DISPATCH_INTENT_STATUS.ACCEPTED
                || row.status === EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_DELIVERED
            )
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        // A STARTED intent still owns an in-flight provider attempt. Marking it
        // not-delivered here would release the durable claim while the provider
        // request can still succeed, allowing a retry to create a duplicate.
        // Callers must first persist UNCERTAIN (after the provider attempt has
        // ended) or release the claim before asking an operator to reconcile it.
        if (
            input.outcome === "not_delivered"
            && row.status === EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED
        ) {
            throw new ConflictException(codeOnlyProblemBody("DOCUMENT_DISPATCH_IN_PROGRESS"));
        }

        if (
            (input.outcome === "delivered" && row.status === EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_DELIVERED)
            || (
                input.outcome === "not_delivered"
                && row.status === EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_NOT_DELIVERED
                && !lockedExposedDraft
            )
        ) {
            return this.toDomain(row);
        }

        const nextStatus = input.outcome === "delivered"
            ? EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_DELIVERED
            : EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_NOT_DELIVERED;
        // A create intent may carry a remote id discovered during an uncertain
        // attempt. Once an operator confirms non-delivery, that orphan id must
        // not fence the next create receipt. Finalize intents retain their
        // provider id because it is the document being finalized.
        const clearCreateReceipt = input.outcome === "not_delivered" && row.action === "create";
        const expectedAttemptCount = input.attemptCount ?? row.attemptCount;
        if (input.attemptCount !== undefined && input.attemptCount !== row.attemptCount) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        const updated = await tx.eformsign_dispatch_intent.updateMany({
            where: {
                id: row.id,
                branchId: input.branchId,
                attemptCount: expectedAttemptCount,
                ...(input.outcome === "not_delivered"
                    ? {
                        ...(row.action === "create_draft" ? { uncertainReason: row.uncertainReason } : {}),
                        status: {
                            notIn: [
                                EFORMSIGN_DISPATCH_INTENT_STATUS.ACCEPTED,
                                EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED,
                                EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_DELIVERED,
                            ],
                        },
                    }
                    : {}),
            },
            data: {
                status: nextStatus,
                reconciledAt: new Date(),
                reconciledOutcome: input.outcome,
                reconciledByUserId: input.actorUserId,
                reconciliationReason: input.reason.trim().slice(0, 500),
                ...(clearCreateReceipt
                    ? { providerDocumentId: null }
                    : input.providerDocumentId?.trim()
                    ? { providerDocumentId: input.providerDocumentId.trim() }
                    : {}),
            },
        });
        if (updated.count === 0) {
            const current = await tx.eformsign_dispatch_intent.findFirst({
                where: { id: row.id, branchId: input.branchId },
            });
            if (current && current.attemptCount !== expectedAttemptCount) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            if (input.outcome === "not_delivered" && current && isExposedDraft(current)) throw reconciliationConflict();
            if (
                input.outcome === "not_delivered"
                && current
                && (
                    current.status === EFORMSIGN_DISPATCH_INTENT_STATUS.ACCEPTED
                    || current.status === EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED
                    || current.status === EFORMSIGN_DISPATCH_INTENT_STATUS.RECONCILED_DELIVERED
                )
            ) {
                throw new ConflictException(
                    current.status === EFORMSIGN_DISPATCH_INTENT_STATUS.STARTED
                        ? "진행 중인 전자문서는 미전달로 변경할 수 없습니다."
                        : "이미 전달된 전자문서는 미전달로 변경할 수 없습니다.",
                );
            }
            return current ? this.toDomain(current) : null;
        }
        const current = await tx.eformsign_dispatch_intent.findFirst({
            where: { id: row.id, branchId: input.branchId },
        });
        return current ? this.toDomain(current) : null;
    }

    async findById(branchId: string, intentId: string): Promise<EformsignDispatchIntentEntity | null> {
        const row = await this.prisma.eformsign_dispatch_intent.findFirst({
            where: { id: intentId, branchId },
        });
        return row ? this.toDomain(row) : null;
    }

    private assertIdentity(
        row: IntentRow,
        input: PrepareEformsignDispatchIntentInput,
    ): EformsignDispatchIntentEntity {
        if (
            row.branchId !== input.branchId
            || row.action !== input.action
            || row.generation !== input.generation
            || row.fingerprint !== input.fingerprint
            || !sameNullable(row.clientId, input.clientId)
            || !sameNullable(row.localDocumentId, input.localDocumentId)
            || !sameNullable(row.assignmentId, input.assignmentId)
            || !sameNullable(row.templateId, input.templateId)
            || (
                Boolean(input.providerDocumentId)
                && Boolean(row.providerDocumentId)
                && row.providerDocumentId !== input.providerDocumentId
            )
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        return this.toDomain(row);
    }

    private toDomain(row: IntentRow): EformsignDispatchIntentEntity {
        return new EformsignDispatchIntentEntity({
            id: row.id,
            branchId: row.branchId,
            clientId: row.clientId,
            localDocumentId: row.localDocumentId,
            assignmentId: row.assignmentId,
            providerDocumentId: row.providerDocumentId,
            templateId: row.templateId,
            action: row.action as EformsignDispatchAction,
            generation: row.generation,
            businessKey: row.businessKey,
            fingerprint: row.fingerprint,
            status: row.status as EformsignDispatchIntentStatus,
            attemptCount: row.attemptCount,
            startedAt: row.startedAt,
            providerAcceptedAt: row.providerAcceptedAt,
            uncertainAt: row.uncertainAt,
            uncertainReason: row.uncertainReason,
            providerReceipt: row.providerReceipt,
            reconciledAt: row.reconciledAt,
            reconciledOutcome:
                row.reconciledOutcome === "delivered" || row.reconciledOutcome === "not_delivered"
                    ? row.reconciledOutcome
                    : null,
            reconciledByUserId: row.reconciledByUserId,
            reconciliationReason: row.reconciliationReason,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        });
    }
}
