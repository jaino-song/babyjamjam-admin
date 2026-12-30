"use client";

import { Fragment, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useSyncExternalStore, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient, type QueryState } from "@tanstack/react-query";
import {
    FETAL_TYPE_LABELS,
    findOutOfPocketPriceInfo,
    formatOutOfPocketDurationLabel,
    getUserErrorMessage,
    resolveProblemPresentation,
    isMutationFailureMessage,
    normalizeApiError,
    resolveProblemMessage,
    type ProblemError,
    type ProblemOutcome,
    type ProviderSlot,
    type StartDateChangeMode,
} from "@babyjamjam/shared";
import { isValidBirthdayIsoDate, normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { isSessionCutClient } from "@babyjamjam/shared/client/session-cut-display";
import { SERVICE_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION } from "@babyjamjam/shared/utils/contract-info-changes";
import { getStartDateChangeStep, type StartDateChangeStep } from "@babyjamjam/shared/utils/start-date-change-step";
import {
    isClientEndDateChangeDecisionKind,
    type ClientEndDateChangeDecision,
    type ClientEndDateChangePreview,
} from "@babyjamjam/shared/types/service-record";
import {
    isRealIsoDate,
    resolveFieldMessage,
    type FieldKind,
} from "@babyjamjam/shared/utils/field-validation-message";
import { useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { useClientPhoneDuplicateCheck } from "@/hooks/useClientPhoneDuplicateCheck";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { holdServicePeriod, matchesStoredServiceDayCount, slideServicePeriodEnd, type HeldServicePeriod } from "./service-period-slide";
import { CalendarLoadNotice } from "@/components/app/holidays/CalendarLoadNotice";
import { useFieldInputStates } from "@/hooks/useFieldInputStates";
import { getMissingManualCreateServiceDate } from "@/lib/clients/manual-create-service-dates";
import {
    useAvailableClientAreas,
    useOutOfPocketPriceInfos,
    useVoucherPriceInfos,
    useVoucherYears,
} from "@/hooks/useVoucherData";
import type { ClientAllocationWrite, ClientFormData, LegacyRecordBinding, UpdateClientDto } from "@/features/clients/types";
import { clientsApi } from "@/features/clients/api/clients.api";
import type { ClientRegistrationScope } from "@/features/clients/api/registration-scope";
import { getActiveBranchId, useActiveBranchId } from "@/features/system-templates/branch-context";
import type { AuthUser } from "@/hooks/useGetAuthUser";
import { AUTH_USER_QUERY_KEY } from "@/lib/auth/query-keys";
import { canManageBranch } from "@/lib/auth/branch-role-policy";
import { readServiceRecordScheduleCode } from "@/features/service-records/types/admin-edit";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { useClientServiceRecords } from "@/features/service-records/hooks/use-service-records";
import { activeCaseBabyLabel, caseSummaryWithSavedHeader, serviceRecordCaseLabel } from "@/features/service-records/utils/case-selection";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";
import { buildClientUpdatePayload, hasServicePeriodChange, splitEmployeeChangeFromStartDateChange } from "./client-update-payload";
import { hasOtherClientTerminationEdits } from "./client-termination-edits";
import { ClientTerminationConfirmation } from "./ClientTerminationConfirmation";
import { hasTrimPricingEdits, isEndDateOnlyChange } from "./end-date-change";
import { endDatePreviewDraftSignature } from "./end-date-preview-draft";
import { readFirstAllocationRecord } from "./first-allocation-record";
import {
    babyField, CLIENT_PROVIDER_FIELDS, CLIENT_PROVIDER_SLOTS, MAX_CLIENT_BABY_COUNT, clientProviderLabel, clientRecordRankLabel,
    getSavedClientBabyRows, openClientBabyDraft, resolveClientBabyDraft,
    type ClientBabyField, type ClientProviderField, type ClientProviderIds,
} from "./client-baby-allocation";
import { ClientBabyRecordOwners, ClientBabyRetirementList, ClientSavedProviderInput } from "./ClientBabyRecordOwners";
import { getStartDateLock, type StartDateLock } from "./start-date-lock";
import {
    getContractInfoChangeKey,
    getContractInfoChanges,
    getServiceRecordDocumentChanges,
    isContractLocked,
    type ContractInfoChangeRow,
} from "./contract-info-changes";
import {
    CONTRACT_AND_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION,
    CONTRACT_INFO_CHANGE_CONFIRM_DESCRIPTION,
    CONTRACT_INFO_CHANGE_CONFIRM_TITLE,
    ContractInfoChangeList,
    ContractInfoChangeListGroup,
    SERVICE_RECORD_DOCUMENT_CHANGE_LIST_TITLE,
} from "@/components/app/v3/ContractInfoMismatch";
import { EmployeeAutocomplete } from "./EmployeeAutocomplete";
import { ClientVoucherYearSelect } from "./ClientVoucherYearSelect";
import { EmployeeFormDialog } from "@/components/app/employees/EmployeeFormDialog";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import {
    Client,
    CreateClientDto,
    SERVICE_STATUS_OPTIONS
} from "@/lib/client/types";
import type { Employee } from "@/hooks/useEmployees";
import { formatVoucherDurationLabel } from "@/lib/client/voucher-duration-label";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { getErrorMessage } from "@/lib/errors/prisma-error-mapper";
import { cn } from "@/lib/utils";
import { isoDateInKorea, type KrBusinessDayCalendar } from "@/lib/date/business-days";
import { formatIsoDateInput } from "@/lib/date/format-iso-input";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";
import {
    resolveElevenDigitPhoneMessage,
    toFieldMessageView,
    withGuidance,
    type FieldMessageView,
} from "@/lib/forms/field-message-text";
import voucherOptions from "../messages/templates/json/voucher.json";

import {
    Dialog,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { FormDialogShell } from "@/components/app/ui/FormDialogShell";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { ServiceRecordEditPreviewDialog } from "@/components/app/service-record/ServiceRecordEditPreviewDialog";
import { FieldMessageText } from "@/components/app/ui/field-message";
import {
    FormField,
    FormGrid,
    FormHelperText,
    FormNativeSelect,
    FormSection,
    FormSwitchRow,
    FormSwitchGroupRow,
    FormTextInput,
    FormTextInputWithSuffix,
} from "@/components/app/ui/form-section";
import { TogglePill } from "@/components/app/ui/toggle-pill";
import {
    SteppedWizardPanelContent,
} from "@/components/app/v3/SteppedWizardPanelLayout";
import {
    DETAIL_PANEL_FOOTER_ACTIONS_CLASS_NAME,
    DETAIL_PANEL_FOOTER_CLASS_NAME,
    DETAIL_PANEL_FOOTER_PROGRESS_CLASS_NAME,
} from "@/components/app/v3/DetailPanel";

export interface ClientFormDialogProps {
    /** Caller-context canonical data-component base for this form instance. */
    "data-component"?: string;
    open: boolean;
    onClose: () => void;
    /** Return false to keep a dirty form open while the caller confirms discard. */
    onBeforeClose?: () => boolean;
    client?: Client | null; // null/undefined for create mode, Client for edit mode
    /** 생성 모드에서 다이얼로그가 open 상태로 전환될 때 적용된다. 열린 뒤 참조가 바뀌어도 반영되지 않으며, client가 있으면(수정 모드) 무시된다. */
    prefill?: Partial<ClientFormData>;
    /** 다이얼로그 상단에 표시할 안내 문구 (예: 계약서 연동 주의사항). */
    notice?: string;
    onSuccess?: (client: Client) => void; // Optional callback when client is created/updated
}

export interface ClientFormPanelProps extends Omit<ClientFormDialogProps, "open" | "notice"> {
    open?: boolean;
    activeStep?: number;
    onActiveStepChange?: (step: number) => void;
    onDirtyChange?: (dirty: boolean) => void;
    renderLayout?: (parts: { content: ReactNode; footer: ReactNode }) => ReactNode;
}

export type { ClientFormData };

/** Static guidance shown in a field's label-row slot while nothing more urgent applies. */
const AREA_FIELD_GUIDANCE = "자동문자 입금 계좌에 쓰여요";
const START_DATE_STARTED_TITLE = "서비스 시작 후 변경";
const START_DATE_STARTED_DESCRIPTION = "서비스가 이미 시작되었어요. 그래도 변경할까요?";
const START_DATE_RECORDS_TITLE = "제공기록지 회차 처리";
const START_DATE_RECORDS_DESCRIPTION =
    "이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?";
// Mirrors DATE_EDITABLE_FINALIZED_STATUSES in service-record-lifecycle.service.ts: such a case only
// moves its sessions with the new start, since starting over would delete the signed ones.
const FINALIZED_SERVICE_RECORD_STATUSES = new Set<string>(["FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"]);

const OUT_OF_POCKET_PRICE_ERROR = "자부담 요금을 불러오지 못했어요";
const CLIENT_END_DATE_CHANGED_MESSAGE =
    "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.";
const CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE =
    "종료일 변경과 제공인력 변경은 따로 저장해 주세요.";

const PANEL_STEP_CONTENT_CLASS_NAME =
    "grid w-full grid-cols-1 gap-[calc(16px*var(--glint-ui-scale,1))] pb-[calc(24px*var(--glint-ui-scale,1))] md:grid-cols-2";
const PANEL_FULL_FIELD_CLASS_NAME = "md:col-span-2";
const VOUCHER_PRICE_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
// Fields that are the price fields or that the price table is looked up by (the voucher year
// defaults from the service start date, or the end date when there is no valid start date).
const PRICE_BASELINE_FREEZING_FIELDS: ReadonlySet<keyof CreateClientDto> = new Set<keyof CreateClientDto>([
    ...VOUCHER_PRICE_FIELDS,
    "duration",
    "type",
    "voucherClient",
    "startDate",
    "endDate",
]);
export const CLIENT_FORM_STEPPER_STEPS = [
    { label: "이용자\n정보" },
    { label: "바우처\n정보" },
    { label: "제공인력\n정보" },
    { label: "계약\n정보" },
] as const;

const VOUCHER_STEP = 1;
const PROVIDER_STEP = 2;
const CLIENT_FORM_LAST_STEP_INDEX = CLIENT_FORM_STEPPER_STEPS.length - 1;

type ClientFormField = "name" | "phone" | "serviceStatus" | "type" | "voucherIssuanceYear"
    | "fetalType" | "babyCount" | "legacy-record-baby" | ClientProviderField | ClientBabyField;

/** Text inputs that show their validation message in the label-row slot. */
type ClientInputField =
    | "name"
    | "birthday"
    | "dueDate"
    | "birthDate"
    | "phone"
    | "address"
    | "startDate"
    | "endDate"
    | "copaymentReceivedDate";

/** Fields the form can move focus to (server-error targets and inline-validated inputs). */
type ClientFocusField = ClientFormField | ClientInputField;

/** Listed in form order: the first one with a problem receives focus on submit. */
const CLIENT_INPUT_FIELDS: readonly ClientInputField[] = [
    "name",
    "birthday",
    "dueDate",
    "birthDate",
    "phone",
    "address",
    "startDate",
    "endDate",
    "copaymentReceivedDate",
];

const CLIENT_INPUT_FIELD_CONFIG: Record<ClientInputField, {
    kind: FieldKind;
    required: boolean;
    labelKey: string;
}> = {
    name: { kind: "text", required: true, labelKey: "clients.form.name" },
    birthday: { kind: "date", required: true, labelKey: "clients.form.birthday" },
    dueDate: { kind: "date", required: false, labelKey: "clients.form.due-date" },
    birthDate: { kind: "date", required: false, labelKey: "clients.form.birth-date" },
    phone: { kind: "phone", required: true, labelKey: "clients.form.phone" },
    address: { kind: "text", required: true, labelKey: "clients.form.address" },
    startDate: { kind: "date", required: false, labelKey: "clients.form.start-date" },
    endDate: { kind: "date", required: false, labelKey: "clients.form.end-date" },
    copaymentReceivedDate: { kind: "date", required: false, labelKey: "clients.form.copayment-received-date" },
};

interface ClientFormErrorState {
    message: string;
    fieldErrors: readonly ProblemError[];
    allocation?: ClientAllocationWrite;
    requestId?: string;
    outcome?: ProblemOutcome;
}

interface ClientFormSession {
    open: boolean;
    clientId: number | null;
    selectedBranchId: string | null;
    branchId: string | null;
    userId: string | null;
    branchChanged: boolean;
}

function normalizedBranchId(branchId: string | null | undefined): string | null {
    return branchId?.trim() || null;
}

function isSettledAuth(auth: QueryState<AuthUser | null> | undefined): boolean {
    return auth?.status === "success" && auth.fetchStatus === "idle" && !auth.isInvalidated;
}

function firstAllocationManagerRole(user: AuthUser | null | undefined): string | null {
    return user && canManageBranch(user) ? JSON.stringify([user.role, user.branchRole]) : null;
}

const LEGACY_RECORD_OPT_OUT = "leave-unlinked";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;

const getErrorResponseStatus = (error: unknown): number | undefined => {
    if (!isRecord(error)) return undefined;

    const response = isRecord(error.response) ? error.response : undefined;
    const responseStatus = response?.status;
    if (typeof responseStatus === "number" && Number.isInteger(responseStatus)) {
        return responseStatus;
    }

    const directStatus = error.status;
    if (typeof directStatus === "number" && Number.isInteger(directStatus)) {
        return directStatus;
    }

    const responseData = response?.data;
    const data = isRecord(responseData)
        ? responseData
        : isRecord(error.data)
            ? error.data
            : error;
    const statusCode = data.statusCode;
    return typeof statusCode === "number" && Number.isInteger(statusCode) ? statusCode : undefined;
};

const getErrorResponsePayload = (error: unknown): unknown => {
    if (!isRecord(error)) return undefined;
    const response = isRecord(error.response) ? error.response : undefined;
    if (response && "data" in response) return response.data;
    if ("data" in error) return error.data;
    return error;
};

const isUnstructuredLegacyClientError = (
    error: unknown,
    normalized: ReturnType<typeof normalizeApiError>,
): boolean => {
    if (normalized.verified) return false;
    const status = getErrorResponseStatus(error);
    if (status === undefined || status < 400 || status >= 500) return false;

    const payload = getErrorResponsePayload(error);
    return !isRecord(payload) || (!("type" in payload) && !("requestId" in payload));
};

const CLIENT_FORM_FIELDS: readonly ClientFormField[] = [
    "name", "phone", "serviceStatus", "type", "voucherIssuanceYear", "fetalType", "babyCount",
    "legacy-record-baby", ...CLIENT_PROVIDER_FIELDS,
];
const SERVICE_STATUS_SAVE_ERROR = "이 상태로는 저장할 수 없습니다. 예약 상태는 [예약 확정]으로만 바꿀 수 있습니다.";
const MIXED_TERMINATION_EDIT = "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.";
const BOOKING_STATUS_GUIDANCE = "대기·진행·완료는 고객 상세의 [예약 확정]으로 바뀝니다.";

const isClientFormField = (field: string): field is ClientFormField =>
    (CLIENT_FORM_FIELDS as readonly string[]).includes(field);

const fieldForProblemError = (problemError: ProblemError, submitted?: ClientAllocationWrite): ClientFormField | undefined => {
    if (problemError.location !== undefined && problemError.location !== "body") return undefined;
    const provider = /^\/providers\/(\d+)\/(employeeId|slot)$/.exec(problemError.pointer);
    if (provider) {
        const row = submitted?.providers[Number(provider[1])];
        return row && CLIENT_PROVIDER_FIELDS[row.slot];
    }
    const baby = /^\/babyAssignments\/(\d+)\/(providerSlot|babyId|ordinal)$/.exec(problemError.pointer);
    if (baby) {
        const row = submitted?.babyAssignments[Number(baby[1])];
        return row && babyField(row);
    }
    switch (problemError.pointer) {
        case "/serviceStatus":
            return "serviceStatus";
        case "/name":
            return "name";
        case "/phone":
            return "phone";
        case "/primaryEmployeeId":
        case "/newPrimaryEmployeeId": // replacement request-body spelling; same autocomplete
            return "primaryEmployeeId";
        case "/secondaryEmployeeId":
        case "/newSecondaryEmployeeId":
            return "secondaryEmployeeId";
        case "/type":
            return "type";
        case "/voucherIssuanceYear":
            return "voucherIssuanceYear";
        case "/fetalType":
            return "fetalType";
        case "/babyCount":
            return "babyCount";
        case "/legacyRecordBinding":
            return "legacy-record-baby";
        default:
            return undefined;
    }
};

/** Panel step that renders each focusable field (basic info, employee assignment, contract dates). */
const PANEL_STEP_OF_FIELD: Record<Exclude<ClientFocusField, ClientBabyField>, number> = {
    name: 0,
    birthday: 0,
    dueDate: 0,
    birthDate: 0,
    phone: 0,
    address: 0,
    type: VOUCHER_STEP,
    voucherIssuanceYear: VOUCHER_STEP,
    fetalType: VOUCHER_STEP,
    babyCount: VOUCHER_STEP,
    primaryEmployeeId: PROVIDER_STEP,
    secondaryEmployeeId: PROVIDER_STEP,
    "provider-2": PROVIDER_STEP,
    "provider-3": PROVIDER_STEP,
    "legacy-record-baby": PROVIDER_STEP,
    startDate: 3,
    endDate: 3,
    copaymentReceivedDate: 3,
    serviceStatus: 3,
};

function clientFieldStep(field: ClientFocusField): number {
    return field in PANEL_STEP_OF_FIELD ? PANEL_STEP_OF_FIELD[field as keyof typeof PANEL_STEP_OF_FIELD] : PROVIDER_STEP;
}

const D_VOUCHER_TYPE_OPTIONS = [1, 2].map((subcode) => ({
    label: `사태아 이상 또는 중증 삼태아 이상 (인력${subcode === 1 ? 2 : 4})`,
    options: ["가", "통합", "라"].map((grade) => {
        const code = `D${grade}${subcode}형`;
        return { value: code, label: code };
    }),
}));

const combineAriaDescribedBy = (...ids: Array<string | undefined>): string | undefined => {
    const value = ids.filter((id): id is string => Boolean(id)).join(" ");
    return value || undefined;
};

interface ClientDialogSectionProps {
    dataComponent: string;
    title: ReactNode;
    description: ReactNode;
    children: ReactNode;
}

function ClientDialogSection({ dataComponent, title, description, children }: ClientDialogSectionProps) {
    return (
        <FormSection
            data-component={dataComponent}
            title={title}
            description={description}
            headerDataComponent={`${dataComponent}-head`}
            titleDataComponent={`${dataComponent}-title`}
            descriptionDataComponent={`${dataComponent}-caption`}
            bodyDataComponent={`${dataComponent}-body`}
        >
            {children}
        </FormSection>
    );
}

// Format number with commas (handles comma-formatted strings too)
const formatPrice = (price: number | string): string => {
    if (!price && price !== 0) return "";
    // Remove existing commas before parsing
    const cleaned = typeof price === "string" ? price.replace(/,/g, "") : String(price);
    const num = parseInt(cleaned, 10);
    if (isNaN(num)) return "";
    return num.toLocaleString("ko-KR");
};

// Parse price string to raw number string (removes commas)
const parsePrice = (value: string | null | undefined): string => {
    if (!value) return "";
    return value.replace(/,/g, "");
};

const getPhoneDuplicateCheckFailedMessage = (locale: "ko" | "en"): string =>
    locale === "ko"
        ? "문제가 발생했어요. 새로고침 해주세요."
        : "Something went wrong. Please refresh and try again.";

const getPhoneDuplicateCheckPendingMessage = (locale: "ko" | "en"): string =>
    locale === "ko"
        ? "연락처 중복 확인 중입니다. 잠시만 기다려주세요."
        : "Checking for duplicate phone number. Please wait.";

const getPhoneCheckingSlotMessage = (locale: "ko" | "en"): string =>
    t(locale, "form.validation.phone-checking");

const getPhoneAvailableMessage = (locale: "ko" | "en"): string =>
    locale === "ko" ? "등록 가능한 번호입니다." : "This phone number is available.";

// Format ISO date string to yyyy-MM-dd for HTML date input
const formatDateForInput = (dateString: string | null | undefined): string => {
    if (!dateString) return "";
    // Handle ISO format (e.g., "2025-12-26T00:00:00.000Z")
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return "";
    return date.toISOString().split("T")[0];
};

/**
 * Form state for a date field: the YYYY-MM-DD display string. Accepts stored
 * ISO values and timestamps; anything else is reduced to a partial ISO shape.
 */
const normalizeDateForDisplayState = (value: string | null | undefined): string => {
    if (!value) return "";
    return formatDateForInput(value) || formatIsoDateInput(value);
};

export function ClientFormPanel({
    "data-component": dataComponent,
    open = true,
    onClose,
    onBeforeClose,
    client,
    prefill,
    onSuccess,
    activeStep,
    onActiveStepChange,
    onDirtyChange,
    renderLayout,
}: ClientFormPanelProps) {
    return (
        <ClientFormContent
            surface="panel"
            data-component={dataComponent}
            open={open}
            onClose={onClose}
            onBeforeClose={onBeforeClose}
            client={client}
            prefill={prefill}
            onSuccess={onSuccess}
            activeStep={activeStep}
            onActiveStepChange={onActiveStepChange}
            onDirtyChange={onDirtyChange}
            renderLayout={renderLayout}
        />
    );
}

export function ClientFormDialog({
    "data-component": dataComponent,
    open,
    onClose,
    onBeforeClose,
    client,
    prefill,
    notice,
    onSuccess,
}: ClientFormDialogProps) {
    return (
        <ClientFormContent
            surface="dialog"
            data-component={dataComponent}
            open={open}
            onClose={onClose}
            onBeforeClose={onBeforeClose}
            client={client}
            prefill={prefill}
            notice={notice}
            onSuccess={onSuccess}
        />
    );
}

// 영업일 달력에 미리 받아 둘 연도예요. 시작일·종료일이 속한 해와, 시작일 다음 해(종료일이 해를 넘길 수 있어요)를 포함해요.
function getClientCalendarYears(startDate: string, endDate: string): number[] {
    const years = new Set<number>();
    if (isRealIsoDate(startDate)) {
        const startYear = Number.parseInt(startDate.slice(0, 4), 10);
        years.add(startYear);
        years.add(startYear + 1);
    }
    if (isRealIsoDate(endDate)) years.add(Number.parseInt(endDate.slice(0, 4), 10));
    return [...years];
}

// 시작일과 서비스 기간으로 자동 계산한 종료일이에요. 달력이 지원하지 않는 연도에 닿으면 종료일을 비우고 unsupported로 알려요.
function resolveAutoEndDate(
    duration: number | null | undefined,
    startDate: string,
    calendar: KrBusinessDayCalendar,
    slide?: () => ReturnType<typeof slideServicePeriodEnd>,
): { endDate: string; days: number | null; unsupported: boolean } {
    if (!duration || !isRealIsoDate(startDate)) return { endDate: "", days: null, unsupported: false };

    try {
        const slid = slide?.();
        return {
            endDate: normalizeDateForDisplayState(slid?.endDate ?? calendar.calcEndDateBusinessDays(startDate, duration)),
            days: slid?.days ?? duration,
            unsupported: false,
        };
    } catch {
        return { endDate: "", days: null, unsupported: true };
    }
}

type EndDateCalculation = "start" | "duration" | "service-days";

type ConfirmedEndDateChange = {
    endDate: string;
    decision: ClientEndDateChangeDecision;
    draftSignature: string;
    sessionCut: ClientEndDateChangePreview["sessionCut"];
};

function ClientFormContent({
    surface,
    "data-component": dataComponent,
    open,
    onClose,
    onBeforeClose,
    client,
    prefill,
    notice,
    onSuccess,
    activeStep: controlledActiveStep,
    onActiveStepChange,
    onDirtyChange,
    renderLayout,
}: ClientFormDialogProps & Pick<ClientFormPanelProps, "activeStep" | "onActiveStepChange" | "onDirtyChange" | "renderLayout"> & { surface: "dialog" | "panel" }) {
    const base =
        dataComponent ?? (surface === "panel" ? "desktop_clients_form-panel" : "desktop_clients_form-dialog");
    const router = useRouter();
    const searchParams = useSearchParams();
    const locale = useLocale();
    const isEditMode = !!client;
    const defaultVoucherClient = surface === "panel" && !isEditMode;
    const isCut = client != null && isSessionCutClient(client);
    const queryClient = useQueryClient();
    const selectedBranchId = normalizedBranchId(useActiveBranchId());
    // The directory and calendar already load the authenticated branch. Observe
    // that authority without starting a second request or trusting the cookie alone.
    const readAuth = useCallback(() => queryClient.getQueryState<AuthUser | null>(AUTH_USER_QUERY_KEY), [queryClient]);
    const managerAuthority = useRef({ role: firstAllocationManagerRole(readAuth()?.data), revision: 0 });
    const subscribeToAuth = useCallback((onChange: () => void) => queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryKey[0] !== AUTH_USER_QUERY_KEY[0]) return;
        const role = firstAllocationManagerRole(readAuth()?.data);
        if (role !== managerAuthority.current.role) {
            managerAuthority.current = { role, revision: managerAuthority.current.revision + 1 };
        }
        onChange();
    }), [queryClient, readAuth]);
    const auth = useSyncExternalStore(subscribeToAuth, readAuth, () => undefined);
    const authBranchId = normalizedBranchId(auth?.data?.branchId);
    const isAutomaticBranch = !isEditMode && selectedBranchId === null;
    const authReady = isSettledAuth(auth);
    const automaticBranchId = authReady && auth?.data?.id ? authBranchId : null;
    const activeBranchId = isAutomaticBranch ? automaticBranchId : selectedBranchId;
    const prefillRef = useRef(prefill);
    const appliedPrefillRef = useRef(prefill);
    useEffect(() => {
        prefillRef.current = prefill;
    }, [prefill]);

    // Read pre-filled name from Zustand store (when opened from ClientAutocomplete)
    const prefillName = useClientDialogStore((state) => state.prefillName);
    const clearPrefillName = useClientDialogStore((state) => state.clearPrefillName);

    const createClient = useCreateClient();
    const updateClient = useUpdateClient();

    // Form state - use extended type to allow null for primaryEmployeeId during form editing
    const [formData, setFormData] = useState<ClientFormData>({
        name: "",
        birthday: "",
        dueDate: "",
        birthDate: "",
        address: "",
        phone: "",
        primaryEmployeeId: null, // null means "not selected yet"
        secondaryEmployeeId: null,
        type: "",
        duration: null,
        fullPrice: "",
        grant: "",
        actualPrice: "",
        startDate: "",
        endDate: "",
        copaymentReceivedDate: "",
        careCenter: false,
        voucherClient: defaultVoucherClient,
        breastPump: false,
        allowSaturdayService: false,
        allowSundayService: false,
        allowHolidayService: false,
        serviceStatus: "pre_booking",
        applyMessageAutomation: true,
        smsAutomationEnabled: true,
        areaId: null,
    });
    const [babyDraft, setBabyDraft] = useState(() => openClientBabyDraft());
    const babyDraftBaselineRef = useRef(babyDraft);
    const allocationSnapshotRef = useRef<Client | null>(null);
    const [allocationValidated, setAllocationValidated] = useState(false);
    const [pendingBabyRetirement, setPendingBabyRetirement] = useState<string | null>(null);
    const confirmedBabyRetirementRef = useRef<string | null>(null);
    const [isCheckingStartDate, setIsCheckingStartDate] = useState(false);
    const [isSavingFirstAllocation, setIsSavingFirstAllocation] = useState(false);
    const [legacyRecordChoice, setLegacyRecordChoice] = useState<{ key: string; ordinal: number } | null>(null);
    const [legacyRecordOptOut, setLegacyRecordOptOut] = useState<{ draft: object; selected: boolean } | null>(null);
    const formId = `clients-form-${surface}`;
    const fieldMessageId = useCallback((field: ClientInputField) => `${formId}-${field}-helper`, [formId]);

    const {
        phoneDigits,
        isCheckingPhoneDuplicate,
        isPhoneDuplicate,
        hasPhoneDuplicateCheckFailed,
        lastCheckedPhoneDigits,
        isUsingOriginalPhone,
        isPhoneCheckReady,
    } = useClientPhoneDuplicateCheck({
        phone: formData.phone,
        originalPhone: client?.phone,
        enabled: open,
    });
    const phoneInlineMessage = phoneDigits.length === 11
        ? isUsingOriginalPhone || isPhoneCheckReady
            ? getPhoneAvailableMessage(locale)
            : isCheckingPhoneDuplicate
                ? getPhoneCheckingSlotMessage(locale)
                : hasPhoneDuplicateCheckFailed
                    ? getPhoneDuplicateCheckFailedMessage(locale)
                    : lastCheckedPhoneDigits !== phoneDigits
                        ? getPhoneCheckingSlotMessage(locale)
                        : isPhoneDuplicate
                            ? t(locale, "clients.form.error-phone-duplicate")
                            : null
        : null;
    const hasPhoneStatusError =
        phoneDigits.length === 11 &&
        !isUsingOriginalPhone &&
        (hasPhoneDuplicateCheckFailed ||
            (lastCheckedPhoneDigits === phoneDigits && isPhoneDuplicate));
    const isPhoneCheckBlockingSubmit = phoneDigits.length === 11 && !isPhoneCheckReady;

    const fields = useFieldInputStates<ClientInputField>();
    const resetFieldStates = fields.reset;
    // Panel navigation can validate a step before the first save attempt.
    const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
    const [error, setError] = useState<ClientFormErrorState | null>(null);
    const [endDateServerError, setEndDateServerError] = useState<string | null>(null);
    // Fields whose server error the user already edited away; set again by each new error.
    const [editedServerErrorFields, setEditedServerErrorFields] = useState<ClientFormField[]>([]);
    const [mixedTerminationDraft, setMixedTerminationDraft] = useState<string | null>(null);
    const [pendingTermination, setPendingTermination] = useState<{
        clientId: number;
        session: ClientFormSession;
        draftSignature: string;
    } | null>(null);
    const [pendingDurationConfirmation, setPendingDurationConfirmation] = useState<string | null>(null);
    // A save that changes a field the completed contract carries waits for this confirmation.
    // It remembers the period confirmation already given so confirming does not ask for it again.
    const [pendingContractInfoChange, setPendingContractInfoChange] = useState<{
        confirmedPeriod?: string;
        confirmedEndDateChange?: ConfirmedEndDateChange;
        key: string;
        rows: ContractInfoChangeRow[];
        /** Set when the service-record document is completed too: one question covers both. */
        recordDocument?: { key: string; rows: ContractInfoChangeRow[] };
    } | null>(null);
    // A completed service-record document keeps the old name and dates. When the contract is not
    // completed, a save that changes them asks this on its own, remembering the period answer.
    const [pendingRecordDocumentChange, setPendingRecordDocumentChange] = useState<{
        confirmedPeriod?: string;
        confirmedEndDateChange?: ConfirmedEndDateChange;
        contractInfoChangeKey?: string;
        key: string;
    } | null>(null);
    const [pendingEndDateChange, setPendingEndDateChange] = useState<{
        endDate: string;
        answer: ClientEndDateChangePreview;
        draftSignature: string;
        voucherPriceSaveKey: string | null;
    } | null>(null);
    const [pendingStartDateChange, setPendingStartDateChange] = useState<{
        id: number;
        dto: UpdateClientDto;
        voucherPriceSaveKey: string | null;
        firstAllocationKey: string | null;
        lock: StartDateLock;
        step: StartDateChangeStep;
    } | null>(null);
    const submissionInFlightRef = useRef(false);
    const summaryRef = useRef<HTMLDivElement>(null);
    const nameInputRef = useRef<HTMLInputElement>(null);
    const phoneInputRef = useRef<HTMLInputElement>(null);
    const birthdayInputRef = useRef<HTMLInputElement>(null);
    const dueDateInputRef = useRef<HTMLInputElement>(null);
    const birthDateInputRef = useRef<HTMLInputElement>(null);
    const addressInputRef = useRef<HTMLInputElement>(null);
    const startDateInputRef = useRef<HTMLInputElement>(null);
    const endDateInputRef = useRef<HTMLInputElement>(null);
    const primaryEmployeeTriggerRef = useRef<HTMLButtonElement>(null);
    const secondaryEmployeeTriggerRef = useRef<HTMLButtonElement>(null);
    const thirdEmployeeTriggerRef = useRef<HTMLButtonElement>(null);
    const fourthEmployeeTriggerRef = useRef<HTMLButtonElement>(null);
    const providerTriggerRefs = [primaryEmployeeTriggerRef, secondaryEmployeeTriggerRef, thirdEmployeeTriggerRef, fourthEmployeeTriggerRef] as const;
    const pendingFieldFocusRef = useRef<ClientFocusField | null>(null);
    const [employeeDialogTarget, setEmployeeDialogTarget] = useState<ProviderSlot | null>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const formSessionRef = useRef<ClientFormSession>({
        open: false,
        clientId: null,
        selectedBranchId: null,
        branchId: null,
        userId: null,
        branchChanged: false,
    });
    const formDataBaselineRef = useRef<ClientFormData>(formData);
    // Freezes the first time staff touch a price field or anything the price table is looked up by,
    // and stays frozen until the dialog reopens. Before a touch, a price-table fill is still the form
    // catching up with its own table on open; once frozen, the price baseline stays what was stored.
    const priceBaselineTouchRef = useRef<"opening" | "dates" | "pricing">("opening");
    // The prices the form filled in from its price table before anything was touched. Not part of the
    // baseline: that keeps the stored prices, so a price filled in after a touch is compared to them.
    const openingTablePricesRef = useRef<Pick<ClientFormData, "fullPrice" | "grant" | "actualPrice"> | null>(null);
    const [initializedFormSession, setInitializedFormSession] = useState<ClientFormSession | null>(null);
    const initializedEditClientId = initializedFormSession?.clientId ?? null;
    const [hasUserEditedSinceOpen, setHasUserEditedSinceOpen] = useState(false);
    const [internalActiveStep, setInternalActiveStep] = useState(0);
    const activeStep = controlledActiveStep ?? internalActiveStep;
    const setActiveStep = useCallback(
        (nextStep: number) => {
            const clampedStep = Math.max(0, Math.min(nextStep, CLIENT_FORM_LAST_STEP_INDEX));
            if (controlledActiveStep === undefined) {
                setInternalActiveStep(clampedStep);
            }
            onActiveStepChange?.(clampedStep);
        },
        [controlledActiveStep, onActiveStepChange]
    );

    const fieldFocusTargetRef = useCallback((field: ClientFocusField) => {
        switch (field) {
            case "name":
                return nameInputRef;
            case "phone":
                return phoneInputRef;
            case "birthday":
                return birthdayInputRef;
            case "dueDate":
                return dueDateInputRef;
            case "birthDate":
                return birthDateInputRef;
            case "address":
                return addressInputRef;
            case "startDate":
                return startDateInputRef;
            case "endDate":
                return endDateInputRef;
            case "primaryEmployeeId":
            case "secondaryEmployeeId":
            case "provider-2":
            case "provider-3": {
                const refs = {
                    primaryEmployeeId: primaryEmployeeTriggerRef,
                    secondaryEmployeeId: secondaryEmployeeTriggerRef,
                    "provider-2": thirdEmployeeTriggerRef,
                    "provider-3": fourthEmployeeTriggerRef,
                };
                return { current: refs[field].current ?? document.getElementById(`${formId}-${field}`) };
            }
            case "voucherIssuanceYear":
                return { current: document.getElementById(surface === "panel" ? "clients-form-panel-voucher-year" : "clients-form-voucher-year") };
            case "type":
                return { current: document.getElementById(surface === "panel" ? "clients-form-panel-voucher-type" : "clients-form-voucher-type") };
            case "serviceStatus":
                return { current: document.getElementById(surface === "panel" ? "clients-form-panel-contract-status" : "clients-form-contract-status") };
            default:
                return { current: document.getElementById(`${formId}-${field}`) };
        }
    }, [formId, surface]);

    const focusField = useCallback((field: ClientFocusField) => {
        const fieldStep = clientFieldStep(field);
        // The panel may have left the contract step while the date save was in flight.
        const needsStepChange = field === "endDate" ? endDateInputRef.current === null : activeStep !== fieldStep;
        if (surface === "panel" && needsStepChange) {
            pendingFieldFocusRef.current = field;
            setActiveStep(fieldStep);
            return;
        }

        fieldFocusTargetRef(field).current?.focus();
    }, [activeStep, fieldFocusTargetRef, setActiveStep, surface]);

    useEffect(() => {
        const field = pendingFieldFocusRef.current;
        if (field === null || (surface === "panel" && activeStep !== clientFieldStep(field))) return;

        pendingFieldFocusRef.current = null;
        fieldFocusTargetRef(field).current?.focus();
    }, [activeStep, fieldFocusTargetRef, surface]);

    useEffect(() => {
        if (!endDateServerError) return;

        // Scroll after the message renders and any pending panel focus is applied.
        document.getElementById(fieldMessageId("endDate"))?.scrollIntoView?.({ block: "nearest" });
    }, [endDateServerError, fieldMessageId]);

    // Track if prices were manually edited
    const [pricesManuallyEdited, setPricesManuallyEdited] = useState(false);
    // Narrower than the flag above, which also covers the stored amounts a client is opened with.
    const [pricesTypedByHand, setPricesTypedByHand] = useState(false);
    const skipNextEndDateRecalculationRef = useRef(false);

    // The service start date determines the default lookup year.
    const {
        data: voucherYearsData,
        isError: isVoucherYearsError,
        isFetching: isVoucherYearsFetching,
        refetch: refetchVoucherYears,
    } = useVoucherYears();
    const voucherYears = useMemo(() => voucherYearsData ?? [], [voucherYearsData]);
    const {
        data: availableClientAreas = [],
        isLoading: isAvailableClientAreasLoading,
    } = useAvailableClientAreas();
    const [voucherYear, setVoucherYear] = useState<number | null>(null);
    const voucherYearOptionsForDates = { availableYears: voucherYears, currentYear: new Date().getFullYear() };
    const voucherYearFromDates = resolveVoucherLookupYear({
        ...voucherYearOptionsForDates,
        startDate: isCut ? normalizeDateForDisplayState(client.startDate) : formData.startDate,
        endDate: isCut ? normalizeDateForDisplayState(client.endDate) : formData.endDate,
    });
    const openingFormData = formDataBaselineRef.current;
    const canRepriceStoredVoucherPrices = Boolean(
        open && isEditMode && !isCut && initializedEditClientId === client.id
        && initializedFormSession?.open && initializedFormSession === formSessionRef.current
        && priceBaselineTouchRef.current !== "pricing"
        && openingFormData.voucherClient && openingFormData.type && openingFormData.duration
        && VOUCHER_PRICE_FIELDS.every((field) => openingFormData[field]?.trim()),
    );
    // A start date that is empty or in a year without a price table gives no year to stay in.
    const openingStartDate = openingFormData.startDate ?? "";
    const openingStartYear = isRealIsoDate(openingStartDate) ? Number(openingStartDate.slice(0, 4)) : null;
    const openingVoucherYear = openingStartYear !== null
        && (voucherYears.length === 0 || voucherYears.includes(openingStartYear))
        ? openingStartYear : null;
    const currentStartDate = formData.startDate ?? "";
    const needsOpeningVoucherPrices = canRepriceStoredVoucherPrices
        && openingVoucherYear !== voucherYearFromDates
        && isRealIsoDate(currentStartDate)
        && Number(currentStartDate.slice(0, 4)) === voucherYearFromDates;
    const resolvedVoucherYear = needsOpeningVoucherPrices ? voucherYearFromDates : voucherYear ?? voucherYearFromDates;
    // Only a year the record or the user fixed is shown before the years list arrives; a year
    // derived from the dates stays masked until the list confirms it.
    const confirmedVoucherYear = needsOpeningVoucherPrices
        ? null
        : isEditMode && client && initializedEditClientId !== client.id
            ? client.voucherIssuanceYear ?? null
            : voucherYear;
    // Every year's rows: the stored amounts may be another year's table amounts than the start year's.
    const {
        data: openingVoucherPriceInfos,
        isLoading: isOpeningPriceLoading,
        isPaused: isOpeningPricePaused = false,
        isError: isOpeningPriceError = false,
    } = useVoucherPriceInfos(needsOpeningVoucherPrices ? openingFormData.type || "" : "");

    // Fetch voucher price info based on selected type and year
    const {
        data: voucherPriceInfos,
        isLoading: isPriceLoading,
        isPaused: isPricePaused = false,
        isError: isPriceError = false,
    } = useVoucherPriceInfos(formData.type || "", resolvedVoucherYear);
    const {
        data: outOfPocketPriceInfos,
        isLoading: isOutOfPocketPriceLoading,
        isPaused: isOutOfPocketPricePaused = false,
        isError: isOutOfPocketPriceError,
    } = useOutOfPocketPriceInfos();

    // Get available durations for the selected voucher type
    const availableDurations = useMemo(() => {
        if (!voucherPriceInfos) return [];
        // Get unique durations sorted
        const durations = [...new Set(voucherPriceInfos.map(info => Number(info.duration)))];
        return durations.sort((a, b) => a - b);
    }, [voucherPriceInfos]);

    const voucherTypeOptions = useMemo(
        () => [
            ...Object.entries(voucherOptions.voucherOptions).map(([groupName, types]) => ({
                label: groupName,
                options: Object.keys(types).map((typeValue) => ({
                    value: typeValue,
                    label: typeValue,
                })),
            })),
            ...D_VOUCHER_TYPE_OPTIONS,
        ],
        []
    );

    const cutDuration = isCut ? client.duration : null;
    const durationOptions = useMemo(() => {
        const options = formData.voucherClient
            ? availableDurations.map((duration) => ({
                value: String(duration),
                label: formatVoucherDurationLabel(duration, availableDurations),
            }))
            : (outOfPocketPriceInfos ?? []).map((priceInfo) => ({
                value: String(priceInfo.duration),
                label: formatOutOfPocketDurationLabel(priceInfo.duration),
            }));
        if (cutDuration !== null && !options.some(({ value }) => value === String(cutDuration))) {
            options.push({ value: String(cutDuration), label: formatOutOfPocketDurationLabel(cutDuration) });
        }
        return options;
    }, [availableDurations, cutDuration, formData.voucherClient, outOfPocketPriceInfos]);

    // Only an existing client's service can be terminated.
    const isBookingUnconfirmed = isEditMode && client?.bookingConfirmedAt == null;
    const serviceStatusOptions = useMemo(
        () => SERVICE_STATUS_OPTIONS.filter((status) => {
            if (!isEditMode) return status.value !== "terminated";
            if (status.value === client?.serviceStatus) return true;
            return isBookingUnconfirmed
                ? status.value === "pre_booking" || status.value === "terminated"
                : status.value !== "pre_booking";
        }).map((status) => ({ value: status.value, label: status.label })),
        [isEditMode, isBookingUnconfirmed, client?.serviceStatus]
    );

    const areaOptions = useMemo(() => {
        const optionsByAreaId = new Map<string, string>();
        for (const area of availableClientAreas) {
            if (!optionsByAreaId.has(area.id)) {
                optionsByAreaId.set(
                    area.id,
                    area.koreanName.trim() || area.name.trim() || area.id,
                );
            }
        }
        if (formData.areaId && !optionsByAreaId.has(formData.areaId)) {
            optionsByAreaId.set(formData.areaId, formData.areaId);
        }
        return [...optionsByAreaId].map(([value, label]) => ({ value, label }));
    }, [availableClientAreas, formData.areaId]);

    // Get price info for selected type and duration
    const voucherPriceRow = voucherPriceInfos?.find((info) => Number(info.duration) === formData.duration);
    const selectedPriceInfo = formData.voucherClient
        ? voucherPriceRow
        : findOutOfPocketPriceInfo(outOfPocketPriceInfos, formData.duration);
    const matchesStoredPrices = (row: NonNullable<typeof voucherPriceRow>) => VOUCHER_PRICE_FIELDS.every((field) => {
        const tablePrice = parsePrice(row[field]).trim();
        const storedPrice = parsePrice(openingFormData[field]).trim();
        const amount = Number(storedPrice);
        return tablePrice !== "" && storedPrice !== "" && Number.isFinite(amount) && Number(tablePrice) === amount;
    });
    const storedPricesMatchTable = Boolean(needsOpeningVoucherPrices && !isOpeningPriceError
        && openingVoucherPriceInfos?.some((info) => Number(info.duration) === openingFormData.duration
            && matchesStoredPrices(info)));
    const isOpeningPricePending = needsOpeningVoucherPrices
        && (isOpeningPriceLoading || (isOpeningPricePaused && openingVoucherPriceInfos === undefined));
    // With no year to stay in, amounts that are already the new year's own are left as they are.
    const canUseNewYearPrices = storedPricesMatchTable && !isPriceError && voucherPriceRow !== undefined
        && VOUCHER_PRICE_FIELDS.every((field) => parsePrice(voucherPriceRow[field]).trim() !== "")
        && (openingVoucherYear !== null || !matchesStoredPrices(voucherPriceRow));
    const usesVoucherTablePrices = Boolean(!isCut && formData.voucherClient && formData.type
        && formData.duration && !pricesManuallyEdited && (!isEditMode || priceBaselineTouchRef.current !== "opening"));
    const isVoucherPricePending = isPriceLoading || (isPricePaused && voucherPriceInfos === undefined);
    const isVoucherPriceBlockingSave = isOpeningPricePending
        || ((usesVoucherTablePrices || storedPricesMatchTable) && isVoucherPricePending);
    const arePriceInputsLocked = formData.voucherClient
        ? isVoucherPriceBlockingSave || !formData.type || !formData.duration || isPriceLoading
        : !formData.duration || isOutOfPocketPriceLoading || isOutOfPocketPriceError;
    const isPriceLookupPending = formData.voucherClient
        ? isVoucherPricePending
        : isOutOfPocketPriceLoading || (isOutOfPocketPricePaused && outOfPocketPriceInfos === undefined);
    // A locked amount still shows what a save will send, unless the lookup behind it has not answered.
    const arePriceInputsBlank = !isCut && arePriceInputsLocked
        && (isPriceLookupPending || isVoucherPriceBlockingSave);

    const voucherPricesForSave = useMemo(() => {
        if ((!usesVoucherTablePrices && !canUseNewYearPrices) || isVoucherPriceBlockingSave) return null;
        return {
            fullPrice: parsePrice(voucherPriceRow?.fullPrice),
            grant: parsePrice(voucherPriceRow?.grant),
            actualPrice: parsePrice(voucherPriceRow?.actualPrice),
        };
    }, [canUseNewYearPrices, isVoucherPriceBlockingSave, usesVoucherTablePrices, voucherPriceRow]);
    const repricedVoucherPrices = canUseNewYearPrices ? voucherPricesForSave : null;
    const pricedFormData = voucherPricesForSave ? { ...formData, ...voucherPricesForSave } : formData;
    const voucherPriceSaveKey = usesVoucherTablePrices || needsOpeningVoucherPrices
        ? JSON.stringify([
            resolvedVoucherYear, formData.type, formData.duration, voucherPricesForSave,
            ...(needsOpeningVoucherPrices ? [openingVoucherYear, voucherYearFromDates, isVoucherPriceBlockingSave] : []),
        ])
        : null;
    // The calendar check and start-date confirmation can outlive the lookup used to build the payload.
    const voucherPriceSaveRef = useRef({ key: voucherPriceSaveKey, needsOpeningVoucherPrices });
    useLayoutEffect(() => {
        voucherPriceSaveRef.current = { key: voucherPriceSaveKey, needsOpeningVoucherPrices };
    }, [voucherPriceSaveKey, needsOpeningVoucherPrices]);
    const isVoucherPriceSaveCurrent = (key: string | null) => key === null
        ? !voucherPriceSaveRef.current.needsOpeningVoucherPrices
        : key === voucherPriceSaveRef.current.key;

    // A failed lookup says nothing next to the amounts, so the start date field gives the reason:
    // a re-pricing that could not be done, or a chosen type whose price table never arrived.
    const openingPriceYear = client?.voucherIssuanceYear ?? resolveVoucherLookupYear({
        ...voucherYearOptionsForDates,
        startDate: openingFormData.startDate,
        endDate: openingFormData.endDate,
    });
    const showsStoredVoucherPrices = isEditMode && formData.type === openingFormData.type
        && resolvedVoucherYear === openingPriceYear
        && VOUCHER_PRICE_FIELDS.some((field) => openingFormData[field])
        && VOUCHER_PRICE_FIELDS.every((field) => formData[field] === openingFormData[field]);
    const showsPriceLoadFailure = needsOpeningVoucherPrices
        ? isOpeningPriceError || (storedPricesMatchTable && isPriceError)
        : Boolean(!isCut && formData.voucherClient && formData.type && isPriceError && !voucherPriceInfos?.length
            && !pricesTypedByHand && !showsStoredVoucherPrices);

    // Auto-fill prices when type and duration are selected (only if not manually edited)
    useEffect(() => {
        if (!open || !initializedFormSession?.open || initializedFormSession !== formSessionRef.current) return;
        let active = true;
        // Date-driven repricing keeps the stored draft amounts available if the date moves back.
        if (usesVoucherTablePrices && voucherPricesForSave) {
            queueMicrotask(() => {
                if (active) setFormData(prev => ({ ...prev, ...voucherPricesForSave }));
            });
        } else if (!isVoucherPriceBlockingSave && !isCut && selectedPriceInfo && !pricesManuallyEdited) {
            queueMicrotask(() => {
                if (!active) return;
                setFormData(prev => {
                    const next = prev.voucherClient
                        ? {
                            ...prev,
                            fullPrice: parsePrice(selectedPriceInfo.fullPrice),
                            grant: "grant" in selectedPriceInfo ? parsePrice(selectedPriceInfo.grant) : prev.grant,
                            actualPrice: "actualPrice" in selectedPriceInfo ? parsePrice(selectedPriceInfo.actualPrice) : prev.actualPrice,
                        }
                        : {
                            ...prev,
                            fullPrice: parsePrice(selectedPriceInfo.fullPrice),
                            grant: "0",
                            actualPrice: parsePrice(selectedPriceInfo.fullPrice),
                        };
                    // Until staff touch a price field or a price driver, this fill is the form catching up
                    // with its own price table, not an edit: the saved client is not being re-priced.
                    // Remember it apart from the baseline, which keeps the STORED prices, so a save before
                    // any touch does not send it, and a save after a touch compares to what was stored.
                    // A driver that merely matches its opening value again does not prove nothing was touched.
                    if (isEditMode && priceBaselineTouchRef.current === "opening") {
                        openingTablePricesRef.current = {
                            fullPrice: next.fullPrice,
                            grant: next.grant,
                            actualPrice: next.actualPrice,
                        };
                    }
                    return next;
                });
            });
        }
        return () => { active = false; };
    }, [open, initializedFormSession, isCut, isEditMode, isVoucherPriceBlockingSave, selectedPriceInfo, pricesManuallyEdited, usesVoucherTablePrices, voucherPricesForSave]);

    // 종료일은 고객 정보로 저장되므로 지점 달력을 다 받은 뒤에만 자동 계산해요.
    const {
        calendar: businessDayCalendar,
        ready: isCalendarReady,
        error: calendarError,
        retry: retryCalendar,
        refreshForSave,
    } = useBusinessDayCalendar({
        extraYears: getClientCalendarYears(formData.startDate ?? "", formData.endDate ?? ""),
    });
    // 달력을 기다리는 동안 보류한 자동 계산의 이유예요. 달력이 준비되면 한 번만 다시 계산해요.
    const pendingAutoEndDateRef = useRef<EndDateCalculation | null>(null);
    const autoEndDateOwnedRef = useRef(false);
    const heldServicePeriodRef = useRef<HeldServicePeriod | null>(null);
    const autoDayCountRef = useRef<number | null>(null);
    const [calendarRefreshFailed, setCalendarRefreshFailed] = useState(false);
    // 고객이 허용한 토·일·공휴일을 서비스일로 보는 달력이에요. 종료일·회차 계산은 모두 이 달력으로 해요.
    const allowSaturdayService = formData.allowSaturdayService ?? false;
    const allowSundayService = formData.allowSundayService ?? false;
    const allowHolidayService = formData.allowHolidayService ?? false;
    const serviceDays = useMemo(() => ({
        saturday: allowSaturdayService,
        sunday: allowSundayService,
        holiday: allowHolidayService,
    }), [allowSaturdayService, allowSundayService, allowHolidayService]);
    const serviceCalendar = useMemo(
        () => businessDayCalendar.withServiceDays(serviceDays),
        [businessDayCalendar, serviceDays],
    );

    // 자동 계산이 달력이 지원하지 않는 연도에 닿아 종료일을 비웠는지. 안내를 보여 주고 저장을 막아요.
    const [isEndDateUnsupported, setIsEndDateUnsupported] = useState(false);
    const autoEndDateInputs = {
        duration: formData.duration, startDate: formData.startDate ?? "",
        businessDayCalendar, serviceCalendar, serviceDays, isEditMode,
    };
    const autoEndDateInputsRef = useRef(autoEndDateInputs);
    autoEndDateInputsRef.current = autoEndDateInputs;
    const previousAutoEndDateInputsRef = useRef<{ duration: typeof formData.duration; startDate: string } | null>(null);

    const recalculateEndDate = useCallback((reason: EndDateCalculation) => {
        const { duration, startDate, businessDayCalendar, serviceCalendar, serviceDays, isEditMode } = autoEndDateInputsRef.current;
        autoEndDateOwnedRef.current = Boolean(duration) && isRealIsoDate(startDate);
        queueMicrotask(() => {
            const held = heldServicePeriodRef.current;
            const slide = isEditMode && reason === "start" && held
                ? () => slideServicePeriodEnd({
                    heldCalendar: businessDayCalendar.withServiceDays(held.serviceDays),
                    calendar: serviceCalendar,
                    held,
                    nextStartDate: startDate,
                })
                : undefined;
            const days = isEditMode && reason === "service-days" ? autoDayCountRef.current ?? duration : duration;
            const next = resolveAutoEndDate(days, startDate, serviceCalendar, slide);
            const nextHeld = holdServicePeriod(startDate, next.endDate, serviceDays);
            if (nextHeld) {
                heldServicePeriodRef.current = nextHeld;
                autoDayCountRef.current = next.days;
            }
            setIsEndDateUnsupported(next.unsupported);
            setFormData(prev => (prev.endDate ?? "") === next.endDate ? prev : { ...prev, endDate: next.endDate });
        });
    }, []);

    useEffect(() => {
        const startDate = formData.startDate ?? "";
        const previous = previousAutoEndDateInputsRef.current;
        previousAutoEndDateInputsRef.current = { duration: formData.duration, startDate };
        if (skipNextEndDateRecalculationRef.current) {
            autoEndDateOwnedRef.current = false;
            skipNextEndDateRecalculationRef.current = false;
            pendingAutoEndDateRef.current = null;
            return;
        }
        const reason = previous && previous.duration === formData.duration && previous.startDate !== startDate
            && pendingAutoEndDateRef.current !== "duration" ? "start" : "duration";
        if (isEditMode && reason === "duration") {
            heldServicePeriodRef.current = null;
            autoDayCountRef.current = null;
        }
        // 기간이나 시작일이 비면 종료일을 비우는 일이라 달력이 필요 없어요.
        const needsCalendar = Boolean(formData.duration) && isRealIsoDate(startDate);
        pendingAutoEndDateRef.current = needsCalendar && !isCalendarReady ? reason : null;
        if (pendingAutoEndDateRef.current) return;
        recalculateEndDate(reason);
        // 입력(기간·시작일)이 바뀔 때만 다시 계산한다. 달력 준비 여부는 아래 effect가 따로 본다.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [formData.duration, formData.startDate]);

    // 토·일·공휴일 서비스를 켜고 끄면 기간을 바꿀 때처럼 종료일을 다시 계산해요. 직접 입력한 종료일은 그대로 둬요.
    const serviceDayKey = `${allowSaturdayService}|${allowSundayService}|${allowHolidayService}`;
    const previousServiceDayKeyRef = useRef(serviceDayKey);
    useEffect(() => {
        if (previousServiceDayKeyRef.current === serviceDayKey) return;
        previousServiceDayKeyRef.current = serviceDayKey;
        const pending = pendingAutoEndDateRef.current;
        if (!autoEndDateOwnedRef.current && !pending) return;
        const reason = pending ?? "service-days";
        if (!isCalendarReady) {
            pendingAutoEndDateRef.current = reason;
            return;
        }
        pendingAutoEndDateRef.current = null;
        recalculateEndDate(reason);
        // 서비스일 선택이 바뀔 때만 다시 계산한다.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serviceDayKey]);

    useEffect(() => {
        const reason = pendingAutoEndDateRef.current;
        if (!isCalendarReady || !reason) return;
        pendingAutoEndDateRef.current = null;
        recalculateEndDate(reason);
    }, [isCalendarReady, recalculateEndDate]);

    // Reset duration/prices when the voucher year changes (same semantics as handleTypeChange)
    const handleVoucherYearChange = (newYear: string) => {
        if (isCut) return;
        setHasUserEditedSinceOpen(true);
        priceBaselineTouchRef.current = "pricing";
        const parsedYear = Number(newYear);
        setVoucherYear(Number.isNaN(parsedYear) ? null : parsedYear);
        clearServerField("voucherIssuanceYear");
        clearServerField("type");
        setFormData(prev => ({
            ...prev,
            duration: null, // Reset duration when year changes
            // Only reset prices if not manually edited
            ...(pricesManuallyEdited ? {} : {
                fullPrice: "",
                grant: "",
                actualPrice: "",
            }),
        }));
    };

    // Reset duration when type changes
    const handleTypeChange = (newType: string) => {
        if (isCut) return;
        setHasUserEditedSinceOpen(true);
        priceBaselineTouchRef.current = "pricing";
        clearServerField("type");
        clearServerField("fetalType");
        clearServerField("babyCount");
        setFormData(prev => ({
            ...prev,
            type: newType,
            duration: null, // Reset duration when type changes
            // Only reset prices if not manually edited
            ...(pricesManuallyEdited ? {} : {
                fullPrice: "",
                grant: "",
                actualPrice: "",
            }),
        }));
    };

    const handleVoucherClientChange = (voucherClient: boolean) => {
        if (isCut) return;
        setHasUserEditedSinceOpen(true);
        priceBaselineTouchRef.current = "pricing";
        setPricesManuallyEdited(false);
        setPricesTypedByHand(false);
        clearServerField("type");
        setFormData(prev => ({
            ...prev,
            voucherClient,
            type: "",
            duration: null,
            fullPrice: "",
            grant: "",
            actualPrice: "",
        }));
    };

    // Cancel work from the previous client before deferred validation can resume.
    useLayoutEffect(() => () => { formSessionRef.current.open = false; }, [client?.id, open]);

    // Reset form when dialog opens/closes or client changes
    useEffect(() => {
        if (!open) {
            formSessionRef.current.open = false;
            queueMicrotask(() => setPendingStartDateChange(null));
            return;
        }
        const sessionClientId = client?.id ?? null;
        if (formSessionRef.current.open && formSessionRef.current.clientId === sessionClientId) return;
        const selectedBranchId = normalizedBranchId(getActiveBranchId());
        const user = readAuth()?.data;
        const userBranchId = normalizedBranchId(user?.branchId);
        const isAutomaticRegistration = sessionClientId === null && selectedBranchId === null;
        // Keep the cached identity across revalidation. Save still requires settled auth.
        const branchId = isAutomaticRegistration && user?.id ? userBranchId : selectedBranchId;
        const session: ClientFormSession = {
            open: true, clientId: sessionClientId, selectedBranchId, branchId,
            userId: isAutomaticRegistration || (branchId !== null && userBranchId === branchId) ? user?.id ?? null : null,
            branchChanged: false,
        };
        formSessionRef.current = session;
        if (open) {
            autoEndDateOwnedRef.current = false;
            setCalendarRefreshFailed(false);
            skipNextEndDateRecalculationRef.current = true;
            let nextFormData: ClientFormData | null = null;
            let nextPricesManuallyEdited = false;

            if (client) {
                nextFormData = {
                    name: client.name,
                    birthday: client.birthday || "",
                    dueDate: formatDateForInput(client.dueDate),
                    birthDate: formatDateForInput(client.birthDate),
                    address: client.address || "",
                    phone: client.phone || "",
                    primaryEmployeeId: client.providers === undefined ? client.primaryEmployee?.id ?? null
                        : client.providers.find(({ slot }) => slot === 0)?.employeeId ?? null,
                    secondaryEmployeeId: client.providers === undefined ? client.secondaryEmployee?.id ?? null
                        : client.providers.find(({ slot }) => slot === 1)?.employeeId ?? null,
                    type: client.type || "",
                    duration: client.duration,
                    fullPrice: client.fullPrice || "",
                    grant: client.grant || "",
                    actualPrice: client.actualPrice || "",
                    startDate: normalizeDateForDisplayState(client.startDate),
                    endDate: normalizeDateForDisplayState(client.endDate),
                    copaymentReceivedDate: client.copaymentReceivedDate ?? "",
                    careCenter: client.careCenter,
                    voucherClient: client.voucherClient,
                    breastPump: client.breastPump,
                    allowSaturdayService: client.allowSaturdayService ?? false,
                    allowSundayService: client.allowSundayService ?? false,
                    allowHolidayService: client.allowHolidayService ?? false,
                    serviceStatus: client.serviceStatus || "pre_booking",
                    applyMessageAutomation: true,
                    smsAutomationEnabled: client.smsAutomationEnabled ?? true,
                    areaId: client.areaId ?? null,
                };
                nextPricesManuallyEdited = Boolean(client.fullPrice || client.grant || client.actualPrice);
            }

            if (!nextFormData) {
                nextFormData = {
                    name: prefillName || "",
                    birthday: "",
                    dueDate: "",
                    birthDate: "",
                    address: "",
                    phone: "",
                    primaryEmployeeId: null,
                    secondaryEmployeeId: null,
                    type: "",
                    duration: null,
                    fullPrice: "",
                    grant: "",
                    actualPrice: "",
                    startDate: "",
                    endDate: "",
                    copaymentReceivedDate: "",
                    careCenter: false,
                    voucherClient: defaultVoucherClient,
                    breastPump: false,
                    allowSaturdayService: false,
                    allowSundayService: false,
                    allowHolidayService: false,
                    serviceStatus: "pre_booking",
                    applyMessageAutomation: true,
                    smsAutomationEnabled: true,
                    areaId: null,
                    ...Object.fromEntries(
                        Object.entries(prefillRef.current ?? {}).filter(([, value]) => value !== undefined),
                    ),
                };
                nextPricesManuallyEdited = Boolean(
                    prefillRef.current?.fullPrice || prefillRef.current?.grant || prefillRef.current?.actualPrice,
                );
                clearPrefillName();
            }

            nextFormData = {
                ...nextFormData,
                birthday: normalizeBirthdayIsoDate(nextFormData.birthday) ?? nextFormData.birthday,
                startDate: normalizeDateForDisplayState(nextFormData.startDate),
                endDate: normalizeDateForDisplayState(nextFormData.endDate),
            };
            if (!client && !nextFormData.endDate && nextFormData.startDate && nextFormData.duration) {
                skipNextEndDateRecalculationRef.current = false;
            }
            queueMicrotask(() => {
                if (!session.open || session !== formSessionRef.current) return;
                formDataBaselineRef.current = nextFormData;
                heldServicePeriodRef.current = client
                    ? holdServicePeriod(nextFormData.startDate ?? "", nextFormData.endDate ?? "", {
                        saturday: nextFormData.allowSaturdayService ?? false,
                        sunday: nextFormData.allowSundayService ?? false,
                        holiday: nextFormData.allowHolidayService ?? false,
                    })
                    : null;
                autoDayCountRef.current = null;
                priceBaselineTouchRef.current = "opening";
                openingTablePricesRef.current = null;
                setFormData(nextFormData);
                setIsEndDateUnsupported(false);
                setInitializedFormSession(session);
                setHasUserEditedSinceOpen(false);
                setPricesManuallyEdited(nextPricesManuallyEdited);
                setPricesTypedByHand(false);
                setVoucherYear(client?.voucherIssuanceYear ?? null);
                const nextBabyDraft = openClientBabyDraft(client);
                babyDraftBaselineRef.current = nextBabyDraft;
                allocationSnapshotRef.current = client ?? null;
                setBabyDraft(nextBabyDraft);
                setAllocationValidated(false);
                setPendingBabyRetirement(null);
                confirmedBabyRetirementRef.current = null;
                setIsCheckingStartDate(false);
                setIsSavingFirstAllocation(false);
                setLegacyRecordChoice(null);
                setEditedServerErrorFields([]);
                setError(null);
                setEndDateServerError(null);
                resetFieldStates();
                setHasAttemptedSubmit(false);
                pendingFieldFocusRef.current = null;
                setPendingDurationConfirmation(null);
                setPendingContractInfoChange(null);
                setPendingRecordDocumentChange(null);
                setPendingEndDateChange(null);
                setPendingStartDateChange(null);
                setMixedTerminationDraft(null);
                setPendingTermination(null);
            });
        }
    }, [clearPrefillName, client, defaultVoucherClient, open, prefillName, readAuth, resetFieldStates]);

    useLayoutEffect(() => {
        const session = formSessionRef.current;
        if (!session.open) return;
        if (normalizedBranchId(getActiveBranchId()) !== session.selectedBranchId) session.branchChanged = true;
        // Only a registration opened without a cached identity can bind later.
        if (!session.branchChanged && session.clientId === null && session.selectedBranchId === null
            && session.branchId === null && session.userId === null && automaticBranchId) {
            session.branchId = automaticBranchId;
            session.userId = auth?.data?.id ?? null;
        }
        if (auth?.status !== "success") return;
        if (session.userId && (auth.data?.id !== session.userId || normalizedBranchId(auth.data?.branchId) !== session.branchId)) {
            session.branchChanged = true;
        } else if (session.branchId && normalizedBranchId(auth.data?.branchId) === session.branchId) {
            session.userId = auth.data?.id ?? null;
        }
    }, [selectedBranchId, automaticBranchId, auth, client?.id, open]);

    // The contract candidate request can finish after the dialog has opened.
    // Apply that first late result while the create form is still untouched.
    useEffect(() => {
        const previousPrefill = appliedPrefillRef.current;
        appliedPrefillRef.current = prefill;
        if (
            !open
            || client
            || !prefill
            || prefill === previousPrefill
            || hasUserEditedSinceOpen
        ) {
            return;
        }

        const latePrefill = Object.fromEntries(
            Object.entries(prefill).filter(([, value]) => value !== undefined),
        ) as Partial<ClientFormData>;
        skipNextEndDateRecalculationRef.current = true;
        autoEndDateOwnedRef.current = false;
        queueMicrotask(() => {
            setIsEndDateUnsupported(false);
            setFormData((current) => {
                const nextFormData = {
                    ...current,
                    ...latePrefill,
                    startDate: normalizeDateForDisplayState(latePrefill.startDate ?? current.startDate),
                    endDate: normalizeDateForDisplayState(latePrefill.endDate ?? current.endDate),
                };
                formDataBaselineRef.current = nextFormData;
                return nextFormData;
            });
            if (latePrefill.fullPrice || latePrefill.grant || latePrefill.actualPrice) {
                setPricesManuallyEdited(true);
            }
        });
    }, [client, hasUserEditedSinceOpen, open, prefill]);

    // What the form is compared to when deciding what changed. Until a price field or a price driver is
    // touched, the prices the form filled in from its table on open are not an edit; once touched, prices
    // are compared against what was stored.
    const getEffectiveBaseline = useCallback((): ClientFormData => (
        openingTablePricesRef.current && priceBaselineTouchRef.current === "opening"
            ? { ...formDataBaselineRef.current, ...openingTablePricesRef.current }
            : formDataBaselineRef.current
    ), []);

    useEffect(() => {
        if (surface !== "panel" || !open || !onDirtyChange) return;

        onDirtyChange(JSON.stringify(formData) !== JSON.stringify(getEffectiveBaseline())
            || JSON.stringify(babyDraft) !== JSON.stringify(babyDraftBaselineRef.current)
            || voucherYear !== (client?.voucherIssuanceYear ?? null));
    }, [babyDraft, client?.voucherIssuanceYear, formData, getEffectiveBaseline, onDirtyChange, open, surface, voucherYear]);

    const isLegacyNoopEdit = Boolean(
        isEditMode
        && client
        && !client.dueDate
        && initializedEditClientId === client.id
        && !hasUserEditedSinceOpen,
    );

    const clearServerField = (field: ClientFormField) => {
        setEditedServerErrorFields((current) => (current.includes(field) ? current : [...current, field]));
    };

    const handleChange = (field: keyof CreateClientDto, value: unknown) => {
        setHasUserEditedSinceOpen(true);
        if (PRICE_BASELINE_FREEZING_FIELDS.has(field)) {
            if (field !== "startDate" && field !== "endDate") priceBaselineTouchRef.current = "pricing";
            else if (priceBaselineTouchRef.current === "opening") priceBaselineTouchRef.current = "dates";
        }
        setFormData(prev => ({ ...prev, [field]: value }));
        if (isClientFormField(field)) {
            clearServerField(field);
        }
    };

    const smsAutomationField = isEditMode ? "smsAutomationEnabled" : "applyMessageAutomation";
    const smsAutomationChecked = formData[smsAutomationField] !== false;
    const toggleSmsAutomation = () => handleChange(smsAutomationField, !smsAutomationChecked);

    const allocationSnapshot = allocationSnapshotRef.current;
    // Termination clears the current projection. The old staff names are display-only
    // so they never become inputs to the allocation draft or an edit payload.
    const historicalStaff = allocationSnapshot?.serviceStatus === "terminated" && allocationSnapshot.providers?.length === 0
        ? [allocationSnapshot.primaryEmployee, allocationSnapshot.secondaryEmployee] as const
        : undefined;
    const providerIds: ClientProviderIds = {
        0: formData.primaryEmployeeId,
        1: formData.secondaryEmployeeId ?? null,
        ...babyDraft.extraProviders,
    };
    const allocationDraft = resolveClientBabyDraft({
        type: formData.voucherClient ? formData.type ?? "" : "",
        year: resolvedVoucherYear,
        catalogCodes: (voucherPriceInfos ?? []).flatMap((price) => price.type ? [price.type] : []),
        draft: babyDraft,
        ids: providerIds,
        babies: allocationSnapshot?.babies ?? [],
        historicalMaxOrdinal: allocationSnapshot?.historicalMaxOrdinal,
    });
    const allocationRules = allocationDraft.rules;
    const session = formSessionRef.current;
    const branchChanged = session.open && (session.branchChanged || selectedBranchId !== session.selectedBranchId
        || (session.userId !== null && auth?.status === "success"
            && (auth.data?.id !== session.userId || authBranchId !== session.branchId)));
    const canEditAllocation = Boolean(activeBranchId && !branchChanged && (!auth || authBranchId === activeBranchId));
    const registrationScope = isAutomaticBranch && canEditAllocation && activeBranchId && auth?.data?.id
        ? { branchId: activeBranchId, userId: auth.data.id } : undefined;
    const isProviderSearchBlocked = branchChanged || (isAutomaticBranch && !registrationScope);
    const hasSavedAllocation = allocationSnapshot?.fetalConfirmation === "CONFIRMED";
    const savedAllocation = hasSavedAllocation ? allocationSnapshot : null;
    const readOnlyAllocation = canEditAllocation ? null : savedAllocation;
    const providerCapacity = canEditAllocation || readOnlyAllocation
        ? allocationRules?.providerCapacity ?? 2 : 2;
    const hasBabyDraftChanges = JSON.stringify(babyDraft) !== JSON.stringify(babyDraftBaselineRef.current);
    const allocationWasEdited = hasBabyDraftChanges
        || formData.primaryEmployeeId !== formDataBaselineRef.current.primaryEmployeeId
        || formData.secondaryEmployeeId !== formDataBaselineRef.current.secondaryEmployeeId
        || formData.type !== formDataBaselineRef.current.type
        || formData.voucherClient !== formDataBaselineRef.current.voucherClient
        || voucherYear !== (allocationSnapshot?.voucherIssuanceYear ?? null);
    const wantsAllocation = formData.voucherClient && (isEditMode
        ? hasSavedAllocation ? allocationWasEdited : hasBabyDraftChanges
        : Boolean(formData.type));
    const shouldWriteAllocation = canEditAllocation && wantsAllocation;
    const areVoucherControlsLocked = Boolean(readOnlyAllocation) || branchChanged || isCut;

    const babyCopy = (key: string) => t(locale, `clients.form.baby-record.${key}`);

    const firstAllocationClientId = open && client && initializedEditClientId === client.id
        && allocationSnapshot?.bookingConfirmedAt && allocationSnapshot.serviceStatus === "active"
        && !hasSavedAllocation && shouldWriteAllocation
        && allocationDraft.allocation.status === "resolved" && allocationDraft.allocation.babyCount > 1
        ? client.id : null;
    const managerRole = firstAllocationManagerRole(auth?.data);
    const managerRevision = managerAuthority.current.revision;
    const hasCurrentManagerAuthority = () => managerRevision === managerAuthority.current.revision &&
        firstAllocationManagerRole(readAuth()?.data) === managerRole;
    const ownerRecordsClientId = open && client && initializedEditClientId === client.id
        && savedAllocation?.id === client.id && savedAllocation.serviceStatus === "active"
        && (savedAllocation.babyCount ?? 0) > 1 && canEditAllocation && authReady
        && managerRole !== null && session.userId === auth?.data?.id
        ? client.id : null;
    const ownerRecords = useClientServiceRecords(ownerRecordsClientId, { branchId: activeBranchId, refreshOnFocus: true });
    const ownerOverview = ownerRecordsClientId !== null && ownerRecords.isSuccess && !ownerRecords.isPlaceholderData
        ? ownerRecords.data : undefined;
    const ownerRecordLabels = new Map<string, string>();
    const activeBabyIds = new Set(savedAllocation?.babies?.map(({ babyId }) => babyId));
    for (const item of ownerOverview?.cases ?? []) {
        if (!item.babyId || !activeBabyIds.has(item.babyId) || item.babyCount !== savedAllocation?.babyCount) continue;
        const record = caseSummaryWithSavedHeader(item, ownerOverview?.record);
        if (activeCaseBabyLabel(record)) ownerRecordLabels.set(item.babyId, `${serviceRecordCaseLabel(record)} 기록지`);
    }
    const recordCheckClientId = managerRole === null ? null : firstAllocationClientId;
    const firstAllocationRecord = useQuery({
        queryKey: [...serviceRecordKeys.clientOverview(recordCheckClientId, undefined, activeBranchId),
            "first-allocation", session.userId, managerRole, managerRevision],
        enabled: recordCheckClientId !== null && authReady && Boolean(session.userId),
        staleTime: 0,
        retry: false,
        queryFn: ({ signal }) => {
            if (recordCheckClientId === null) throw new Error("No service record to check");
            return readFirstAllocationRecord(recordCheckClientId, () => {
                if (signal.aborted || !canWriteInSession(session) || !hasCurrentManagerAuthority()) {
                    throw new Error("Client edit scope changed");
                }
            }, signal);
        },
    });
    const checkedRecord = recordCheckClientId === null ? null : firstAllocationRecord.data;
    const legacyRecord = checkedRecord?.currentPrimary ? checkedRecord : null;
    const openingForm = formDataBaselineRef.current;
    const legacySecondaryChanged = Boolean(legacyRecord && providerIds[1] !== openingForm.secondaryEmployeeId);
    const legacyPeriodChanged = Boolean(legacyRecord && (
        hasServicePeriodChange(openingForm, formData) || formData.serviceStatus !== openingForm.serviceStatus ||
        formData.allowSaturdayService !== openingForm.allowSaturdayService ||
        formData.allowSundayService !== openingForm.allowSundayService ||
        formData.allowHolidayService !== openingForm.allowHolidayService
    ));
    const legacyRecordOptions = legacyRecord?.currentPrimary?.employeeId === providerIds[0]
        && !legacySecondaryChanged
        ? allocationDraft.rows.flatMap((row, index) => row.providerSlot === 0 && row.employeeId === providerIds[0]
            ? [{ value: String(row.ordinal), label: `${clientRecordRankLabel(index + 1, locale)} · ${clientProviderLabel(0, locale)}` }]
            : [])
        : [];
    const firstAllocationDraftKey = firstAllocationClientId === null ? null : JSON.stringify([
        firstAllocationClientId, activeBranchId, session.userId, managerRole, managerRevision, allocationSnapshot?.allocationVersion,
        formData.type, legacyPeriodChanged, checkedRecord ?? null, allocationDraft.payload,
    ]);
    // Discard consent as soon as its record or allocation changes, even if the
    // operator subsequently restores the previous values.
    if (legacyRecordChoice && legacyRecordChoice.key !== firstAllocationDraftKey) setLegacyRecordChoice(null);
    const boundBabyOrdinal = legacyRecordChoice?.key === firstAllocationDraftKey &&
        legacyRecordOptions.some(({ value }) => value === String(legacyRecordChoice.ordinal))
        ? legacyRecordChoice.ordinal : undefined;

    const isFirstAllocationRecordLoading = !authReady || firstAllocationRecord.isPending || firstAllocationRecord.isFetching;
    const isFirstAllocationRecordUnavailable = firstAllocationRecord.isError || firstAllocationRecord.isPaused ||
        firstAllocationRecord.isPlaceholderData;
    const hasLegacyRecordChoice = Boolean(legacyRecord && legacyRecordOptions.length > 0);
    const canOfferLegacyOptOut = recordCheckClientId !== null && authReady && Boolean(session.userId) &&
        boundBabyOrdinal !== undefined && !isFirstAllocationRecordUnavailable && !legacyPeriodChanged &&
        client?.allocationVersion === allocationSnapshot?.allocationVersion;
    const legacyOptOutDraft = useMemo(() => canOfferLegacyOptOut
        ? { session, firstAllocationDraftKey, formData, babyDraft, boundBabyOrdinal } : null,
    [canOfferLegacyOptOut, session, firstAllocationDraftKey, formData, babyDraft, boundBabyOrdinal]);
    // Use the draft identity so a late rejection cannot authorize an edited and then restored draft.
    const canOptOut = legacyRecordOptOut !== null && legacyRecordOptOut.draft === legacyOptOutDraft;
    if (legacyRecordOptOut && !canOptOut) setLegacyRecordOptOut(null);
    const optsOut = canOptOut && legacyRecordOptOut.selected;
    const legacyRecordBinding: LegacyRecordBinding | undefined = !optsOut && legacyRecord && boundBabyOrdinal !== undefined
        ? { caseId: legacyRecord.caseId, babyOrdinal: boundBabyOrdinal }
        : undefined;
    const firstAllocationSaveKey = firstAllocationDraftKey === null
        ? null : `${firstAllocationDraftKey}:${optsOut ? LEGACY_RECORD_OPT_OUT : legacyRecordBinding?.babyOrdinal ?? ""}`;
    const firstAllocationSaveKeyRef = useRef(firstAllocationSaveKey);
    const legacyOptOutDraftRef = useRef(legacyOptOutDraft);
    useLayoutEffect(() => {
        firstAllocationSaveKeyRef.current = firstAllocationSaveKey;
        legacyOptOutDraftRef.current = legacyOptOutDraft;
    }, [firstAllocationSaveKey, legacyOptOutDraft]);

    const endDateDraftSignature = endDatePreviewDraftSignature({
        formData: pricedFormData, babyDraft, voucherYear, boundBabyOrdinal, optsOut,
    });
    const endDateDraftSignatureRef = useRef(endDateDraftSignature);
    useLayoutEffect(() => {
        endDateDraftSignatureRef.current = endDateDraftSignature;
    }, [endDateDraftSignature]);

    const isRequestingTermination = Boolean(client && client.serviceStatus !== "terminated" && formData.serviceStatus === "terminated");
    const showMixedTerminationError = mixedTerminationDraft !== null && mixedTerminationDraft === endDateDraftSignature;
    if (mixedTerminationDraft !== null && !showMixedTerminationError) setMixedTerminationDraft(null);
    if (pendingTermination && (!open || branchChanged || client?.id !== pendingTermination.clientId ||
        pendingTermination.draftSignature !== endDateDraftSignature)) setPendingTermination(null);

    const firstAllocationNeedsAttention = recordCheckClientId !== null &&
        (isFirstAllocationRecordLoading || isFirstAllocationRecordUnavailable || (legacyRecord && !legacyRecordBinding && !optsOut));
    const showLegacyRecordLoading = isFirstAllocationRecordLoading && (!hasLegacyRecordChoice || !isSavingFirstAllocation);

    const getAllocationProblem = (): { field: ClientFormField; text: string } | undefined => {
        if (!shouldWriteAllocation) return;
        if (!allocationRules) return { field: "type", text: babyCopy("invalid-grade") };
        if (!allocationDraft.option) return { field: "fetalType", text: babyCopy("select-fetal-type") };
        if (allocationDraft.exceedsRequestLimit) return { field: "babyCount", text: babyCopy("count-too-large") };
        const { allocation, minimumCount, providers, rows } = allocationDraft;
        if (allocation.status !== "resolved") {
            const issue = "issue" in allocation ? allocation.issue : undefined;
            if (issue?.field === "providers") {
                return { field: CLIENT_PROVIDER_FIELDS[providers[issue.index].slot], text: babyCopy("invalid-providers") };
            }
            return {
                field: minimumCount === undefined ? "fetalType" : "babyCount",
                text: minimumCount === undefined ? babyCopy("stale")
                    : babyCopy("required-count").replace("{min}", String(minimumCount)),
            };
        }
        const missingOwner = rows.find(({ needsReplacement }) => needsReplacement);
        if (missingOwner) return { field: missingOwner.field, text: babyCopy("choose-replacement") };
        if (isEditMode && !allocationSnapshot?.allocationVersion) return { field: "fetalType", text: babyCopy("stale") };
    };
    const allocationProblem = getAllocationProblem();

    const changeFetalType = (value: string) => {
        const option = allocationRules?.fetalTypeOptions.find(({ fetalType }) => fetalType === value);
        if (!option) return;
        setHasUserEditedSinceOpen(true);
        clearServerField("fetalType");
        clearServerField("babyCount");
        setBabyDraft((current) => ({ ...current, fetalType: option.fetalType }));
    };

    const changeBabyCount = (value: string) => {
        setHasUserEditedSinceOpen(true);
        clearServerField("babyCount");
        setBabyDraft((current) => ({ ...current, count: value }));
    };

    const changeRecordOwner = (field: ClientBabyField, slot: ProviderSlot) => {
        setHasUserEditedSinceOpen(true);
        clearServerField(field);
        setBabyDraft((current) => ({ ...current, owners: { ...current.owners, [field]: slot } }));
    };

    const changeProvider = (slot: ProviderSlot, employeeId: number | null) => {
        if (slot >= providerCapacity || (employeeId !== null &&
            CLIENT_PROVIDER_SLOTS.some((other) => other !== slot && other < providerCapacity && providerIds[other] === employeeId))) return;
        if (slot === 0 || slot === 1) {
            handleChange(CLIENT_PROVIDER_FIELDS[slot], employeeId);
            return;
        }
        setHasUserEditedSinceOpen(true);
        clearServerField(CLIENT_PROVIDER_FIELDS[slot]);
        setBabyDraft((current) => ({ ...current, extraProviders: { ...current.extraProviders, [slot]: employeeId } }));
    };

    const serviceDayOptions = ([
        { key: "saturday", field: "allowSaturdayService", checked: allowSaturdayService, labelKey: "clients.form.service-days-saturday" },
        { key: "sunday", field: "allowSundayService", checked: allowSundayService, labelKey: "clients.form.service-days-sunday" },
        { key: "holiday", field: "allowHolidayService", checked: allowHolidayService, labelKey: "clients.form.service-days-holiday" },
    ] as const).map(({ key, field, checked, labelKey }) => ({
        key,
        label: t(locale, labelKey),
        checked,
        onToggle: () => handleChange(field, !checked),
    }));

    const inputValueOf = (field: ClientInputField): string => String(formData[field] ?? "");
    const missingServiceDate = isEditMode ? null : getMissingManualCreateServiceDate(formData);

    const handleInputChange = (field: ClientInputField, value: string) => {
        if (field === "endDate") {
            autoEndDateOwnedRef.current = false;
            pendingAutoEndDateRef.current = null;
            autoDayCountRef.current = null;
            const held = holdServicePeriod(formData.startDate ?? "", value, serviceDays);
            if (held) heldServicePeriodRef.current = held;
            setIsEndDateUnsupported(false);
            setEndDateServerError(null);
        }
        fields.onChange(field, inputValueOf(field), value);
        handleChange(field, value);
    };

    /**
     * The one message a text input shows in its label-row slot. `settled`
     * evaluates only the input's own rules as if the user already left the
     * field and pressed submit, which is how submit decides whether the field
     * has a problem. Duplicate-check status is not a rule of the input; submit
     * handles it separately.
     */
    const resolveInputFieldMessage = (field: ClientInputField, settled = false): FieldMessageView | null => {
        const { kind, required, labelKey } = CLIENT_INPUT_FIELD_CONFIG[field];
        const value = inputValueOf(field);
        // Whitespace alone does not count as a value for free text.
        const baseState = fields.stateOf(field, kind === "text" ? value.trim() : value);
        const state = settled ? { ...baseState, focused: false } : baseState;
        const opts = {
            required,
            submitted: settled || fields.submitted,
            ...(field === "endDate" ? { dateRange: { notBefore: formData.startDate ?? "" } } : {}),
        };
        const label = t(locale, labelKey);

        const formatMessage = toFieldMessageView(
            locale,
            field === "phone" ? resolveElevenDigitPhoneMessage(state, opts) : resolveFieldMessage(kind, state, opts),
            label,
        );
        if (formatMessage) return formatMessage;

        if ((settled || hasAttemptedSubmit) && field === missingServiceDate) {
            return { tone: "error", text: t(locale, "clients.form.error-service-dates-required") };
        }

        if (field === "birthday" && value.length === 10 && !isValidBirthdayIsoDate(value)) {
            return { tone: "error", text: t(locale, "form.validation.birthday-future") };
        }
        if (!settled && field === "phone" && phoneInlineMessage) {
            return {
                tone: hasPhoneStatusError ? "error" : isPhoneCheckReady ? "ok" : "hint",
                text: phoneInlineMessage,
            };
        }
        return null;
    };

    // Server errors that map to a field show in that field's label-row slot
    // until the user edits the field; only unmapped ones go to the summary.
    const formErrorEntries = (error?.fieldErrors ?? []).map((fieldError, index) => ({
        fieldError,
        field: fieldForProblemError(fieldError, error?.allocation),
        id: `${base}_error_${index}`,
    }));
    const serverFieldMessages: Partial<Record<ClientFormField, FieldMessageView>> = {};
    for (const { fieldError, field } of formErrorEntries) {
        if (field && !editedServerErrorFields.includes(field) && !serverFieldMessages[field]) {
            serverFieldMessages[field] = { tone: "error", text: field === "serviceStatus" && isEditMode ? SERVICE_STATUS_SAVE_ERROR : fieldError.detail };
        }
    }
    const legacyRecordDescription = [
        serverFieldMessages["legacy-record-baby"] && `${formId}-legacy-record-error`,
        canOptOut && `${formId}-legacy-record-opt-out`,
    ].filter(Boolean).join(" ") || undefined;
    const allocationFieldMessage = (field: ClientFormField): FieldMessageView | null =>
        serverFieldMessages[field] ?? (allocationValidated && allocationProblem?.field === field
            ? { tone: "error", text: allocationProblem.text } : null);
    const showsRecordOwners = canEditAllocation && allocationDraft.allocation.status === "resolved"
        && (!isEditMode || hasSavedAllocation || wantsAllocation);
    const summaryErrorEntries = formErrorEntries.filter(({ field }) =>
        field === undefined
        || (field === "legacy-record-baby" && (recordCheckClientId === null || !hasLegacyRecordChoice ||
            isFirstAllocationRecordUnavailable || showLegacyRecordLoading))
        || (field.startsWith("baby-") && (!showsRecordOwners || !allocationDraft.rows.some((row) => row.field === field)))
        || (!formData.voucherClient && (field === "type" || field === "voucherIssuanceYear" || field === "fetalType" || field === "babyCount")),
    );

    const inputFieldMessages = Object.fromEntries(
        CLIENT_INPUT_FIELDS.map((field) => [
            field,
            field === "endDate" && endDateServerError
                ? { tone: "error", text: endDateServerError }
                : (isClientFormField(field) ? serverFieldMessages[field] : undefined) ?? resolveInputFieldMessage(field),
        ]),
    ) as Record<ClientInputField, FieldMessageView | null>;
    const priceLoadNotice: FieldMessageView | null = showsPriceLoadFailure
        ? { tone: "error", text: t(locale, "price-info-msg.load-failed") }
        : null;
    /** What the slot shows: the field's own message first, then the price notice at the start date. */
    const slotMessageOf = (field: ClientInputField) =>
        inputFieldMessages[field] ?? (field === "startDate" ? priceLoadNotice : null);

    const getFirstProblemField = (candidates: readonly ClientInputField[]): ClientInputField | undefined =>
        candidates.find((field) => resolveInputFieldMessage(field, true)?.tone === "error");

    /** The field message for this placement, or null when it belongs elsewhere or is absent. */
    const renderFieldMessage = (
        field: ClientInputField,
        dataComponent: string,
        placement: "above" | "underneath" = "above",
    ) => {
        const messagePlacement = field === "copaymentReceivedDate" || (field === "endDate" && endDateServerError)
            ? "underneath"
            : "above";
        if (placement !== messagePlacement) return null;
        const message = slotMessageOf(field);
        return message ? (
            <FieldMessageText
                id={fieldMessageId(field)}
                data-component={dataComponent}
                tone={message.tone}
                placement={placement}
                className={placement === "underneath" ? "scroll-mb-3" : undefined}
            >
                {message.text}
            </FieldMessageText>
        ) : null;
    };

    /** The label-row slot content for a select, which has no input rules of its own. */
    const renderSlotMessage = (message: FieldMessageView | null, id: string, dataComponent: string) =>
        message ? (
            <FieldMessageText id={id} data-component={dataComponent} tone={message.tone}>
                {message.text}
            </FieldMessageText>
        ) : null;

    const allocationErrorId = (field: ClientFormField) => `${formId}-${field}-error`;
    const allocationControlProps = (field: ClientFormField, message = allocationFieldMessage(field)) => ({
        "aria-invalid": message ? true as const : undefined,
        "aria-describedby": message ? allocationErrorId(field) : undefined,
    });
    const allocationLabelAccessory = (field: ClientFormField, fieldBase: string, message = allocationFieldMessage(field)) =>
        renderSlotMessage(message, allocationErrorId(field), `${fieldBase}_error`);

    const renderPrenatalFields = (sectionBase: string) => {
        if (!canEditAllocation && !readOnlyAllocation) return null;
        const fetusBase = `${sectionBase}_fetus-field`;
        const countBase = `${sectionBase}_baby-count-field`;
        const fetusMessage = allocationFieldMessage("fetalType")
            ?? (allocationDraft.minimumCount === undefined ? allocationFieldMessage("babyCount") : null);
        const savedFetalType = readOnlyAllocation?.fetalType;
        const fetalOptions = readOnlyAllocation
            ? savedFetalType ? [{ value: savedFetalType, label: FETAL_TYPE_LABELS[savedFetalType] }] : []
            : (allocationRules?.fetalTypeOptions ?? []).map(({ fetalType, label }) => ({ value: fetalType, label }));
        return (
            <>
                <FormField data-component={fetusBase} htmlFor={`${formId}-fetalType`}
                    label={babyCopy("fetal-type")}
                    labelAccessory={allocationLabelAccessory("fetalType", fetusBase, fetusMessage)}>
                    <FormNativeSelect
                        id={`${formId}-fetalType`}
                        data-component={`${fetusBase}_control`}
                        disabled={Boolean(readOnlyAllocation) || !allocationRules || allocationRules.voucher.family === "A"}
                        value={(readOnlyAllocation ? savedFetalType : allocationDraft.option?.fetalType) ?? ""}
                        placeholder={allocationRules?.voucher.family === "A" ? undefined : babyCopy("select-fetal-type")}
                        options={fetalOptions}
                        onValueChange={changeFetalType}
                        {...allocationControlProps("fetalType", fetusMessage)}
                    />
                </FormField>
                {(readOnlyAllocation ? readOnlyAllocation.babyCount != null : allocationDraft.minimumCount !== undefined) && (
                    <FormField data-component={countBase} htmlFor={`${formId}-babyCount`}
                        label={babyCopy("baby-count")} labelAccessory={allocationLabelAccessory("babyCount", countBase)}>
                        <FormTextInput
                            id={`${formId}-babyCount`}
                            data-component={`${countBase}_input`}
                            type="number"
                            min={allocationDraft.minimumCount}
                            max={MAX_CLIENT_BABY_COUNT}
                            disabled={Boolean(readOnlyAllocation)}
                            value={readOnlyAllocation ? readOnlyAllocation.babyCount ?? "" : babyDraft.count}
                            error={allocationFieldMessage("babyCount") !== null}
                            onChange={(event) => changeBabyCount(event.currentTarget.value)}
                            {...allocationControlProps("babyCount")}
                        />
                    </FormField>
                )}
            </>
        );
    };

    const renderProviderFields = (sectionBase: string) => (
        <>
            {CLIENT_PROVIDER_SLOTS.map((slot) => {
                const field = CLIENT_PROVIDER_FIELDS[slot];
                const fieldBase = `${sectionBase}_provider-${slot}`;
                const label = clientProviderLabel(slot, locale);
                const message = allocationFieldMessage(field);
                const historicalEmployee = slot === 0 || slot === 1 ? historicalStaff?.[slot] : undefined;
                const savedExtraProvider = slot >= 2 ? readOnlyAllocation?.providers?.find((provider) => provider.slot === slot) : undefined;
                if (slot >= Math.max(2, providerCapacity) && !savedExtraProvider && message === null) return null;
                return !isProviderSearchBlocked && slot < providerCapacity && !historicalEmployee && (!readOnlyAllocation || slot < 2) ? (
                    <EmployeeAutocomplete
                        key={slot}
                        data-component={fieldBase}
                        refreshOnMount
                        registrationScope={registrationScope}
                        value={providerIds[slot]}
                        onChange={(id) => changeProvider(slot, id)}
                        label={label}
                        excludeIds={CLIENT_PROVIDER_SLOTS.flatMap((other) => {
                            const id = providerIds[other];
                            return other !== slot && other < providerCapacity && id !== null ? [id] : [];
                        })}
                        allowManualEntry
                        onManualEntry={() => setEmployeeDialogTarget(slot)}
                        error={message !== null}
                        helperText={message?.text}
                        triggerButtonRef={providerTriggerRefs[slot]}
                    />
                ) : (
                    <FormField key={slot} data-component={fieldBase} htmlFor={`${formId}-${field}`}
                        label={label} labelAccessory={allocationLabelAccessory(field, fieldBase)}>
                        {savedExtraProvider ? (
                            <ClientSavedProviderInput id={`${formId}-${field}`} data-component={`${fieldBase}_input`}
                                className="bg-muted" employeeId={savedExtraProvider.employeeId}
                                error={message !== null} {...allocationControlProps(field)} />
                        ) : (
                            <FormTextInput id={`${formId}-${field}`} data-component={`${fieldBase}_input`}
                                disabled className="bg-muted" value={historicalEmployee?.name ?? ""}
                                error={message !== null} {...allocationControlProps(field)} />
                        )}
                    </FormField>
                );
            })}
            {(showsRecordOwners || readOnlyAllocation?.babies?.length) ? (
                    <ClientBabyRecordOwners
                        registrationScope={registrationScope}
                        base={`${sectionBase}_records`}
                        idPrefix={formId}
                        locale={locale}
                        rows={readOnlyAllocation ? getSavedClientBabyRows(readOnlyAllocation) : allocationDraft.rows}
                        recordLabels={ownerRecordLabels}
                        providers={readOnlyAllocation ? readOnlyAllocation.providers ?? [] : allocationDraft.providers}
                        knownEmployees={[allocationSnapshot?.primaryEmployee, allocationSnapshot?.secondaryEmployee]}
                        messages={serverFieldMessages}
                        onChange={readOnlyAllocation ? undefined : changeRecordOwner}
                    />
                ) : null}
            {recordCheckClientId !== null && (isFirstAllocationRecordLoading || isFirstAllocationRecordUnavailable || checkedRecord) && (
                <div className="col-span-full"
                    id={showLegacyRecordLoading && !isFirstAllocationRecordUnavailable ? `${formId}-legacy-record-baby` : undefined}
                    tabIndex={showLegacyRecordLoading && !isFirstAllocationRecordUnavailable ? -1 : undefined}
                    aria-label={showLegacyRecordLoading && !isFirstAllocationRecordUnavailable ? babyCopy("legacy-loading") : undefined}
                    data-component={`${sectionBase}_legacy-record`} data-slot="legacy-record">
                    {isFirstAllocationRecordUnavailable ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <FormHelperText role="status" data-component={`${sectionBase}_legacy-record_read-error`}>
                                {babyCopy("legacy-read-failed")}
                            </FormHelperText>
                            <Button type="button" size="sm" variant="outline" disabled={isSubmitting}
                                id={`${formId}-legacy-record-baby`} loading={firstAllocationRecord.isFetching}
                                data-component={`${sectionBase}_legacy-record_retry`} data-slot="retry"
                                onClick={() => void firstAllocationRecord.refetch()}>
                                {babyCopy("legacy-retry")}
                            </Button>
                        </div>
                    ) : showLegacyRecordLoading ? (
                        <LoadingState inline size="sm" label={babyCopy("legacy-loading")}
                            data-component={`${sectionBase}_legacy-record_loading`} />
                    ) : !legacyRecord ? (
                        <FormHelperText role="status" data-component={`${sectionBase}_legacy-record_unlinked`}>
                            {babyCopy("legacy-unlinked")}
                        </FormHelperText>
                    ) : legacyRecordOptions.length === 0 ? (
                        <FormHelperText id={`${formId}-legacy-record-baby`} tabIndex={-1}
                            role="status" tone="error" data-component={`${sectionBase}_legacy-record_owner-required`}>
                            {babyCopy(legacySecondaryChanged ? "legacy-secondary-unchanged" : "legacy-primary-required")}
                        </FormHelperText>
                    ) : (
                        <FormField data-component={`${sectionBase}_legacy-record_baby`}
                            htmlFor={`${formId}-legacy-record-baby`} label={babyCopy("legacy-baby-label")}>
                            <FormNativeSelect data-component={`${sectionBase}_legacy-record_baby_control`}
                                id={`${formId}-legacy-record-baby`}
                                aria-required="true"
                                aria-invalid={serverFieldMessages["legacy-record-baby"] ? true : undefined}
                                aria-describedby={legacyRecordDescription}
                                disabled={isSubmitting || isFirstAllocationRecordLoading}
                                value={optsOut ? LEGACY_RECORD_OPT_OUT : String(legacyRecordBinding?.babyOrdinal ?? "")}
                                options={canOptOut ? [...legacyRecordOptions, {
                                    value: LEGACY_RECORD_OPT_OUT, label: babyCopy("legacy-opt-out"),
                                }] : legacyRecordOptions}
                                placeholder={babyCopy("legacy-select-baby")}
                                onValueChange={(value) => {
                                    if (!firstAllocationDraftKey || submissionInFlightRef.current) return;
                                    if (value === LEGACY_RECORD_OPT_OUT) {
                                        if (!canOptOut || isFirstAllocationRecordLoading || !canWriteInSession(session) ||
                                            !hasCurrentManagerAuthority()) return;
                                        setLegacyRecordOptOut({ ...legacyRecordOptOut, selected: true });
                                    } else {
                                        if (!legacyRecordOptions.some((option) => option.value === value)) return;
                                        setLegacyRecordChoice({ key: firstAllocationDraftKey, ordinal: Number(value) });
                                        if (optsOut) setLegacyRecordOptOut({ ...legacyRecordOptOut, selected: false });
                                    }
                                    clearServerField("legacy-record-baby");
                                }} />
                            {serverFieldMessages["legacy-record-baby"] && (
                                <FormHelperText id={`${formId}-legacy-record-error`} tone="error"
                                    data-component={`${sectionBase}_legacy-record_baby_error`}>
                                    {serverFieldMessages["legacy-record-baby"].text}
                                </FormHelperText>
                            )}
                            {canOptOut && (
                                <FormHelperText id={`${formId}-legacy-record-opt-out`}
                                    data-component={`${sectionBase}_legacy-record_baby_opt-out-guidance`}>
                                    {babyCopy("legacy-opt-out-guidance")}
                                </FormHelperText>
                            )}
                        </FormField>
                    )}
                </div>
            )}
        </>
    );

    const serviceStatusMessage = serverFieldMessages.serviceStatus ?? null;
    const serviceStatusMessageId = `clients-form-${surface}-service-status-error`;
    const serviceStatusGuidanceId = `clients-form-${surface}-service-status-guidance`;
    const mixedTerminationMessageId = `clients-form-${surface}-mixed-termination-error`;
    const serviceStatusDescribedBy = combineAriaDescribedBy(
        serviceStatusMessage ? serviceStatusMessageId : undefined,
        isBookingUnconfirmed ? serviceStatusGuidanceId : undefined,
        showMixedTerminationError ? mixedTerminationMessageId : undefined,
    );
    const renderMixedTerminationMessage = (dataComponent: string) => showMixedTerminationError && (
        <FieldMessageText id={mixedTerminationMessageId} data-component={dataComponent} tone="error" placement="underneath">
            {MIXED_TERMINATION_EDIT}
        </FieldMessageText>
    );

    const areaFieldMessage = withGuidance(null, AREA_FIELD_GUIDANCE);
    const areaMessageId = `clients-form-${surface}-area-helper`;
    const durationFieldMessage: FieldMessageView | null = !isCut && !formData.voucherClient && isOutOfPocketPriceError
        ? { tone: "error", text: OUT_OF_POCKET_PRICE_ERROR }
        : null;
    const durationMessageId = `clients-form-${surface}-duration-helper`;
    const cutDurationMessageId = `clients-form-${surface}-cut-duration-helper`;
    const durationDescribedBy = combineAriaDescribedBy(
        durationFieldMessage ? durationMessageId : undefined,
        isCut ? cutDurationMessageId : undefined,
    );
    const renderCutDurationMessage = (dataComponent: string) => isCut && (
        <FieldMessageText id={cutDurationMessageId} data-component={dataComponent} tone="hint" placement="underneath">
            회차 조정으로 바뀐 값이에요
        </FieldMessageText>
    );

    /** Error state, a11y wiring and focus tracking shared by every inline-validated input. */
    const getInputFieldProps = (field: ClientInputField) => {
        return {
            error: inputFieldMessages[field]?.tone === "error",
            "aria-describedby": combineAriaDescribedBy(slotMessageOf(field) ? fieldMessageId(field) : undefined),
            ...fields.focusProps(field, inputValueOf(field)),
        };
    };

    const handleEmployeeCreated = (newEmployee: Employee) => {
        setHasUserEditedSinceOpen(true);
        if (employeeDialogTarget !== null) changeProvider(employeeDialogTarget, newEmployee.id);
    };

    // Handle manual price changes
    const handlePriceChange = (field: "fullPrice" | "grant" | "actualPrice", value: string) => {
        if (isCut) return;
        if (repricedVoucherPrices) setFormData(prev => ({ ...prev, ...repricedVoucherPrices }));
        setPricesManuallyEdited(true);
        setPricesTypedByHand(true);
        handleChange(field, value);
    };

    const handleDurationChange = (value: string) => {
        if (isCut) return;
        handleChange("duration", value ? Number(value) : null);
        setPricesManuallyEdited(false);
        // The chosen duration's table amounts replace whatever was typed.
        if (value) setPricesTypedByHand(false);
    };

    const scrollToTop = () => {
        // Scroll the DialogContent (parent of our content div) to top
        const scrollContainer = contentRef.current?.parentElement;
        if (scrollContainer && typeof scrollContainer.scrollTo === "function") {
            scrollContainer.scrollTo({ top: 0, behavior: "smooth" });
        }
    };

    const clearFormError = () => {
        setError((current) => current?.outcome === "UNKNOWN" ? current : null);
    };

    const setErrorAndScroll = (errorMessage: string) => {
        setError({
            message: getUserErrorMessage(errorMessage),
            fieldErrors: [],
        });
        // Use setTimeout to ensure the Alert is rendered before scrolling
        setTimeout(scrollToTop, 0);
    };

    const setMutationError = (cause: unknown, options: {
        operation?: "read" | "mutation";
        endDateGuardSent?: boolean;
        allocation?: ClientAllocationWrite;
        rejectedBindingDraft?: object;
    } = {}) => {
        const normalized = normalizeApiError(cause, {
            locale: locale === "en" ? "en-US" : "ko-KR",
            operation: options.operation ?? "mutation",
        });

        if (normalized.status === 409 && normalized.problem?.code === "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION") {
            setEndDateServerError(normalized.problem.title);
            focusField("endDate");
            return;
        }

        // The save carried the end date this form was opened with and the backend found it moved.
        if (
            options.endDateGuardSent
            && normalized.status === 409
            && normalized.problem?.code === "SERVICE_RECORD_WRITE_TARGET_CHANGED"
        ) {
            setError({
                message: CLIENT_END_DATE_CHANGED_MESSAGE,
                fieldErrors: [],
                requestId: normalized.problem.requestId,
                outcome: normalized.outcome,
            });
            return;
        }

        if (
            normalized.status === 409
            && normalized.problem?.code === "REQUEST_CONFLICT"
            && normalized.problem.errors?.some(({ pointer }) => pointer === "/endDateChange")
        ) {
            setError({
                message: CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE,
                fieldErrors: [],
                requestId: normalized.problem.requestId,
                outcome: normalized.outcome,
            });
            return;
        }

        // Re-laying the remaining sessions would cross a caregiver handover: the dates must be set by hand.
        if (
            normalized.status === 409
            && readServiceRecordScheduleCode(getErrorResponsePayload(cause)) === "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE"
        ) {
            setError({
                message: t(locale, "clients.form.error-manual-schedule-required"),
                fieldErrors: [],
                requestId: normalized.problem?.requestId,
                outcome: normalized.outcome,
            });
            return;
        }

        if (isUnstructuredLegacyClientError(cause, normalized)) {
            setError({
                message: getErrorMessage(cause, locale, "clients.form.error-save-failed"),
                fieldErrors: [],
            });
            return;
        }

        const fieldErrors = normalized.problem?.errors ?? [];
        const isStaleAllocation = normalized.status === 409 &&
            fieldErrors.some(({ pointer }) => pointer === "/expectedAllocationVersion");
        if (options.rejectedBindingDraft && normalized.problem?.status === 409 && !isStaleAllocation &&
            !normalized.canceled && normalized.outcome !== "UNKNOWN" && normalized.outcome !== "PARTIALLY_APPLIED" &&
            normalized.recovery?.action !== "CHECK_STATUS" &&
            fieldErrors.some(({ pointer }) => pointer === "/legacyRecordBinding")) {
            setLegacyRecordOptOut({ draft: options.rejectedBindingDraft, selected: false });
        }
        const mappedFields = fieldErrors
            .map((fieldError) => fieldForProblemError(fieldError, options.allocation))
            .filter((field): field is ClientFormField => field !== undefined);
        if (surface === "panel") {
            if (mappedFields.length > 0) setActiveStep(Math.min(...mappedFields.map(clientFieldStep)));
            else if (isStaleAllocation) setActiveStep(PROVIDER_STEP);
        }
        setEditedServerErrorFields([]);
        setError({
            message: isStaleAllocation ? babyCopy("stale") : normalized.message,
            fieldErrors: fieldErrors.filter(({ pointer }) => pointer !== "/expectedAllocationVersion"),
            allocation: options.allocation,
            requestId: normalized.problem?.requestId,
            outcome: normalized.outcome,
        });
    };

    useEffect(() => {
        if (!error) return;

        const timer = setTimeout(() => {
            if (error.fieldErrors.some((fieldError) => fieldForProblemError(fieldError) === "legacy-record-baby")) {
                const choice = fieldFocusTargetRef("legacy-record-baby").current;
                if (choice) {
                    choice.focus();
                    return;
                }
            }
            summaryRef.current?.focus({ preventScroll: true });
            scrollToTop();
        }, 0);
        return () => clearTimeout(timer);
    }, [error, fieldFocusTargetRef]);

    const handleStepChange = (nextStep: number) => {
        setActiveStep(nextStep);
        setTimeout(scrollToTop, 0);
    };

    // 서비스 기간을 검증하려면 지점 달력과 지원하는 연도가 필요해요. 중단과 빈 갱신은 달력을 쓰지 않아요.
    const isCalendarBlockingSubmit = !isRequestingTermination && !isLegacyNoopEdit
        && (!isCalendarReady || isEndDateUnsupported);

    function isCurrentSession(session: ClientFormSession): session is ClientFormSession & ClientRegistrationScope {
        if (!session.open || session !== formSessionRef.current || !session.branchId || session.branchChanged) return false;
        if (session.selectedBranchId !== normalizedBranchId(getActiveBranchId())) {
            session.branchChanged = true;
            return false;
        }
        const current = readAuth();
        const user = current?.data;
        if (current?.status === "success" && session.userId
            && (user?.id !== session.userId || normalizedBranchId(user?.branchId) !== session.branchId)) {
            session.branchChanged = true;
        }
        return !session.branchChanged && Boolean(session.userId) && user?.id === session.userId
            && normalizedBranchId(user?.branchId) === session.branchId;
    }

    function canWriteInSession(session: ClientFormSession): session is ClientFormSession & ClientRegistrationScope {
        return isCurrentSession(session) && isSettledAuth(readAuth());
    }

    const isFirstAllocationSaveCurrent = (expectedKey: string, session: ClientFormSession) =>
        canWriteInSession(session) && expectedKey === firstAllocationSaveKey &&
        expectedKey === firstAllocationSaveKeyRef.current && hasCurrentManagerAuthority() &&
        (!optsOut || legacyOptOutDraft === legacyOptOutDraftRef.current);

    const recheckFirstAllocation = async (expectedKey: string, session: ClientFormSession) => {
        if (isFirstAllocationSaveCurrent(expectedKey, session)) {
            if (managerRole === null) return true;
            const result = await firstAllocationRecord.refetch();
            if (result.isSuccess && !result.isPaused && !result.isPlaceholderData &&
                isFirstAllocationSaveCurrent(expectedKey, session) &&
                JSON.stringify(result.data) === JSON.stringify(checkedRecord ?? null)) return true;
        }
        if (!isCurrentSession(session) || !hasCurrentManagerAuthority()) return false;
        setLegacyRecordChoice(null);
        setLegacyRecordOptOut(null);
        setErrorAndScroll(babyCopy("legacy-changed"));
        focusField("legacy-record-baby");
        return false;
    };

    // The amounts on screen are no longer the ones staff pressed save on. Every place that stops
    // such a save says so, as long as the same form is still open.
    const explainDroppedPriceSave = (pressedPriceKey: string | null, session: ClientFormSession) => {
        if (pressedPriceKey === voucherPriceSaveRef.current.key || !isCurrentSession(session)) return false;
        setPendingDurationConfirmation(null);
        setPendingContractInfoChange(null);
        setPendingRecordDocumentChange(null);
        setPendingEndDateChange(null);
        setErrorAndScroll(t(locale, "common.price-changed-before-save"));
        return true;
    };

    const handleSubmit = async (
        confirmedPeriod?: string,
        confirmedContractInfoChangeKey?: string,
        confirmedRecordDocumentChangeKey?: string,
        confirmedEndDateChange?: ConfirmedEndDateChange,
    ) => {
        // Match the draft used to build the PATCH, even if the calendar refresh waits.
        const submittedDraftSignature = endDateDraftSignature;
        const session = formSessionRef.current;
        if (submissionInFlightRef.current || error?.outcome === "UNKNOWN" || isCalendarBlockingSubmit || isVoucherPriceBlockingSave
            || (isEditMode && initializedEditClientId !== client?.id)
            || (wantsAllocation && !canEditAllocation)
            || !canWriteInSession(session)) return;
        if (pendingTermination) return;
        // The opening price lookup can fill the form while the calendar refresh waits.
        const baseline = getEffectiveBaseline();
        clearFormError();
        setEndDateServerError(null);

        if (client && isRequestingTermination) {
            if (allocationWasEdited || legacyRecordBinding || optsOut || hasOtherClientTerminationEdits(baseline, pricedFormData)) {
                setMixedTerminationDraft(submittedDraftSignature);
                focusField("serviceStatus");
                return;
            }
            setMixedTerminationDraft(null);
            setPendingTermination({ clientId: client.id, session, draftSignature: submittedDraftSignature });
            return;
        }

        if (isLegacyNoopEdit && client) {
            submissionInFlightRef.current = true;
            try {
                // Some legacy customers predate the current required form fields. An empty
                // update preserves that record exactly while still invoking the backend's
                // phone-based document relink. Automatic form hydration is not considered an
                // edit; any user interaction exits this narrow compatibility path.
                const updatedClient = await updateClient.mutateAsync({ id: client.id, dto: {} });
                if (!isCurrentSession(session)) return;
                onSuccess?.(updatedClient);
                onDirtyChange?.(false);
                onClose();
            } catch (error: unknown) {
                if (isCurrentSession(session)) setMutationError(error);
            } finally {
                submissionInFlightRef.current = false;
            }
            return;
        }

        // 필드 문제는 해당 필드의 라벨 행 메시지로 보여 주고 첫 문제 필드로 이동한다.
        setHasAttemptedSubmit(true);
        fields.setSubmitted(true);
        const firstProblemField = getFirstProblemField(CLIENT_INPUT_FIELDS);
        if (firstProblemField) {
            focusField(firstProblemField);
            return;
        }
        if (allocationProblem) {
            setAllocationValidated(true);
            focusField(allocationProblem.field);
            return;
        }
        const allocation = shouldWriteAllocation ? allocationDraft.payload : undefined;
        if (shouldWriteAllocation && !allocation) {
            setErrorAndScroll(babyCopy("stale"));
            return;
        }
        if (legacyPeriodChanged && !isFirstAllocationRecordLoading && !isFirstAllocationRecordUnavailable) {
            setErrorAndScroll(babyCopy("legacy-period-unchanged"));
            return;
        }
        if (firstAllocationNeedsAttention) {
            focusField("legacy-record-baby");
            return;
        }
        if (allocation && allocationDraft.retiringBabies.length > 0) {
            const retirementKey = JSON.stringify([formData.type, allocation.fetalType, allocation.babyCount]);
            if (confirmedBabyRetirementRef.current !== retirementKey) {
                setPendingBabyRetirement(retirementKey);
                return;
            }
        }
        if (!isUsingOriginalPhone) {
            if (isCheckingPhoneDuplicate) {
                setErrorAndScroll(getPhoneDuplicateCheckPendingMessage(locale));
                return;
            }
            if (hasPhoneDuplicateCheckFailed) {
                setErrorAndScroll(getPhoneDuplicateCheckFailedMessage(locale));
                return;
            }
            if (lastCheckedPhoneDigits !== phoneDigits) {
                setErrorAndScroll(getPhoneDuplicateCheckPendingMessage(locale));
                return;
            }
            if (isPhoneDuplicate) {
                focusField("phone");
                return;
            }
        }
        let endDateGuardSent = false;
        try {
            submissionInFlightRef.current = true;
            // A new bound attempt needs its own definite rejection before offering the choice again.
            if (canOptOut && !optsOut) setLegacyRecordOptOut(null);
            if (firstAllocationSaveKey !== null) setIsSavingFirstAllocation(true);
            const fresh = await refreshForSave();
            if (!canWriteInSession(session) || !isVoucherPriceSaveCurrent(voucherPriceSaveKey)) {
                explainDroppedPriceSave(voucherPriceSaveKey, session);
                return;
            }
            if (firstAllocationSaveKey !== null && !isFirstAllocationSaveCurrent(firstAllocationSaveKey, session)) {
                explainDroppedPriceSave(voucherPriceSaveKey, session);
                return;
            }
            setCalendarRefreshFailed(!fresh.ok);
            if (!fresh.ok) {
                explainDroppedPriceSave(voucherPriceSaveKey, session);
                return;
            }
            const freshServiceCalendar = fresh.calendar.withServiceDays(serviceDays);
            let recalculated = false;
            if (autoEndDateOwnedRef.current || pendingAutoEndDateRef.current) {
                const days = isEditMode ? autoDayCountRef.current ?? formData.duration : formData.duration;
                const startDate = formData.startDate ?? "";
                const next = resolveAutoEndDate(days, startDate, freshServiceCalendar);
                setIsEndDateUnsupported(next.unsupported);
                recalculated = next.endDate !== (formData.endDate ?? "");
                if (recalculated) {
                    const held = holdServicePeriod(startDate, next.endDate, serviceDays);
                    if (held) {
                        heldServicePeriodRef.current = held;
                        autoDayCountRef.current = next.days;
                    }
                    setFormData(previous => ({ ...previous, endDate: next.endDate }));
                }
                if (next.unsupported) {
                    explainDroppedPriceSave(voucherPriceSaveKey, session);
                    return;
                }
            }
            if (fresh.changed || recalculated) {
                if (explainDroppedPriceSave(voucherPriceSaveKey, session)) return;
                setPendingDurationConfirmation(null);
                setPendingContractInfoChange(null);
                setPendingRecordDocumentChange(null);
                setPendingEndDateChange(null);
                setErrorAndScroll(t(locale, "common.calendar-changed-before-save"));
                return;
            }
            const normalizedDueDate = formData.dueDate ?? "";
            const normalizedBirthDate = formData.birthDate ?? "";
            const normalizedStartDate = formData.startDate ?? "";
            const normalizedEndDate = formData.endDate ?? "";
            const businessDays = normalizedStartDate && normalizedEndDate
                ? freshServiceCalendar.countBusinessDays(normalizedStartDate, normalizedEndDate)
                : null;
            // An edit that leaves the service period alone sends no period field, so a period whose
            // length differs from its business days (a delayed client) needs no confirmation to save,
            // say, an address.
            const writesServicePeriod = !(isEditMode && client)
                || hasServicePeriodChange(formDataBaselineRef.current, formData);
            const allocationVersion = allocationSnapshot?.allocationVersion;
            const needsEndDatePreview = isEditMode && client
                && isEndDateOnlyChange(baseline, formData) && !(allocation && allocationVersion);
            const confirmedPreview = needsEndDatePreview && confirmedEndDateChange?.endDate === normalizedEndDate
                && confirmedEndDateChange.draftSignature === submittedDraftSignature
                ? confirmedEndDateChange : undefined;
            const endDateChange = confirmedPreview?.decision;
            const requestEndDatePreview = async (id: number, stale?: {
                cause: unknown;
                decisionKey: string;
            }): Promise<boolean> => {
                setIsCheckingStartDate(true);
                let answer: ClientEndDateChangePreview;
                try {
                    ({ data: answer } = await clientsApi.previewEndDateChange(id, {
                        endDate: normalizedEndDate,
                        expectedEndDate: baseline.endDate || null,
                    }));
                } catch (cause: unknown) {
                    if (!isCurrentSession(session)) return false;
                    if (endDateDraftSignatureRef.current !== submittedDraftSignature) {
                        explainDroppedPriceSave(voucherPriceSaveKey, session);
                        return false;
                    }
                    setPendingDurationConfirmation(null);
                    const normalized = normalizeApiError(cause, { operation: "read" });
                    if (normalized.problem?.code === "SERVICE_RECORD_WRITE_TARGET_CHANGED") {
                        setMutationError(cause, { endDateGuardSent: true });
                    } else if (!explainDroppedPriceSave(voucherPriceSaveKey, session)) {
                        setErrorAndScroll(normalized.message);
                    }
                    return false;
                } finally {
                    if (session === formSessionRef.current) setIsCheckingStartDate(false);
                }
                if (!canWriteInSession(session) || endDateDraftSignatureRef.current !== submittedDraftSignature) {
                    explainDroppedPriceSave(voucherPriceSaveKey, session);
                    return false;
                }
                if (stale && (answer.kind === "NONE" || answer.decisionKey === stale.decisionKey)) {
                    setMutationError(stale.cause, { endDateGuardSent: true });
                    return false;
                }
                if (answer.kind === "NONE") return true;
                setPendingDurationConfirmation(null);
                if (answer.kind === "TRIM" && hasTrimPricingEdits(formDataBaselineRef.current, pricedFormData, pricesManuallyEdited)) {
                    setPendingEndDateChange(null);
                    setErrorAndScroll("종료일을 앞당겨 회차가 줄어드는 저장에서는 금액·바우처 정보를 함께 바꿀 수 없어요. 금액·바우처 변경을 먼저 저장한 뒤 종료일을 바꿔 주세요.");
                } else if (answer.kind === "REFUSED" && !answer.preview) {
                    if (answer.refusal?.code === "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION") {
                        setEndDateServerError(answer.refusal.title);
                        focusField("endDate");
                    } else if (answer.refusal) setErrorAndScroll(`${answer.refusal.title}. ${answer.refusal.detail}`);
                    else setErrorAndScroll(normalizeApiError(null, { operation: "read" }).message);
                } else {
                    setPendingEndDateChange({
                        endDate: normalizedEndDate, answer, draftSignature: submittedDraftSignature, voucherPriceSaveKey,
                    });
                }
                return false;
            };
            if (needsEndDatePreview && !endDateChange && !(await requestEndDatePreview(client.id))) return;

            const hasDurationMismatch = !endDateChange && writesServicePeriod
                && businessDays !== null
                && Number.isSafeInteger(formData.duration)
                && (formData.duration ?? 0) > 0
                && formData.duration !== businessDays;
            // A new mismatch needs confirmation bound to the exact dates and duration.
            const periodKey = JSON.stringify([normalizedStartDate, normalizedEndDate, formData.duration]);
            const confirmedDurationMismatch = hasDurationMismatch && confirmedPeriod === periodKey;
            if (hasDurationMismatch && !confirmedDurationMismatch &&
                !matchesStoredServiceDayCount(fresh.calendar, isEditMode && client ? baseline : null, formData.duration, businessDays)) {
                setPendingDurationConfirmation(periodKey);
                return;
            }
            const durationConfirmation = hasDurationMismatch
                ? { allowBusinessDayMismatch: true }
                : {};
            setPendingDurationConfirmation(null);
            setPendingEndDateChange(null);

            if (isEditMode && client) {
                // A completed contract or service-record document can no longer change, so saving one
                // of its fields leaves the client and that document disagreeing. Ask first, bound to
                // these exact values. The service record carries only contract fields, so when both
                // documents are completed a save that touches the service record asks once, showing
                // both lists.
                const sessionCut = confirmedPreview?.sessionCut;
                const contractBefore = sessionCut ? {
                    ...baseline,
                    duration: sessionCut.duration.before,
                    fullPrice: sessionCut.fullPrice.before,
                    grant: sessionCut.grant.before,
                    actualPrice: sessionCut.actualPrice.before,
                } : baseline;
                const contractAfter = sessionCut ? {
                    ...pricedFormData,
                    duration: sessionCut.duration.after,
                    fullPrice: sessionCut.fullPrice.after,
                    grant: sessionCut.grant.after,
                    actualPrice: sessionCut.actualPrice.after,
                } : pricedFormData;
                const contractInfoChanges = isContractLocked(client.documentStatus)
                    ? getContractInfoChanges(contractBefore, contractAfter)
                    : [];
                const contractInfoChangeKey = getContractInfoChangeKey(contractInfoChanges);
                const recordDocumentChanges = client.serviceRecordCompleted === true
                    ? getServiceRecordDocumentChanges(baseline, pricedFormData)
                    : [];
                const recordDocumentChangeKey = getContractInfoChangeKey(recordDocumentChanges);
                const asksRecordDocument = recordDocumentChanges.length > 0
                    && confirmedRecordDocumentChangeKey !== recordDocumentChangeKey;
                if (contractInfoChanges.length > 0 && confirmedContractInfoChangeKey !== contractInfoChangeKey) {
                    setPendingContractInfoChange({
                        confirmedPeriod,
                        confirmedEndDateChange,
                        key: contractInfoChangeKey,
                        rows: contractInfoChanges,
                        recordDocument: asksRecordDocument
                            ? { key: recordDocumentChangeKey, rows: recordDocumentChanges }
                            : undefined,
                    });
                    return;
                }
                setPendingContractInfoChange(null);
                if (asksRecordDocument) {
                    setPendingRecordDocumentChange({
                        confirmedPeriod,
                        confirmedEndDateChange,
                        contractInfoChangeKey: confirmedContractInfoChangeKey,
                        key: recordDocumentChangeKey,
                    });
                    return;
                }
                setPendingRecordDocumentChange(null);
                const otherConfirmationShown = confirmedDurationMismatch
                    || contractInfoChanges.length > 0 || recordDocumentChanges.length > 0;
                // Send only what the user changed since the form was opened. The backend moves the
                // end date by itself (a delayed session extends it), so a full snapshot would roll
                // that back. A save that touches the service period carries the end date this form
                // was opened with, and the backend refuses it if the end date moved since.
                const updateDto = buildClientUpdatePayload({
                    baseline,
                    current: pricedFormData,
                    allowBusinessDayMismatch: hasDurationMismatch,
                    allocation: allocation && allocationVersion ? {
                        ...allocation,
                        expectedAllocationVersion: allocationVersion,
                        ...(legacyRecordBinding ? { legacyRecordBinding } : {}),
                    } : undefined,
                });
                // Send the new year's three amounts together, even when an individual amount matches.
                if (repricedVoucherPrices) Object.assign(updateDto, repricedVoucherPrices);
                if (endDateChange) updateDto.endDateChange = endDateChange;
                if (isCut || endDateChange?.kind === "TRIM") {
                    delete updateDto.fullPrice;
                    delete updateDto.grant;
                    delete updateDto.actualPrice;
                }
                endDateGuardSent = updateDto.expectedEndDate !== undefined;
                if (updateDto.providers !== undefined && client.bookingConfirmedAt &&
                    updateDto.startDate !== undefined && updateDto.startDate !== normalizeDateForDisplayState(client.startDate)) {
                    // Read the existing case before the combined write so confirmation can be included
                    // in its first PATCH. The PATCH still rechecks the decision under the server lock.
                    setIsCheckingStartDate(true);
                    const overview = await serviceRecordsApi.getClientOverview(client.id)
                        .then(({ data }) => ({ ok: true as const, record: data.record }),
                            (cause: unknown) => ({ ok: getErrorResponseStatus(cause) === 404, record: null }))
                        .finally(() => { if (session === formSessionRef.current) setIsCheckingStartDate(false); });
                    if (!canWriteInSession(session)) {
                        explainDroppedPriceSave(voucherPriceSaveKey, session);
                        return;
                    }
                    if (!overview.ok) {
                        if (!explainDroppedPriceSave(voucherPriceSaveKey, session)) {
                            setErrorAndScroll(babyCopy("read-case-failed"));
                        }
                        return;
                    }
                    const { record } = overview;
                    if (record && Array.isArray(record.sessions) && (record.startDate ?? "") !== (updateDto.startDate ?? "")) {
                        const finalized = client.serviceRecordFinalized === true
                            || FINALIZED_SERVICE_RECORD_STATUSES.has(record.status);
                        const lock: StartDateLock = {
                            serviceStarted: Boolean(record.startDate && isoDateInKorea() >= record.startDate),
                            recordedSessionCount: record.sessions.length,
                            ...(finalized ? { finalized: true as const } : {}),
                        };
                        const step = getStartDateChangeStep(lock, normalizeDateForDisplayState(client.endDate), { otherConfirmationShown });
                        if (step) {
                            setPendingStartDateChange({ id: client.id, dto: updateDto, voucherPriceSaveKey, firstAllocationKey: firstAllocationSaveKey, lock, step });
                            return;
                        }
                        if (lock.serviceStarted) {
                            // The server still needs the started mode when there is no question to show.
                            await retryStartDateChangeCore(client.id, updateDto, "CONFIRM_STARTED", session, firstAllocationSaveKey, voucherPriceSaveKey);
                            return;
                        }
                    }
                }
                if (firstAllocationSaveKey !== null &&
                    (!(await recheckFirstAllocation(firstAllocationSaveKey, session)) ||
                        !isFirstAllocationSaveCurrent(firstAllocationSaveKey, session))) {
                    explainDroppedPriceSave(voucherPriceSaveKey, session);
                    return;
                }
                if (!isVoucherPriceSaveCurrent(voucherPriceSaveKey)) {
                    explainDroppedPriceSave(voucherPriceSaveKey, session);
                    return;
                }
                let updatedClient: Client;
                try {
                    updatedClient = await updateClient.mutateAsync({ id: client.id, dto: updateDto });
                } catch (cause: unknown) {
                    if (!isCurrentSession(session)) return;
                    if (endDateChange && normalizeApiError(cause).problem?.code === "CLIENT_END_DATE_CHANGE_STALE") {
                        await requestEndDatePreview(client.id, { cause, decisionKey: endDateChange.decisionKey });
                        return;
                    }
                    const lock = optsOut ? null : getStartDateLock(cause);
                    if (!lock) {
                        const rejectedBindingDraft = updateDto.legacyRecordBinding && legacyOptOutDraft && firstAllocationSaveKey !== null &&
                            isFirstAllocationSaveCurrent(firstAllocationSaveKey, session) &&
                            legacyOptOutDraft === legacyOptOutDraftRef.current ? legacyOptOutDraft : undefined;
                        setMutationError(cause, { endDateGuardSent, allocation, rejectedBindingDraft });
                        return;
                    }
                    const step = getStartDateChangeStep(lock, normalizeDateForDisplayState(client.endDate), { otherConfirmationShown });
                    if (step === null) {
                        await retryStartDateChangeCore(client.id, updateDto, "CONFIRM_STARTED", session, firstAllocationSaveKey, voucherPriceSaveKey);
                        return;
                    }
                    setPendingStartDateChange({ id: client.id, dto: updateDto, voucherPriceSaveKey, firstAllocationKey: firstAllocationSaveKey, lock, step });
                    return;
                }
                if (!isCurrentSession(session)) return;
                onSuccess?.(updatedClient);
            } else {
                const createDto: CreateClientDto = {
                    name: formData.name,
                    birthday: formData.birthday || null,
                    dueDate: normalizedDueDate || null,
                    birthDate: normalizedBirthDate || null,
                    address: formData.address || null,
                    phone: formData.phone || null,
                    ...(allocation ?? {
                        primaryEmployeeId: formData.primaryEmployeeId,
                        secondaryEmployeeId: formData.secondaryEmployeeId,
                    }),
                    type: formData.voucherClient ? formData.type || null : null,
                    duration: formData.duration || null,
                    ...durationConfirmation,
                    fullPrice: pricedFormData.fullPrice || null,
                    grant: formData.voucherClient ? pricedFormData.grant || null : "0",
                    actualPrice: formData.voucherClient ? pricedFormData.actualPrice || null : pricedFormData.fullPrice || null,
                    startDate: normalizedStartDate || null,
                    endDate: normalizedEndDate || null,
                    ...(formData.copaymentReceivedDate && { copaymentReceivedDate: formData.copaymentReceivedDate }),
                    careCenter: formData.careCenter,
                    voucherClient: formData.voucherClient,
                    breastPump: formData.breastPump,
                    allowSaturdayService: formData.allowSaturdayService ?? false,
                    allowSundayService: formData.allowSundayService ?? false,
                    allowHolidayService: formData.allowHolidayService ?? false,
                    serviceStatus: formData.serviceStatus || "pre_booking",
                    applyMessageAutomation: formData.applyMessageAutomation,
                    smsAutomationEnabled: formData.applyMessageAutomation,
                    areaId: formData.areaId || null,
                };
                const { branchId, userId } = session;
                const newClient = await createClient.mutateAsync(session.selectedBranchId === null
                    ? { dto: createDto, registrationScope: { branchId, userId } }
                    : createDto);
                if (!isCurrentSession(session)) return;
                onSuccess?.(newClient);
            }
            onClose();
            onDirtyChange?.(false);
        } catch (error: unknown) {
            if (isCurrentSession(session)) setMutationError(error, { endDateGuardSent, allocation });
        } finally {
            if (optsOut) setLegacyRecordOptOut((current) => current?.draft === legacyOptOutDraft ? null : current);
            if (session === formSessionRef.current && firstAllocationSaveKey !== null) setIsSavingFirstAllocation(false);
            submissionInFlightRef.current = false;
        }
    };

    const retryStartDateChangeCore = async (
        id: number,
        rememberedDto: UpdateClientDto,
        startDateChangeMode: StartDateChangeMode,
        session: typeof formSessionRef.current,
        firstAllocationKey: string | null,
        expectedVoucherPriceSaveKey: string | null,
    ) => {
        if (!canWriteInSession(session)) {
            explainDroppedPriceSave(expectedVoucherPriceSaveKey, session);
            return;
        }
        if (firstAllocationKey !== null &&
            (!(await recheckFirstAllocation(firstAllocationKey, session)) ||
                !isFirstAllocationSaveCurrent(firstAllocationKey, session))) {
            if (isCurrentSession(session)) setPendingStartDateChange(null);
            explainDroppedPriceSave(expectedVoucherPriceSaveKey, session);
            return;
        }
        if (!isVoucherPriceSaveCurrent(expectedVoucherPriceSaveKey)) {
            if (isCurrentSession(session)) setPendingStartDateChange(null);
            explainDroppedPriceSave(expectedVoucherPriceSaveKey, session);
            return;
        }
        const { startDateDto, employeeDto } = splitEmployeeChangeFromStartDateChange(rememberedDto);
        try {
            let updatedClient = await updateClient.mutateAsync({
                id,
                dto: { ...startDateDto, startDateChangeMode },
            });
            if (!isCurrentSession(session)) return;
            if (employeeDto) {
                if (!canWriteInSession(session)) return;
                try {
                    updatedClient = await updateClient.mutateAsync({ id, dto: employeeDto });
                    if (!isCurrentSession(session)) return;
                } catch (cause: unknown) {
                    if (!isCurrentSession(session)) return;
                    setPendingStartDateChange(null);
                    const normalized = normalizeApiError(cause, {
                        locale: locale === "en" ? "en-US" : "ko-KR",
                        operation: "mutation",
                    });
                    if (normalized.outcome === "UNKNOWN" && !isUnstructuredLegacyClientError(cause, normalized)) {
                        setMutationError(cause);
                        return;
                    }
                    setError({
                        message: t(locale, "clients.form.error-employee-after-start-date"),
                        fieldErrors: [],
                        requestId: normalized.problem?.requestId,
                        outcome: isUnstructuredLegacyClientError(cause, normalized) ? undefined : normalized.outcome,
                    });
                    return;
                }
            }
            setPendingStartDateChange(null);
            onSuccess?.(updatedClient);
            onClose();
            onDirtyChange?.(false);
        } catch (cause: unknown) {
            if (!isCurrentSession(session)) return;
            setPendingStartDateChange(null);
            setMutationError(cause, {
                endDateGuardSent: rememberedDto.expectedEndDate !== undefined,
                allocation: rememberedDto.providers !== undefined ? rememberedDto : undefined,
            });
        }
    };

    const retryStartDateChange = async (startDateChangeMode: StartDateChangeMode) => {
        const session = formSessionRef.current;
        if (!session.open || !pendingStartDateChange || submissionInFlightRef.current || isVoucherPriceBlockingSave) return;
        submissionInFlightRef.current = true;
        if (pendingStartDateChange.firstAllocationKey !== null) setIsSavingFirstAllocation(true);
        try {
            await retryStartDateChangeCore(
                pendingStartDateChange.id, pendingStartDateChange.dto, startDateChangeMode, session,
                pendingStartDateChange.firstAllocationKey,
                pendingStartDateChange.voucherPriceSaveKey,
            );
        } finally {
            if (session === formSessionRef.current && pendingStartDateChange.firstAllocationKey !== null) setIsSavingFirstAllocation(false);
            submissionInFlightRef.current = false;
        }
    };

    const isSubmitting = createClient.isPending || updateClient.isPending || isCheckingStartDate || isSavingFirstAllocation;

    const requiredFieldProgressText = `필수 항목 4개 중 ${
        [
            Boolean(formData.name.trim()),
            isValidBirthdayIsoDate(formData.birthday ?? ""),
            Boolean(formData.address?.trim()),
            Boolean(formData.phone?.trim()),
        ].filter(Boolean).length
    }개 입력됨`;
    const isUnknownOutcome = error?.outcome === "UNKNOWN";
    const isSaveConfirmationBlocked = isSubmitting || isUnknownOutcome || isVoucherPriceBlockingSave;
    // A field problem never disables the panel buttons: pressing one reveals the
    // message on every problem field. Only work in flight, an unknown outcome, a
    // stale edit form or a phone check that has not finished block them.
    const isAwaitingEditInit = Boolean(isEditMode && client && initializedEditClientId !== client.id);
    const isBranchBlockingSubmit = branchChanged || !activeBranchId || authBranchId !== activeBranchId || !auth?.data?.id
        || !authReady;
    const isPanelActionBlocked = isSubmitting
        || isUnknownOutcome
        || isAwaitingEditInit
        || (!isLegacyNoopEdit && isPhoneCheckBlockingSubmit);
    // 달력은 마지막 단계의 저장 버튼만 막아요. 다음 단계로 가는 것은 달력과 무관해요.
    const isSaveBlocked = isSubmitting || isUnknownOutcome || pendingTermination !== null || isVoucherPriceBlockingSave
        || isCalendarBlockingSubmit || isBranchBlockingSubmit
        || (!isRequestingTermination && !isLegacyNoopEdit && isPhoneCheckBlockingSubmit);
    const calendarLoadNotice = isCalendarReady && !isEndDateUnsupported && !calendarRefreshFailed ? null : (
        <CalendarLoadNotice
            indicator="spinner"
            error={calendarError ?? (calendarRefreshFailed ? "load-failed" : isEndDateUnsupported ? "unsupported-year" : null)}
            onRetry={() => { setCalendarRefreshFailed(false); retryCalendar(); }}
            loading={!isCalendarReady && !calendarError}
            dataComponent={`${base}_calendar-load-notice`}
        />
    );

    const handleNextStep = () => {
        if (!isLegacyNoopEdit) {
            const stepFields = CLIENT_INPUT_FIELDS.filter((field) => clientFieldStep(field) === activeStep);
            const firstProblemField = getFirstProblemField(stepFields);
            if (firstProblemField) {
                fields.setSubmitted(true);
                focusField(firstProblemField);
                return;
            }
            if (allocationProblem && clientFieldStep(allocationProblem.field) === activeStep) {
                setAllocationValidated(true);
                focusField(allocationProblem.field);
                return;
            }
            if (activeStep === PROVIDER_STEP && firstAllocationNeedsAttention) {
                focusField("legacy-record-baby");
                return;
            }
        }
        handleStepChange(activeStep + 1);
    };

    const handleDialogClose = () => {
        if (onBeforeClose && !onBeforeClose()) {
            return;
        }

        setPendingDurationConfirmation(null);
        setPendingContractInfoChange(null);
        setPendingRecordDocumentChange(null);
        setPendingEndDateChange(null);
        setPendingStartDateChange(null);
        setPendingTermination(null);
        setPendingBabyRetirement(null);
        if (searchParams.get("openClientForm") === "1") {
            router.replace("/clients");
        }

        onDirtyChange?.(false);
        onClose();
    };

    const formTitle = isEditMode
        ? t(locale, "clients.form.edit-title")
        : t(locale, "clients.form.add-title");
    const dialogFormActions = (
        <div className="ml-auto flex w-full flex-col-reverse gap-2 sm:w-[300px] sm:flex-row sm:justify-end">
            <Button
                variant="neutral"
                size="sm"
                onClick={handleDialogClose}
                disabled={isSubmitting}
                data-component={`${base}_cancel`}
                className="w-full sm:flex-1"
            >
                {t(locale, "common.cancel")}
            </Button>
            <Button
                variant="positive"
                size="sm"
                onClick={() => void handleSubmit()}
                disabled={isSaveBlocked}
                loading={isSubmitting}
                loadingLabel={isEditMode ? "저장 중" : "등록 중"}
                data-component={`${base}_submit`}
                className="w-full sm:flex-1"
            >
                {isEditMode ? (
                    t(locale, "common.save")
                ) : (
                    t(locale, "common.create")
                )}
            </Button>
        </div>
    );
    const panelFormActions = (
        <div className="flex w-full flex-wrap items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))]">
            <span className={DETAIL_PANEL_FOOTER_PROGRESS_CLASS_NAME}>{requiredFieldProgressText}</span>
            <div className={DETAIL_PANEL_FOOTER_ACTIONS_CLASS_NAME}>
                {activeStep === 0 && (
                    <Button
                        variant="neutral"
                        size="sm"
                        onClick={handleDialogClose}
                        disabled={isSubmitting}
                        className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
                    >
                        {t(locale, "common.cancel")}
                    </Button>
                )}
                {activeStep > 0 && (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleStepChange(activeStep - 1)}
                        disabled={isSubmitting}
                        data-component={`${base}_prev`}
                        className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
                    >
                        이전
                    </Button>
                )}
                {activeStep < CLIENT_FORM_LAST_STEP_INDEX ? (
                    <Button
                        type="button"
                        size="sm"
                        onClick={handleNextStep}
                        disabled={isPanelActionBlocked}
                        data-component={`${base}_next`}
                        className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
                    >
                        다음
                    </Button>
                ) : (
                    <Button
                        type="button"
                        size="sm"
                        onClick={() => void handleSubmit()}
                        disabled={isSaveBlocked || isAwaitingEditInit}
                        loading={isSubmitting}
                        loadingLabel={isEditMode ? "저장 중" : "등록 중"}
                        data-component={`${base}_submit`}
                        className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
                    >
                        {isEditMode ? (
                            t(locale, "common.save")
                        ) : (
                            t(locale, "common.create")
                        )}
                    </Button>
                )}
            </div>
        </div>
    );

    const basicInfoSection = (
        <ClientDialogSection
            dataComponent={`${base}_section-basic`}
            title={t(locale, "clients.form.section-basic")}
            description="고객의 프로필과 연락처를 먼저 입력해 주세요."
        >
            <FormGrid data-component={`${base}_basic-grid`}>
                <FormField
                    data-component={`${base}_basic-grid_field-name`}
                    htmlFor="name"
                    label={t(locale, "clients.form.name")}
                    required
                    labelAccessory={renderFieldMessage("name", `${base}_basic-grid_field-name_helper`)}
                >
                    <FormTextInput
                        ref={nameInputRef}
                        id="name"
                        placeholder="홍길동"
                        value={formData.name}
                        onChange={(e) => handleInputChange("name", e.target.value)}
                        {...getInputFieldProps("name")}
                    />
                </FormField>

                <FormField
                    data-component={`${base}_basic-grid_field-birthday`}
                    htmlFor="birthday"
                    label={t(locale, "clients.form.birthday")}
                    required
                    labelAccessory={renderFieldMessage("birthday", `${base}_basic-grid_field-birthday_helper`)}
                >
                    <FormTextInput
                        ref={birthdayInputRef}
                        id="birthday"
                        placeholder="1958-03-03"
                        inputMode="numeric"
                        value={formData.birthday ?? ""}
                        onChange={(e) => handleInputChange("birthday", formatIsoDateInput(e.target.value))}
                        maxLength={10}
                        {...getInputFieldProps("birthday")}
                    />
                </FormField>

                <FormField
                    data-component={`${base}_basic-grid_field-due-date`}
                    htmlFor="dueDate"
                    label={t(locale, "clients.form.due-date")}
                    labelAccessory={renderFieldMessage("dueDate", `${base}_basic-grid_field-due-date_helper`)}
                >
                    <FormTextInput
                        ref={dueDateInputRef}
                        id="dueDate"
                        type="text"
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="2026-11-20"
                        value={formData.dueDate || ""}
                        onChange={(e) => handleInputChange("dueDate", formatIsoDateInput(e.target.value))}
                        {...getInputFieldProps("dueDate")}
                    />
                </FormField>

                <FormField
                    data-component={`${base}_basic-grid_field-birth-date`}
                    htmlFor="birthDate"
                    label={t(locale, "clients.form.birth-date")}
                    labelAccessory={renderFieldMessage("birthDate", `${base}_basic-grid_field-birth-date_helper`)}
                >
                    <FormTextInput
                        ref={birthDateInputRef}
                        id="birthDate"
                        type="text"
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="2026-11-20"
                        value={formData.birthDate || ""}
                        onChange={(e) => handleInputChange("birthDate", formatIsoDateInput(e.target.value))}
                        {...getInputFieldProps("birthDate")}
                    />
                </FormField>

                <FormField
                    data-component={`${base}_basic-grid_field-phone`}
                    htmlFor="phone"
                    label={t(locale, "clients.form.phone")}
                    required
                    labelAccessory={renderFieldMessage("phone", `${base}_basic-grid_field-phone_helper`)}
                >
                    <FormTextInput
                        ref={phoneInputRef}
                        id="phone"
                        type="tel"
                        inputMode="numeric"
                        placeholder="010-1234-5678"
                        value={formData.phone ?? ""}
                        onChange={(e) => {
                            handleInputChange("phone", formatKoreanPhoneNumber(e.target.value));
                            clearFormError();
                        }}
                        maxLength={20}
                        {...getInputFieldProps("phone")}
                    />
                </FormField>

                <FormField
                    data-component={`${base}_basic-grid_field-area`}
                    htmlFor="clients-form-area"
                    label="관할 지역"
                    labelAccessory={renderSlotMessage(areaFieldMessage, areaMessageId, `${base}_basic-grid_field-area_helper`)}
                >
                    <div className="relative">
                        <FormNativeSelect
                            id="clients-form-area"
                            aria-describedby={areaMessageId}
                            value={formData.areaId ?? ""}
                            options={isAvailableClientAreasLoading ? [{ value: "", label: "" }, ...areaOptions] : areaOptions}
                            placeholder={isAvailableClientAreasLoading ? "" : "관할 지역 선택"}
                            onValueChange={(value) => handleChange("areaId", value || null)}
                            disabled={isAvailableClientAreasLoading}
                            wrapDataComponent={`${base}_basic-grid_field-area_select-wrap`}
                            selectDataComponent={`${base}_basic-grid_field-area_select`}
                            iconDataComponent={`${base}_basic-grid_field-area_select-icon`}
                        />
                        {isAvailableClientAreasLoading && (
                            <LoadingState inline size="sm" label="지역을 불러오는 중" data-component={`${base}_basic-grid_field-area_loading`} className="absolute right-10 top-1/2 -translate-y-1/2" />
                        )}
                    </div>
                </FormField>

                <FormField
                    data-component={`${base}_basic-grid_field-address`}
                    htmlFor="address"
                    label={t(locale, "clients.form.address")}
                    required
                    className="sm:col-span-2"
                    labelAccessory={renderFieldMessage("address", `${base}_basic-grid_field-address_helper`)}
                >
                    <FormTextInput
                        ref={addressInputRef}
                        id="address"
                        placeholder="인천광역시 서구"
                        value={formData.address ?? ""}
                        onChange={(e) => handleInputChange("address", e.target.value)}
                        {...getInputFieldProps("address")}
                    />
                </FormField>
            </FormGrid>
        </ClientDialogSection>
    );

    const employeeSection = (
        <ClientDialogSection
            dataComponent={`${base}_section-employee`}
            title={t(locale, "clients.form.section-employee")}
            description="서비스를 담당할 제공인력을 배정해 주세요."
        >
            <FormGrid data-component={`${base}_section-employee_employee-grid`}>
                {renderProviderFields(`${base}_section-employee_employee-grid`)}
            </FormGrid>
        </ClientDialogSection>
    );

    const voucherInfoSections = (
        <>
            <ClientDialogSection
                dataComponent={`${base}_section-service`}
                title={t(locale, "clients.form.section-service")}
                description="선택 항목입니다. 상담 단계에서는 입력하지 않아도 됩니다."
            >
                <TogglePill
                    data-component={`${base}_field-voucher-client`}
                    className="justify-self-center"
                    disabled={areVoucherControlsLocked}
                    value={formData.voucherClient}
                    onValueChange={handleVoucherClientChange}
                    leftLabel={t(locale, "clients.form.voucher-client")}
                    rightLabel={t(locale, "clients.form.self-pay-client")}
                    ariaLabel={t(locale, "clients.form.customer-type")}
                />

                <FormGrid data-component={`${base}_service-grid`}>
                    {formData.voucherClient && (
                        <>
                            <FormField
                                data-component={`${base}_service-grid_field-voucher-year`}
                                htmlFor="clients-form-voucher-year"
                                label={t(locale, "clients.form.voucher-year")}
                                labelAccessory={allocationLabelAccessory("voucherIssuanceYear", `${base}_service-grid_field-voucher-year`)}
                            >
                                <ClientVoucherYearSelect
                                    id="clients-form-voucher-year"
                                    data-component={`${base}_service-grid_field-voucher-year_select-field`}
                                    disabled={areVoucherControlsLocked}
                                    {...allocationControlProps("voucherIssuanceYear")}
                                    years={voucherYearsData}
                                    isError={isVoucherYearsError}
                                    isRetrying={isVoucherYearsFetching}
                                    onRetry={() => void refetchVoucherYears()}
                                    resolvedYear={resolvedVoucherYear}
                                    confirmedYear={confirmedVoucherYear}
                                    placeholder={t(locale, "clients.form.voucher-year")}
                                    onValueChange={handleVoucherYearChange}
                                />
                            </FormField>

                            <FormField
                                data-component={`${base}_service-grid_field-voucher-type`}
                                htmlFor="clients-form-voucher-type"
                                label={t(locale, "clients.form.voucher-type")}
                                labelAccessory={allocationLabelAccessory("type", `${base}_service-grid_field-voucher-type`)}
                            >
                                <FormNativeSelect
                                    id="clients-form-voucher-type"
                                    disabled={areVoucherControlsLocked}
                                    {...allocationControlProps("type")}
                                    value={formData.type || ""}
                                    options={voucherTypeOptions}
                                    placeholder={t(locale, "clients.form.voucher-type")}
                                    onValueChange={handleTypeChange}
                                    wrapDataComponent={`${base}_service-grid_field-voucher-type_select-wrap`}
                                    selectDataComponent={`${base}_service-grid_field-voucher-type_select`}
                                    iconDataComponent={`${base}_service-grid_field-voucher-type_select-icon`}
                                />
                            </FormField>
                            {renderPrenatalFields(`${base}_service-grid`)}
                        </>
                    )}

                    <FormField
                        data-component={`${base}_service-grid_field-duration`}
                        htmlFor="clients-form-duration"
                        label={t(locale, "clients.form.duration")}
                        labelAccessory={renderSlotMessage(durationFieldMessage, durationMessageId, `${base}_service-grid_field-duration_helper`)}
                    >
                        <div className="relative">
                            <FormNativeSelect
                                id="clients-form-duration"
                                aria-describedby={durationDescribedBy}
                                aria-invalid={durationFieldMessage ? true : undefined}
                                value={formData.duration?.toString() || ""}
                                options={durationOptions}
                                placeholder={t(locale, "clients.form.duration")}
                                onValueChange={handleDurationChange}
                                disabled={(formData.voucherClient
                                    ? !formData.type || isPriceLoading
                                    : isOutOfPocketPriceLoading || isOutOfPocketPriceError) || isCut}
                                wrapDataComponent={`${base}_service-grid_field-duration_select-wrap`}
                                selectDataComponent={`${base}_service-grid_field-duration_select`}
                                iconDataComponent={`${base}_service-grid_field-duration_select-icon`}
                            />
                            {(formData.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading) && (
                                <div className="absolute right-10 top-1/2 -translate-y-1/2">
                                    <LoadingState inline size="sm" label="요금 정보를 불러오는 중" data-component={`${base}_service-grid_field-duration_loading`} />
                                </div>
                            )}
                        </div>
                        {renderCutDurationMessage(`${base}_service-grid_field-duration_cut-helper`)}
                    </FormField>
                </FormGrid>
            </ClientDialogSection>

            <ClientDialogSection
                dataComponent={`${base}_section-pricing`}
                title={t(locale, "clients.form.section-pricing")}
                description={formData.voucherClient
                    ? "서비스 금액과 지원 금액을 확인하고 조정해 주세요."
                    : "기간별 총 서비스 금액을 확인하고 조정해 주세요."}
            >
                <FormGrid
                    data-component={`${base}_pricing-grid`}
                    className={formData.voucherClient ? "lg:grid-cols-3" : undefined}
                >
                    <FormField
                        data-component={`${base}_pricing-grid_field-full-price`}
                        htmlFor="fullPrice"
                        label={t(locale, "clients.form.full-price")}
                    >
                        <FormTextInputWithSuffix
                            data-component={`${base}_pricing-grid_field-full-price_amount`}
                            id="fullPrice"
                            value={arePriceInputsBlank ? "" : formatPrice(pricedFormData.fullPrice || "")}
                            onChange={(e) => handlePriceChange("fullPrice", e.target.value.replace(/,/g, ""))}
                            disabled={arePriceInputsLocked || isCut}
                            suffix="원"
                        />
                    </FormField>

                    {formData.voucherClient && <FormField
                        data-component={`${base}_pricing-grid_field-grant`}
                        htmlFor="grant"
                        label={t(locale, "clients.form.grant")}
                    >
                        <FormTextInputWithSuffix
                            data-component={`${base}_pricing-grid_field-grant_amount`}
                            id="grant"
                            value={arePriceInputsBlank ? "" : formatPrice(pricedFormData.grant || "")}
                            onChange={(e) => handlePriceChange("grant", e.target.value.replace(/,/g, ""))}
                            disabled={arePriceInputsLocked || isCut}
                            suffix="원"
                        />
                    </FormField>}

                    {formData.voucherClient && <FormField
                        data-component={`${base}_pricing-grid_field-actual-price`}
                        htmlFor="actualPrice"
                        label={t(locale, "clients.form.actual-price")}
                    >
                        <FormTextInputWithSuffix
                            data-component={`${base}_pricing-grid_field-actual-price_amount`}
                            id="actualPrice"
                            value={arePriceInputsBlank ? "" : formatPrice(pricedFormData.actualPrice || "")}
                            onChange={(e) => handlePriceChange("actualPrice", e.target.value.replace(/,/g, ""))}
                            disabled={arePriceInputsLocked || isCut}
                            suffix="원"
                        />
                    </FormField>}
                </FormGrid>
            </ClientDialogSection>
        </>
    );

    const contractInfoSections = (
        <>
            <ClientDialogSection
                dataComponent={`${base}_section-contract`}
                title={t(locale, "clients.form.section-contract")}
                description="선택 항목입니다. 예약이 확정되면 서비스 일정을 입력해 주세요."
            >
                <FormGrid data-component={`${base}_contract-grid`} className="lg:grid-cols-3">
                    <div>
                        <FormField
                            data-component={`${base}_contract-grid_field-contract-status`}
                            htmlFor="clients-form-contract-status"
                            label={t(locale, "clients.form.contract-status")}
                            labelAccessory={renderSlotMessage(serviceStatusMessage, serviceStatusMessageId, `${base}_contract-grid_field-contract-status_error`)}
                        >
                            <FormNativeSelect
                                id="clients-form-contract-status"
                                value={formData.serviceStatus || "pre_booking"}
                                options={serviceStatusOptions}
                                aria-invalid={Boolean(serviceStatusMessage) || showMixedTerminationError || undefined}
                                aria-describedby={serviceStatusDescribedBy}
                                onValueChange={(value) => handleChange("serviceStatus", value)}
                                wrapDataComponent={`${base}_contract-grid_field-contract-status_select-wrap`}
                                selectDataComponent={`${base}_contract-grid_field-contract-status_select`}
                                iconDataComponent={`${base}_contract-grid_field-contract-status_select-icon`}
                            />
                            {renderMixedTerminationMessage(`${base}_contract-grid_field-contract-status_mixed-termination-error`)}
                        </FormField>
                        {isBookingUnconfirmed ? (
                            <FormHelperText id={serviceStatusGuidanceId} data-component={`${base}_contract-grid_booking-guidance`}>
                                {BOOKING_STATUS_GUIDANCE}
                            </FormHelperText>
                        ) : null}
                    </div>

                    <FormField
                        data-component={`${base}_contract-grid_field-start-date`}
                        htmlFor="startDate"
                        label={t(locale, "clients.form.start-date")}
                        labelAccessory={renderFieldMessage("startDate", `${base}_contract-grid_field-start-date_helper`)}
                    >
                        <FormTextInput
                            ref={startDateInputRef}
                            id="startDate"
                            type="text"
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="2026-12-01"
                            value={formData.startDate || ""}
                            onChange={(e) => handleInputChange("startDate", formatIsoDateInput(e.target.value))}
                            {...getInputFieldProps("startDate")}
                        />
                    </FormField>

                    <FormField
                        data-component={`${base}_contract-grid_field-end-date`}
                        htmlFor="endDate"
                        label={t(locale, "clients.form.end-date")}
                        labelAccessory={renderFieldMessage("endDate", `${base}_contract-grid_field-end-date_helper`)}
                    >
                        <FormTextInput
                            ref={endDateInputRef}
                            id="endDate"
                            type="text"
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="2026-12-19"
                            value={formData.endDate || ""}
                            onChange={(e) => handleInputChange("endDate", formatIsoDateInput(e.target.value))}
                            {...getInputFieldProps("endDate")}
                        />
                        {renderFieldMessage("endDate", `${base}_contract-grid_field-end-date_helper`, "underneath")}
                    </FormField>
                    <FormField
                        data-component={`${base}_contract-grid_field-copayment-received-date`}
                        htmlFor={`${formId}-copaymentReceivedDate`}
                        label={t(locale, "clients.form.copayment-received-date")}
                    >
                        <FormTextInput
                            data-component={`${base}_contract-grid_field-copayment-received-date_input`}
                            id={`${formId}-copaymentReceivedDate`}
                            type="text"
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="2026-12-05"
                            value={formData.copaymentReceivedDate ?? ""}
                            onChange={(event) => handleInputChange("copaymentReceivedDate", formatIsoDateInput(event.target.value))}
                            {...getInputFieldProps("copaymentReceivedDate")}
                        />
                        {renderFieldMessage("copaymentReceivedDate", `${base}_contract-grid_field-copayment-received-date_helper`, "underneath")}
                    </FormField>
                    {calendarLoadNotice ? <div className="lg:col-span-3">{calendarLoadNotice}</div> : null}
                </FormGrid>
            </ClientDialogSection>

            <ClientDialogSection
                dataComponent={`${base}_section-flags`}
                title={t(locale, "clients.form.section-flags")}
                description="추가 서비스 옵션을 설정해 주세요."
            >
                <div className={cn(
                    "grid gap-[calc(12px*var(--glint-ui-scale,1))]",
                    "lg:grid-cols-3",
                )}>
                    <FormSwitchRow
                        data-component={`${base}_field-care-center`}
                        size="control"
                        title={t(locale, "clients.form.care-center")}
                        checked={formData.careCenter === true}
                        onToggle={() => handleChange("careCenter", !formData.careCenter)}
                        buttonAriaLabel={t(locale, "clients.form.care-center")}
                    />
                    <FormSwitchRow
                        data-component={`${base}_field-breast-pump`}
                        size="control"
                        title={t(locale, "clients.form.breast-pump")}
                        checked={formData.breastPump}
                        onToggle={() => handleChange("breastPump", !formData.breastPump)}
                        buttonAriaLabel={t(locale, "clients.form.breast-pump")}
                    />
                    <FormSwitchRow
                        data-component={`${base}_section-flags-body_field-message-automation`}
                        size="control"
                        title={t(locale, "clients.form.message-automation")}
                        checked={smsAutomationChecked}
                        onToggle={toggleSmsAutomation}
                        buttonAriaLabel={t(locale, "clients.form.message-automation")}
                    />
                    <FormSwitchGroupRow
                        data-component={`${base}_field-service-days`}
                        size="control"
                        className="lg:col-span-3"
                        optionsClassName="lg:grid-cols-3"
                        title={t(locale, "clients.form.service-days")}
                        description={t(locale, "clients.form.service-days-helper")}
                        options={serviceDayOptions}
                    />
                </div>
            </ClientDialogSection>
        </>
    );

    const panelBasicInfoStep = (
        <>
            <FormField
                data-component={`${base}_name-input`}
                htmlFor="name"
                label={t(locale, "clients.form.name")}
                required
                labelAccessory={renderFieldMessage("name", `${base}_name-input_helper`)}
            >
                <FormTextInput
                    ref={nameInputRef}
                    id="name"
                    placeholder="홍길동"
                    value={formData.name}
                    onChange={(event) => handleInputChange("name", event.target.value)}
                    {...getInputFieldProps("name")}
                />
            </FormField>

            <FormField
                data-component={`${base}_birthday-input`}
                htmlFor="birthday"
                label={t(locale, "clients.form.birthday")}
                required
                labelAccessory={renderFieldMessage("birthday", `${base}_birthday-input_helper`)}
            >
                <FormTextInput
                    ref={birthdayInputRef}
                    id="birthday"
                    placeholder="1958-03-03"
                    inputMode="numeric"
                    value={formData.birthday ?? ""}
                    onChange={(event) => handleInputChange("birthday", formatIsoDateInput(event.target.value))}
                    maxLength={10}
                    {...getInputFieldProps("birthday")}
                />
            </FormField>

            <FormField
                data-component={`${base}_due-date-input`}
                htmlFor="dueDate"
                label={t(locale, "clients.form.due-date")}
                labelAccessory={renderFieldMessage("dueDate", `${base}_due-date-input_helper`)}
            >
                <FormTextInput
                    ref={dueDateInputRef}
                    id="dueDate"
                    placeholder="2026-11-20"
                    inputMode="numeric"
                    value={formData.dueDate || ""}
                    onChange={(event) => handleInputChange("dueDate", formatIsoDateInput(event.target.value))}
                    maxLength={10}
                    {...getInputFieldProps("dueDate")}
                />
            </FormField>

            <FormField
                data-component={`${base}_birth-date-input`}
                htmlFor="birthDate"
                label={t(locale, "clients.form.birth-date")}
                labelAccessory={renderFieldMessage("birthDate", `${base}_birth-date-input_helper`)}
            >
                <FormTextInput
                    ref={birthDateInputRef}
                    id="birthDate"
                    placeholder="2026-11-20"
                    inputMode="numeric"
                    value={formData.birthDate || ""}
                    onChange={(event) => handleInputChange("birthDate", formatIsoDateInput(event.target.value))}
                    maxLength={10}
                    {...getInputFieldProps("birthDate")}
                />
            </FormField>

            <FormField
                data-component={`${base}_phone-input`}
                htmlFor="phone"
                label={t(locale, "clients.form.phone")}
                required
                labelAccessory={renderFieldMessage("phone", `${base}_phone-input_helper`)}
            >
                <FormTextInput
                    ref={phoneInputRef}
                    id="phone"
                    type="tel"
                    inputMode="numeric"
                    placeholder="010-1234-5678"
                    value={formData.phone ?? ""}
                    onChange={(event) => {
                        handleInputChange("phone", formatKoreanPhoneNumber(event.target.value));
                        clearFormError();
                    }}
                    maxLength={20}
                    {...getInputFieldProps("phone")}
                />
            </FormField>

            <FormField
                data-component={`${base}_area-field`}
                htmlFor="clients-form-panel-area"
                label="관할 지역"
                labelAccessory={renderSlotMessage(areaFieldMessage, areaMessageId, `${base}_area-field_helper`)}
            >
                <div className="relative">
                    <FormNativeSelect
                        id="clients-form-panel-area"
                        aria-describedby={areaMessageId}
                        value={formData.areaId ?? ""}
                        options={isAvailableClientAreasLoading ? [{ value: "", label: "" }, ...areaOptions] : areaOptions}
                        placeholder={isAvailableClientAreasLoading ? "" : "관할 지역 선택"}
                        onValueChange={(value) => handleChange("areaId", value || null)}
                        disabled={isAvailableClientAreasLoading}
                        wrapDataComponent={`${base}_area-field_select-wrap`}
                        selectDataComponent={`${base}_area-field_select`}
                        iconDataComponent={`${base}_area-field_select-icon`}
                    />
                    {isAvailableClientAreasLoading && (
                        <LoadingState inline size="sm" label="지역을 불러오는 중" data-component={`${base}_area-field_loading`} className="absolute right-10 top-1/2 -translate-y-1/2" />
                    )}
                </div>
            </FormField>

            <FormField
                data-component={`${base}_address-input`}
                htmlFor="address"
                label={t(locale, "clients.form.address")}
                required
                className={PANEL_FULL_FIELD_CLASS_NAME}
                labelAccessory={renderFieldMessage("address", `${base}_address-input_helper`)}
            >
                <FormTextInput
                    ref={addressInputRef}
                    id="address"
                    placeholder="인천광역시 서구"
                    value={formData.address ?? ""}
                    onChange={(event) => handleInputChange("address", event.target.value)}
                    {...getInputFieldProps("address")}
                />
            </FormField>
        </>
    );

    const panelEmployeeStep = (
        <div data-component={`${base}_content_providers`} className="contents">
            {renderProviderFields(`${base}_content_providers`)}
        </div>
    );

    const panelVoucherInfoStep = (
        <>
            <div className={cn(PANEL_FULL_FIELD_CLASS_NAME, "flex justify-center")}>
                <TogglePill
                    data-component={`${base}_voucher-client-field`}
                    disabled={areVoucherControlsLocked}
                    value={formData.voucherClient}
                    onValueChange={handleVoucherClientChange}
                    leftLabel={t(locale, "clients.form.voucher-client")}
                    rightLabel={t(locale, "clients.form.self-pay-client")}
                    ariaLabel={t(locale, "clients.form.customer-type")}
                />
            </div>

            {formData.voucherClient && (
                <>
                    <FormField
                        data-component={`${base}_voucher-year-field`}
                        htmlFor="clients-form-panel-voucher-year"
                        label={t(locale, "clients.form.voucher-year")}
                        labelAccessory={allocationLabelAccessory("voucherIssuanceYear", `${base}_voucher-year-field`)}
                    >
                        <ClientVoucherYearSelect
                            id="clients-form-panel-voucher-year"
                            data-component={`${base}_voucher-year-field_select-field`}
                            disabled={areVoucherControlsLocked}
                            {...allocationControlProps("voucherIssuanceYear")}
                            years={voucherYearsData}
                            isError={isVoucherYearsError}
                            isRetrying={isVoucherYearsFetching}
                            onRetry={() => void refetchVoucherYears()}
                            resolvedYear={resolvedVoucherYear}
                            confirmedYear={confirmedVoucherYear}
                            placeholder={t(locale, "clients.form.voucher-year")}
                            onValueChange={handleVoucherYearChange}
                        />
                    </FormField>

                    <FormField
                        data-component={`${base}_voucher-type-field`}
                        htmlFor="clients-form-panel-voucher-type"
                        label={t(locale, "clients.form.voucher-type")}
                        labelAccessory={allocationLabelAccessory("type", `${base}_voucher-type-field`)}
                    >
                        <FormNativeSelect
                            id="clients-form-panel-voucher-type"
                            disabled={areVoucherControlsLocked}
                            {...allocationControlProps("type")}
                            value={formData.type || ""}
                            options={voucherTypeOptions}
                            placeholder={t(locale, "clients.form.voucher-type")}
                            onValueChange={handleTypeChange}
                            wrapDataComponent={`${base}_voucher-type-field_select-wrap`}
                            selectDataComponent={`${base}_voucher-type-field_select`}
                            iconDataComponent={`${base}_voucher-type-field_select-icon`}
                        />
                    </FormField>
                    {renderPrenatalFields(`${base}_content`)}
                </>
            )}

            <FormField
                data-component={`${base}_duration-field`}
                htmlFor="clients-form-panel-duration"
                label={t(locale, "clients.form.duration")}
                labelAccessory={renderSlotMessage(durationFieldMessage, durationMessageId, `${base}_duration-field_helper`)}
            >
                <div className="relative">
                    <FormNativeSelect
                        id="clients-form-panel-duration"
                        aria-describedby={durationDescribedBy}
                        aria-invalid={durationFieldMessage ? true : undefined}
                        value={formData.duration?.toString() || ""}
                        options={durationOptions}
                        placeholder={t(locale, "clients.form.duration")}
                        onValueChange={handleDurationChange}
                        disabled={(formData.voucherClient
                            ? !formData.type || isPriceLoading
                            : isOutOfPocketPriceLoading || isOutOfPocketPriceError) || isCut}
                        wrapDataComponent={`${base}_duration-field_select-wrap`}
                        selectDataComponent={`${base}_duration-field_select`}
                        iconDataComponent={`${base}_duration-field_select-icon`}
                    />
                    {(formData.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading) && (
                        <div className="absolute right-10 top-1/2 -translate-y-1/2">
                            <LoadingState inline size="sm" label="요금 정보를 불러오는 중" data-component={`${base}_duration-field_loading`} />
                        </div>
                    )}
                </div>
                {renderCutDurationMessage(`${base}_duration-field_cut-helper`)}
            </FormField>

            <FormField
                data-component={`${base}_full-price-input`}
                htmlFor="fullPrice"
                label={t(locale, "clients.form.full-price")}
            >
                <FormTextInput
                    id="fullPrice"
                    value={arePriceInputsBlank ? "" : formatPrice(pricedFormData.fullPrice || "")}
                    onChange={(event) => handlePriceChange("fullPrice", event.target.value.replace(/,/g, ""))}
                    disabled={arePriceInputsLocked || isCut}
                />
            </FormField>

            {formData.voucherClient && <FormField
                data-component={`${base}_grant-input`}
                htmlFor="grant"
                label={t(locale, "clients.form.grant")}
            >
                <FormTextInput
                    id="grant"
                    value={arePriceInputsBlank ? "" : formatPrice(pricedFormData.grant || "")}
                    onChange={(event) => handlePriceChange("grant", event.target.value.replace(/,/g, ""))}
                    disabled={arePriceInputsLocked || isCut}
                />
            </FormField>}

            {formData.voucherClient && <FormField
                data-component={`${base}_actual-price-input`}
                htmlFor="actualPrice"
                label={t(locale, "clients.form.actual-price")}
            >
                <FormTextInput
                    id="actualPrice"
                    value={arePriceInputsBlank ? "" : formatPrice(pricedFormData.actualPrice || "")}
                    onChange={(event) => handlePriceChange("actualPrice", event.target.value.replace(/,/g, ""))}
                    disabled={arePriceInputsLocked || isCut}
                />
            </FormField>}
        </>
    );

    const panelContractInfoStep = (
        <>
            <div>
                <FormField
                    data-component={`${base}_contract-status-field`}
                    htmlFor="clients-form-panel-contract-status"
                    label={t(locale, "clients.form.contract-status")}
                    labelAccessory={renderSlotMessage(serviceStatusMessage, serviceStatusMessageId, `${base}_contract-status-field_error`)}
                >
                    <FormNativeSelect
                        id="clients-form-panel-contract-status"
                        value={formData.serviceStatus || "pre_booking"}
                        options={serviceStatusOptions}
                        aria-invalid={Boolean(serviceStatusMessage) || showMixedTerminationError || undefined}
                        aria-describedby={serviceStatusDescribedBy}
                        onValueChange={(value) => handleChange("serviceStatus", value)}
                        wrapDataComponent={`${base}_contract-status-field_select-wrap`}
                        selectDataComponent={`${base}_contract-status-field_select`}
                        iconDataComponent={`${base}_contract-status-field_select-icon`}
                    />
                    {renderMixedTerminationMessage(`${base}_contract-status-field_mixed-termination-error`)}
                </FormField>
                {isBookingUnconfirmed ? (
                    <FormHelperText id={serviceStatusGuidanceId} data-component={`${base}_booking-guidance`}>
                        {BOOKING_STATUS_GUIDANCE}
                    </FormHelperText>
                ) : null}
            </div>

            <FormField
                data-component={`${base}_start-date-input`}
                htmlFor="startDate"
                label={t(locale, "clients.form.start-date")}
                labelAccessory={renderFieldMessage("startDate", `${base}_start-date-input_helper`)}
            >
                <FormTextInput
                    ref={startDateInputRef}
                    id="startDate"
                    placeholder="2026-12-01"
                    inputMode="numeric"
                    value={formData.startDate || ""}
                    onChange={(event) => handleInputChange("startDate", formatIsoDateInput(event.target.value))}
                    maxLength={10}
                    {...getInputFieldProps("startDate")}
                />
            </FormField>

            <FormField
                data-component={`${base}_end-date-input`}
                htmlFor="endDate"
                label={t(locale, "clients.form.end-date")}
                labelAccessory={renderFieldMessage("endDate", `${base}_end-date-input_helper`)}
            >
                <FormTextInput
                    ref={endDateInputRef}
                    id="endDate"
                    placeholder="2026-12-19"
                    inputMode="numeric"
                    value={formData.endDate || ""}
                    onChange={(event) => handleInputChange("endDate", formatIsoDateInput(event.target.value))}
                    maxLength={10}
                    {...getInputFieldProps("endDate")}
                />
                {renderFieldMessage("endDate", `${base}_end-date-input_helper`, "underneath")}
            </FormField>
            <FormField
                data-component={`${base}_copayment-received-date-input`}
                htmlFor={`${formId}-copaymentReceivedDate`}
                label={t(locale, "clients.form.copayment-received-date")}
            >
                <FormTextInput
                    data-component={`${base}_copayment-received-date-input_input`}
                    id={`${formId}-copaymentReceivedDate`}
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    placeholder="2026-12-05"
                    value={formData.copaymentReceivedDate ?? ""}
                    onChange={(event) => handleInputChange("copaymentReceivedDate", formatIsoDateInput(event.target.value))}
                    {...getInputFieldProps("copaymentReceivedDate")}
                />
                {renderFieldMessage("copaymentReceivedDate", `${base}_copayment-received-date-input_helper`, "underneath")}
            </FormField>
            {calendarLoadNotice ? <div className={PANEL_FULL_FIELD_CLASS_NAME}>{calendarLoadNotice}</div> : null}

            <div className={cn(
                PANEL_FULL_FIELD_CLASS_NAME,
                "grid gap-[calc(12px*var(--glint-ui-scale,1))]",
                isEditMode ? "lg:grid-cols-2" : "lg:grid-cols-3",
            )}>
                <FormSwitchRow
                    data-component={`${base}_care-center-field`}
                    size="control"
                    title={t(locale, "clients.form.care-center")}
                    checked={formData.careCenter === true}
                    onToggle={() => handleChange("careCenter", !formData.careCenter)}
                    buttonAriaLabel={t(locale, "clients.form.care-center")}
                />
                <FormSwitchRow
                    data-component={`${base}_breast-pump-field`}
                    size="control"
                    title={t(locale, "clients.form.breast-pump")}
                    checked={formData.breastPump}
                    onToggle={() => handleChange("breastPump", !formData.breastPump)}
                    buttonAriaLabel={t(locale, "clients.form.breast-pump")}
                />
                <FormSwitchRow
                    data-component={`${base}_content_message-automation-field`}
                    size="control"
                    title={t(locale, "clients.form.message-automation")}
                    checked={smsAutomationChecked}
                    onToggle={toggleSmsAutomation}
                    buttonAriaLabel={t(locale, "clients.form.message-automation")}
                />
                <FormSwitchGroupRow
                    data-component={`${base}_service-days-field`}
                    size="control"
                    className="col-span-full"
                    optionsClassName={isEditMode ? "lg:grid-cols-2" : "lg:grid-cols-3"}
                    title={t(locale, "clients.form.service-days")}
                    description={t(locale, "clients.form.service-days-helper")}
                    options={serviceDayOptions}
                />
            </div>
        </>
    );

    const dialogFormSteps = [
        <Fragment key="basic-info">{basicInfoSection}</Fragment>,
        <Fragment key="voucher-info">{voucherInfoSections}</Fragment>,
        <Fragment key="employee">{employeeSection}</Fragment>,
        <Fragment key="contract-info">{contractInfoSections}</Fragment>,
    ] as const;
    const panelFormSteps = [
        panelBasicInfoStep,
        panelVoucherInfoStep,
        panelEmployeeStep,
        panelContractInfoStep,
    ] as const;

    const formError = error ? (
        <Alert
            ref={summaryRef}
            tabIndex={-1}
            variant="destructive"
            data-component={`${base}_error-summary`}
        >
            <AlertDescription>
                <div className="flex flex-col gap-2">
                    <p>{error.message}</p>
                    {summaryErrorEntries.length > 0 ? (
                        <ul className="flex flex-col gap-1">
                            {summaryErrorEntries.map(({ fieldError, id }) => (
                                <li key={id} id={id}>
                                    <span>{`${resolveProblemPresentation(locale).unmappedField}: ${fieldError.detail}`}</span>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {isUnknownOutcome && !isMutationFailureMessage(error.message) ? (
                        <p>
                            {resolveProblemPresentation(locale).checkStatus}
                        </p>
                    ) : null}
                    {error.requestId ? (
                        <FormHelperText data-component={`${base}_error-summary_request-id`}>
                            {locale === "en" ? `Request ID: ${error.requestId}` : `요청 ID: ${error.requestId}`}
                        </FormHelperText>
                    ) : null}
                </div>
            </AlertDescription>
        </Alert>
    ) : null;

    const availabilityBase = `${base}_content_baby-record-availability`;
    const isAuthBranchMismatch = auth?.data != null && authBranchId !== activeBranchId;
    const availabilityNotice = (branchChanged || !activeBranchId || isAuthBranchMismatch) && (
        <FormHelperText data-component={availabilityBase} data-slot="baby-record-availability" role="status">
            {babyCopy(branchChanged ? "branch-changed" : "branch-required")}
        </FormHelperText>
    );

    const formContent = surface === "panel" ? (
        <SteppedWizardPanelContent
            ref={contentRef}
            dataComponent={`${base}_content`}
            stepContentClassName={PANEL_STEP_CONTENT_CLASS_NAME}
            feedback={<>{formError}{availabilityNotice}</>}
        >
            {panelFormSteps[activeStep]}
        </SteppedWizardPanelContent>
    ) : (
        <div
            ref={contentRef}
            data-component={`${base}_content`}
            className="space-y-5"
        >
            {formError}
            {availabilityNotice}
            {dialogFormSteps}
        </div>
    );

    const durationConfirmationDialog = (
        <TwoButtonModal
            data-component={`${base}_duration-confirmation`}
            open={open && !isBranchBlockingSubmit && pendingDurationConfirmation !== null}
            onOpenChange={(isOpen) => { if (!isOpen) setPendingDurationConfirmation(null); }}
            size="review"
            layout="question"
            onCloseAutoFocus={(event) => {
                if (!endDateServerError) return;
                event.preventDefault();
                endDateInputRef.current?.focus();
            }}
            title="서비스 기간 확인"
            description="서비스 제공 일수 기준으로 서비스 기간이 맞지 않아요. 그래도 저장할까요?"
            cancelLabel="취소"
            approvalLabel="확인"
            approvalDisabled={isSaveConfirmationBlocked}
            onApprove={() => {
                if (pendingDurationConfirmation !== null) {
                    void handleSubmit(pendingDurationConfirmation);
                }
            }}
        />
    );

    const toChangeListRows = (rows: ContractInfoChangeRow[]) => rows.map((row) => ({
        key: row.field,
        label: t(locale, row.labelKey),
        previous: row.previous,
        next: row.next,
    }));
    const contractInfoChangeConfirmationDialog = (
        <TwoButtonModal
            data-component={`${base}_contract-info-change-confirmation`}
            open={open && !isBranchBlockingSubmit && pendingContractInfoChange !== null}
            onOpenChange={(isOpen) => { if (!isOpen) setPendingContractInfoChange(null); }}
            size="review"
            layout="question"
            title={CONTRACT_INFO_CHANGE_CONFIRM_TITLE}
            description={pendingContractInfoChange?.recordDocument
                ? CONTRACT_AND_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION
                : CONTRACT_INFO_CHANGE_CONFIRM_DESCRIPTION}
            cancelLabel="취소"
            approvalLabel="수정"
            approvalDisabled={isSaveConfirmationBlocked}
            onApprove={() => {
                if (pendingContractInfoChange !== null) {
                    void handleSubmit(
                        pendingContractInfoChange.confirmedPeriod,
                        pendingContractInfoChange.key,
                        pendingContractInfoChange.recordDocument?.key,
                        pendingContractInfoChange.confirmedEndDateChange,
                    );
                }
            }}
        >
            {pendingContractInfoChange ? (
                <ContractInfoChangeListGroup data-component={`${base}_contract-info-change-confirmation_body_lists`}>
                    <ContractInfoChangeList
                        data-component={`${base}_contract-info-change-confirmation_body_changes`}
                        rows={toChangeListRows(pendingContractInfoChange.rows)}
                    />
                    {pendingContractInfoChange.recordDocument ? (
                        <ContractInfoChangeList
                            data-component={`${base}_contract-info-change-confirmation_body_record-document-changes`}
                            title={SERVICE_RECORD_DOCUMENT_CHANGE_LIST_TITLE}
                            rows={toChangeListRows(pendingContractInfoChange.recordDocument.rows)}
                        />
                    ) : null}
                </ContractInfoChangeListGroup>
            ) : null}
        </TwoButtonModal>
    );

    const terminationConfirmation = pendingTermination && (
        <ClientTerminationConfirmation
            clientId={pendingTermination.clientId}
            data-component={`${base}_termination-confirmation`}
            isCurrent={() => isCurrentSession(pendingTermination.session)
                && endDateDraftSignatureRef.current === pendingTermination.draftSignature}
            beginSubmit={() => {
                if (submissionInFlightRef.current || !canWriteInSession(pendingTermination.session) ||
                    endDateDraftSignatureRef.current !== pendingTermination.draftSignature) return false;
                submissionInFlightRef.current = true;
                return true;
            }}
            endSubmit={() => { submissionInFlightRef.current = false; }}
            onDone={(updated) => {
                if (!isCurrentSession(pendingTermination.session)) return;
                setPendingTermination(null);
                onSuccess?.(updated);
                onClose();
                onDirtyChange?.(false);
            }}
            onError={(cause, operation) => {
                if (!isCurrentSession(pendingTermination.session)) return;
                setPendingTermination(null);
                setMutationError(cause, { operation });
            }}
            onStale={() => {
                setPendingTermination(null);
                setErrorAndScroll(resolveProblemMessage("REQUEST_CONFLICT", locale === "en" ? "en-US" : "ko-KR"));
            }}
            onCancel={() => { if (!submissionInFlightRef.current) setPendingTermination(null); }}
        />
    );

    const closeEndDateChange = (isOpen: boolean) => {
        if (!isOpen) setPendingEndDateChange(null);
    };
    const confirmEndDateChange = () => {
        if (!pendingEndDateChange || isVoucherPriceBlockingSave) return;
        const { endDate, answer: { kind, decisionKey, sessionCut }, draftSignature } = pendingEndDateChange;
        if (!isClientEndDateChangeDecisionKind(kind) || decisionKey === null) return;
        setPendingEndDateChange(null);
        if (endDateDraftSignature !== draftSignature) {
            explainDroppedPriceSave(pendingEndDateChange.voucherPriceSaveKey, formSessionRef.current);
            return;
        }
        void handleSubmit(undefined, undefined, undefined, { endDate, decision: { kind, decisionKey }, draftSignature, sessionCut });
    };
    const answer = pendingEndDateChange?.answer;
    const slide = answer?.kind === "SLIDE" ? answer : null;
    const slideBase = `${base}_end-date-change-slide`;
    const endDateChangeSlideDialog = (
        <TwoButtonModal
            open={open && !isBranchBlockingSubmit && slide !== null}
            onOpenChange={closeEndDateChange}
            data-component={slideBase}
            titleDataComponent={`${slideBase}_header_title`}
            descriptionDataComponent={`${slideBase}_header_description`}
            cancelButtonDataComponent={`${slideBase}_footer_cancel`}
            approvalButtonDataComponent={`${slideBase}_footer_approve`}
            layer="nested"
            size="detail"
            title="서비스 기간 변경"
            isDescriptionVisuallyHidden={false}
            description={slide && `${slide.sessionCount}일 제공일을 유지한 채 시작일도 변경할까요?`}
            approvalLabel="수정"
            approvalDisabled={isSaveConfirmationBlocked}
            onApprove={confirmEndDateChange}
        >
            {slide && (
                <dl data-component={`${slideBase}_body_dates`} data-slot="dates" className="grid gap-1">
                    {([
                        { slot: "start-date", label: "시작일", field: "startDate" },
                        { slot: "end-date", label: "종료일", field: "endDate" },
                    ] as const).map(({ slot, label, field }) => {
                        const rowBase = `${slideBase}_body_dates_${slot}`;
                        return (
                            <div key={slot} data-component={rowBase} data-slot={slot} className="flex justify-between gap-4">
                                <dt data-component={`${rowBase}_label`} data-slot="label">{label}</dt>
                                <dd data-component={`${rowBase}_value`} data-slot="value">
                                    <span data-component={`${rowBase}_value_before`} data-slot="before">{slide.period.before[field]?.replaceAll("-", ".") ?? "—"}</span>
                                    {" → "}
                                    <span data-component={`${rowBase}_value_after`} data-slot="after">{slide.period.after[field]?.replaceAll("-", ".") ?? "—"}</span>
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            )}
        </TwoButtonModal>
    );
    const endDateChangePreviewDialog = (
        <ServiceRecordEditPreviewDialog
            open={open && !isBranchBlockingSubmit && Boolean(answer && !slide)}
            onOpenChange={closeEndDateChange}
            data-component={`${base}_end-date-change-preview`}
            preview={answer?.preview ?? null}
            sessionCut={answer?.sessionCut}
            confirmBusy={isSubmitting}
            onConfirm={answer?.kind === "TRIM" || answer?.kind === "EXTEND" ? confirmEndDateChange : undefined}
        />
    );

    const retirementBase = `${base}_baby-retirement-confirmation`;
    const retirementMessage = babyCopy("retirement-message");
    const babyRetirementDialog = (
        <Dialog open={open && !isBranchBlockingSubmit && pendingBabyRetirement !== null}
            onOpenChange={(isOpen) => { if (!isOpen) setPendingBabyRetirement(null); }}>
            <FormDialogShell
                data-component={retirementBase}
                size="compact"
                title={babyCopy("retirement-title")}
                description={retirementMessage}
                footer={(
                    <>
                        <Button type="button" variant="outline" data-component={`${base}_baby-retirement-confirmation_cancel`}
                            onClick={() => setPendingBabyRetirement(null)}>
                            {t(locale, "common.cancel")}
                        </Button>
                        <Button type="button" data-component={`${base}_baby-retirement-confirmation_confirm`}
                            disabled={isVoucherPriceBlockingSave}
                            onClick={() => {
                                confirmedBabyRetirementRef.current = pendingBabyRetirement;
                                setPendingBabyRetirement(null);
                                void handleSubmit();
                            }}>
                            {babyCopy("confirm-retirement")}
                        </Button>
                    </>
                )}>
                <p data-component={`${retirementBase}_message`}>{retirementMessage}</p>
                {savedAllocation && pendingBabyRetirement !== null && (
                    <ClientBabyRetirementList base={`${retirementBase}_affected-babies`} client={savedAllocation}
                        babies={allocationDraft.retiringBabies} locale={locale} recordLabels={ownerRecordLabels} />
                )}
            </FormDialogShell>
        </Dialog>
    );

    const recordDocumentChangeConfirmationDialog = (
        <TwoButtonModal
            data-component={`${base}_record-document-change-confirmation`}
            open={open && !isBranchBlockingSubmit && pendingRecordDocumentChange !== null}
            onOpenChange={(isOpen) => { if (!isOpen) setPendingRecordDocumentChange(null); }}
            size="review"
            layout="question"
            title={CONTRACT_INFO_CHANGE_CONFIRM_TITLE}
            description={SERVICE_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION}
            cancelLabel="취소"
            approvalLabel="수정"
            approvalDisabled={isSaveConfirmationBlocked}
            onApprove={() => {
                if (pendingRecordDocumentChange !== null) {
                    void handleSubmit(
                        pendingRecordDocumentChange.confirmedPeriod,
                        pendingRecordDocumentChange.contractInfoChangeKey,
                        pendingRecordDocumentChange.key,
                        pendingRecordDocumentChange.confirmedEndDateChange,
                    );
                }
            }}
        />
    );

    const startDateStartedConfirmationDialog = (
        <TwoButtonModal
            data-component={`${base}_start-date-started-confirmation`}
            open={open && !isBranchBlockingSubmit && pendingStartDateChange?.step === "started"}
            onOpenChange={(isOpen) => { if (!isOpen) setPendingStartDateChange(null); }}
            onCloseAutoFocus={(event) => {
                if (!endDateServerError) return;
                event.preventDefault();
                endDateInputRef.current?.focus();
            }}
            size="review"
            layout="question"
            title={START_DATE_STARTED_TITLE}
            description={START_DATE_STARTED_DESCRIPTION}
            cancelLabel="취소"
            cancelDisabled={isSubmitting}
            cancelButtonDataComponent={`${base}_start-date-started-confirmation_cancel`}
            approvalLabel="진행"
            approvalDisabled={isSubmitting || isVoucherPriceBlockingSave}
            approvalButtonDataComponent={`${base}_start-date-started-confirmation_proceed`}
            onApprove={() => {
                void retryStartDateChange("CONFIRM_STARTED");
            }}
        />
    );

    const startDateRecordsConfirmationDialog = (
        <TwoButtonModal
            data-component={`${base}_start-date-records-confirmation`}
            open={open && !isBranchBlockingSubmit && pendingStartDateChange?.step === "records"}
            onOpenChange={(isOpen) => { if (!isOpen) setPendingStartDateChange(null); }}
            onCloseAutoFocus={(event) => {
                if (!endDateServerError) return;
                event.preventDefault();
                endDateInputRef.current?.focus();
            }}
            size="review"
            layout="question"
            title={START_DATE_RECORDS_TITLE}
            description={START_DATE_RECORDS_DESCRIPTION}
            cancelLabel="처음부터 시작"
            onCancel={() => void retryStartDateChange("RESTART")}
            // Starting over would delete a finalized household's signed sessions, so it only moves them.
            cancelDisabled={isSubmitting || isVoucherPriceBlockingSave || pendingStartDateChange?.lock.finalized === true}
            cancelButtonDataComponent={`${base}_start-date-records-confirmation_restart`}
            approvalLabel="모두 옮기기"
            approvalDisabled={isSubmitting || isVoucherPriceBlockingSave}
            approvalButtonDataComponent={`${base}_start-date-records-confirmation_move`}
            onApprove={() => void retryStartDateChange("MOVE")}
        />
    );

    const panelFooter = panelFormActions;
    const employeeRegistrationDialog = (
        <EmployeeFormDialog
            open={employeeDialogTarget !== null}
            onClose={() => setEmployeeDialogTarget(null)}
            onSuccess={handleEmployeeCreated}
        />
    );

    if (surface === "panel" && !open) {
        return null;
    }

    if (surface === "panel") {
        const panelLayout = renderLayout ? renderLayout({ content: formContent, footer: panelFooter }) : (
            <>
                {formContent}
                <footer data-component={`${base}_footer`} data-slot="detail-panel-footer" className={DETAIL_PANEL_FOOTER_CLASS_NAME}>
                    {panelFooter}
                </footer>
            </>
        );

        return (
            <>
                {panelLayout}
                {employeeRegistrationDialog}
                {durationConfirmationDialog}
                {terminationConfirmation}
                {endDateChangeSlideDialog}
                {endDateChangePreviewDialog}
                {babyRetirementDialog}
                {contractInfoChangeConfirmationDialog}
                {recordDocumentChangeConfirmationDialog}
                {startDateStartedConfirmationDialog}
                {startDateRecordsConfirmationDialog}
            </>
        );
    }

    return (
        <>
            <Dialog data-component={`${base}`} open={open} onOpenChange={(isOpen) => !isOpen && handleDialogClose()}>
                <FormDialogShell
                    dataComponent={`${base}`}
                    title={formTitle}
                    contentClassName="space-y-5"
                    footer={dialogFormActions}
                >
                    {notice && (
                        <p data-component={`${base}_notice`} className="text-sm text-v3-text-muted" role="note">
                            {notice}
                        </p>
                    )}
                    {formContent}
                </FormDialogShell>
            </Dialog>
            {employeeRegistrationDialog}
            {durationConfirmationDialog}
            {terminationConfirmation}
            {endDateChangeSlideDialog}
            {endDateChangePreviewDialog}
            {babyRetirementDialog}
            {contractInfoChangeConfirmationDialog}
            {recordDocumentChangeConfirmationDialog}
            {startDateStartedConfirmationDialog}
            {startDateRecordsConfirmationDialog}
        </>
    );
}
