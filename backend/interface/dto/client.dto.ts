import type { FetalType, ProviderSlot } from "@babyjamjam/shared/client/baby-record-allocation";
import { CLIENT_END_DATE_CHANGE_DECISION_KINDS, type ClientEndDateChangeDecision } from "@babyjamjam/shared/types/service-record";
import { START_DATE_CHANGE_MODES, type StartDateChangeMode } from "@babyjamjam/shared/types/start-date-change";
import { Allow, ValidateNested, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateIf } from "class-validator";
import { Transform, Type } from "class-transformer";
import { SERVICE_STATUS_VALUES } from "domain/value-objects/service-status.vo";
import { KOREAN_WON_INPUT_PATTERN } from "domain/value-objects/money.vo";
import { IsCanonicalPhone, trimNullablePhone } from "./canonical-phone.validator";

import { IsBirthdayDate } from "./birthday.validator";
import { CLIENT_LIST_TAB_VALUES } from "domain/repositories/client.repository.interface";
import type { ClientListSummary, ClientListTab } from "domain/repositories/client.repository.interface";

export { CLIENT_LIST_TAB_VALUES } from "domain/repositories/client.repository.interface";
export type { ClientListSummary, ClientListTab } from "domain/repositories/client.repository.interface";

export class ClientListSummaryDto {
    total!: number;
    byTab!: Record<ClientListTab, number>;
    dueDate!: ClientListSummary["dueDate"];
    serviceEnd!: ClientListSummary["serviceEnd"];
}

export class ClientListQueryDto {
    @IsOptional()
    @IsIn(CLIENT_LIST_TAB_VALUES)
    tab?: ClientListTab;

    @IsOptional()
    @IsString()
    search?: string;
}

const KOREAN_WON_VALIDATION_MESSAGE = "금액은 정수 원 단위(예: 1,000원)만 입력할 수 있습니다.";
const COPAYMENT_RECEIVED_DATE_MESSAGE = "본인부담금 수령일은 YYYY-MM-DD 형식으로 입력해 주세요.";
// Group ordinary dates by month length. February 29 needs a non-century
// multiple of four or a century whose first two digits are a multiple of four.
export const COPAYMENT_RECEIVED_DATE_PATTERN =
    /^(?:[1-9]\d{3}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|1\d|2[0-8]))|(?:[1-9]\d(?:0[48]|[2468][048]|[13579][26])|(?:[2468][048]|[13579][26])00)-02-29)$/;

function trimKoreanWonInput({ value }: { value: unknown }): unknown {
    return typeof value === "string" ? value.trim() : value;
}

class ClientAllocationProviderDto {
    @Allow()
    slot!: ProviderSlot;

    @Allow()
    employeeId!: number;
}

class ClientAllocationAssignmentDto {
    @Allow()
    babyId?: string;

    @Allow()
    ordinal?: number;

    @Allow()
    providerSlot!: ProviderSlot | null;
}

class ClientAllocationDto {
    @Allow()
    fetalType?: FetalType;

    @Allow()
    babyCount?: number;

    @ValidateIf((_, value) => Array.isArray(value))
    @ValidateNested({ each: true })
    @Type(() => ClientAllocationProviderDto)
    providers?: ClientAllocationProviderDto[];

    @ValidateIf((_, value) => Array.isArray(value))
    @ValidateNested({ each: true })
    @Type(() => ClientAllocationAssignmentDto)
    babyAssignments?: ClientAllocationAssignmentDto[];

    @Allow()
    voucherIssuanceYear?: number;
}

export class CreateClientDto extends ClientAllocationDto {
    @IsString()
    name!: string;

    @IsOptional()
    @IsInt()
    primaryEmployeeId?: number | null;

    @IsOptional()
    @IsInt()
    secondaryEmployeeId?: number | null;

    @IsOptional()
    @IsString()
    address?: string | null;

    @IsOptional()
    @IsString()
    @Transform(trimNullablePhone)
    @IsCanonicalPhone()
    phone?: string | null;

    @IsOptional()
    @IsString()
    type?: string | null;

    @IsOptional()
    @IsInt()
    duration?: number | null;

    @IsOptional()
    @IsBoolean()
    allowBusinessDayMismatch?: boolean;

    @IsOptional()
    @IsString()
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    fullPrice?: string | null;

    @IsOptional()
    @IsString()
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    grant?: string | null;

    @IsOptional()
    @IsString()
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    actualPrice?: string | null;

    @IsOptional()
    @IsDateString()
    startDate?: string | null;

    @IsOptional()
    @IsDateString()
    endDate?: string | null;

    @IsOptional()
    @Matches(COPAYMENT_RECEIVED_DATE_PATTERN, { message: COPAYMENT_RECEIVED_DATE_MESSAGE })
    copaymentReceivedDate?: string | null;

    @IsOptional()
    @IsBoolean()
    careCenter?: boolean | null;

    @IsBoolean()
    voucherClient!: boolean;

    @IsOptional()
    @IsString()
    @IsBirthdayDate()
    birthday?: string | null;

    @IsOptional()
    @IsDateString()
    dueDate?: string | null;

    @IsOptional()
    @IsDateString()
    birthDate?: string | null;

    @IsOptional()
    @IsIn(SERVICE_STATUS_VALUES)
    serviceStatus?: string | null;

    @IsBoolean()
    breastPump!: boolean;

    /** Service allowed on Saturdays; omitted means the weekday-only default (false). */
    @IsOptional()
    @IsBoolean()
    allowSaturdayService?: boolean;

    @IsOptional()
    @IsBoolean()
    allowSundayService?: boolean;

