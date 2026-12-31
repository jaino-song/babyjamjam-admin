import { CONTRACT_CREATION_GATE_TIMEOUT_JOB_CODE } from "domain/value-objects/eformsign-job-error-code";
import type { InitialNoProviderDocumentProjection } from "domain/constants/service-record-initial-no-provider-document";
import type { InitialDocumentRegenerationProjection } from "domain/repositories/eformsign-document-job.repository.interface";
import { Transform, Type } from "class-transformer";
import {
    IsDateString,
    IsInt,
    IsUUID,
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    Matches,
    MaxLength,
    Min,
    ValidateIf,
    ValidateNested,
} from "class-validator";
import { ContractDataDto } from "application/dto/contract.dto";
import { KOREAN_WON_INPUT_PATTERN } from "domain/value-objects/money.vo";
import { IsCanonicalPhone } from "./canonical-phone.validator";
import {
    classifyRecovery,
    getDocumentJobDisplayProjection,
    isContractJob,
    parseManualClaim,
} from "domain/entities/eformsign-document-job.entity";
import type {
    EformsignDocumentJobSource,
    EformsignDocumentJobStatus,
    EformsignDocumentJobType,
    EformsignDocumentJobEntity,
    RecoveryClassification,
    EformsignDocumentJobDisplayProjection,
} from "domain/entities/eformsign-document-job.entity";

const EFORMSIGN_DOCUMENT_JOB_REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;
const EFORMSIGN_DOCUMENT_JOB_IDENTIFIER_PATTERN = /^\S+$/;
const EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH = 255;
const KOREAN_WON_VALIDATION_MESSAGE = "금액은 정수 원 단위(예: 1,000원)만 입력할 수 있습니다.";
const trimKoreanWonInput = ({ value }: { value: unknown }): unknown =>
    typeof value === "string" ? value.trim() : value;

/**
 * The subset of contract data required to resume a document-creation job.
 *
 * This is deliberately a separate class from the application interface so the
 * global validation pipe can reject undeclared nested fields as well as
 * undeclared top-level fields.
 */
export class EformsignDocumentJobContractDataDto implements ContractDataDto {
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    customerName!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @IsCanonicalPhone()
    customerContact!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    customerDOB!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    customerAddress!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    caretaker1Name!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @IsCanonicalPhone()
    caretaker1Contact!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    type!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    days!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    area!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    contractDuration!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    startYear!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    startMonth!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    startDay!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    startDate!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    endYear!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    endMonth!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    endDay!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    endDate!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    paymentYear!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    paymentMonth!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    paymentDay!: string;
    @ValidateIf((_data, value) => value !== undefined)
    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/)
    copaymentReceivedDate?: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    fullPrice!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    grant!: string;
    @IsString() @IsNotEmpty() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    actualPrice!: string;
    @IsOptional() @IsString() @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @IsCanonicalPhone()
    issuerPhone?: string;
}

class ExpectedInitialDocumentGenerationDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Matches(EFORMSIGN_DOCUMENT_JOB_IDENTIFIER_PATTERN)
    expectedGeneration!: string;
}

export class ConfirmInitialNoProviderDocumentBodyDto extends ExpectedInitialDocumentGenerationDto {}

/** INITIAL 작업은 작업 ID 대신 revision의 문서 상태를 대상으로 한다. */
export class RegenerateInitialDocumentJobDto extends ExpectedInitialDocumentGenerationDto {
    @IsUUID()
    revisionId!: string;

    @IsUUID()
    documentStateId!: string;
}

export class ConfirmInitialNoProviderDocumentJobDto extends RegenerateInitialDocumentJobDto {}

/** Request for durable asynchronous eformsign document creation. */
export class CreateEformsignDocumentJobDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Matches(EFORMSIGN_DOCUMENT_JOB_REQUEST_KEY_PATTERN, {
        message: "requestKey must be a UUID-like non-blank key of at most 255 characters",
    })
    requestKey!: string;

    @IsInt()
    @Min(1)
    clientId!: number;

    @IsObject()
    @ValidateNested()
    @Type(() => EformsignDocumentJobContractDataDto)
    contractData!: EformsignDocumentJobContractDataDto;

    /** Unsigned contract this job replaces (reissue); the controller checks branch visibility. */
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Matches(EFORMSIGN_DOCUMENT_JOB_IDENTIFIER_PATTERN, {
        message: "supersedeDocumentId must not contain whitespace",
    })
    supersedeDocumentId?: string;
}

/** Request for durable asynchronous eformsign document finalization. */
export class FinalizeEformsignDocumentJobDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Matches(EFORMSIGN_DOCUMENT_JOB_REQUEST_KEY_PATTERN, {
        message: "requestKey must be a UUID-like non-blank key of at most 255 characters",
    })
    requestKey!: string;

    @IsString()
    @IsNotEmpty()
    @MaxLength(EFORMSIGN_DOCUMENT_JOB_TEXT_MAX_LENGTH)
    @Matches(EFORMSIGN_DOCUMENT_JOB_IDENTIFIER_PATTERN, {
        message: "documentId must not contain whitespace",
    })
    documentId!: string;

    @IsOptional()
    @IsDateString({}, { message: "prefillEndDate must be a valid ISO date" })
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "prefillEndDate must match YYYY-MM-DD" })
    prefillEndDate?: string;
}

