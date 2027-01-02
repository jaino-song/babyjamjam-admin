import type { ClientEndDateChangeDecision } from "@babyjamjam/shared/types/service-record";

// Employee summary for client responses
export interface EmployeeSummary {
    id: number;
    name: string;
    phone?: string | null;
}

// Document status type for eformsign documents
export type DocumentStatus = 'created' | 'opened' | 'completed' | 'requested' | 'revoke_requested' | 'rejected' | 'revoked' | 'deleted' | 'voided' | null;

export type ClientBadgeKey =
    | "contract_info_mismatch"
    | "contract_required"
    | "contract_status"
    | "breast_pump"
    | "service_status"
    | "care_center";
export type ClientBadgeTone = "danger" | "success" | "primary" | "warning" | "neutral";
export type ClientBadgeStatus =
    | "active"
    | "preBooking"
    | "pending"
    | "review"
    | "terminated"
    | "expired"
    | "completed"
    | "recordIncomplete"
    | "signed"
    | "breastPump"
    | "careCenter";

export interface ClientBadge {
    key: ClientBadgeKey;
    status: ClientBadgeStatus;
    label: string;
    tone: ClientBadgeTone;
    priority: number;
}

// Client entity types
import type { ClientActionRequired } from "@babyjamjam/shared/types/client-action-required";
import type { ExistingBaby, FetalType, FetalTypeConfirmation, ProviderSlot, StartDateChangeMode } from "@babyjamjam/shared";

export type {
    ActionRequiredReason,
    ClientActionRequired,
} from "@babyjamjam/shared/types/client-action-required";

export interface Client {
    id: number;
    name: string;
    createdAt?: string | null;
    birthday: string | null;           // YYMMDD format
    dueDate: string | null;
    birthDate: string | null;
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
    careCenter: boolean | null;
    voucherClient: boolean;
    breastPump: boolean;
    serviceStatus: ServiceStatus | null;      // Renamed from contractStatus
    bookingConfirmedAt: string | null;
    eDocId: string | null;
    areaId?: string | null;
    /** false이면 이 고객에게 자동 문자가 발송되지 않아요. 직접 발송은 가능해요. */
    smsAutomationEnabled?: boolean;
    /** 토·일·공휴일에도 서비스하는 고객인지 (미지정이면 false). */
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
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
    voucherIssuanceYear?: number | null;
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

type LegacyClientProviders = {
    providers?: never;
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
    /** Set only after the service-period confirmation for this save. */
    allowBusinessDayMismatch?: boolean;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    copaymentReceivedDate?: string | null;
    careCenter: boolean | null;
    voucherClient: boolean;
    breastPump: boolean;
    serviceStatus?: ServiceStatus | null;
    applyMessageAutomation?: boolean;
    /** 명시하면 applyMessageAutomation보다 우선해요. */
    smsAutomationEnabled?: boolean;
    /** 토·일·공휴일에도 서비스하는 고객인지 (미지정이면 false). */
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    areaId?: string | null;
    source?: "contract_auto_registration";
    reuseExistingClient?: boolean;
}

type AllocationProviders = ClientAllocationWrite & { primaryEmployeeId?: never; secondaryEmployeeId?: never };
export type CreateClientDto = CreateClientFields & (
    | (LegacyClientProviders & { primaryEmployeeId: number | null })
    | AllocationProviders
);

export type ClientFormData = Omit<CreateClientFields, "allowBusinessDayMismatch"> &
    Omit<LegacyClientProviders, "providers"> & { primaryEmployeeId: number | null };

// Update client DTO - Frontend sends employeeId, backend converts to scheduleId
interface UpdateClientFields {
    /** Set only after the service termination confirmation. */
    confirmTermination?: boolean;
    /** Set only after an explicit start-date change confirmation for this save. */
    startDateChangeMode?: StartDateChangeMode;
    name?: string;
    birthday?: string | null;
    dueDate?: string | null;
    birthDate?: string | null;
    address?: string | null;
    phone?: string | null;
    type?: string | null;
    duration?: number | null;
    /** Set only after the service-period confirmation for this save. */
    allowBusinessDayMismatch?: boolean;
    fullPrice?: string | null;
    grant?: string | null;
    actualPrice?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    copaymentReceivedDate?: string | null;
    careCenter?: boolean | null;
    areaId?: string | null;
    smsAutomationEnabled?: boolean;
    /** 토·일·공휴일에도 서비스하는 고객인지 (미지정이면 false). */
    allowSaturdayService?: boolean;
    allowSundayService?: boolean;
    allowHolidayService?: boolean;
    voucherClient?: boolean;
    breastPump?: boolean;
    serviceStatus?: ServiceStatus | null;
    /**
     * The end date (YYYY-MM-DD, or null for none) the edit form was opened with. Sent with any
     * service-period change so the backend answers 409 instead of overwriting an end date that
     * moved meanwhile. Not a field to update.
     */
    expectedEndDate?: string | null;
}

export interface LegacyRecordBinding {
    caseId: string;
    babyOrdinal: number;
}

export type UpdateClientDto = UpdateClientFields & { endDateChange?: ClientEndDateChangeDecision } & (
    | (LegacyClientProviders & { legacyRecordBinding?: never })
    | (AllocationProviders & { expectedAllocationVersion: string; legacyRecordBinding?: LegacyRecordBinding })
);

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

export const CLIENT_LIST_TAB_VALUES = [
    "all",
    "pre_booking",
    "waiting",
    "replacement_requested",
    "active",
    "record_incomplete",
    "completed",
    "terminated",
] as const;

export type ClientListTab = typeof CLIENT_LIST_TAB_VALUES[number];

export interface ClientListSummary {
    total: number;
    byTab: Record<ClientListTab, number>;
    dueDate: {
        thisMonth: number;
        nextMonth: number;
    };
    serviceEnd: {
        count: number;
        from: string;
        to: string;
    };
}

/** Narrows the client list to clients whose e-documents are in one state. */
export type ClientDocumentFilter = "review" | "pending" | "expired";

export interface ClientDocumentState {
    clientId: number;
    contractReview: boolean;
    serviceRecordReview: boolean;
    pending: boolean;
    expired: boolean;
}

export interface ClientDocumentSummary {
    /** Clients, not documents. */
    counts: Record<ClientDocumentFilter, number>;
    clients: ClientDocumentState[];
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
