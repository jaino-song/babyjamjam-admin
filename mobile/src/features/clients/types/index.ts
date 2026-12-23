import type { ExistingBaby, FetalType, FetalTypeConfirmation, ProviderSlot } from "@babyjamjam/shared";
import type {
    ClientBadgeKey,
    ClientBadgeStatus,
} from "@babyjamjam/shared/tokens/status-badge";
import type { ClientActionRequired } from "@babyjamjam/shared/types/client-action-required";
import type { ClientEndDateChangeDecision } from "@babyjamjam/shared/types/service-record";

export type {
    ActionRequiredReason,
    ClientActionRequired,
} from "@babyjamjam/shared/types/client-action-required";

// Employee summary for client responses
export interface EmployeeSummary {
    id: number;
    name: string;
    phone?: string | null;
}

// Document status type for eformsign documents
export type DocumentStatus = 'created' | 'opened' | 'completed' | 'requested' | 'revoke_requested' | 'rejected' | 'revoked' | 'deleted' | 'voided' | null;

export type { ClientBadgeKey, ClientBadgeStatus };

export type ClientBadgeTone = "danger" | "success" | "primary" | "warning" | "neutral";

export interface ClientBadge {
    key: ClientBadgeKey;
    status: ClientBadgeStatus;
    label?: string;
    tone?: ClientBadgeTone;
    priority?: number;
}

// Client entity types
export interface Client {
    id: number;
    name: string;
    createdAt?: string | null;
    updatedAt?: string | null;
    birthday: string | null;           // YYMMDD format
    dueDate: string | null;
    birthDate: string | null;          // actual delivery date, ISO

    address: string | null;
    phone: string | null;
    primaryEmployee: EmployeeSummary | null;  // Primary employee info from active schedule
    secondaryEmployee: EmployeeSummary | null; // Secondary employee info from active schedule
    type: string | null;               // voucher type
    duration: number | null;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
    originalDuration?: number | null;
    originalFullPrice?: string | null;
    originalGrant?: string | null;
    originalActualPrice?: string | null;
    readonly copaymentReceivedDate?: string | null;
    startDate: string | null;
    endDate: string | null;
    careCenter: boolean;
    voucherClient: boolean;
    breastPump: boolean;
    /** 서비스일로 계산하는 주말·공휴일. 백엔드가 항상 내려주지만 옵션으로 읽어요(`?? false`). */
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    serviceStatus: ServiceStatus | null;      // Renamed from contractStatus
    /**
     * When an admin pressed [예약 확정] (rule 고객-04), ISO string; null while the client is still
     * 예약 전. Until it is set, `serviceStatus` does not follow the service dates.
     */
    bookingConfirmedAt: string | null;
    eDocId: string | null;
    areaId?: string | null;
    hasSigned: boolean;
    documentStatus: DocumentStatus;    // eformsign document status: created/opened/completed
    /** ID of the same latest contract used for documentStatus. */
    latestContractDocumentId?: string | null;
    badges?: ClientBadge[];
    actionRequired?: ClientActionRequired | null;
    /** 제공기록지 문서를 만드는 몇 초 동안이라 시작일·종료일·서비스 기간을 잠시 바꿀 수 없어요. */
    serviceRecordPeriodLocked?: boolean;
    /** 제공기록지가 확정 단계예요. 시작일을 옮기면 제출·서명된 회차도 새 시작일로 함께 옮겨요. */
    serviceRecordFinalized?: boolean;
    /** 제공기록지 전자문서가 완료됐어요. 이름·시작일·종료일을 고쳐도 그 문서는 바뀌지 않아요. */
    serviceRecordCompleted?: boolean;
    servicePeriodMismatch?: boolean;
    /** 종료일이 지났는데 제공기록지가 모두 제출되지 않았어요. */
    serviceRecordOverdue?: boolean;
    fetalType?: FetalType | null;
    fetalConfirmation?: FetalTypeConfirmation | null;
    babyCount?: number | null;
    babies?: readonly ExistingBaby[];
    historicalMaxOrdinal?: number;
    providers?: readonly ClientProvider[];
    babyAssignments?: readonly (ExistingBaby & { providerSlot: ProviderSlot | null })[];
    allocationVersion?: string;
}

export interface ClientProvider {
    slot: ProviderSlot;
    employeeId: number;
}

export type ClientBabyAssignmentWrite = { providerSlot: ProviderSlot | null } & (
    | { babyId: string; ordinal?: never }
    | { ordinal: number; babyId?: never }
);

export interface ClientAllocationWrite {
    fetalType: FetalType;
    babyCount: number;
    providers: ClientProvider[];
    voucherIssuanceYear: number;
    babyAssignments: ClientBabyAssignmentWrite[];
}

type AllocationProviders = ClientAllocationWrite & { primaryEmployeeId?: never; secondaryEmployeeId?: never };
type LegacyClientProviders = {
    [Key in keyof ClientAllocationWrite | "expectedAllocationVersion"]?: never;
} & {
    primaryEmployeeId?: number | null;
    secondaryEmployeeId?: number | null;
};

