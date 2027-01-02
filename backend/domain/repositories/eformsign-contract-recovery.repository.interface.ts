import { createHash } from "node:crypto";
import type { EformsignDocumentJobPayload } from "domain/entities/eformsign-document-job.entity";
import type { EformsignDispatchIntentEntity } from "domain/entities/eformsign-dispatch-intent.entity";
import type { PrepareEformsignDispatchIntentInput } from "./eformsign-dispatch-intent.repository.interface";

export const EFORMSIGN_CONTRACT_RECOVERY_REPOSITORY = "EFORMSIGN_CONTRACT_RECOVERY_REPOSITORY";
export const EFORMSIGN_CONTRACT_DRAFT_DISPATCH = "EFORMSIGN_CONTRACT_DRAFT_DISPATCH";
export const CONTRACT_GATE_IDLE_BEFORE_CLICK = "contract_gate_idle_before_click";
export const DOCUMENT_JOB_STALE_LEASE_MS = 5 * 60_000;
export const EMBEDDED_CONTRACT_CREATE_EXPOSED = "embedded_contract_create_exposed";

// The final bracket keeps the compose DTO format compatible. The marker distinguishes legacy random suffixes.
export const embeddedContractTitleSuffix = (jobId: string) => ` [job] [${jobId.replaceAll("-", "").toLowerCase()}]`;

export interface ContractWorkerContext { jobId: string; leaseToken: string; contractGeneration: string }
export interface ContractRecoveryClaim { jobId: string; branchId: string; userId: string; claimEpoch: bigint }
export interface ContractRecoveryState {
    jobId: string; branchId: string; clientId: number; generation: string; fingerprint: string;
    payload: EformsignDocumentJobPayload; phase: string; priorDocumentId: string | null; providerDocumentId: string | null;
    claimEpoch: bigint; claimUserId: string | null; claimExpiresAt: Date | null;
    payloadExpiresAt: number;
    hasReleasedDraft?: true;
    /** Internal provider-read context only; never returned in a response DTO. Contains no contact payload. */
    verificationOnly?: {
        documentId: string; templateId: string; companyId?: string; creatorId?: string; workflow?: unknown;
        embeddedExposure?: EmbeddedContractExposure;
    };
    embeddedCreate?: { intentId: string; title: string };
    creationIntent: EformsignDispatchIntentEntity | null; draftIntent: EformsignDispatchIntentEntity | null;
}
export interface ContractDocumentEvidence {
    documentName?: string | null; documentNumber?: string | null; templateName?: string | null;
    creatorName?: string | null; lastEditorName?: string | null; stepRecipientTypes?: string[];
    documentId: string; templateId: string; companyId: string; creatorId: string;
    statusType: string; stepType: string; stepIndex: string; stepName: string; confirmed: boolean; expired?: boolean;
    createdAt: Date; updatedAt: Date; expiresAt: Date;
}
export interface ContractDraftDispatch {
    dispatchDraft(input: { documentOption: Record<string, unknown>; beforeOpen: () => Promise<boolean> }): Promise<
        { ok: true; candidateDocumentId: string; durationMs: number } | { ok: false; reason: string; uncertain: boolean; durationMs: number }
    >;
}
interface EmbeddedContractExposure {
    intentId: string;
    exposedAt: Date;
    frozenTitleDigest?: string;
}
export function embeddedContractTitleDigest(title: string): string {
    return createHash("sha256").update(title).digest("hex");
}
export function matchesEmbeddedContractExposure(jobId: string, exposure: EmbeddedContractExposure, evidence: ContractDocumentEvidence): boolean {
    if (!evidence.documentName || !(evidence.createdAt >= exposure.exposedAt && evidence.updatedAt >= evidence.createdAt)) return false;
    return exposure.frozenTitleDigest !== undefined
        ? embeddedContractTitleDigest(evidence.documentName) === exposure.frozenTitleDigest
        : evidence.documentName.endsWith(embeddedContractTitleSuffix(jobId));
}
export class ContractRecoveryError extends Error {
    constructor(readonly code: string, readonly status = 409, readonly reason?: string, readonly expiresAt?: Date) { super(code); }
}
export function assertEmbeddedContractCreateWindow(payloadExpiresAt: number, claimExpiresAt: Date | null): void {
    const now = Date.now();
    if (now >= payloadExpiresAt) throw new ContractRecoveryError("RECOVERY_PAYLOAD_EXPIRED", 410, "payload_expired");
    if (!claimExpiresAt || now >= claimExpiresAt.getTime()) throw new ContractRecoveryError("RECOVERY_STALE", 409);
    if (claimExpiresAt.getTime() > payloadExpiresAt) throw new ContractRecoveryError("RECOVERY_UNSUPPORTED", 409, "draft_unavailable");
}
export interface IEformsignContractRecoveryRepository {
    claimCreation(input: PrepareEformsignDispatchIntentInput, worker: ContractWorkerContext, effect: { contractData: unknown; force?: boolean; workflow?: unknown }): Promise<{
        intent: EformsignDispatchIntentEntity; disposition: "claimed" | "already_accepted" | "uncertain";
    }>;
    claimLegacyCreation(input: PrepareEformsignDispatchIntentInput, copaymentReceivedDate?: Date): Promise<{ intent: EformsignDispatchIntentEntity; disposition: "claimed" | "already_accepted" | "uncertain" }>;
    claimProvider(input: PrepareEformsignDispatchIntentInput): Promise<{ intent: EformsignDispatchIntentEntity; disposition: "claimed" | "already_accepted" | "uncertain" }>;
    readWorker(worker: ContractWorkerContext): Promise<ContractRecoveryState>;
    completeAutomatic(worker: ContractWorkerContext, evidence: ContractDocumentEvidence): Promise<void>;
    releaseIdleCreation(worker: ContractWorkerContext, intent: EformsignDispatchIntentEntity): Promise<void>;
    markAutomaticUncertain(worker: ContractWorkerContext): Promise<void>;
    recoverBeforeCreation(worker: ContractWorkerContext, nextAttemptAt: Date | null, errorCode: string): Promise<"retry" | "failed" | null>;
    open(jobId: string, branchId: string, userId: string): Promise<ContractRecoveryState>;
    readClaim(claim: ContractRecoveryClaim): Promise<ContractRecoveryState>;
    beginDraft(claim: ContractRecoveryClaim, templateId: string, identity: { companyId: string; creatorId: string; workflow: unknown }, embeddedTitle?: string): Promise<EformsignDispatchIntentEntity>;
    beforeDraftOpen(claim: ContractRecoveryClaim, intentId: string, embeddedTitle?: string): Promise<boolean>;
    markDraftUncertain(claim: ContractRecoveryClaim, intentId: string): Promise<void>;
    releaseDraftBeforeOpen(claim: ContractRecoveryClaim, intentId: string): Promise<void>;
    recordDraftCandidate(claim: ContractRecoveryClaim, intentId: string, documentId: string): Promise<void>;
    bindDocument(claim: ContractRecoveryClaim, evidence: ContractDocumentEvidence, draftIntentId?: string): Promise<ContractRecoveryState>;
    expose(claim: ContractRecoveryClaim, evidence: ContractDocumentEvidence): Promise<boolean>;
    reexposeHuman(claim: ContractRecoveryClaim, evidence: ContractDocumentEvidence): Promise<void>;
    completeManual(claim: ContractRecoveryClaim, evidence: ContractDocumentEvidence, embeddedIntentId?: string): Promise<void>;
}
