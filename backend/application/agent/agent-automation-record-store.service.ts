import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { isAgentAutomationOperationValid, type AgentAutomationAuthority, type AgentAutomationCoverage, type AgentAutomationCoverageScope, type AgentAutomationEffect, type AgentAutomationGrandfatheredScope, type AgentAutomationScope, type AgentAutomationTaskCommitReference } from "domain/entities/agent-automation-consent";
import { AGENT_AUTOMATION_RECORD_CANCEL_REASON, AGENT_AUTOMATION_RECORD_PAYLOAD_KEY, AGENT_AUTOMATION_TASK_SCOPE_CANCEL_REASON } from "domain/constants/agent-automation-storage";
import { MESSAGE_AUTOMATION_INTENT_RULE_ID } from "domain/constants/message-automation-intent";
import { CLIENT_TERMINATION_MESSAGE_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { MessageTriggerEventType, MessageTriggerOffsetType, MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { runSystemScope } from "infrastructure/tenant/run-system-scope";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { isTerminationCoveredJob } from "application/services/client-termination-message-cancel";
import type { AgentContext } from "./agent-context";
import { recordAgentActionEffect, readAgentActionEffect, type AgentActionEffectReceipt } from "./agent-action-effect-receipt";
import { parseTaskAutomationArtifact, TASK_AUTOMATION_ARTIFACT_KEY, type AgentTaskAutomationArtifact } from "./agent-task-automation-artifact";
import { agentAutomationEffectDigest, agentAutomationRecordDigest, agentAutomationScheduleIdentity, canonicalAgentAutomationEffects } from "./agent-automation-consent";
import { agentAutomationCoverageRecordDigest, agentAutomationCoverageScope, agentAutomationGrandfatheredFingerprint, canonicalAgentAutomationGrandfatheredScopes } from "./agent-automation-coverage";
import { AgentAutomationCoverageScopeStorageSchema, AgentAutomationReceiptMetadataSchema, AgentAutomationScopeStorageSchema, AgentAutomationTaskCommitReferenceSchema, parseAgentAutomationTaskCommitReference } from "./agent-automation-storage.schema";
import { agentAutomationRecordKey, agentAutomationRecordPrefix, createAgentAutomationTerminalRecord, decodeAgentAutomationTerminalRow,
    isCoverage, type AgentAutomationCommit, type AgentAutomationStoredRecord, type AgentAutomationTerminalRecord } from "./agent-automation-terminal-record";

const MAX_CHAIN = 4096;
const MAX_AFFECTED_JOBS = 500;

type AgentAutomationAffectedJobRow = {
    id: string;
    branchId: string | null;
    ruleId: string;
    status: string;
    scheduledFor: Date;
    recipientPhone: string | null;
    payload: Prisma.JsonValue;
    updatedAt: Date;
    claimToken: string | null;
    dedupeKey: string;
    canceledByUser: boolean;
};

function affectedJobVersion(job: AgentAutomationAffectedJobRow): string {
    return agentBindingHash(JSON.parse(JSON.stringify({
        id: job.id,
        branchId: job.branchId,
        ruleId: job.ruleId,
        status: job.status,
        scheduledFor: job.scheduledFor,
        recipientPhone: job.recipientPhone,
        payload: job.payload,
        updatedAt: job.updatedAt,
        claimToken: job.claimToken,
        dedupeKey: job.dedupeKey,
        canceledByUser: job.canceledByUser,
    })) as unknown);
}

export class AgentAutomationRecordRefusedError extends Error {
    constructor() {
        super("Automation record transaction refused");
        this.name = AgentAutomationRecordRefusedError.name;
    }
}

function refuse(): never { throw new AgentAutomationRecordRefusedError(); }

export interface AgentAutomationTaskMutation {
    clientId: number;
    result: Record<string, unknown>;
    /** Derived by the trusted source owner under this transaction, never request JSON. */
    coverages: Array<{ scope: AgentAutomationCoverageScope; grandfatheredScopes: AgentAutomationGrandfatheredScope[] }>;
    /** Mutable source jobs inspected by the planner and fenced by id/version. */
    affectedJobs: Array<{ id: string; version: string }>;
}
export interface AgentAutomationCommittedBatch {
    authorities: AgentAutomationAuthority[];
    coverages: AgentAutomationCoverage[];
}

export function agentAutomationTaskCommitReference(input: {
    actionId: string;
    taskId: string;
    taskRevision: number;
    batch: AgentAutomationCommittedBatch;
}): AgentAutomationTaskCommitReference {
    const authorities = input.batch.authorities.map(({ id, recordDigest, scope }) => ({
        id, recordDigest, scopeDigest: agentBindingHash(scope),
    }));
    const coverages = input.batch.coverages.map(({ id, recordDigest, scope }) => ({
        id, recordDigest, scopeDigest: agentBindingHash(scope),
    }));
    const canonical = {
        version: 1 as const,
        actionId: input.actionId,
        taskId: input.taskId,
        taskRevision: input.taskRevision,
        authorities: [...authorities].sort((a, b) => a.scopeDigest.localeCompare(b.scopeDigest)),
        coverages: [...coverages].sort((a, b) => a.scopeDigest.localeCompare(b.scopeDigest)),
    };
    return AgentAutomationTaskCommitReferenceSchema.parse({ ...canonical, commitDigest: agentBindingHash(canonical) });
}
export interface AgentAutomationLineageEvidence {
    batch: AgentAutomationCommittedBatch;
    /** Logical create subjects are established by the physical commit, never by job JSON. */
    creationSubjects: Array<{ authorityId: string; taskId: string }>;
}

/**
 * Owns the terminal namespace. It exposes no generic append/update/delete operation.
 * The trusted capability must replan/CAS and save its customer in prepare, then
 * stage its intent/cancellations in stage. Every callback uses this same branch
 * transaction; no provider or model work is permitted inside either callback.
 * This store alone is not a materialization or dispatch permission resolver.
 */
@Injectable()
export class AgentAutomationRecordStoreService {
    constructor(private readonly branchLocks: MessageAutomationBranchLockService) {}

    async runTaskMutation(
        context: AgentContext,
        inputArtifact: AgentTaskAutomationArtifact,
        prepare: (transaction: Prisma.TransactionClient) => Promise<AgentAutomationTaskMutation>,
        stage: (transaction: Prisma.TransactionClient, batch: AgentAutomationCommittedBatch) => Promise<void>,
        transaction?: Prisma.TransactionClient,
    ): Promise<AgentActionEffectReceipt> {
        const artifact = parseTaskAutomationArtifact(inputArtifact);
        if (!artifact || context.actionId !== artifact.actionId || context.sessionId !== artifact.sessionId
            || context.principal.userId !== artifact.userId || context.principal.branchId !== artifact.branchId) refuse();
        return this.branchLocks.runExclusive(artifact.branchId, async (tx) => {
            const action = await tx.agent_action.findFirst({ where: { id: artifact.actionId, userId: artifact.userId,
                branchId: artifact.branchId, sessionId: artifact.sessionId, taskId: artifact.taskId, taskRevision: artifact.taskRevision,
                capability: artifact.capability, inputHash: artifact.inputHash }, select: { status: true, proposal: true, effectReceipt: true } });
            const proposal = action?.proposal as Record<string, unknown> | undefined;
            if (!action || agentBindingHash(proposal?.[TASK_AUTOMATION_ARTIFACT_KEY]) !== agentBindingHash(artifact)) refuse();
            if (action.effectReceipt !== null) {
                const receipt = await readAgentActionEffect(tx, context, artifact.capability);
                if (!receipt) refuse();
                await this.verifyReplay(tx, artifact, receipt);
                return receipt;
            }
            if (action.status !== "executing") refuse();
            const mutation = await prepare(tx);
            if (!Number.isSafeInteger(mutation.clientId) || mutation.clientId < 1 || mutation.coverages.length > 500
                || (artifact.targetClientId !== null && mutation.clientId !== artifact.targetClientId)) refuse();
            const client = await tx.client.findFirst({
                where: { id: mutation.clientId, branchId: artifact.branchId },
                select: { id: true, createdAt: true, serviceStatus: true },
            });
            if (!client?.createdAt) refuse();
            const clientIdentity = agentBindingHash({ version: 1, resource: "client", id: client.id, createdAt: client.createdAt.toISOString() });
            if (artifact.impact.clientIdentity !== null && clientIdentity !== artifact.impact.clientIdentity) refuse();
            await this.cancelAffectedJobs(tx, artifact.branchId, mutation.affectedJobs, client.serviceStatus);
            const recordedAt = new Date().toISOString();
            const origin = { kind: "task" as const, actionId: artifact.actionId, userId: artifact.userId,
                taskId: artifact.taskId, taskRevision: artifact.taskRevision, consentEventId: artifact.consent.binding?.consentEventId ?? null };
            const mutationDigest = agentBindingHash({ actionId: artifact.actionId, inputHash: artifact.inputHash,
                clientId: client.id, clientIdentity, sourceGuard: artifact.impact.sourceGuard });
            const batch: AgentAutomationCommittedBatch = { authorities: [], coverages: [] };
            const coverageKeys = new Set<string>();
            const candidates = [...mutation.coverages].sort((a, b) => agentAutomationRecordPrefix("coverage", a.scope).localeCompare(agentAutomationRecordPrefix("coverage", b.scope)));
            for (const candidate of candidates) {
                const scope = AgentAutomationCoverageScopeStorageSchema.parse(candidate.scope);
                await this.verifyResource(tx, scope, artifact.branchId, client.id, clientIdentity);
                const key = agentAutomationRecordPrefix("coverage", scope);
                if (coverageKeys.has(key)) refuse();
                coverageKeys.add(key);
                const existing = await this.load(tx, "coverage", scope);
                const head = this.head(existing, scope);
                const record: AgentAutomationCoverage = { kind: "coverage", version: 1, id: randomUUID(), scope,
                    sequence: (head?.record.sequence ?? 0) + 1, previousId: head?.record.id ?? null, origin, mutationDigest,
                    grandfatheredScopes: canonicalAgentAutomationGrandfatheredScopes(scope, candidate.grandfatheredScopes), recordedAt, recordDigest: "" };
                record.recordDigest = agentAutomationCoverageRecordDigest(record);
                batch.coverages.push(record);
            }
            if (artifact.capability === "clients.create" && (!batch.coverages.some(({ scope }) => scope.kind === "client-rule")
                || batch.coverages.some(({ grandfatheredScopes }) => grandfatheredScopes.length > 0))) refuse();
            for (const effect of artifact.impact.effects) {
                const schedule = effect.scheduleId === null ? null : await tx.employee_schedule.findFirst({
                    where: { id: effect.scheduleId, branchId: artifact.branchId, clientId: client.id }, select: { incarnationId: true } });
                if (effect.scheduleId !== null && !schedule) refuse();
                const scope = AgentAutomationScopeStorageSchema.parse({ branchId: artifact.branchId, clientId: client.id, clientIdentity,
                    kind: effect.kind, ruleId: effect.ruleId, scheduleId: effect.scheduleId,
                    scheduleIdentity: schedule ? agentAutomationScheduleIdentity(schedule.incarnationId) : null, recipientType: effect.recipientType });
                if (!coverageKeys.has(agentAutomationRecordPrefix("coverage", agentAutomationCoverageScope(scope)))) refuse();
                const existing = await this.load(tx, "authority", scope);
                const head = this.head(existing, scope);
                const record: AgentAutomationAuthority = { version: 1, id: randomUUID(), scope, origin,
                    sequence: (head?.record.sequence ?? 0) + 1, previousId: head?.record.id ?? null,
                    decision: artifact.consent.choice === "yes" && !artifact.noSend ? "allow" : "deny", noSend: artifact.noSend,
                    effects: [effect], scopeEffectDigest: agentAutomationEffectDigest([effect]), reviewedEffectDigest: artifact.question.effectDigest,
                    reviewedPolicyDigest: artifact.question.policyDigest, recordedAt, recordDigest: "" };
                record.recordDigest = agentAutomationRecordDigest(record);
                batch.authorities.push(record);
            }
            const records: AgentAutomationStoredRecord[] = [...batch.coverages, ...batch.authorities];
            const reference = (record: AgentAutomationStoredRecord) => ({ id: record.id, recordDigest: record.recordDigest, scopeDigest: agentBindingHash(record.scope) });
            const metadata = records.length ? { automation: AgentAutomationReceiptMetadataSchema.parse({ version: 1,
                taskId: artifact.taskId, taskRevision: artifact.taskRevision, questionRef: artifact.question.questionRef,
                reviewedEffectDigest: artifact.question.effectDigest, reviewedPolicyDigest: artifact.question.policyDigest,
                authorities: batch.authorities.map(reference), coverages: batch.coverages.map(reference) }) } : undefined;
            await stage(tx, structuredClone(batch));
            const receipt = await recordAgentActionEffect(tx, context, artifact.capability, "client", client.id, mutation.result, metadata);
            if (records.length) await this.ensureInternalRule(tx);
            for (const record of records) {
                const terminal = createAgentAutomationTerminalRecord(record, { version: 1, kind: "task", actionId: artifact.actionId,
                    userId: artifact.userId, taskId: artifact.taskId, taskRevision: artifact.taskRevision, questionRef: artifact.question.questionRef,
                    inputHash: artifact.inputHash, capability: artifact.capability, resourceId: client.id,
                    receiptDigest: agentBindingHash(receipt), recordedAt });
                await this.persistTerminalRecord(tx, record, terminal.commit);
            }
            return receipt;
        }, transaction);
    }

    /** Call from the current branch transaction; strict physical decoding precedes any resolver. */
    async readLineages(transaction: Prisma.TransactionClient, scope: AgentAutomationScope): Promise<AgentAutomationCommittedBatch> {
        return (await this.readLineageEvidence(transaction, scope)).batch;
    }

    /**
     * Verify that a task-origin intent carrier points at the exact terminal
     * records committed by that task.  The reference is intentionally small;
     * all authority still comes from strict physical rows in this transaction.
     */
    async verifyTaskCommitReference(
        transaction: Prisma.TransactionClient,
        reference: AgentAutomationTaskCommitReference,
        branchId: string,
    ): Promise<boolean> {
        const parsed = parseAgentAutomationTaskCommitReference(reference);
        if (!parsed) return false;
        const refs = [
            ...parsed.authorities.map((value) => ({ ...value, kind: "authority" as const })),
            ...parsed.coverages.map((value) => ({ ...value, kind: "coverage" as const })),
        ];
        if (!refs.length) return false;
        const rows = await transaction.message_trigger_job.findMany({
            where: { branchId, id: { in: refs.map(({ id }) => id) } },
        });
        if (rows.length !== refs.length) return false;
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const ref of refs) {
            const row = byId.get(ref.id);
            if (!row) return false;
            const terminal = decodeAgentAutomationTerminalRow(row);
            if (!terminal || (isCoverage(terminal.record) ? ref.kind !== "coverage" : ref.kind !== "authority")
                || terminal.commit.kind !== "task"
                || terminal.commit.actionId !== parsed.actionId
                || terminal.commit.taskId !== parsed.taskId
                || terminal.commit.taskRevision !== parsed.taskRevision
                || terminal.record.recordDigest !== ref.recordDigest
                || agentBindingHash(terminal.record.scope) !== ref.scopeDigest
                || terminal.record.scope.branchId !== branchId) return false;
        }
        return true;
    }

    /**
     * Append a trusted ordinary replacement for an already-known task scope.
     * The caller must pass the same transaction that owns the ordinary source
     * mutation.  Legacy scopes remain untouched; only a task-rooted exact or
     * coverage lineage can be superseded here.
     */
    async appendOrdinarySuccessors(
        transaction: Prisma.TransactionClient,
        params: {
            branchId: string;
            clientId: number;
            mutationId: string;
            operation: "client-write" | "schedule-write";
            effects: readonly AgentAutomationEffect[];
        },
    ): Promise<void> {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.mutationId)
            || !["client-write", "schedule-write"].includes(params.operation)
            || !Number.isSafeInteger(params.clientId) || params.clientId < 1 || !Array.isArray(params.effects)
            || params.effects.length > MAX_AFFECTED_JOBS) {
            throw new AgentAutomationRecordRefusedError();
        }
        let effects: AgentAutomationEffect[];
        try {
            effects = canonicalAgentAutomationEffects(params.effects);
        } catch {
            throw new AgentAutomationRecordRefusedError();
        }
        if (!effects.length) return;
        await this.branchLocks.runExclusive(params.branchId, async (tx) => {
            const client = await tx.client.findFirst({
                where: { id: params.clientId, branchId: params.branchId },
                select: { id: true, createdAt: true },
            });
            if (!client?.createdAt) throw new AgentAutomationRecordRefusedError();
            const clientIdentity = agentBindingHash({ version: 1, resource: "client", id: client.id, createdAt: client.createdAt.toISOString() });
            const pendingCoverages: Array<{ record: AgentAutomationCoverage; commit: AgentAutomationCommit }> = [];
            const pendingAuthorities: Array<{ record: AgentAutomationAuthority; commit: AgentAutomationCommit }> = [];
            for (const effect of effects) {
                if (!isAgentAutomationOperationValid(effect)
                    || (params.operation === "client-write" && effect.kind !== "client-rule" && effect.kind !== "caregiver-service")
                    || (params.operation === "schedule-write" && !["employee-assignment", "service-record-link", "caregiver-service"].includes(effect.kind))) {
                    throw new AgentAutomationRecordRefusedError();
                }
                const schedule = effect.scheduleId === null ? null : await tx.employee_schedule.findFirst({
                    where: { id: effect.scheduleId, branchId: params.branchId, clientId: params.clientId },
                    select: { incarnationId: true },
                });
                if (effect.scheduleId !== null && !schedule) throw new AgentAutomationRecordRefusedError();
                const scope = AgentAutomationScopeStorageSchema.parse({
                    branchId: params.branchId,
                    clientId: params.clientId,
                    clientIdentity,
                    kind: effect.kind,
                    ruleId: effect.ruleId,
                    scheduleId: effect.scheduleId,
                    scheduleIdentity: schedule ? agentAutomationScheduleIdentity(schedule.incarnationId) : null,
                    recipientType: effect.recipientType,
                });
                const evidence = await this.readLineageEvidence(tx, scope);
                const exactHead = evidence.batch.authorities.at(-1);
                const coverageScope = agentAutomationCoverageScope(scope);
                const coverageHead = evidence.batch.coverages.at(-1);
                if (!exactHead && !coverageHead) continue;

                const effectDigest = agentAutomationEffectDigest([effect]);
                const mutationDigest = agentBindingHash({ version: 1, mutationId: params.mutationId,
                    operation: params.operation, scope: agentBindingHash(scope), effectDigest });
                const recordedAt = new Date().toISOString();
                const commit: AgentAutomationCommit = {
                    version: 1,
                    kind: "ordinary",
                    mutationId: params.mutationId,
                    operation: params.operation,
                    resourceId: params.clientId,
                    recordedAt,
                };

                if (exactHead) {
                    // A declined/noSend task is an explicit user decision. An
                    // ordinary source write cannot silently turn that denial
                    // into an allow; a new task review is required.
                    if (exactHead.origin.kind === "task" && (exactHead.decision !== "allow" || exactHead.noSend)) {
                        throw new AgentAutomationRecordRefusedError();
                    }
                    if (exactHead.origin.kind === "ordinary"
                        && exactHead.origin.mutationId === params.mutationId
                        && exactHead.origin.operation === params.operation) {
                        if (exactHead.scopeEffectDigest !== effectDigest) throw new AgentAutomationRecordRefusedError();
                        continue;
                    }
                    const record: AgentAutomationAuthority = {
                        version: 1,
                        id: randomUUID(),
                        scope,
                        sequence: exactHead.sequence + 1,
                        previousId: exactHead.id,
                        origin: { kind: "ordinary", mutationId: params.mutationId, operation: params.operation },
                        decision: effect.change === "cancel" ? "deny" : "allow",
                        noSend: effect.change === "cancel",
                        effects: [effect],
                        scopeEffectDigest: effectDigest,
                        reviewedEffectDigest: effectDigest,
                        reviewedPolicyDigest: effect.policyDigest,
                        recordedAt,
                        recordDigest: "",
                    };
                    record.recordDigest = agentAutomationRecordDigest(record);
                    pendingAuthorities.push({ record, commit });
                    continue;
                }

                // A coverage-only scope can be superseded only when the
                // ordinary mutation reproduces one of its explicitly
                // grandfathered exact fingerprints.  It may not grant a new
                // future rule through the coverage family.
                const sameOrdinaryMutation = coverageHead!.origin.kind === "ordinary"
                    && coverageHead!.origin.mutationId === params.mutationId
                    && coverageHead!.origin.operation === params.operation;
                if (sameOrdinaryMutation) {
                    if (coverageHead!.mutationDigest !== mutationDigest) throw new AgentAutomationRecordRefusedError();
                    continue;
                }
                const fingerprint = agentAutomationGrandfatheredFingerprint(effect);
                if (!coverageHead!.grandfatheredScopes.some((member) =>
                    agentBindingHash(member.scope) === agentBindingHash(scope) && member.fingerprint === fingerprint)) {
                    continue;
                }
                const record: AgentAutomationCoverage = {
                    kind: "coverage",
                    version: 1,
                    id: randomUUID(),
                    scope: coverageScope,
                    sequence: coverageHead!.sequence + 1,
                    previousId: coverageHead!.id,
                    origin: { kind: "ordinary", mutationId: params.mutationId, operation: params.operation },
                    mutationDigest,
                    grandfatheredScopes: canonicalAgentAutomationGrandfatheredScopes(coverageScope, [{ scope, fingerprint }]),
                    recordedAt,
                    recordDigest: "",
                };
                record.recordDigest = agentAutomationCoverageRecordDigest(record);
                pendingCoverages.push({ record, commit });
            }
            for (const entry of pendingCoverages.sort((left, right) => agentAutomationRecordKey(left.record).localeCompare(agentAutomationRecordKey(right.record)))) {
                await this.persistTerminalRecord(tx, entry.record, entry.commit);
            }
            for (const entry of pendingAuthorities.sort((left, right) => agentAutomationRecordKey(left.record).localeCompare(agentAutomationRecordKey(right.record)))) {
                await this.persistTerminalRecord(tx, entry.record, entry.commit);
            }
        }, transaction);
    }

    /**
     * Fence task-owned schedule automation when an ordinary schedule writer
     * changes that schedule. The source owner may not have a complete
     * delivery preview while the schedule row is being replaced (for example
     * before a new service-record token exists), so the safe same-transaction
     * result is an explicit cancellation successor. A new schedule incarnation
     * is never inspected here and therefore cannot inherit the old lineage.
     */
    async appendScheduleWriteFence(
        transaction: Prisma.TransactionClient,
        params: {
            branchId: string;
            clientId: number;
            mutationId: string;
            scheduleIds: readonly number[];
        },
    ): Promise<void> {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.mutationId)
            || !Number.isSafeInteger(params.clientId) || params.clientId < 1
            || !Array.isArray(params.scheduleIds) || params.scheduleIds.length > 500) {
            throw new AgentAutomationRecordRefusedError();
        }
        const scheduleIds = [...new Set(params.scheduleIds)].sort((left, right) => left - right);
        if (scheduleIds.some((scheduleId) => !Number.isSafeInteger(scheduleId) || scheduleId < 1)) {
            throw new AgentAutomationRecordRefusedError();
        }
        if (scheduleIds.length === 0) return;

        await this.branchLocks.runExclusive(params.branchId, async (tx) => {
            const client = await tx.client.findFirst({
                where: { id: params.clientId, branchId: params.branchId },
                select: { id: true, createdAt: true },
            });
            if (!client?.createdAt) throw new AgentAutomationRecordRefusedError();

            const schedules = await tx.employee_schedule.findMany({
                where: { id: { in: scheduleIds }, branchId: params.branchId, clientId: params.clientId },
                select: { id: true, incarnationId: true },
            });
            if (schedules.length !== scheduleIds.length) throw new AgentAutomationRecordRefusedError();

            const rules = await tx.message_trigger_rule.findMany({
                where: {
                    OR: [{ branchId: params.branchId }, { branchId: null }],
                    deletedAt: null,
                    eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
                },
                select: { id: true, branchId: true },
            });
            const clientIdentity = agentBindingHash({
                version: 1,
                resource: "client",
                id: client.id,
                createdAt: client.createdAt.toISOString(),
            });
            const scopes: AgentAutomationScope[] = [];
            for (const schedule of schedules) {
                const scheduleIdentity = agentAutomationScheduleIdentity(schedule.incarnationId);
                for (const rule of rules) {
                    if (rule.id.startsWith("system:") || rule.id.startsWith("agent-sms:")) continue;
                    for (const recipientType of [
                        "primary-employee",
                        "secondary-employee",
                    ] as const) {
                        scopes.push({
                            branchId: params.branchId,
                            clientId: params.clientId,
                            clientIdentity,
                            kind: "employee-assignment",
                            ruleId: rule.id,
                            scheduleId: schedule.id,
                            scheduleIdentity,
                            recipientType,
                        });
                    }
                }
                const caregiverRules = await tx.message_trigger_rule.findMany({ where: { branchId: params.branchId, deletedAt: null,
                    groupId: { not: null }, templateKey: { in: [MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE] } },
                    select: { id: true, recipientType: true } });
                for (const rule of caregiverRules) if (rule.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE || rule.recipientType === MessageTriggerRecipientType.SECONDARY_EMPLOYEE) {
                    scopes.push({ branchId: params.branchId, clientId: params.clientId, clientIdentity, kind: "caregiver-service", ruleId: rule.id,
                        scheduleId: schedule.id, scheduleIdentity,
                        recipientType: rule.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE ? "primary-employee" : "secondary-employee" });
                }
                scopes.push({
                    branchId: params.branchId,
                    clientId: params.clientId,
                    clientIdentity,
                    kind: "service-record-link",
                    ruleId: SERVICE_RECORD_LINK_RULE_ID,
                    scheduleId: schedule.id,
                    scheduleIdentity,
                    recipientType: "primary-employee",
                });
            }

            for (const scope of scopes) {
                const evidence = await this.readLineageEvidence(tx, scope);
                const head = evidence.batch.authorities.at(-1);
                if (!head || head.origin.kind !== "task") continue;
                // Explicit task denial/no-send already fences the scope. An
                // allow record must contain exactly one scope effect; an
                // ambiguous record is safer to reject than to guess which
                // source should be carried into an ordinary successor.
                if (head.decision !== "allow" || head.noSend) continue;
                if (head.effects.length !== 1) throw new AgentAutomationRecordRefusedError();
                await this.appendOrdinarySuccessors(tx, {
                    branchId: params.branchId,
                    clientId: params.clientId,
                    mutationId: params.mutationId,
                    operation: "schedule-write",
                    effects: [{ ...head.effects[0]!, change: "cancel" }],
                });
            }
        }, transaction);
    }

    async readLineageEvidence(transaction: Prisma.TransactionClient, scope: AgentAutomationScope): Promise<AgentAutomationLineageEvidence> {
        const valid = AgentAutomationScopeStorageSchema.parse(scope);
        const coverages = await this.load(transaction, "coverage", agentAutomationCoverageScope(valid));
        const authorities = await this.load(transaction, "authority", valid);
        if (valid.kind === "caregiver-service" && !coverages.length && !authorities.length) {
            const history = await transaction.message_trigger_job.findMany({ where: { branchId: valid.branchId,
                ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID, cancelReason: AGENT_AUTOMATION_RECORD_CANCEL_REASON,
                payload: { path: [AGENT_AUTOMATION_RECORD_PAYLOAD_KEY, "record", "scope", "clientId"], equals: valid.clientId } }, take: MAX_CHAIN + 1 });
            if (history.length > MAX_CHAIN) refuse();
            for (const row of history) {
                const terminal = decodeAgentAutomationTerminalRow(row);
                if (!terminal) refuse();
                if (terminal.record.scope.clientIdentity === valid.clientIdentity && terminal.commit.kind === "task") refuse();
            }
        }

        this.head(coverages, agentAutomationCoverageScope(valid));
        this.head(authorities, valid);
        return { batch: { coverages: coverages.map(({ record }) => record as AgentAutomationCoverage),
            authorities: authorities.map(({ record }) => record as AgentAutomationAuthority) },
            creationSubjects: authorities.flatMap(({ record, commit }) =>
                commit.kind === "task" && commit.capability === "clients.create"
                    ? [{ authorityId: record.id, taskId: commit.taskId }]
                    : []) };
    }

    private async load(tx: Prisma.TransactionClient, kind: "coverage" | "authority", scope: AgentAutomationScope | AgentAutomationCoverageScope) {
        const rows = await tx.message_trigger_job.findMany({ where: { branchId: scope.branchId,
            dedupeKey: { startsWith: agentAutomationRecordPrefix(kind, scope) } }, orderBy: { id: "asc" }, take: MAX_CHAIN + 1 });
        if (rows.length > MAX_CHAIN) refuse();
        return rows.map((row) => { const decoded = decodeAgentAutomationTerminalRow(row);
            if (!decoded || isCoverage(decoded.record) !== (kind === "coverage")) refuse(); return decoded; });
    }

    private head(records: AgentAutomationTerminalRecord[], scope: AgentAutomationScope | AgentAutomationCoverageScope) {
        records.sort((a, b) => a.record.sequence - b.record.sequence);
        for (const [index, value] of records.entries()) {
            if (agentBindingHash(value.record.scope) !== agentBindingHash(scope) || value.record.sequence !== index + 1
                || value.record.previousId !== (index === 0 ? null : records[index - 1]!.record.id)) refuse();
        }
        return records.at(-1);
    }

    private async verifyResource(tx: Prisma.TransactionClient, scope: AgentAutomationCoverageScope, branchId: string, clientId: number, clientIdentity: string) {
        if (scope.branchId !== branchId || scope.clientId !== clientId || scope.clientIdentity !== clientIdentity) refuse();
        if (scope.scheduleId !== null) {
            const schedule = await tx.employee_schedule.findFirst({ where: { id: scope.scheduleId, branchId, clientId }, select: { incarnationId: true } });
            if (!schedule || scope.scheduleIdentity !== agentAutomationScheduleIdentity(schedule.incarnationId)) refuse();
        }
    }

    /**
     * Consume the planner's mutable source-job snapshot inside the same
     * transaction as the customer write and terminal evidence. A changed,
     * terminal, user-canceled, cross-branch, or missing row refuses the whole
     * mutation so a stale task cannot leave an active successor behind.
     */
    private async cancelAffectedJobs(
        tx: Prisma.TransactionClient,
        branchId: string,
        affectedJobs: Array<{ id: string; version: string }>,
        serviceStatus: string | null,
    ): Promise<void> {
        if (!Array.isArray(affectedJobs) || affectedJobs.length > MAX_AFFECTED_JOBS) refuse();
        const ids = affectedJobs.map(({ id }) => id);
        if (new Set(ids).size !== ids.length || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) refuse();
        if (affectedJobs.some(({ version }) => !/^[a-f0-9]{64}$/.test(version))) refuse();
        if (affectedJobs.length === 0) return;

        const rows = await tx.message_trigger_job.findMany({
            where: { branchId, id: { in: ids } },
            select: {
                id: true, branchId: true, ruleId: true, status: true, scheduledFor: true,
                recipientPhone: true, payload: true, updatedAt: true, claimToken: true,
                dedupeKey: true, canceledByUser: true, employeeScheduleId: true, templateKey: true,
                rule: { select: { eventType: true, recipientType: true } },
            },
        });
        if (rows.length !== affectedJobs.length) refuse();
        const byId = new Map(rows.map((row) => [row.id, row]));
        const checked = affectedJobs.map((expected) => {
            const row = byId.get(expected.id);
            if (!row || row.branchId !== branchId
                || row.canceledByUser || affectedJobVersion(row) !== expected.version) refuse();
            const terminationCancel = serviceStatus === SERVICE_STATUS.TERMINATED && isTerminationCoveredJob(row, row.rule);
            if (!terminationCancel && !["pending", "processing"].includes(row.status)) refuse();
            return { row, cancelReason: terminationCancel ? CLIENT_TERMINATION_MESSAGE_CANCEL_REASON : AGENT_AUTOMATION_TASK_SCOPE_CANCEL_REASON };
        });

        const canceledAt = new Date();
        for (const { row, cancelReason } of checked) {
            const result = await tx.message_trigger_job.updateMany({
                where: { id: row.id, branchId, status: row.status, updatedAt: row.updatedAt, canceledByUser: false },
                data: {
                    status: "canceled",
                    canceledAt,
                    cancelReason,
                    nextAttemptAt: null,
                    claimToken: null,
                },
            });
            if (result.count !== 1) refuse();
        }
    }

    private async verifyReplay(tx: Prisma.TransactionClient, artifact: AgentTaskAutomationArtifact, receipt: AgentActionEffectReceipt) {
        if (receipt.actionId !== artifact.actionId || receipt.capability !== artifact.capability
            || receipt.resourceType !== "client" || typeof receipt.resourceId !== "number"
            || (artifact.targetClientId !== null && receipt.resourceId !== artifact.targetClientId)) refuse();
        const metadata = receipt.metadata?.automation;
        if (!metadata) { if (artifact.capability === "clients.create" || artifact.impact.effects.length) refuse(); return; }
        if (metadata.taskId !== artifact.taskId || metadata.taskRevision !== artifact.taskRevision
            || metadata.questionRef !== artifact.question.questionRef || metadata.reviewedEffectDigest !== artifact.question.effectDigest
            || metadata.reviewedPolicyDigest !== artifact.question.policyDigest) refuse();
        const refs = [...(metadata.coverages ?? []), ...metadata.authorities];
        const rows = await tx.message_trigger_job.findMany({ where: { branchId: artifact.branchId, id: { in: refs.map(({ id }) => id) } } });
        if (rows.length !== refs.length) refuse();
        for (const row of rows) {
            const terminal = decodeAgentAutomationTerminalRow(row);
            const ref = refs.find(({ id }) => id === row.id)!;
            if (!terminal || terminal.commit.kind !== "task" || terminal.commit.receiptDigest !== agentBindingHash(receipt) || terminal.commit.actionId !== artifact.actionId
                || terminal.record.recordDigest !== ref.recordDigest || agentBindingHash(terminal.record.scope) !== ref.scopeDigest) refuse();
        }
    }

    private async ensureInternalRule(tx: Prisma.TransactionClient) {
        // Skip the write once the marker row exists: a write that returns the row reads as a message change
        // to the realtime hint. The first creation is an atomic `createMany({ skipDuplicates })`, which
        // PostgreSQL runs as INSERT ... ON CONFLICT DO NOTHING. Do NOT use `upsert({ update: {} })` here:
        // Prisma issues that as a read followed by an insert, so two concurrent first creators both insert
        // and one gets P2002, which aborts the surrounding transaction (25P02) and rolls back the receipt
        // and records. `createManyAndReturn` returns only the rows it inserted, so a losing creator gets `[]`,
        // which is success (the marker exists) and raises no hint. The creator whose row was really inserted
        // gets the row back with `branchId: null`, which the realtime hint reads as "every branch": a count-only
        // `createMany` would be attributed to the caller's own branch, although the marker is shared. `select`
        // must keep `branchId` for the same reason.
        // The marker is a fixed-id, branchless row written lazily from inside a branch request, so the tenant
        // extension would reject both the unpinned lookup and the `branchId: null` create (`branch_mutation`)
        // under enforce and roll the caller's transaction back. Only these two statements run in system
        // scope (see eslint.system-scope.allowlist.mjs); they stay on the caller's `tx` and are awaited inside.
        await runSystemScope(async () => {
            const existing = await tx.message_trigger_rule.findUnique({ where: { id: MESSAGE_AUTOMATION_INTENT_RULE_ID, deletedAt: null }, select: { id: true } });
            if (existing) return;
            await tx.message_trigger_rule.createManyAndReturn({ select: { id: true, branchId: true }, data: [{
                id: MESSAGE_AUTOMATION_INTENT_RULE_ID, branchId: null, name: "메시지 자동화 생성 복구 표식", isActive: false,
                eventType: MessageTriggerEventType.CLIENT_CREATED, offsetType: MessageTriggerOffsetType.IMMEDIATE, offsetDays: 0,
                recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.CLIENT_GREETING, isDefault: false, jobsStale: false,
            }], skipDuplicates: true });
        });
    }

    private async persistTerminalRecord(
        tx: Prisma.TransactionClient,
        record: AgentAutomationStoredRecord,
        commit: AgentAutomationCommit,
    ): Promise<void> {
        const terminal = createAgentAutomationTerminalRecord(record, commit);
        const recordedAt = new Date(record.recordedAt);
        await tx.message_trigger_job.create({ data: { id: record.id, branchId: record.scope.branchId, ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID,
            dedupeKey: agentAutomationRecordKey(record), status: "canceled", scheduledFor: recordedAt, canceledAt: recordedAt,
            cancelReason: AGENT_AUTOMATION_RECORD_CANCEL_REASON, clientId: null, employeeScheduleId: null, recipientPhone: null,
            recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            nextAttemptAt: null, claimToken: null, attempts: 0, canceledByUser: false,
            payload: { [AGENT_AUTOMATION_RECORD_PAYLOAD_KEY]: terminal } as unknown as Prisma.InputJsonValue } });
    }
}