// Create client DTO - Frontend sends employeeId, backend converts to scheduleId
interface CreateClientFields {
    name: string;
    birthday?: string | null;
    dueDate?: string | null;
    birthDate?: string | null;
    address?: string | null;
    phone?: string | null;
    type?: string | null;
    duration?: number | null;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    copaymentReceivedDate?: string | null;
    careCenter: boolean;
    voucherClient: boolean;
    breastPump: boolean;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    serviceStatus?: ServiceStatus | null;
    areaId?: string | null;
    allowBusinessDayMismatch?: boolean;
    suppressGreetingSms?: boolean;
    source?: "contract_auto_registration";
    reuseExistingClient?: boolean;
}

export type CreateClientAllocationDto =
    Omit<CreateClientFields, "voucherClient" | "type"> & AllocationProviders & { voucherClient: true; type: string };
export type CreateClientDto =
    (CreateClientFields & LegacyClientProviders & { primaryEmployeeId: number | null }) | CreateClientAllocationDto;

// Update client DTO - Frontend sends employeeId, backend converts to scheduleId
interface UpdateClientFields {
    name?: string;
    birthday?: string | null;
    dueDate?: string | null;
    birthDate?: string | null;
    address?: string | null;
    phone?: string | null;
    type?: string | null;
    duration?: number | null;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    copaymentReceivedDate?: string | null;
    careCenter?: boolean;
    voucherClient?: boolean;
    breastPump?: boolean;
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    serviceStatus?: ServiceStatus | null;
    areaId?: string | null;
    allowBusinessDayMismatch?: boolean;
    confirmTermination?: boolean;
    /**
     * The end date (YYYY-MM-DD, or null for none) the edit form was opened with. Sent with any
     * service-period change so the backend answers 409 instead of overwriting an end date that
     * moved meanwhile. Not a field to update.
     */
    expectedEndDate?: string | null;
    endDateChange?: ClientEndDateChangeDecision;
}

export interface LegacyRecordBinding {
    caseId: string;
    babyOrdinal: number;
}

export type UpdateClientAllocationDto =
    Omit<UpdateClientFields, "voucherClient" | "type"> &
    AllocationProviders & {
        expectedAllocationVersion: string;
        voucherClient?: true;
        type?: string;
        legacyRecordBinding?: LegacyRecordBinding;
    };
export type UpdateClientDto =
    (UpdateClientFields & LegacyClientProviders & { legacyRecordBinding?: never }) | UpdateClientAllocationDto;

// DTO for terminating service
export interface TerminateServiceDto {
    confirmTermination: true;
    reason?: string;
}

// DTO for requesting replacement
export interface RequestReplacementDto {
    newPrimaryEmployeeId: number;
    newSecondaryEmployeeId?: number | null;
}

// Paginated response
export interface PaginatedResponse<T> {
    data: T[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
}

// Service status options (renamed from Contract status)
export const SERVICE_STATUS_OPTIONS = [
    { value: "pre_booking", label: "예약 전", labelEn: "Pre-booking", color: "default" as const },
    { value: "waiting", label: "대기", labelEn: "Waiting", color: "warning" as const },
    { value: "replacement_requested", label: "교체 요청", labelEn: "Replacement Requested", color: "error" as const },
    { value: "active", label: "진행중", labelEn: "Active", color: "info" as const },
    { value: "completed", label: "완료", labelEn: "Completed", color: "success" as const },
    { value: "terminated", label: "중단", labelEn: "Terminated", color: "default" as const },
] as const;

export type ServiceStatus = typeof SERVICE_STATUS_OPTIONS[number]["value"];

/**
 * Whether "제공기록지 일정 변경" can be offered for this client. The backend only creates a service-record case
 * once the booking is confirmed, so for an effectively 예약 전 client the schedule load answers 404 and a retry can
 * never succeed. `serviceStatus` in the client response already holds the effective status; null/undefined counts
 * as 예약 전, matching the backend gate (service-record-lifecycle.service.ts) and the confirm-booking check.
 */
export function canEditServiceRecordSchedule(client: { serviceStatus?: ServiceStatus | null }): boolean {
    return (client.serviceStatus ?? "pre_booking") !== "pre_booking";
}

// Legacy export for backwards compatibility (deprecated)
/** @deprecated Use SERVICE_STATUS_OPTIONS instead */
export const CONTRACT_STATUS_OPTIONS = SERVICE_STATUS_OPTIONS;
/** @deprecated Use ServiceStatus instead */
export type ContractStatus = ServiceStatus;

export interface ServiceRecordMissingClientsResponse {
    count: number;
    recordCount?: number;
    items: Array<{
        clientId: number;
        caseId?: string;
        rank?: number | null;
        babyCount?: number | null;
        legacyName?: string | null;
        clientName: string;
        primaryEmployeeName: string;
        unwrittenThroughSessionIndex: number;
    }>;
}
