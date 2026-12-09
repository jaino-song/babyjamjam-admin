import type { StartDateChangeMode } from "@babyjamjam/shared";
import type { UpdateClientDto as FeatureUpdateClientDto } from "@/features/clients/types";

export type UpdateClientDto = FeatureUpdateClientDto & {
    startDateChangeMode?: StartDateChangeMode;
};

// Re-export the remaining types from the feature module to avoid duplication
export {
    type EmployeeSummary,
    type DocumentStatus,
    type ClientBadge,
    type ClientBadgeKey,
    type ClientBadgeStatus,
    type ClientBadgeTone,
    type Client,
    type ClientProvider,
    type ClientBabyAssignmentWrite,
    type ClientAllocationWrite,
    type LegacyRecordBinding,
    type CreateClientDto,
    type CreateClientAllocationDto,
    type UpdateClientAllocationDto,
    type TerminateServiceDto,
    type RequestReplacementDto,
    type PaginatedResponse,
    SERVICE_STATUS_OPTIONS,
    type ServiceStatus,
    CONTRACT_STATUS_OPTIONS,
    type ContractStatus,
} from "@/features/clients/types";