    @IsOptional()
    @IsBoolean()
    allowHolidayService?: boolean;

    @IsOptional()
    @IsString()
    areaId?: string | null;

    @IsOptional()
    @IsBoolean()
    suppressGreetingSms?: boolean;

    @IsOptional()
    @IsBoolean()
    applyMessageAutomation?: boolean;

    /** Per-client switch for automatic SMS; when set it wins over `applyMessageAutomation`. */
    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    smsAutomationEnabled?: boolean;

    @IsOptional()
    @IsBoolean()
    reuseExistingClient?: boolean;

    @IsOptional()
    @IsIn(["contract_auto_registration"])
    source?: string;
}

export class CreateClientWithEmployeeActivationDto extends CreateClientDto {
    @IsArray()
    @ArrayNotEmpty()
    @ArrayUnique()
    @IsInt({ each: true })
    confirmedUnavailableEmployeeIds!: number[];
}

class LegacyRecordBindingDto {
    @IsUUID()
    caseId!: string;

    @IsInt()
    @Min(1)
    @Max(2_147_483_647)
    babyOrdinal!: number;
}

export class ClientEndDateChangeDecisionDto implements ClientEndDateChangeDecision {
    @IsIn(CLIENT_END_DATE_CHANGE_DECISION_KINDS)
    kind!: ClientEndDateChangeDecision["kind"];

    @IsString()
    @Matches(/^[0-9a-f]{64}$/)
    decisionKey!: string;
}

export class UpdateClientDto extends ClientAllocationDto {
    @IsOptional()
    @IsBoolean()
    confirmTermination?: boolean;

    @ValidateIf((_, value) => value !== undefined)
    @IsObject()
    @ValidateNested()
    @Type(() => LegacyRecordBindingDto)
    legacyRecordBinding?: LegacyRecordBindingDto;

    @ValidateIf((_, value) => value !== undefined)
    @IsObject()
    @ValidateNested()
    @Type(() => ClientEndDateChangeDecisionDto)
    endDateChange?: ClientEndDateChangeDecisionDto;

    @Allow()
    expectedAllocationVersion?: string;

    @ValidateIf((_, value) => value !== undefined)
    @IsString()
    name?: string;

    @IsOptional()
    @IsInt()
    primaryEmployeeId?: number;

    @IsOptional()
    @IsInt()
    secondaryEmployeeId?: number | null;

    @IsOptional()
    @IsString()
    address?: string | null;

    @IsOptional()
    @IsString()
    @Transform(trimNullablePhone)
    @IsCanonicalPhone()
    phone?: string | null;

    @IsOptional()
    @IsString()
    type?: string | null;

    @IsOptional()
    @IsInt()
    duration?: number | null;

    @IsOptional()
    @IsBoolean()
    allowBusinessDayMismatch?: boolean;

    @IsOptional()
    @IsIn([...START_DATE_CHANGE_MODES])
    startDateChangeMode?: StartDateChangeMode;

    @IsOptional()
    @IsString()
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    fullPrice?: string | null;

    @IsOptional()
    @IsString()
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    grant?: string | null;

    @IsOptional()
    @IsString()
    @Transform(trimKoreanWonInput)
    @Matches(KOREAN_WON_INPUT_PATTERN, { message: KOREAN_WON_VALIDATION_MESSAGE })
    actualPrice?: string | null;

    @IsOptional()
    @IsDateString()
    startDate?: string | null;

    @IsOptional()
    @IsDateString()
    endDate?: string | null;

    @IsOptional()
    @Matches(COPAYMENT_RECEIVED_DATE_PATTERN, { message: COPAYMENT_RECEIVED_DATE_MESSAGE })
    copaymentReceivedDate?: string | null;

    @IsOptional()
    @IsBoolean()
    careCenter?: boolean | null;

    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    voucherClient?: boolean;

    @IsOptional()
    @IsString()
    @IsBirthdayDate()
    birthday?: string | null;

    @IsOptional()
    @IsDateString()
    dueDate?: string | null;

    @IsOptional()
    @IsDateString()
    birthDate?: string | null;

    @IsOptional()
    @IsIn(SERVICE_STATUS_VALUES)
    serviceStatus?: string | null;

    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    breastPump?: boolean;

    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    allowSaturdayService?: boolean;

    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    allowSundayService?: boolean;

    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    allowHolidayService?: boolean;

    @IsOptional()
    @IsString()
    areaId?: string | null;

    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    smsAutomationEnabled?: boolean;

    /**
     * Optimistic guard for a form that edited from a snapshot: the client's stored end date
     * (`YYYY-MM-DD`, or null for none) when the form was opened. The write is refused with 409
     * if the end date has moved since. Not a field to update.
     */
    @IsOptional()
    @IsDateString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "expectedEndDate must be formatted as YYYY-MM-DD" })
    expectedEndDate?: string | null;
}

export class ClientEndDateChangePreviewDto {
    @IsString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "endDate must be formatted as YYYY-MM-DD" })
    endDate!: string;

    @IsOptional()
    @IsDateString()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "expectedEndDate must be formatted as YYYY-MM-DD" })
    expectedEndDate?: string | null;
}

/**
 * DTO for terminating a client's service
 */
export class TerminateServiceDto {
    @IsOptional()
    @IsBoolean()
    confirmTermination?: boolean;

    @IsOptional()
    @IsString()
    reason?: string;
}

/**
 * DTO for requesting a provider replacement
 */
export class RequestReplacementDto {
    @IsInt()
    newPrimaryEmployeeId!: number;

    @IsOptional()
    @IsInt()
    newSecondaryEmployeeId?: number | null;
}
