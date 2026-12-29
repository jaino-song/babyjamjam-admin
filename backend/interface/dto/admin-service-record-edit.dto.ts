import { Type } from "class-transformer";
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsDefined,
    IsInt,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    Min,
    MinLength,
    MaxLength,
    ValidateIf,
    ValidateNested,
} from "class-validator";

import { SERVICE_RECORD_TEXT_LIMITS } from "domain/constants/service-record-text-limits";
import type { ServiceRecordEditDraft } from "domain/repositories/service-record-edit.repository.interface";

/**
 * Header values the administrator editor is allowed to draft. Identity,
 * lifecycle, signature, and server provenance fields intentionally do not
 * appear in this DTO; they are read from the case by the application service.
 */
export class ServiceRecordEditHeaderChangesDto {
    @IsOptional() @IsString() momName?: string;
    @IsOptional() @IsString() momBirth?: string;
    @IsOptional() @IsString() babyName?: string;
    @IsOptional() @IsString() babyBirth?: string;
    @IsOptional() @IsString() deliveryType?: string;
    @IsOptional() @IsString() babyWeight?: string;
}

/**
 * A session patch is addressed by its existing 1-based case index. The index
 * is a locator, not a mutable assignment identifier. Assignment, employee,
 * submitted/signature, and approval fields are deliberately absent.
 */
export class ServiceRecordEditSessionChangesDto {
    @IsInt()
    @Min(1)
    sessionIndex!: number;

    /** Date-only input; timestamps would blur the business-date boundary. */
    @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) serviceDate?: string;
    @IsOptional() @IsObject() answers?: Record<string, unknown>;
    @IsOptional() @IsString() @MaxLength(SERVICE_RECORD_TEXT_LIMITS.etcService)
    etcService?: string;
    @IsOptional() @IsString() @MaxLength(SERVICE_RECORD_TEXT_LIMITS.notes)
    notes?: string;
    @IsOptional() @IsBoolean() paymentConfirmed?: boolean;
}

/** The complete mutable portion of a draft. */
export class ServiceRecordEditChangesDto {
    @IsOptional()
    @ValidateNested()
    @Type(() => ServiceRecordEditHeaderChangesDto)
    header?: ServiceRecordEditHeaderChangesDto;

    @IsOptional()
    @IsArray()
    @ArrayMaxSize(100)
    @ValidateNested({ each: true })
    @Type(() => ServiceRecordEditSessionChangesDto)
    sessions?: ServiceRecordEditSessionChangesDto[];
}

/** Body used when an application service starts or resumes a draft. */
export class CreateServiceRecordEditDraftDto {
    @ValidateIf((_object, value) => value !== undefined)
    @IsInt()
    @Min(0)
    expectedSourceCaseVersion?: number;

    @IsOptional()
    @ValidateNested()
    @Type(() => ServiceRecordEditChangesDto)
    changes?: ServiceRecordEditChangesDto;
}

/** Body used for compare-and-swap draft saves. */
export class ServiceRecordEditDateMoveDto {
    @IsInt()
    @Min(1)
    sessionIndex!: number;

    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/)
    toDate!: string;

    /** False changes only this session; true represents an approved suffix move. */
    @IsOptional() @IsBoolean()
    shiftFollowing?: boolean;
}

/** The client's per-day-type service toggles; every key is required. */
export class ServiceRecordEditServiceDaysDto {
    @IsBoolean() saturday!: boolean;
    @IsBoolean() sunday!: boolean;
    @IsBoolean() holiday!: boolean;
}

/**
 * Whole-set schedule replacement: one date per session plus the client's
 * service-day toggles. The server derives the session count; a wrong length is
 * rejected, never padded or truncated.
 */
export class ServiceRecordEditScheduleDto {
    // ValidateNested alone passes a missing value.
    @IsDefined()
    @ValidateNested()
    @Type(() => ServiceRecordEditServiceDaysDto)
    serviceDays!: ServiceRecordEditServiceDaysDto;

    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(366)
    @IsString({ each: true })
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { each: true })
    dates!: string[];
}

/**
 * Resume replan: after a pause (and possibly a caregiver replacement) the
 * remaining sessions move to consecutive business days from `resumeDate`.
 * Submitted sessions move too; only their planned date changes.
 */
