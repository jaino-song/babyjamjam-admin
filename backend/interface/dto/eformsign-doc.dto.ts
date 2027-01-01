import {
    IsBoolean,
    IsDateString,
    IsIn,
    IsInt,
    IsNotEmpty,
    IsNumber,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    MaxLength,
    Min,
} from "class-validator";
import { ContractDataDto } from "application/dto/contract.dto";
import type { EformsignHeadlessProgressStep } from "application/services/eformsign-headless-progress.service";
import type { ProblemCode, ProblemOutcome, ProblemRecovery } from "@babyjamjam/shared/errors/problem-details";
import { EFORMSIGN_DOCUMENT_KIND, type EformsignDocumentKind } from "domain/entities/eformsign-doc.entity";
import type { EformsignLinkConfirmation } from "application/usecases/eformsign-doc/list-eformsign-link-confirmations.usecase";

export interface EformsignLinkConfirmationDto extends EformsignLinkConfirmation {
    canConfirm: boolean;
}

/**
 * DTO for creating a new eformsign doc record in local DB
 */
export class CreateEformsignDocLocalDto {
    @IsString()
    documentId!: string;

    @IsNumber()
    clientId!: number;

    @IsString()
    statusType!: string;

    @IsString()
    statusDetail!: string;

    @IsString()
    stepType!: string;

    @IsString()
    stepIndex!: string;

    @IsString()
    stepName!: string;

    @IsString()
    stepRecipientType!: string;

    @IsString()
    stepRecipientName!: string;

    @IsString()
    stepRecipientSms!: string;

    @IsDateString()
    expiredDate!: string; // ISO date string

    @IsOptional()
    @IsBoolean()
    linkToClient?: boolean; // If true, also update client.e_doc_id

    @IsOptional()
    @IsIn(Object.values(EFORMSIGN_DOCUMENT_KIND))
    documentKind?: EformsignDocumentKind | null;

    @IsOptional()
    @IsNumber()
    employeeScheduleId?: number | null;

    @IsOptional()
    @IsString()
    templateId?: string | null;
}

/**
 * DTO for headless dispatch (creation, mode:"01")
 */
export class DispatchHeadlessRequestDto {
    @IsObject()
    contractData!: ContractDataDto;

    @IsNumber()
    clientId!: number;

    @IsOptional()
    @IsString()
    progressId?: string;

    @IsOptional()
    @IsBoolean()
    force?: boolean;
}

export interface DispatchHeadlessResponseDto {
    ok: boolean;
    documentId?: string;
    remoteDocumentId?: string;
    existingDocumentId?: string;
    durationMs: number;
    reason?: string;
    failedStep?: EformsignHeadlessProgressStep;
    fallbackHint?: "iframe" | "adopt" | "manual_check" | "adopt-or-manual";
    dispatchIntentId?: string;
    /**
     * BJJ-319 phase 5-4a additive failure contract (ok:false only). Legacy
     * fields above stay byte-identical; these forward the usecase's registered
     * problem code, business outcome, and recovery guidance.
     */
    code?: ProblemCode;
    outcome?: ProblemOutcome;
    recovery?: ProblemRecovery;
}

export class AdoptEformsignDocDto {
    @IsString()
    @IsNotEmpty()
    documentId!: string;

    @IsOptional()
    @IsNumber()
    clientId?: number;
}

/**
 * DTO for headless finalize (mode:"02")
 */
export class FinalizeHeadlessRequestDto {
    @IsString()
    @IsNotEmpty()
    documentId!: string;

    @IsOptional()
    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "prefillEndDate must match YYYY-MM-DD" })
    prefillEndDate?: string;

    @IsOptional()
    @IsString()
    progressId?: string;
}

/** DTO for saving a review-step edit. The changed keys are checked by the field allowlist. */
export class SaveContractReviewEditRequestDto {
    /** The revision returned by the read; a newer vendor document refuses the save. */
    @IsInt()
    @Min(1)
    revision!: number;

    @IsObject()
    changes!: Record<string, unknown>;
}

export interface ReviewNeededContractDto {
    documentId: string;
    customerName: string | null;
    contractEndDate: string | null;
    autoFinalizeAttempts: number;
    autoFinalizeLastError: string | null;
    autoFinalizeLastAttemptAt: string | null;
}

export type FinalizeHeadlessResponseDto = {
    ok: true;
    completed: boolean;
    durationMs: number;
} | {
    ok: false;
    durationMs: number;
    reason?: string;
    fallbackHint?: "iframe" | "manual_check";
    dispatchIntentId?: string;
    /**
     * BJJ-319 phase 5-4b additive failure contract (ok:false only). Legacy
     * fields above stay byte-identical; these forward the usecase's registered
     * problem code, business outcome, and recovery guidance.
     */
    code?: ProblemCode;
    outcome?: ProblemOutcome;
    recovery?: ProblemRecovery;
};

/** Explicit operator outcome for a provider call that crossed the network boundary. */
export class ReconcileEformsignDispatchIntentDto {
    @IsIn(["delivered", "not_delivered"])
    outcome!: "delivered" | "not_delivered";

    @IsOptional()
    @IsUUID()
    jobId?: string;

    @IsOptional()
    @IsInt()
    @Min(1)
    attemptCount?: number;

    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    @Matches(/\S/, { message: "reason must contain a non-whitespace character" })
    reason!: string;

    @IsOptional()
    @IsString()
    @MaxLength(255)
    providerDocumentId?: string;
}

export interface EformsignDispatchIntentResponseDto {
    intentId: string;
    status: string;
    outcome: "delivered" | "not_delivered" | null;
    providerDocumentId: string | null;
}