export interface EformsignDocumentJobResponseDto extends EformsignDocumentJobDisplayProjection {
    /** Display enum: service_contract | service_record | unknown; never recovery authority. */
    documentKind: EformsignDocumentJobDisplayProjection["documentKind"];
    /** Display enum: generate | review | end_date_sync | unknown; service_record review is reserved, with no producer. */
    displayOperation: EformsignDocumentJobDisplayProjection["displayOperation"];
    /** Six allowlisted stable codes or null; null outside failed/requires_attention. See docs/api/document-jobs-display-projection.openapi.json. */
    failureReasonCode: EformsignDocumentJobDisplayProjection["failureReasonCode"];
    jobId: string;
    jobType: EformsignDocumentJobType;
    source: EformsignDocumentJobSource;
    status: EformsignDocumentJobStatus;
    clientId: number | null;
    documentId: string | null;
    progressStep: string | null;
    /** Furthest observed stage of the current attempt; display only. */
    progressDetail: string | null;
    attempts: number;
    nextAttemptAt: string;
    startedAt: string | null;
    completedAt: string | null;
    createdAt: string;
    updatedAt: string;
    clientName: string | null;
    /** Display hint only; the cancel endpoint rechecks the locked proof. */
    cancellable: boolean;
    /** Display hint only; retry proves non-delivery under locks. */
    retryable: boolean;
    nonDeliveryConfirmation?: EformsignDocumentJobEntity["nonDeliveryConfirmation"];
    /** What staff may do with a stuck contract job; `null` for every other job. */
    recoveryKind: RecoveryClassification | null;
    /** Safe routing hint only; never exposes generation or recovery authority. */
    recoveryPresentation: "iframe" | "legacy" | null;
    /** Contract jobs only; revision jobs can carry free-text coordinator reasons. */
    lastErrorCode: string | null;
}

export interface EformsignDocumentJobSummaryResponseDto {
    initialRegenerations?: InitialDocumentRegenerationProjection[];
    noProviderDocumentConfirmable?: InitialNoProviderDocumentProjection[];
    activeCount: number;
    requiresAttentionCount: number;
    failedCount: number;
    unresolvedCount: number;
    unresolvedJobIds: string[];
    failureHistory?: { head: string; liveJobOrdinals: Record<string, string> };
}

export interface EformsignDocumentJobRecoveryResponseDto {
    job: EformsignDocumentJobResponseDto;
    recoveryKind: RecoveryClassification | null;
    /** The original create/finalize payload; only for `manual_send`. */
    payload: Record<string, unknown> | null;
    claimExpiresAt: string | null;
}

export interface EformsignDocumentJobResolveResponseDto {
    job: EformsignDocumentJobResponseDto;
    alreadyResolved: boolean;
}

export interface EnqueueEformsignDocumentJobResponseDto {
    jobId: string;
    status: EformsignDocumentJobStatus;
    existing: boolean;
}

export interface EformsignDocumentJobListResponseDto {
    initialRegenerations?: InitialDocumentRegenerationProjection[];
    noProviderDocumentConfirmable?: InitialNoProviderDocumentProjection[];
    active: EformsignDocumentJobResponseDto[];
    requiresAttention: EformsignDocumentJobResponseDto[];
    recent: EformsignDocumentJobResponseDto[];
}

/**
 * Keep response construction in one place so internal payload/fingerprint,
 * request keys, and provider error details cannot leak through the API.
 */
export const toEformsignDocumentJobResponse = (
    job: EformsignDocumentJobEntity,
): EformsignDocumentJobResponseDto => {
    const recoveryKind = job.status === "failed" && job.lastErrorCode === CONTRACT_CREATION_GATE_TIMEOUT_JOB_CODE
        ? null : classifyRecovery(job);
    let progressStep = job.progressStep;
    if (progressStep?.startsWith("manual_in_progress:")) {
        const claim = parseManualClaim(progressStep);
        // Match manualClaimAvailableSql's strict expiry check. Mask malformed claims as occupied.
        progressStep = claim && claim.expiresAtMs < Date.now() ? null : "manual_in_progress";
    }

    return {
        ...getDocumentJobDisplayProjection(job),
        jobId: job.id,
        jobType: job.jobType,
        source: job.source,
        status: job.status,
        clientId: job.clientId,
        documentId: job.documentId,
        progressStep,
        progressDetail: ["client-started", "info-inserted", "creating", "sent"].includes(job.progressDetail ?? "")
            ? job.progressDetail : null,
        attempts: job.attempts,
        nextAttemptAt: job.nextAttemptAt.toISOString(),
        startedAt: job.startedAt?.toISOString() ?? null,
        completedAt: job.completedAt?.toISOString() ?? null,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
        clientName: job.clientName ?? null,
        cancellable: job.cancellable === true,
        retryable: job.retryable === true,
        recoveryKind,
        recoveryPresentation: recoveryKind === null ? null
            : job.contractGeneration ? (job.jobType === "create_document" ? "iframe" : null) : "legacy",
        lastErrorCode: isContractJob(job) ? job.lastErrorCode : null,
    };
};