export class ServiceRecordEditResumeReplanDto {
    /** 1-based index of the first session that is re-planned. */
    @IsInt()
    @Min(1)
    fromSessionIndex!: number;

    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/)
    resumeDate!: string;

    /** Last day the outgoing caregiver served; only valid on a handover. */
    @IsOptional()
    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/)
    outgoingLastServedDate?: string;

    /**
     * The assignment that takes the re-planned sessions over. When absent the
     * server picks it from the replacement history, or rejects the request
     * listing the candidates when more than one fits.
     */
    @IsOptional()
    @IsString()
    @MinLength(1)
    @MaxLength(64)
    incomingAssignmentId?: string;
}

export class UpdateServiceRecordEditDraftDto {
    @IsInt()
    @Min(1)
    expectedDraftVersion!: number;

    @ValidateNested()
    @Type(() => ServiceRecordEditChangesDto)
    changes!: ServiceRecordEditChangesDto;

    /** A single server-normalized suffix move; never inferred from snapshots. */
    @IsOptional()
    @ValidateNested()
    @Type(() => ServiceRecordEditDateMoveDto)
    dateMove?: ServiceRecordEditDateMoveDto;

    /** Ordered server-normalized moves, persisted with a single draft version check. */
    @IsOptional()
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(200)
    @ValidateNested({ each: true })
    @Type(() => ServiceRecordEditDateMoveDto)
    dateMoves?: ServiceRecordEditDateMoveDto[];

    /** Replaces every session date at once; mutually exclusive with `dateMove` and `dateMoves`. */
    @IsOptional()
    @ValidateNested()
    @Type(() => ServiceRecordEditScheduleDto)
    schedule?: ServiceRecordEditScheduleDto;

    /**
     * Moves the remaining sessions to consecutive business days from the resume
     * date. Callers send `changes: {}` alongside it; mutually exclusive with
     * `dateMove` and `schedule`.
     */
    @IsOptional()
    @ValidateNested()
    @Type(() => ServiceRecordEditResumeReplanDto)
    resumeReplan?: ServiceRecordEditResumeReplanDto;
}

/** Body used for a read-only authoritative preview. */
export class PreviewServiceRecordEditDraftDto {
    @IsInt()
    @Min(1)
    expectedDraftVersion!: number;
}

/** Body used for the one-shot atomic draft confirmation. */
export class ConfirmServiceRecordEditDraftDto {
    @IsInt()
    @Min(1)
    expectedDraftVersion!: number;

    @IsString()
    @MaxLength(100)
    @Matches(/^srp_[0-9a-f]{64}$/i)
    previewId!: string;

    @IsString()
    @IsUUID()
    idempotencyKey!: string;
}

/** Body used for compare-and-swap draft discard. */
export class DiscardServiceRecordEditDraftDto {
    @IsInt()
    @Min(1)
    expectedDraftVersion!: number;
}

/** Stable response envelope shared by start/read/save/discard routes. */
export interface AdminServiceRecordEditStateDto {
    draft: ServiceRecordEditDraft | null;
    sourceChanged: boolean;
    sourceCaseVersion: number;
    sourceFingerprint: string;
}

export type {
    ServiceRecordRevisionDocumentOperation,
    ServiceRecordRevisionDocumentStatus,
} from "@babyjamjam/shared/types/service-record";
export type {
    ServiceRecordRevisionDocumentSummary,
    ServiceRecordRevisionHistoryResponse,
} from "domain/repositories/service-record-edit.repository.interface";

/** Exact retry body. Branch and actor authority are always server-derived. */
export class RetryServiceRecordDocumentDto {
    @IsString()
    @MinLength(1)
    @MaxLength(128)
    @Matches(/\S/)
    expectedGeneration!: string;
}

export type {
    ServiceRecordRevisionChangeValue,
    ServiceRecordRevisionChangesResponse,
    ServiceRecordRevisionFieldChange,
    ServiceRecordRevisionSessionChange,
} from "@babyjamjam/shared/types/service-record";

// Explicit aliases make the adapter naming clear without introducing a second
// validation shape for administrator routes.
export {
    ServiceRecordEditChangesDto as AdminServiceRecordEditChangesDto,
    ServiceRecordEditHeaderChangesDto as AdminServiceRecordEditHeaderChangesDto,
    ServiceRecordEditSessionChangesDto as AdminServiceRecordEditSessionChangesDto,
};
