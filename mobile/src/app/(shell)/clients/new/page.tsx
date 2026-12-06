"use client";
import { normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { formatIsoDateInput } from "@babyjamjam/shared/utils/date-input";
import {
  getUserErrorMessage,
  normalizeApiError,
  resolveProblemPresentation,
  type ProviderSlot,
} from "@babyjamjam/shared";
import type { NormalizedApiError } from "@babyjamjam/shared/errors/problem-details";


import { useState, useMemo, useEffect, useRef, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  findOutOfPocketPriceInfo,
  formatOutOfPocketDurationLabel,
} from "@babyjamjam/shared";
import { useClient, useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { useNavigationPending } from "@/hooks/use-navigation-pending";
import { toast } from "@/hooks/use-toast";
import {
  useAllVoucherPrices,
  useOutOfPocketPriceInfos,
  useVoucherPriceInfos,
  useVoucherYears,
  type VoucherPriceInfo,
} from "@/hooks/useVoucherData";
import type { Client, ClientAllocationWrite, CreateClientDto, ServiceStatus, UpdateClientDto } from "@/lib/client/types";
import {
  getServiceStatusFormOptions,
  SERVICE_STATUS_BOOKING_HELPER,
  SERVICE_STATUS_BOOKING_REFUSAL,
} from "@/lib/client/service-status-form-options";
import { api } from "@/lib/api/client";
import { EmployeeAutocomplete } from "@/components/app/clients/EmployeeAutocomplete";
import { ClientBabyRecordOwnerControl } from "@/components/app/clients/ClientBabyRecordOwnerControl";
import {
  babyField,
  changeClientProvider,
  clientProviderLabel,
  clientRecordLabel,
  clientRecordRankLabel,
  CLIENT_ALLOCATION_STALE_MESSAGE,
  CLIENT_BABY_COUNT_LIMIT_MESSAGE,
  CLIENT_PROVIDER_FIELDS,
  CLIENT_PROVIDER_SLOTS,
  getClientAllocationProblem,
  getClientProviderExcludeIds,
  getHistoricalClientStaff,
  getInitialClientProviderIds,
  getProviderSlotView,
  getSavedClientBabyRows,
  hasClientAllocationProjection,
  isClientAllocationBodyTooLarge,
  isFirstMultiBabyAllocation,
  MAX_CLIENT_BABY_COUNT,
  openClientBabyDraft,
  resolveClientAllocationIntent,
  resolveClientBabyDraft,
  type ClientBabyDraft,
  type ResolvedClientBabyDraft,
} from "@/components/app/clients/client-baby-allocation";
import {
  buildClientUpdatePayload,
  splitEmployeeChangeFromStartDateChange,
  CLIENT_END_DATE_CHANGED_MESSAGE,
  END_DATE_CHANGED_PROBLEM_CODE,
  hasServicePeriodChange,
  type ClientUpdateFormFields,
} from "@/components/app/clients/client-update-payload";
import { EmployeeFormDialog } from "@/components/app/employees/EmployeeFormDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, ButtonLoadingContent } from "@/components/ui/button";
import { FormNativeSelect } from "@/components/app/ui/form-section";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { TogglePill } from "@/components/app/ui/toggle-pill";
import { Input } from "@/components/app/v3/Input";
import { useEmployees, type Employee } from "@/hooks/useEmployees";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import { useClientWizardStore } from "@/stores/client-wizard-store";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { formatKoreanPhoneNumber, normalizeKoreanPhoneDigits } from "@/lib/phone";
import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import {
  isStrictIsoDate,
  normalizeIsoDate,
  toIsoDate,
} from "@/lib/contracts/date-input";
import { parsePositiveIntQueryParam } from "@/lib/query-params";
import { buildClientEditPrefillFromEformsignDocument } from "@/lib/eformsign/client-prefill";
import { eformsignApi } from "@/services/api";
import { cn } from "@/lib/utils";
import { useFieldMessages } from "@/hooks/use-field-messages";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { ServiceDayPolicy } from "@/lib/date/business-days";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { CalendarLoadNotice } from "@/components/app/holidays/calendar-load-notice";
import {
  focusFirstInvalidField,
  pickSlotMessage,
  type FieldSpec,
  type SlotMessage,
  type SlotTone,
} from "@/lib/validations/field-message";
import { resolveVoucherLookupYear } from "./voucher-year";
import { getServiceDateDurationCheck, getServiceDateDurationPeriodKey } from "./duration-mismatch";
import {
  CLIENT_WIZARD_ERROR_SUMMARY_ID,
  getClientWizardFieldId,
  getClientWizardFieldStep,
  presentClientWizardErrors,
  type ClientWizardFieldId,
  type LegacyClientWizardFieldId,
} from "./error-presentation";
import styles from "./page.module.css";

const PHONE_DUPLICATE_CHECK_MAX_RETRIES = 3;
const PHONE_DUPLICATE_CHECK_RETRY_DELAY_MS = 1000;
// Backend `scheduleCode` on a 409 when a service-day change cannot be re-laid automatically.
const MANUAL_SCHEDULE_REQUIRED_CODE = "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE";
const PHONE_DUPLICATE_CHECK_FAILED_MESSAGE = "문제가 발생했어요. 새로고침 해주세요.";
const FIRST_MULTI_BABY_ALLOCATION_MESSAGE = "이미 서비스 중인 고객의 아기별 기록지 배정은 PC 화면에서 해 주세요.";
const BABY_RETIREMENT_MODAL_BASE = "mobile_clients-new_screen_root_baby-retirement-confirmation";

const CONTRACT_PREFILL_LIMIT_MS = 10_000;
const CONTRACT_BASIC_FIELDS = ["birthday", "dueDate", "address", "phone", "startDate", "endDate"] as const;
const PRICE_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
const CONTRACT_SERVICE_FIELDS = ["type", "duration", ...PRICE_FIELDS, "startDate", "endDate"] as const;
const CONTRACT_PREFILL_FIELDS = [
  ...CONTRACT_BASIC_FIELDS,
  "type", "duration", ...PRICE_FIELDS,
  "primaryEmployeeId", "secondaryEmployeeId",
] as const;
type ContractPrefillField = typeof CONTRACT_PREFILL_FIELDS[number];
type ContractPrefillPatch = Partial<Pick<ReturnType<typeof useClientWizardStore.getState>, ContractPrefillField>>;
type ContractPrefillWait = {
  sessionKey: string;
  deadline: number;
  fields: ReadonlySet<ContractPrefillField>;
  expired?: true;
  proposalYears?: readonly [number, number?, number?];
};
type KeptDerivations = {
  prices: Partial<Record<typeof PRICE_FIELDS[number], { value: string; tableYear?: number }>>;
  duration?: number | null;
  endDate?: { value: string; startDate: string; duration: number; serviceDaysKey: string };
};

function getAllocationSaveGate({
  shouldWriteAllocation, resolvedDraft, isEditMode, allocationVersion, type,
}: {
  shouldWriteAllocation: boolean;
  resolvedDraft: ResolvedClientBabyDraft;
  isEditMode: boolean;
  allocationVersion?: string;
  type: string;
}) {
  const problem = getClientAllocationProblem({ shouldWriteAllocation, resolvedDraft, isEditMode, allocationVersion });
  const { payload, retiringBabies } = resolvedDraft;
  const retirementKey = payload && retiringBabies.length > 0
    ? JSON.stringify([type, payload.fetalType, payload.babyCount])
    : null;
  return {
    problem,
    retirementKey,
    missingPayload: shouldWriteAllocation && (!payload || (isEditMode && !allocationVersion)),
    requiresRetirement: (confirmed: string | null) => shouldWriteAllocation && retirementKey !== null && confirmed !== retirementKey,
  };
}

const WIZARD_STEPS = [
  { title: "기본 정보", desc: "고객님의 기본 정보를 입력해주세요." },
  { title: "서비스 설정", desc: "바우처와 제공인력, 요금 정보를 확인해주세요." },
  { title: "계약 정보", desc: "계약 상태와 서비스 기간을 입력해주세요." },
] as const;
const VOUCHER_TYPE_SELECT_OPTIONS = Object.entries(voucherOptions.voucherOptions).map(
  ([groupName, types]) => ({
    label: groupName,
    options: Object.entries(types).map(([value, typeData]) => ({
      value,
      label: typeData.label,
    })),
  }),
);
const VOUCHER_TYPE_OPTIONS = VOUCHER_TYPE_SELECT_OPTIONS.flatMap((group) => group.options);
// As on desktop, selectable D codes are appended to voucher.json. Admission still uses the price catalog.
const D_VOUCHER_TYPE_OPTIONS = [1, 2].map((subcode) => ({
  label: `사태아 이상 또는 중증 삼태아 이상 (인력${subcode === 1 ? 2 : 4})`,
  options: ["가", "통합", "라"].map((grade) => {
    const code = `D${grade}${subcode}형`;
    return { value: code, label: code };
  }),
}));

const SERVICE_DAY_FIELDS = ["allowSaturdayService", "allowSundayService", "allowHolidayService"] as const;
const isServiceDayField = (key: string): boolean => (SERVICE_DAY_FIELDS as readonly string[]).includes(key);

type WizardValidatedField = "name" | "phone" | "birthday" | "dueDate" | "birthDate" | "address" | "startDate" | "endDate";

// DOM order of the validated fields per wizard step; the first invalid one is focused.
const STEP_VALIDATED_FIELDS: Readonly<Record<number, readonly WizardValidatedField[]>> = {
  0: ["name", "phone", "birthday", "dueDate", "birthDate"],
  2: ["startDate", "endDate"],
};

const SLOT_TONE_CLASS_NAMES: Readonly<Record<SlotTone, string>> = {
  muted: styles.slot_muted,
  ok: styles.slot_ok,
  err: styles.slot_err,
  pending: styles.slot_pending,
};

function Field({
  "data-component": dataComponent,
  label,
  htmlFor,
  messageFor = htmlFor,
  required,
  children,
  slot = null,
  guidance,
}: {
  "data-component": string;
  label: ReactNode;
  htmlFor?: string;
  messageFor?: string;
  required?: boolean;
  children: ReactNode;
  /** The field's one error/hint/status message. Wins over `guidance` while it is set. */
  slot?: SlotMessage | null;
  /** Always-on explanation of the field; shown only while `slot` has nothing to say. */
  guidance?: string;
}) {
  const shown: SlotMessage | null = slot ?? (guidance ? { text: guidance, tone: "muted" } : null);
  return (
    <div className={styles.formRow} data-component={dataComponent} data-slot="form-row" tabIndex={slot?.tone === "err" ? -1 : undefined}>
      <div className={styles.formFieldHeader} data-component={`${dataComponent}_header`} data-slot="form-field-header">
        <label className={styles.formLabel} htmlFor={htmlFor} data-slot="form-label">
          {label}
          {required ? <span className={styles.requiredMark}>*</span> : null}
        </label>
        <span
          id={messageFor ? `${messageFor}-message` : undefined}
          className={cn(styles.formSlot, SLOT_TONE_CLASS_NAMES[shown?.tone ?? "muted"])}
          aria-live="polite"
          data-component={`${dataComponent}_helper`}
          data-slot="form-slot"
        >
          {shown?.tone === "ok" ? "✓ " : null}
          {shown?.text}
        </span>
      </div>
      {children}
    </div>
  );
}

interface StartDateConfirmation {
  id: number;
  dto: UpdateClientDto;
  lock: NonNullable<NonNullable<NormalizedApiError["problem"]>["startDateLock"]>;
  step: "started" | "records";
}

const formatPrice = (price: number | string): string => {
  if (!price && price !== 0) return "";
  const cleaned = typeof price === "string" ? price.replace(/,/g, "") : String(price);
  const num = parseInt(cleaned, 10);
  if (isNaN(num)) return "";
  return num.toLocaleString("ko-KR");
};

const parsePrice = (value: string | null | undefined): string => {
  if (!value) return "";
  return value.replace(/,/g, "");
};

/**
 * Calendar years the form's own dates need on top of the default window: the
 * year of each complete date, plus the year after the start date because a
 * period that starts in December ends in January.
 */
const calendarYearsForDates = (startDate: string, endDate: string): number[] => {
  const years = new Set<number>();
  if (isStrictIsoDate(startDate)) {
    years.add(Number(startDate.slice(0, 4)));
    years.add(Number(startDate.slice(0, 4)) + 1);
  }
  if (isStrictIsoDate(endDate)) years.add(Number(endDate.slice(0, 4)));
  return [...years];
};

/** The wizard holds these as YYYY-MM-DD; an incomplete one is sent as null. */
const isoOrNull = (value: string | null | undefined): string | null => {
  const normalized = normalizeIsoDate(value);
  return normalized || null;
};

function getEditBaselineForSave(
  stored: ClientUpdateFormFields | null,
  openingPrices: Partial<ReturnType<typeof getTableAmounts>> | null,
  periodEdited: boolean,
) {
  // Until the service period is edited, a price filled on open is not a user edit.
  return stored && openingPrices && !periodEdited ? { ...stored, ...openingPrices } : stored;
}

function needsPeriodConfirmation({
  startDate, endDate, duration, calendar, baseline, form,
}: {
  startDate: string | null;
  endDate: string | null;
  duration: number | null;
  calendar: Parameters<typeof getServiceDateDurationCheck>[3];
  baseline: ClientUpdateFormFields | null;
  form: ClientUpdateFormFields;
}) {
  // An address edit does not need confirmation for an unchanged, already mismatched period.
  return getServiceDateDurationCheck(startDate, endDate, duration, calendar).hasMismatch
    && (!baseline || hasServicePeriodChange(baseline, form));
}


const normalizeOptionToken = (value: string): string => value.replace(/[\s_-]+/g, "").toLowerCase();

const resolveVoucherTypeValue = (value: string | null | undefined): string | undefined => {
  const normalized = normalizeOptionToken(value ?? "");
  if (!normalized) return undefined;

  return VOUCHER_TYPE_OPTIONS.find((option) => (
    normalizeOptionToken(option.value) === normalized ||
    normalizeOptionToken(option.label) === normalized
  ))?.value;
};

const findEmployeeByContractPrefill = (
  employees: readonly Employee[],
  name: string | undefined,
  phone: string | undefined,
): Employee | undefined => {
  if (!name) return undefined;
  const trimmedName = name.trim();
  const phoneDigits = normalizeKoreanPhoneDigits(phone);

  return employees.find((employee) => {
    if (employee.name.trim() !== trimmedName) return false;
    return !phoneDigits || normalizeKoreanPhoneDigits(employee.phone) === phoneDigits;
  }) ?? employees.find((employee) => employee.name.trim() === trimmedName);
};

const normalizePriceDigits = (value: string | null | undefined): string => (value ?? "").replace(/\D/g, "");

const findVoucherPriceByAmounts = (
  voucherPrices: readonly VoucherPriceInfo[],
  amounts: { fullPrice?: string; grant?: string; actualPrice?: string },
): VoucherPriceInfo | undefined => {
  const fullPrice = normalizePriceDigits(amounts.fullPrice);
  const grant = normalizePriceDigits(amounts.grant);
  const actualPrice = normalizePriceDigits(amounts.actualPrice);
  if (!fullPrice && !grant && !actualPrice) return undefined;

  return voucherPrices.find((price) => {
    if (fullPrice && normalizePriceDigits(price.fullPrice) !== fullPrice) return false;
    if (grant && normalizePriceDigits(price.grant) !== grant) return false;
    if (actualPrice && normalizePriceDigits(price.actualPrice) !== actualPrice) return false;
    return true;
  });
};

function isLookupBusy(lookup: { isLoading?: boolean; isFetching?: boolean }) {
  return lookup.isLoading || lookup.isFetching;
}

function useContractYearPrices(
  year: number | undefined,
  storedType: string,
  canProposeType: boolean | undefined,
  directType: string | undefined,
  contractAmounts: Parameters<typeof findVoucherPriceByAmounts>[1] | undefined,
) {
  const catalog = useAllVoucherPrices(year);
  const match = contractAmounts ? findVoucherPriceByAmounts(catalog.data ?? [], contractAmounts) : undefined;
  const type = year === undefined ? "" : storedType ||
    (canProposeType ? directType ?? resolveVoucherTypeValue(match?.type) ?? "" : "");
  const typed = useVoucherPriceInfos(type, year);
  return { year, catalog, match, type, typed };
}

function getContractDuration(
  duration: number | null,
  fallback: number | undefined,
  match: VoucherPriceInfo | undefined,
  preserveDuration: boolean,
) {
  if (duration !== null || preserveDuration) return duration;
  const matched = match?.duration ? Number(match.duration) : NaN;
  return Number.isFinite(matched) ? matched : fallback ?? null;
}

function getVoucherDuration(
  prices: readonly VoucherPriceInfo[] | undefined,
  duration: number | null,
  amounts: { fullPrice?: string; grant?: string; actualPrice?: string },
  preserveDuration: boolean,
) {
  if (duration !== null && prices?.some((row) => Number(row.duration) === duration)) return duration;
  if (preserveDuration || !prices) return null;
  const match = findVoucherPriceByAmounts(prices, amounts);
  const inferred = match?.duration ? Number(match.duration) : NaN;
  return Number.isFinite(inferred) ? inferred : null;
}

function getTableFillKey(
  type: string, year: number, duration: number | null, amounts: ReturnType<typeof getTableAmounts>,
) {
  return JSON.stringify([type, year, duration, amounts.fullPrice, amounts.grant, amounts.actualPrice]);
}

function getTableAmounts(
  price: { fullPrice: string | null; grant?: string | null; actualPrice?: string | null },
  voucherClient: boolean,
) {
  const fullPrice = parsePrice(price.fullPrice);
  return {
    fullPrice,
    grant: voucherClient ? parsePrice(price.grant) : "0",
    actualPrice: voucherClient ? parsePrice(price.actualPrice) : fullPrice,
  };
}

function applyKeptPrices(
  patch: ContractPrefillPatch,
  prices: KeptDerivations["prices"],
  finalYear: number,
  finalRow: ReturnType<typeof getTableAmounts> | undefined,
) {
  for (const field of PRICE_FIELDS) {
    const kept = prices[field];
    if (!kept) continue;
    patch[field] = kept.tableYear !== undefined && kept.tableYear !== finalYear && finalRow
      ? finalRow[field]
      : kept.value;
  }
}

export default function NewClientPage() {
  const router = useRouter();
  const { isNavigationPending, startNavigation } = useNavigationPending();
  const searchParams = useSearchParams();
  const editingClientId = parsePositiveIntQueryParam(searchParams.get("clientId"));
  const isEditMode = editingClientId !== null;

  const locale = useLocale();
  const createClient = useCreateClient();
  const updateClient = useUpdateClient();
  const {
    data: fetchedClient,
    isError: failedToLoadClient,
    isFetching: isFetchingClient,
    refetch: refetchClient,
  } = useClient(editingClientId ?? 0, { freshOnMount: true });
  // Do not replace the opening snapshot when the query refetches under an open draft.
  const [openedClient, setOpenedClient] = useState<Client>();
  const editingClient = openedClient?.id === editingClientId ? openedClient : undefined;
  const isLoadingEditForm = isEditMode && !editingClient;
  const allocationSnapshot = editingClient && hasClientAllocationProjection(editingClient) ? editingClient : undefined;
  const allocationVersion = allocationSnapshot?.allocationVersion;
  const {
    data: employees = [],
    isLoading: isEmployeesLoading,
    isFetching: isEmployeesFetching,
    isPaused: isEmployeesPaused,
    isError: isEmployeesError,
  } = useEmployees({
    refetchOnMount: "always",
  });
  const store = useClientWizardStore();
  const {
    currentStep,
    pricesManuallyEdited,
    voucherYear,
    setField,
    setCurrentStep,
    setPricesManuallyEdited,
    setVoucherYear,
    babyDraft,
    setBabyDraft,
    reset,
  } = store;
  const fieldSpecs: Record<WizardValidatedField, FieldSpec> = {
    name: { kind: "text", label: "이름", required: true },
    // 수정 모드에서 저장된 번호를 그대로 둔 동안은 유선 번호도 통과해요. 바꾸는 순간부터 휴대전화 번호만 받아요.
    phone: {
      kind: "phone",
      label: "연락처",
      required: true,
      mobileOnly: true,
      acceptedPhone: isEditMode ? editingClient?.phone : null,
    },
    birthday: { kind: "birthday", label: "생년월일", required: true },
    dueDate: { kind: "date", label: "출산 예정일" },
    birthDate: { kind: "date", label: "출산일" },
    address: { kind: "text", label: "주소" },
    startDate: { kind: "date", label: "시작일" },
    endDate: { kind: "date", label: "종료일", dateRange: { notBefore: store.startDate } },
  };
  const fieldMessages = useFieldMessages<WizardValidatedField>({
    values: {
      name: store.name,
      phone: store.phone,
      birthday: store.birthday,
      dueDate: store.dueDate,
      birthDate: store.birthDate,
      address: store.address,
      startDate: store.startDate,
      endDate: store.endDate,
    },
    specs: fieldSpecs,
    locale,
  });
  const { reset: resetFieldMessages } = fieldMessages;
  const formSessionKey = isEditMode ? `edit:${editingClientId}` : "create";
  const [contractWait, setContractWait] = useState<ContractPrefillWait | null>(null);
  // A publish decides even the service fields in F that remain empty. User
  // edits release the period independently of the duration and prices.
  const [contractServiceDecision, setContractServiceDecision] = useState<"service-and-period" | "service" | null>(null);
  const holdsDecidedService = contractServiceDecision !== null;
  const holdsDecidedPeriod = contractServiceDecision === "service-and-period";
  const waiting = contractWait?.sessionKey === formSessionKey ? contractWait : null;
  const hasUserEditedServicePeriodRef = useRef(false);
  const durationEditedDuringWaitRef = useRef(false);
  const startEditedDuringWaitRef = useRef(false);
  const keptDerivationsRef = useRef<KeptDerivations>({ prices: {} });
  const [keptEndDateForLookup, setKeptEndDateForLookup] = useState<string>();
  // A service-day edit recalculates the end date but is not a price edit.
  const serviceDaysEditedRef = useRef(false);
  const {
    data: editingContractDocument,
    isError: editingContractFailed,
    isFetching: editingContractFetching,
    isPaused: editingContractPaused,
  } = useQuery({
    queryKey: ["eformsign-docs", "document", editingClient?.eDocId],
    queryFn: async () => {
      const documentId = editingClient?.eDocId;
      if (!documentId) {
        throw new Error("documentId is required");
      }
      return eformsignApi.getDocument(documentId);
    },
    enabled: Boolean(isEditMode && editingClient?.eDocId),
    staleTime: 1000 * 60,
  });

  // A refetch can retain both cached data and an earlier error until it settles.
  const editingContractState = editingContractFetching || editingContractPaused
    ? "unsettled" : editingContractFailed ? "failed" : "settled";
  const isContractWaiting = waiting !== null;
  const contractPrefill = useMemo(() => isContractWaiting && editingContractState === "settled" && editingContractDocument
    ? buildClientEditPrefillFromEformsignDocument(editingContractDocument)
    : null, [isContractWaiting, editingContractState, editingContractDocument]);
  const hasContractPrices = Boolean(contractPrefill?.fullPrice || contractPrefill?.grant || contractPrefill?.actualPrice);
  const shouldUseContractPrices = hasContractPrices && !durationEditedDuringWaitRef.current;
  const {
    data: voucherYears = [],
    isLoading: isVoucherYearsLoading,
    isFetching: isVoucherYearsFetching,
    isError: isVoucherYearsError,
  } = useVoucherYears();
  const resolvedVoucherYear = useMemo(
    () => voucherYear ?? resolveVoucherLookupYear(store.endDate, voucherYears),
    [store.endDate, voucherYear, voucherYears],
  );
  const voucherYearOptions = useMemo(
    () => voucherYears.map((year) => ({ value: String(year), label: `${year}년` })),
    [voucherYears],
  );
  const periodEdited = hasUserEditedServicePeriodRef.current;
  const recalculateEndDate = periodEdited || serviceDaysEditedRef.current;
  const contractFields = waiting?.fields;
  const contractDirect = useMemo(() => {
    if (!contractFields || !contractPrefill) return null;
    const canFill = (field: ContractPrefillField) => contractFields.has(field) && !store[field];
    const endDate = toIsoDate(contractPrefill.endDate);
    const basic = {
      birthday: canFill("birthday") ? (normalizeBirthdayIsoDate(contractPrefill.birthday) ?? contractPrefill.birthday) : undefined,
      dueDate: canFill("dueDate") ? toIsoDate(contractPrefill.dueDate) || undefined : undefined,
      address: canFill("address") ? contractPrefill.address : undefined,
      phone: canFill("phone") ? contractPrefill.phone : undefined,
      startDate: canFill("startDate") ? toIsoDate(contractPrefill.startDate) || undefined : undefined,
      endDate: canFill("endDate") && !periodEdited &&
        (contractFields.has("duration") || Number(endDate.slice(0, 4)) === resolvedVoucherYear) ? endDate || undefined : undefined,
    };
    const prices = {
      fullPrice: shouldUseContractPrices && canFill("fullPrice") ? contractPrefill.fullPrice : undefined,
      grant: shouldUseContractPrices && canFill("grant") ? contractPrefill.grant : undefined,
      actualPrice: shouldUseContractPrices && canFill("actualPrice") ? contractPrefill.actualPrice : undefined,
    };
    return {
      basic: Object.fromEntries(Object.entries(basic).filter(([, value]) => value)) as ContractPrefillPatch,
      prices: Object.fromEntries(Object.entries(prices).filter(([, value]) => value)) as ContractPrefillPatch,
    };
  }, [contractFields, contractPrefill, periodEdited, resolvedVoucherYear, store, shouldUseContractPrices]);

  const proposalStartDate = contractDirect?.basic.startDate ?? store.startDate;
  const proposalEndDate = contractDirect?.basic.endDate ?? store.endDate;
  const resolveProposalYear = (date: string) => voucherYear ?? resolveVoucherLookupYear(date, voucherYears);
  const undatedProposalYear = resolveProposalYear(proposalEndDate);
  const mayDeriveEndDate = Boolean(contractFields?.has("endDate") && !store.endDate &&
    (!proposalEndDate || recalculateEndDate) && isStrictIsoDate(proposalStartDate));
  const mayChooseDuration = Boolean(store.duration || (contractFields?.has("duration") &&
    (contractPrefill?.duration || hasContractPrices || store.fullPrice || store.grant || store.actualPrice)));
  const deriveEndDate = mayDeriveEndDate && mayChooseDuration;
  const startCalendarYear = Number(proposalStartDate.slice(0, 4));
  const hasProposalStart = isStrictIsoDate(proposalStartDate);
  const startProposalYear = hasProposalStart ? resolveProposalYear(`${startCalendarYear}-01-01`) : undefined;
  const nextProposalYear = hasProposalStart ? resolveProposalYear(`${startCalendarYear + 1}-01-01`) : undefined;
  const initialProposalYear = deriveEndDate ? startProposalYear ?? undatedProposalYear : undatedProposalYear;
  const voucherYearsBusy = isVoucherYearsLoading || isVoucherYearsFetching;
  const proposalYearsKnown = waiting !== null && contractDirect !== null && !voucherYearsBusy && !isVoucherYearsError;
  useEffect(() => {
    if (!waiting || waiting.proposalYears || !proposalYearsKnown) return;
    const proposalYears = [
      undatedProposalYear,
      startProposalYear === undatedProposalYear ? undefined : startProposalYear,
      nextProposalYear === undatedProposalYear || nextProposalYear === startProposalYear ? undefined : nextProposalYear,
    ] as const;
    // Once known, keep each observer on its year until this wait ends.
    setContractWait((current) => current === waiting ? { ...current, proposalYears } : current);
  }, [waiting, proposalYearsKnown, undatedProposalYear, startProposalYear, nextProposalYear]);

  // The calendar needs the actual dates, not the voucher lookup year's fallback.
  const calendarYears = useMemo(
    () => calendarYearsForDates(proposalStartDate, deriveEndDate ? "" : proposalEndDate),
    [deriveEndDate, proposalStartDate, proposalEndDate],
  );
  const {
    calendar,
    ready: calendarReady,
    error: calendarError,
    retry: retryCalendar,
    refreshForSave,
  } = useBusinessDayCalendar({ extraYears: calendarYears });
  // The client's service-day switches (토/일/공휴일) widen what counts as a service day. Every
  // end-date calculation and duration check below runs on this calendar, never the bare branch one.
  const serviceDays = useMemo<ServiceDayPolicy>(
    () => ({
      saturday: store.allowSaturdayService,
      sunday: store.allowSundayService,
      holiday: store.allowHolidayService,
    }),
    [store.allowHolidayService, store.allowSaturdayService, store.allowSundayService],
  );
  const serviceDaysKey = `${serviceDays.saturday ? 1 : 0}${serviceDays.sunday ? 1 : 0}${serviceDays.holiday ? 1 : 0}`;
  const serviceCalendar = useMemo(() => calendar.withServiceDays(serviceDays), [calendar, serviceDays]);
  const calendarRef = useRef(serviceCalendar);
  calendarRef.current = serviceCalendar;
  const endDateCalcSkippedRef = useRef(false);
  const autoEndDateRef = useRef<string | null>(null);
  const [calendarSaveFailed, setCalendarSaveFailed] = useState(false);
  const [calendarSaveMessage, setCalendarSaveMessage] = useState<string | null>(null);
  // The auto calculation reached a year the branch calendar does not cover. The end date is
  // cleared (never left stale), a notice is shown and saving is blocked until it is resolved.
  const [endDateUnsupported, setEndDateUnsupported] = useState(false);
  const prefillName = useClientDialogStore((s) => s.prefillName);
  const prefillClient = useClientDialogStore((s) => s.prefillClient);
  const clearPrefillName = useClientDialogStore((s) => s.clearPrefillName);
  const clearPrefillClient = useClientDialogStore((s) => s.clearPrefillClient);

  const [isEmployeeDialogOpen, setIsEmployeeDialogOpen] = useState(false);
  const [employeeDialogTarget, setEmployeeDialogTarget] = useState<ProviderSlot | null>(null);
  const [isCheckingPhoneDuplicate, setIsCheckingPhoneDuplicate] = useState(false);
  const [isPhoneDuplicate, setIsPhoneDuplicate] = useState(false);
  const [hasPhoneDuplicateCheckFailed, setHasPhoneDuplicateCheckFailed] = useState(false);
  const [lastCheckedPhoneDigits, setLastCheckedPhoneDigits] = useState<string | null>(null);
  const [startDateConfirmation, setStartDateConfirmation] = useState<StartDateConfirmation | null>(null);
  const startDateRetryInFlightRef = useRef(false);
  const [isRetryingStartDate, setIsRetryingStartDate] = useState(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [pendingDurationConfirmation, setPendingDurationConfirmation] = useState<string | null>(null);
  const [pendingBabyRetirement, setPendingBabyRetirement] = useState<string | null>(null);
  const confirmedBabyRetirementRef = useRef<string | null>(null);
  const [pendingUnavailableEmployeeConfirmation, setPendingUnavailableEmployeeConfirmation] = useState<{
    employees: Array<{ id: number; name: string }>;
    confirmedPeriod?: string;
  } | null>(null);
  const [errorState, setErrorState] = useState<NormalizedApiError | null>(null);
  const [allocationSaveMessage, setAllocationSaveMessage] = useState<string | null>(null);
  const [allocationBodyTooLarge, setAllocationBodyTooLarge] = useState(false);
  const [hasStaleAllocation, setHasStaleAllocation] = useState(false);
  const [failedAllocation, setFailedAllocation] = useState<ClientAllocationWrite>();
  const [clearedAllocationFields, setClearedAllocationFields] = useState<ReadonlySet<ClientWizardFieldId>>(() => new Set());
  const [validatedAllocationField, setValidatedAllocationField] = useState<ClientWizardFieldId>();
  const [hasUnknownMutationOutcome, setHasUnknownMutationOutcome] = useState(false);
  const lastInitializedFormKeyRef = useRef<string | null>(null);
  const lastHydratedIdRef = useRef<number | null>(null);
  // The client as the edit form was opened on it. An edit sends only what differs from it, so a field the
  // backend changed meanwhile (the end date, on a session delay) is not written back. Cleared with the form.
  const editBaselineRef = useRef<ClientUpdateFormFields | null>(null);
  const babyDraftBaselineRef = useRef<ClientBabyDraft | null>(null);
  // The prices the form filled in from its price table while staff had touched nothing, so the table's own
  // fill on open is not mistaken for an edit. `editBaselineRef` keeps the STORED prices untouched.
  const openingTablePricesRef = useRef<Partial<ReturnType<typeof getTableAmounts>> | null>(null);
  const previousTableFillRef = useRef<string | null>(null);
  const previousServicePeriodRef = useRef<{
    startDate: string;
    duration: number | null | undefined;
    serviceDaysKey: string;
  } | null>(null);
  const submissionInFlightRef = useRef(false);
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const phoneDigits = useMemo(() => store.phone.replace(/\D/g, ""), [store.phone]);
  const originalPhoneDigits = useMemo(
    () => editingClient?.phone?.replace(/\D/g, "") ?? null,
    [editingClient?.phone],
  );
  const isUsingOriginalPhone = Boolean(isEditMode && originalPhoneDigits && phoneDigits === originalPhoneDigits);
  const isPhoneAvailable =
    phoneDigits.length === 11 &&
    (isUsingOriginalPhone ||
      (!isCheckingPhoneDuplicate &&
        !hasPhoneDuplicateCheckFailed &&
        !isPhoneDuplicate &&
        lastCheckedPhoneDigits === phoneDigits));
  const phoneStatusMessage: SlotMessage | null = phoneDigits.length === 11
    ? isUsingOriginalPhone
      ? { text: "등록 가능한 번호입니다.", tone: "ok" }
      : isCheckingPhoneDuplicate
        ? { text: "번호를 확인하고 있습니다.", tone: "pending" }
        : hasPhoneDuplicateCheckFailed
          ? { text: PHONE_DUPLICATE_CHECK_FAILED_MESSAGE, tone: "err" }
          : isPhoneDuplicate
            ? { text: t(locale, "clients.form.error-phone-duplicate"), tone: "err" }
            : isPhoneAvailable
              ? { text: "등록 가능한 번호입니다.", tone: "ok" }
              : null
    : null;
  const phoneMessage = pickSlotMessage(fieldMessages.slot("phone"), phoneStatusMessage);

  const showErrorToast = (message: string) => {
    toast({ variant: "destructive", description: getUserErrorMessage(message) });
  };


  const firstWaitingStep = waiting ? Math.min(...Array.from(waiting.fields, getClientWizardFieldStep)) : Infinity;
  const canMoveForwardTo = (step: number) => step <= firstWaitingStep;
  const isFieldWaiting = (field: ContractPrefillField) => waiting?.fields.has(field) === true;
  const waitingInputProps = (field: ContractPrefillField) => isFieldWaiting(field)
    ? { disabled: true, "aria-busy": true } as const
    : {};
  const waitDeadline = waiting?.deadline;
  useEffect(() => {
    if (waitDeadline === undefined) return;
    const timeout = window.setTimeout(() => {
      setContractWait((current) => current?.sessionKey === formSessionKey && current.deadline === waitDeadline
        ? { ...current, expired: true }
        : current);
    }, Math.max(0, waitDeadline - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [formSessionKey, waitDeadline]);

  useEffect(() => {
    if (lastInitializedFormKeyRef.current === formSessionKey) return;
    lastInitializedFormKeyRef.current = formSessionKey;
    lastHydratedIdRef.current = null;
    setContractWait(null);
    setContractServiceDecision(null);
    hasUserEditedServicePeriodRef.current = false;
    durationEditedDuringWaitRef.current = false;
    startEditedDuringWaitRef.current = false;
    keptDerivationsRef.current = { prices: {} };
    setKeptEndDateForLookup(undefined);
    serviceDaysEditedRef.current = false;
    editBaselineRef.current = null;
    babyDraftBaselineRef.current = null;
    setOpenedClient(undefined);
    openingTablePricesRef.current = null;
    previousTableFillRef.current = null;
    previousServicePeriodRef.current = null;
    submissionInFlightRef.current = false;
    setPendingDurationConfirmation(null);
    setPendingBabyRetirement(null);
    confirmedBabyRetirementRef.current = null;
    setStartDateConfirmation(null);
    setErrorState(null);
    setAllocationSaveMessage(null);
    setAllocationBodyTooLarge(false);
    setHasStaleAllocation(false);
    setFailedAllocation(undefined);
    setClearedAllocationFields(new Set());
    setValidatedAllocationField(undefined);
    setHasUnknownMutationOutcome(false);
    reset();
    resetFieldMessages();
  }, [formSessionKey, reset, resetFieldMessages]);

  useEffect(() => {
    if (!prefillName) return;

    if (isEditMode) {
      clearPrefillName();
      return;
    }

    setField("name", prefillName);
    clearPrefillName();
  }, [prefillName, clearPrefillName, isEditMode, setField]);

  useEffect(() => {
    if (!prefillClient) return;

    if (isEditMode) {
      clearPrefillClient();
      return;
    }

    hasUserEditedServicePeriodRef.current = false;
    serviceDaysEditedRef.current = false;
    previousServicePeriodRef.current = null;
    setPendingDurationConfirmation(null);
    reset();
    resetFieldMessages();

    if (prefillClient.name !== undefined) setField("name", prefillClient.name);
    if (prefillClient.birthday !== undefined) setField("birthday", normalizeBirthdayIsoDate(prefillClient.birthday) ?? prefillClient.birthday);
    if (prefillClient.dueDate !== undefined) setField("dueDate", toIsoDate(prefillClient.dueDate));
    if (prefillClient.address !== undefined) setField("address", prefillClient.address);
    if (prefillClient.phone !== undefined) setField("phone", prefillClient.phone);
    if (prefillClient.primaryEmployeeId !== undefined) {
      setField("primaryEmployeeId", prefillClient.primaryEmployeeId);
    }
    if (prefillClient.secondaryEmployeeId !== undefined) {
      setField("secondaryEmployeeId", prefillClient.secondaryEmployeeId);
    }
    if (prefillClient.type !== undefined) setField("type", prefillClient.type);
    if (prefillClient.duration !== undefined) setField("duration", prefillClient.duration);
    if (prefillClient.fullPrice !== undefined) setField("fullPrice", prefillClient.fullPrice);
    if (prefillClient.grant !== undefined) setField("grant", prefillClient.grant);
    if (prefillClient.actualPrice !== undefined) setField("actualPrice", prefillClient.actualPrice);
    if (prefillClient.startDate !== undefined) setField("startDate", toIsoDate(prefillClient.startDate));
    if (prefillClient.endDate !== undefined) setField("endDate", toIsoDate(prefillClient.endDate));
    if (prefillClient.careCenter !== undefined) setField("careCenter", prefillClient.careCenter);
    if (prefillClient.voucherClient !== undefined) setField("voucherClient", prefillClient.voucherClient);
    if (prefillClient.breastPump !== undefined) setField("breastPump", prefillClient.breastPump);
    if (prefillClient.allowSaturdayService !== undefined) setField("allowSaturdayService", prefillClient.allowSaturdayService);
    if (prefillClient.allowSundayService !== undefined) setField("allowSundayService", prefillClient.allowSundayService);
    if (prefillClient.allowHolidayService !== undefined) setField("allowHolidayService", prefillClient.allowHolidayService);
    if (prefillClient.serviceStatus !== undefined) setField("serviceStatus", prefillClient.serviceStatus);
    if (prefillClient.areaId !== undefined) setField("areaId", prefillClient.areaId ?? "");

    if (
      prefillClient.fullPrice !== undefined ||
      prefillClient.grant !== undefined ||
      prefillClient.actualPrice !== undefined
    ) {
      setPricesManuallyEdited(true);
    }

    clearPrefillClient();
  }, [prefillClient, clearPrefillClient, isEditMode, reset, resetFieldMessages, setField, setPricesManuallyEdited]);

  // 편집 모드: 기존 client 데이터를 wizard store에 1회 하이드레이트 (editingClient.id 변경 시 재실행).
  // pricesManuallyEdited=true 로 두어 voucherPriceInfos 자동 입력 effect가 저장된 요금을 덮어쓰지 못하게 한다.
  useEffect(() => {
    const editingClient = fetchedClient?.id === editingClientId ? fetchedClient : undefined;
    if (!editingClient) return;
    if (lastHydratedIdRef.current === editingClient.id) return;
    lastHydratedIdRef.current = editingClient.id;
    const providerIds = getInitialClientProviderIds(editingClient);
    const nextBabyDraft = openClientBabyDraft(editingClient);
    babyDraftBaselineRef.current = nextBabyDraft;
    setBabyDraft(nextBabyDraft);
    hasUserEditedServicePeriodRef.current = false;
    serviceDaysEditedRef.current = false;
    previousServicePeriodRef.current = null;
    editBaselineRef.current = {
      name: editingClient.name,
      // Normalized exactly like `currentForm` in handleComplete, so an untouched field compares equal.
      birthday: (normalizeBirthdayIsoDate(editingClient.birthday) ?? editingClient.birthday ?? "") || null,
      dueDate: normalizeIsoDate(editingClient.dueDate),
      birthDate: normalizeIsoDate(editingClient.birthDate),
      address: editingClient.address || null,
      phone: editingClient.phone || null,
      primaryEmployeeId: providerIds[0],
      secondaryEmployeeId: providerIds[1],
      type: editingClient.type ?? "",
      duration: editingClient.duration,
      fullPrice: editingClient.fullPrice ?? "",
      grant: editingClient.grant ?? "",
      actualPrice: editingClient.actualPrice ?? "",
      startDate: normalizeIsoDate(editingClient.startDate),
      endDate: normalizeIsoDate(editingClient.endDate),
      careCenter: editingClient.careCenter,
      voucherClient: editingClient.voucherClient,
      breastPump: editingClient.breastPump,
      allowSaturdayService: editingClient.allowSaturdayService ?? false,
      allowSundayService: editingClient.allowSundayService ?? false,
      allowHolidayService: editingClient.allowHolidayService ?? false,
      serviceStatus: editingClient.serviceStatus ?? "pre_booking",
      areaId: editingClient.areaId ?? "",
    };

    setField("name", editingClient.name);
    setField("birthday", normalizeBirthdayIsoDate(editingClient.birthday) ?? editingClient.birthday ?? "");
    setField("dueDate", normalizeIsoDate(editingClient.dueDate));
    setField("birthDate", normalizeIsoDate(editingClient.birthDate));
    setField("address", editingClient.address ?? "");
    setField("phone", editingClient.phone ?? "");
    setField("primaryEmployeeId", providerIds[0]);
    setField("secondaryEmployeeId", providerIds[1]);
    setField("type", editingClient.type ?? "");
    setField("duration", editingClient.duration);
    setField("fullPrice", editingClient.fullPrice ?? "");
    setField("grant", editingClient.grant ?? "");
    setField("actualPrice", editingClient.actualPrice ?? "");
    setField("startDate", normalizeIsoDate(editingClient.startDate));
    setField("endDate", normalizeIsoDate(editingClient.endDate));
    setField("careCenter", editingClient.careCenter);
    setField("voucherClient", editingClient.voucherClient);
    setField("breastPump", editingClient.breastPump);
    setField("allowSaturdayService", editingClient.allowSaturdayService ?? false);
    setField("allowSundayService", editingClient.allowSundayService ?? false);
    setField("allowHolidayService", editingClient.allowHolidayService ?? false);
    setField("serviceStatus", editingClient.serviceStatus ?? "pre_booking");
    setField("areaId", editingClient.areaId ?? "");
    setPricesManuallyEdited(Boolean(editingClient.fullPrice || editingClient.grant || editingClient.actualPrice));
    if (editingClient.eDocId) {
      const hydrated = useClientWizardStore.getState();
      const fields = new Set(CONTRACT_PREFILL_FIELDS.filter((field) => {
        if (hydrated[field] !== null && hydrated[field] !== "") return false;
        if ((field === "primaryEmployeeId" || field === "secondaryEmployeeId") && hydrated.serviceStatus === "terminated") return false;
        if ((field === "type" || field === "grant" || field === "actualPrice") && !hydrated.voucherClient) return false;
        return true;
      }));
      if (fields.size > 0) {
        setContractWait({ sessionKey: formSessionKey, deadline: Date.now() + CONTRACT_PREFILL_LIMIT_MS, fields });
      }
    }
    setOpenedClient(editingClient);
  }, [editingClientId, fetchedClient, formSessionKey, setBabyDraft, setField, setPricesManuallyEdited]);

  const {
    data: voucherPriceInfos,
    isLoading: isPriceLoading,
    isError: isVoucherPriceError,
  } = useVoucherPriceInfos(
    store.type || "",
    resolvedVoucherYear,
  );
  // Observe the possible abort year without changing the form's own lookup year.
  const abortYear = voucherYear ?? resolveVoucherLookupYear(keptEndDateForLookup, voucherYears);
  const needsAbortYearPrices = keptEndDateForLookup !== undefined && store.voucherClient
    && abortYear !== resolvedVoucherYear && PRICE_FIELDS.some((field) => contractFields?.has(field));
  const { data: abortYearPrices } = useVoucherPriceInfos(
    needsAbortYearPrices ? store.type : "",
    abortYear,
  );
  const showsVoucherAllocation = store.voucherClient && (!isEditMode || Boolean(allocationSnapshot));
  const providerIds = useMemo(() => ({
    0: store.primaryEmployeeId,
    1: store.secondaryEmployeeId,
    ...babyDraft.extraProviders,
  }), [store.primaryEmployeeId, store.secondaryEmployeeId, babyDraft.extraProviders]);
  const resolvedDraft = useMemo(() => resolveClientBabyDraft({
    type: showsVoucherAllocation ? store.type : "",
    year: resolvedVoucherYear,
    catalogCodes: voucherPriceInfos?.flatMap(({ type }) => type ? [type] : []) ?? [],
    draft: babyDraft,
    ids: providerIds,
    babies: allocationSnapshot?.babies ?? [],
    historicalMaxOrdinal: allocationSnapshot?.historicalMaxOrdinal,
  }), [showsVoucherAllocation, allocationSnapshot, store.type, resolvedVoucherYear, voucherPriceInfos, babyDraft, providerIds]);
  const providerCapacity = resolvedDraft.rules?.providerCapacity ?? null;
  const hasSavedAllocation = allocationSnapshot?.fetalConfirmation === "CONFIRMED";
  const latestProviderCapacity = useRef(providerCapacity);
  useEffect(() => {
    latestProviderCapacity.current = providerCapacity;
  }, [providerCapacity]);
  useEffect(() => {
    if (phoneDigits.length !== 11) {
      return;
    }

    // 편집 모드에서 변경하지 않은 기존 번호는 중복 체크를 건너뛴다 (본인 번호이므로 항상 사용 가능).
    if (isUsingOriginalPhone) return;

    const abortController = new AbortController();

    const waitForRetryDelay = () =>
      new Promise<void>((resolve) => {
        const finish = () => {
          abortController.signal.removeEventListener("abort", handleAbort);
          resolve();
        };

        const timeoutId = setTimeout(finish, PHONE_DUPLICATE_CHECK_RETRY_DELAY_MS);

        const handleAbort = () => {
          clearTimeout(timeoutId);
          finish();
        };

        if (abortController.signal.aborted) {
          handleAbort();
          return;
        }

        abortController.signal.addEventListener("abort", handleAbort, { once: true });
      });

    const checkPhoneDuplicate = async () => {
      setIsCheckingPhoneDuplicate(true);
      setIsPhoneDuplicate(false);
      setHasPhoneDuplicateCheckFailed(false);
      setLastCheckedPhoneDigits(null);

      let attempt = 0;

      while (!abortController.signal.aborted && attempt <= PHONE_DUPLICATE_CHECK_MAX_RETRIES) {
        try {
          const response = await api.get("/clients/check-phone", {
            params: { phone: phoneDigits },
            signal: abortController.signal,
          });

          if (!abortController.signal.aborted) {
            setIsPhoneDuplicate(response.data?.exists === true);
            setHasPhoneDuplicateCheckFailed(false);
            setLastCheckedPhoneDigits(phoneDigits);
          }
          return;
        } catch {
          if (abortController.signal.aborted) {
            return;
          }

          attempt += 1;
          if (attempt > PHONE_DUPLICATE_CHECK_MAX_RETRIES) {
            setIsPhoneDuplicate(false);
            setHasPhoneDuplicateCheckFailed(true);
            return;
          }

          await waitForRetryDelay();
        }
      }
    };

    void checkPhoneDuplicate().finally(() => {
      if (!abortController.signal.aborted) {
        setIsCheckingPhoneDuplicate(false);
      }
    });

    return () => {
      abortController.abort();
      setIsCheckingPhoneDuplicate(false);
    };
  }, [phoneDigits, isUsingOriginalPhone]);

  const shouldWriteAllocation = showsVoucherAllocation && resolveClientAllocationIntent({
    isEditMode,
    fetalConfirmation: allocationSnapshot?.fetalConfirmation,
    current: store,
    baseline: editBaselineRef.current ?? store,
    draft: babyDraft,
    baselineDraft: babyDraftBaselineRef.current ?? babyDraft,
    voucherYear,
  });
  const allocationSaveGate = getAllocationSaveGate({
    shouldWriteAllocation, resolvedDraft, isEditMode, allocationVersion, type: store.type,
  });
  const { problem: allocationProblem, retirementKey } = allocationSaveGate;
  const allocationProblemField = allocationProblem?.field === "voucherIssuanceYear" ? "voucherYear" : allocationProblem?.field;
  const showsRecordOwners = showsVoucherAllocation && resolvedDraft.allocation.status === "resolved"
    && (!isEditMode || hasSavedAllocation || shouldWriteAllocation);
  const historicalStaff = getHistoricalClientStaff(allocationSnapshot);
  const employeeNames = useMemo(() => {
    const names = new Map<number, string>();
    for (const employee of [editingClient?.primaryEmployee, editingClient?.secondaryEmployee, ...employees]) {
      if (employee) names.set(employee.id, employee.name);
    }
    return names;
  }, [editingClient, employees]);
  const providerLabels = useMemo(() => {
    return new Map(resolvedDraft.providers.map(({ slot, employeeId }) => {
      const name = employeeNames.get(employeeId);
      return [slot, name ? `${clientProviderLabel(slot)} · ${name}` : clientProviderLabel(slot)] as const;
    }));
  }, [employeeNames, resolvedDraft.providers]);
  const {
    data: outOfPocketPriceInfos,
    isLoading: isOutOfPocketPriceLoading,
    isFetching: isOutOfPocketPriceFetching,
    isError: isOutOfPocketPriceError,
  } = useOutOfPocketPriceInfos();

  const availableDurations = useMemo(() => {
    if (!voucherPriceInfos) return [];
    const durations = [...new Set(voucherPriceInfos.map((i) => Number(i.duration)))];
    return durations.sort((a, b) => a - b);
  }, [voucherPriceInfos]);
  const outOfPocketDurations = useMemo(
    () => (outOfPocketPriceInfos ?? []).map((priceInfo) => priceInfo.duration),
    [outOfPocketPriceInfos],
  );
  const hasValidStoreDuration = store.duration != null && (
    store.voucherClient
      ? availableDurations.includes(store.duration)
      : outOfPocketDurations.includes(store.duration)
  );

  const inferredDurationFromPrices = useMemo(() => {
    if (holdsDecidedService || !store.voucherClient || !voucherPriceInfos || hasValidStoreDuration) return null;

    const matchedVoucherPrice = findVoucherPriceByAmounts(voucherPriceInfos, {
      fullPrice: store.fullPrice,
      grant: store.grant,
      actualPrice: store.actualPrice,
    });
    const matchedDuration = matchedVoucherPrice?.duration ? Number(matchedVoucherPrice.duration) : undefined;
    return matchedDuration !== undefined && Number.isFinite(matchedDuration) ? matchedDuration : null;
  }, [holdsDecidedService, hasValidStoreDuration, store.actualPrice, store.fullPrice, store.grant, store.voucherClient, voucherPriceInfos]);
  const effectiveDuration = hasValidStoreDuration ? store.duration : inferredDurationFromPrices;
  // A duration the client already carries (an edit, or a prefill) counts as chosen
  // even when it is no longer on the current price list: it stays in the select
  // and in the payload until the user picks another one. A type/year/customer-type
  // change clears it, so it can never be a stale leftover.
  const storedDuration = store.duration != null && store.duration > 0 ? store.duration : null;
  const chosenDuration = effectiveDuration ?? storedDuration;
  // The prices of the picked voucher type failed to load (no period can be picked).
  const isVoucherPriceUnavailable = store.voucherClient && Boolean(store.type) && isVoucherPriceError;

  const serviceDateDurationCheck = useMemo(
    () => getServiceDateDurationCheck(
      isoOrNull(store.startDate),
      isoOrNull(store.endDate),
      // The duration that is actually submitted: a stored one missing from the
      // current price list must still go through the business-day confirmation,
      // or the backend rejects it with CLIENT_DURATION_OUT_OF_RANGE.
      chosenDuration,
      serviceCalendar,
    ),
    [chosenDuration, serviceCalendar, store.endDate, store.startDate],
  );

  const selectedPriceInfo = useMemo(() => {
    if (!store.voucherClient) {
      return findOutOfPocketPriceInfo(outOfPocketPriceInfos, effectiveDuration);
    }
    if (!voucherPriceInfos || !effectiveDuration) return null;
    return voucherPriceInfos.find((i) => Number(i.duration) === effectiveDuration);
  }, [effectiveDuration, outOfPocketPriceInfos, store.voucherClient, voucherPriceInfos]);

  const durationOptions = useMemo(() => {
    const options = store.voucherClient
      ? availableDurations.map((duration) => ({
        value: String(duration),
        label: `${duration}일`,
      }))
      : (outOfPocketPriceInfos ?? []).map((priceInfo) => ({
        value: String(priceInfo.duration),
        label: formatOutOfPocketDurationLabel(priceInfo.duration),
      }));
    // Keep the client's stored period selectable so the select can show it.
    if (storedDuration !== null && !options.some((option) => option.value === String(storedDuration))) {
      options.push({
        value: String(storedDuration),
        label: store.voucherClient ? `${storedDuration}일` : formatOutOfPocketDurationLabel(storedDuration),
      });
    }
    return options;
  }, [availableDurations, outOfPocketPriceInfos, storedDuration, store.voucherClient]);

  const hasPriceSelection = Boolean(chosenDuration && (!store.voucherClient || store.type));
  const arePriceInputsLocked = !hasPriceSelection || (store.voucherClient
    ? isPriceLoading
    : isOutOfPocketPriceLoading || isOutOfPocketPriceError);
  // Lookup readiness can disable editing without hiding a decided amount.
  const showsFullPrice = holdsDecidedService ? hasPriceSelection || store.fullPrice !== (editBaselineRef.current?.fullPrice ?? "") : !arePriceInputsLocked;

  useEffect(() => {
    if (isLoadingEditForm || holdsDecidedService) return;
    if (!selectedPriceInfo || pricesManuallyEdited) {
      previousTableFillRef.current = null;
      return;
    }
    const amounts = getTableAmounts(selectedPriceInfo, store.voucherClient);
    const fillKey = getTableFillKey(store.type, resolvedVoucherYear, effectiveDuration, amounts);
    if (previousTableFillRef.current === fillKey) return;
    const availableAmounts: Partial<typeof amounts> = {};
    for (const field of PRICE_FIELDS) {
      if (contractFields?.has(field)) {
        keptDerivationsRef.current.prices[field] = { value: amounts[field], tableYear: resolvedVoucherYear };
      } else availableAmounts[field] = amounts[field];
    }
    previousTableFillRef.current = fillKey;

    const current = useClientWizardStore.getState();
    if (!hasUserEditedServicePeriodRef.current) {
      openingTablePricesRef.current = { ...openingTablePricesRef.current, ...amounts };
    }
    if (PRICE_FIELDS.some((field) => availableAmounts[field] !== undefined && current[field] !== availableAmounts[field])) {
      useClientWizardStore.setState(availableAmounts);
    }
  }, [contractFields, effectiveDuration, holdsDecidedService, isLoadingEditForm, selectedPriceInfo, pricesManuallyEdited, resolvedVoucherYear, store.type, store.voucherClient]);

  useEffect(() => {
    if (isLoadingEditForm || holdsDecidedService || !store.voucherClient || !store.type || !voucherPriceInfos) return;
    const keptDuration = contractFields?.has("duration") ? keptDerivationsRef.current.duration : undefined;
    const duration = keptDuration === undefined ? store.duration : keptDuration;
    if (duration !== null && availableDurations.includes(duration)) return;

    const matchedVoucherPrice = findVoucherPriceByAmounts(voucherPriceInfos, {
      fullPrice: store.fullPrice,
      grant: store.grant,
      actualPrice: store.actualPrice,
    });
    const matchedDuration = matchedVoucherPrice?.duration ? Number(matchedVoucherPrice.duration) : undefined;
    if (matchedDuration !== undefined && Number.isFinite(matchedDuration)) {
      if (contractFields?.has("duration")) keptDerivationsRef.current.duration = matchedDuration;
      else setField("duration", matchedDuration);
    }
  }, [
    contractFields,
    isLoadingEditForm,
    holdsDecidedService,
    availableDurations,
    setField,
    store.actualPrice,
    store.duration,
    store.fullPrice,
    store.grant,
    store.type,
    store.voucherClient,
    voucherPriceInfos,
  ]);

  // 시작일(YYYY-MM-DD) + 바우처 기간이 정해지면 평일(주말+지점 휴일 캘린더 기준 공휴일 제외)로 종료일 자동 계산.
  // 사용자가 종료일을 수동 편집해도 startDate/duration이 다시 바뀌어야만 덮어쓴다.
  // 재계산 시점은 가격표 기준 기간(effectiveDuration) 변화로 감지하고, 계산에는 저장될 기간(chosenDuration)을 쓴다:
  // 현재 가격표에 없는 기존 기간도 서비스 요일 변경에 따라 재계산되어야 한다.
  // 종료일은 저장되는 값이라 지점 캘린더가 로드된 뒤에만 계산한다. 로드 중에 건너뛴 계산은
  // 캘린더가 준비되는 순간 한 번만 실행하고, 캘린더 객체/버전이 바뀌어도 다시 계산하지 않는다.
  useEffect(() => {
    if (isLoadingEditForm) return;
    const previousServicePeriod = previousServicePeriodRef.current;
    const servicePeriodChanged = previousServicePeriod === null
      || previousServicePeriod.startDate !== store.startDate
      || previousServicePeriod.duration !== effectiveDuration
      || previousServicePeriod.serviceDaysKey !== serviceDaysKey;
    previousServicePeriodRef.current = {
      startDate: store.startDate,
      duration: effectiveDuration,
      serviceDaysKey,
    };
    if (holdsDecidedPeriod || (!servicePeriodChanged && !endDateCalcSkippedRef.current)) return;
    if (!store.startDate || !chosenDuration) {
      endDateCalcSkippedRef.current = false;
      setEndDateUnsupported(false);
      return;
    }
    // Only once the whole date has been typed — a half-entered one would
    // otherwise keep recomputing the end date under the user's cursor.
    if (!isStrictIsoDate(store.startDate)) {
      endDateCalcSkippedRef.current = false;
      setEndDateUnsupported(false);
      return;
    }
    // Existing and explicitly prefilled periods are authoritative until the
    // operator changes the start date or duration in this form.
    const keepEndDate = contractFields?.has("endDate");
    const endDate = (keepEndDate ? keptDerivationsRef.current.endDate?.value : undefined) ?? store.endDate;
    const writeEndDate = (value: string) => {
      if (keepEndDate) {
        keptDerivationsRef.current.endDate = {
          value, startDate: store.startDate, duration: chosenDuration, serviceDaysKey,
        };
        setKeptEndDateForLookup(value);
      } else {
        setField("endDate", value);
      }
    };
    if (!hasUserEditedServicePeriodRef.current && !serviceDaysEditedRef.current && endDate) {
      endDateCalcSkippedRef.current = false;
      return;
    }
    if (!calendarReady) {
      endDateCalcSkippedRef.current = true;
      return;
    }
    endDateCalcSkippedRef.current = false;
    let endIso: string | null = null;
    try {
      endIso = calendarRef.current.calcEndDateBusinessDays(store.startDate, chosenDuration);
    } catch {
      // A year the branch calendar does not cover: clear the end date instead of keeping the
      // previous one, and leave it to the user (the server validates a typed date).
      setEndDateUnsupported(true);
      if (endDate) writeEndDate("");
      return;
    }
    setEndDateUnsupported(false);
    if (!endIso) return;
    autoEndDateRef.current = endIso;
    if (endDate === endIso) return;
    writeEndDate(endIso);
  }, [calendarReady, chosenDuration, contractFields, effectiveDuration, holdsDecidedPeriod, isLoadingEditForm, serviceDaysKey, setField, store.endDate, store.startDate]);

  const preserveProposalDuration = !contractFields?.has("duration");
  const directType = resolveVoucherTypeValue(contractPrefill?.type);
  const canProposeType = contractFields?.has("type") && !store.type;
  const contractAmounts = hasContractPrices ? contractPrefill ?? undefined : undefined;
  const firstYear = useContractYearPrices(waiting?.proposalYears?.[0], store.type, canProposeType, directType, contractAmounts);
  const secondYear = useContractYearPrices(waiting?.proposalYears?.[1], store.type, canProposeType, directType, contractAmounts);
  const thirdYear = useContractYearPrices(waiting?.proposalYears?.[2], store.type, canProposeType, directType, contractAmounts);

  const retirementConfirmation = confirmedBabyRetirementRef.current;
  const decideContractProposal = () => {
    if (!waiting || !contractPrefill || !contractDirect) return null;
    const { fields } = waiting;
    const directValues = {
      ...contractPrefill,
      primaryEmployeeId: contractPrefill.primaryEmployeeName,
      secondaryEmployeeId: contractPrefill.secondaryEmployeeName,
    };
    const hasCandidate = Array.from(fields).some((field) =>
      Boolean(directValues[field]) || ((field === "type" || field === "duration") && hasContractPrices),
    );
    if (!hasCandidate) return { status: "abort" } as const;
    if (voucherYearsBusy) return null;
    if (isVoucherYearsError) return { status: "abort" } as const;
    if (isEmployeesLoading || isEmployeesFetching || isEmployeesPaused || !waiting.proposalYears || (!calendarReady && !calendarError)) return null;

    const buildPeriod = (
      patch: ContractPrefillPatch,
      typedPrices?: readonly VoucherPriceInfo[],
      matchedPrice?: VoucherPriceInfo,
      contractDuration?: number,
    ) => {
      const duration = getContractDuration(store.duration, contractDuration, matchedPrice, preserveProposalDuration);
      const effective = store.voucherClient
        ? getVoucherDuration(typedPrices, duration, { ...store, ...patch }, preserveProposalDuration)
        : findOutOfPocketPriceInfo(outOfPocketPriceInfos, duration)?.duration ?? null;
      // Use the same fallback that the rendered form uses for a duration absent from the table.
      const chosen = effective ?? duration;
      if (fields.has("duration") && store.duration === null && chosen) patch.duration = chosen;
      let autoEndDate: string | null = null;
      let usedKeptEndDate = false;
      if (fields.has("endDate") && !store.endDate) {
        const keptEndDate = keptDerivationsRef.current.endDate;
        const drivingEdit = durationEditedDuringWaitRef.current || startEditedDuringWaitRef.current || serviceDaysEditedRef.current;
        if (drivingEdit && keptEndDate && keptEndDate.startDate === proposalStartDate
          && keptEndDate.duration === chosen && keptEndDate.serviceDaysKey === serviceDaysKey) {
          patch.endDate = keptEndDate.value;
          autoEndDate = keptEndDate.value || null;
          usedKeptEndDate = true;
        } else if (!calendarReady && ((!patch.endDate && (patch.startDate || patch.duration)) || (mayDeriveEndDate && chosen))) {
          return null;
        } else if (mayDeriveEndDate && chosen) {
          try {
            autoEndDate = serviceCalendar.calcEndDateBusinessDays(proposalStartDate, chosen);
          } catch {
            return null;
          }
          if (!autoEndDate) return null;
          patch.endDate = autoEndDate;
        }
      }
      return { chosen, effective, autoEndDate, usedKeptEndDate };
    };

    const observed = [firstYear, secondYear, thirdYear];
    const abort = { status: "abort" } as const;
    const resolve = (reduced: boolean) => {
      const visited = new Set<number>();
      let year = initialProposalYear;
      // Each hop must visit a fresh observed key, or the chain cannot settle.
      for (;;) {
        if (visited.has(year)) return abort;
        visited.add(year);
        const lookup = observed.find((entry) => entry.year === year);
        if (!lookup) return abort;
        const type = reduced ? store.type : lookup.type;
        const typed = type ? lookup.typed : undefined;
        if (isLookupBusy(lookup.catalog) || (typed && isLookupBusy(typed))) return null;
        // Only a year the resolution visits is a dependency of this proposal.
        if (lookup.catalog.isError || typed?.isError) return abort;
        if (lookup.catalog.isDataComplete === false) return null;

        const patch = reduced ? { ...contractDirect.basic } : { ...contractDirect.basic, ...contractDirect.prices };
        if (type && !store.type) patch.type = type;
        const period = buildPeriod(
          patch, typed?.data, reduced ? undefined : lookup.match, reduced ? undefined : contractPrefill.duration,
        );
        if (!period) return null;

        const finalYear = voucherYear ?? resolveVoucherLookupYear(patch.endDate ?? store.endDate, voucherYears);
        if (finalYear !== year) {
          year = finalYear;
          continue;
        }
        if (!reduced && hasContractPrices && !lookup.catalog.data?.length) return abort;

        // The ordinary fill is part of this decision, not a subsequent effect.
        const useContractPrices = !reduced && shouldUseContractPrices;
        if (!store.voucherClient && !useContractPrices && !store.pricesManuallyEdited && fields.has("fullPrice")
          && period.chosen && (isOutOfPocketPriceLoading || isOutOfPocketPriceFetching)) return null;
        const selected = store.voucherClient
          ? typed?.data?.find((row) => Number(row.duration) === period.effective)
          : findOutOfPocketPriceInfo(outOfPocketPriceInfos, period.effective);
        const tableAmounts = !useContractPrices && !store.pricesManuallyEdited && selected
          ? getTableAmounts(selected, store.voucherClient) : null;
        if (tableAmounts) {
          for (const field of PRICE_FIELDS) {
            if (fields.has(field)) patch[field] = tableAmounts[field];
          }
        }
        if (durationEditedDuringWaitRef.current) {
          const finalRow = store.voucherClient
            ? typed?.data?.find((row) => Number(row.duration) === period.chosen)
            : undefined;
          applyKeptPrices(patch, keptDerivationsRef.current.prices, year, finalRow && getTableAmounts(finalRow, true));
        }

        return {
          status: "resolved", patch, type, year, typedPrices: typed?.data, ...period,
          filledFromTable: Boolean(tableAmounts), pricesManuallyEdited: useContractPrices,
        } as const;
      }
    };

    const checksSavedAllocation = hasSavedAllocation && showsVoucherAllocation;
    // An opening refetch can fail while the cache still serves the form's pickers.
    const contractEmployees = isEmployeesError ? [] : employees;
    const primary = fields.has("primaryEmployeeId") && store.primaryEmployeeId === null
      ? findEmployeeByContractPrefill(contractEmployees, contractPrefill.primaryEmployeeName, contractPrefill.primaryEmployeePhone)
      : undefined;
    const secondary = fields.has("secondaryEmployeeId") && store.secondaryEmployeeId === null
      ? findEmployeeByContractPrefill(contractEmployees, contractPrefill.secondaryEmployeeName, contractPrefill.secondaryEmployeePhone)
      : undefined;
    const extraIds = Object.values(store.babyDraft.extraProviders);
    const nextPrimary = primary && ![store.secondaryEmployeeId, ...extraIds].includes(primary.id)
      ? primary.id : store.primaryEmployeeId;

    const decideStaff = ({ patch, type, year, typedPrices }: {
      patch: ContractPrefillPatch;
      type: string;
      year: number;
      typedPrices: readonly VoucherPriceInfo[] | undefined;
    }) => {
      const allocationFor = (ids: typeof providerIds) => resolveClientBabyDraft({
        type,
        year,
        catalogCodes: typedPrices?.flatMap(({ type }) => type ? [type] : []) ?? [],
        draft: store.babyDraft,
        ids,
        babies: allocationSnapshot?.babies ?? [],
        historicalMaxOrdinal: allocationSnapshot?.historicalMaxOrdinal,
      });
      const allocationIsBlocked = (ids: typeof providerIds) => {
        const gate = getAllocationSaveGate({
          shouldWriteAllocation: true, resolvedDraft: allocationFor(ids), isEditMode, allocationVersion, type,
        });
        return gate.problem || gate.missingPayload || gate.requiresRetirement(retirementConfirmation);
      };
      const capacity = showsVoucherAllocation && secondary ? allocationFor(providerIds).rules?.providerCapacity ?? null : null;
      const nextSecondary = secondary && nextPrimary !== null && ![nextPrimary, ...extraIds].includes(secondary.id)
        && getProviderSlotView({
          slot: 1, capacity, hasHistoricalEmployee: Boolean(historicalStaff?.[1]),
        }) === "autocomplete" ? secondary.id : store.secondaryEmployeeId;
      if (nextPrimary !== store.primaryEmployeeId || nextSecondary !== store.secondaryEmployeeId) {
        if (!checksSavedAllocation || !allocationIsBlocked({ ...providerIds, 0: nextPrimary, 1: nextSecondary })) {
          if (nextPrimary !== store.primaryEmployeeId) patch.primaryEmployeeId = nextPrimary;
          if (nextSecondary !== store.secondaryEmployeeId) patch.secondaryEmployeeId = nextSecondary;
        }
      }
      return allocationIsBlocked;
    };

    const full = resolve(false);
    if (!full || full.status === "abort") return full;
    // A failed calendar may have display data, but cannot settle a contract-driven period.
    const fullHasContractPeriod = full.patch.startDate !== undefined || full.patch.duration !== undefined
      || (full.patch.endDate !== undefined && !full.usedKeptEndDate);
    if (!calendarReady && fullHasContractPeriod) return null;
    const allocationIsBlocked = decideStaff(full);
    const typeBlocksSave = Boolean(checksSavedAllocation && full.patch.type && allocationIsBlocked({
      ...providerIds, 0: full.patch.primaryEmployeeId ?? store.primaryEmployeeId, 1: full.patch.secondaryEmployeeId ?? store.secondaryEmployeeId,
    }));
    const asksForConfirmation = ({ patch, chosen }: typeof full) => {
      if (!calendarReady) return false;
      const form = { ...store, ...patch, duration: chosen, serviceStatus: store.serviceStatus || null };
      const startDate = isoOrNull(form.startDate);
      const endDate = isoOrNull(form.endDate);
      return needsPeriodConfirmation({
        startDate, endDate, duration: chosen, calendar: serviceCalendar,
        baseline: getEditBaselineForSave(editBaselineRef.current, openingTablePricesRef.current, periodEdited),
        form: { ...form, startDate, endDate },
      });
    };
    const publish = ({ patch, filledFromTable, autoEndDate, effective, pricesManuallyEdited }: typeof full) => ({
      status: "publish", patch, filledFromTable, autoEndDate, effectiveDuration: effective, pricesManuallyEdited,
    } as const);
    if (!typeBlocksSave && !asksForConfirmation(full)) return publish(full);

    // Both gates use the same reduction. Staff are re-evaluated with the stored type and reduced year.
    const reduced = resolve(true);
    if (!reduced || reduced.status === "abort") return reduced;
    decideStaff(reduced);
    if (!typeBlocksSave && asksForConfirmation(reduced)) return publish(full);
    const hasBasicCandidate = CONTRACT_BASIC_FIELDS.some((field) => fields.has(field) && contractPrefill[field]);
    if (!hasBasicCandidate && reduced.patch.primaryEmployeeId === undefined && reduced.patch.secondaryEmployeeId === undefined) {
      return abort;
    }
    return publish(reduced);
  };

  useEffect(() => {
    if (!waiting || !editingClient?.eDocId) return;
    // Run after the ordinary derivations, including writes kept in this render.
    if (useClientWizardStore.getState() !== store) return;
    const mustAbort = editingContractState === "failed" || waiting.expired || Date.now() >= waiting.deadline;
    const contractProposal = mustAbort ? null : decideContractProposal();
    const endWait = () => {
      keptDerivationsRef.current = { prices: {} };
      setKeptEndDateForLookup(undefined);
      durationEditedDuringWaitRef.current = false;
      startEditedDuringWaitRef.current = false;
      setContractWait(null);
    };
    if (mustAbort || contractProposal?.status === "abort") {
      const { prices, duration, endDate } = keptDerivationsRef.current;
      const patch: ContractPrefillPatch = {};
      if (duration !== undefined) patch.duration = duration;
      if (endDate) patch.endDate = endDate.value;
      const finalYear = voucherYear ?? resolveVoucherLookupYear(patch.endDate ?? store.endDate, voucherYears);
      const finalPrices = finalYear === resolvedVoucherYear ? voucherPriceInfos
        : finalYear === abortYear ? abortYearPrices : undefined;
      const finalRow = store.voucherClient
        ? finalPrices?.find((row) => Number(row.duration) === (duration === undefined ? chosenDuration : duration))
        : undefined;
      applyKeptPrices(patch, prices, finalYear, finalRow && getTableAmounts(finalRow, true));
      if (Object.keys(patch).length) useClientWizardStore.setState(patch);
      endWait();
      return;
    }
    if (!contractProposal) return;

    const { patch, filledFromTable, autoEndDate, effectiveDuration, pricesManuallyEdited } = contractProposal;
    if (CONTRACT_SERVICE_FIELDS.some((field) => waiting.fields.has(field))) {
      setContractServiceDecision("service-and-period");
      previousServicePeriodRef.current = {
        startDate: patch.startDate ?? store.startDate,
        duration: effectiveDuration,
        serviceDaysKey,
      };
      endDateCalcSkippedRef.current = false;
      if (patch.endDate) {
        autoEndDateRef.current = autoEndDate;
        setEndDateUnsupported(false);
      }
      if (filledFromTable && !periodEdited) {
        const openingPrices = { ...openingTablePricesRef.current };
        for (const field of PRICE_FIELDS) {
          if (patch[field] !== undefined) openingPrices[field] = patch[field];
        }
        openingTablePricesRef.current = openingPrices;
      }
    }
    useClientWizardStore.setState({ ...patch, ...(pricesManuallyEdited && { pricesManuallyEdited: true }) });
    endWait();
  });

  useEffect(() => {
    if (pendingDurationConfirmation === null) return;
    if (pendingDurationConfirmation !== serviceDateDurationCheck.periodKey) {
      setPendingDurationConfirmation(null);
    }
  }, [pendingDurationConfirmation, serviceDateDurationCheck.periodKey]);

  const clearAllocationFields = (...fields: ClientWizardFieldId[]) => {
    if (fields.includes("babyCount")) setAllocationBodyTooLarge(false);
    if (validatedAllocationField && fields.includes(validatedAllocationField)) {
      setValidatedAllocationField(undefined);
    }
    if (failedAllocation) {
      setClearedAllocationFields((previous) => new Set([...previous, ...fields]));
    }
  };

  const changeProvider = (slot: ProviderSlot, employeeId: number | null) => {
    if (isEditMode && !allocationSnapshot) {
      if (slot === 0 || slot === 1) setField(CLIENT_PROVIDER_FIELDS[slot], employeeId);
      return;
    }
    const current = useClientWizardStore.getState();
    const next = changeClientProvider(slot, employeeId, {
      0: current.primaryEmployeeId,
      1: current.secondaryEmployeeId,
      ...current.babyDraft.extraProviders,
    }, current.babyDraft, latestProviderCapacity.current ?? 2);
    if (!next) return;
    clearAllocationFields(CLIENT_PROVIDER_FIELDS[slot]);
    if (slot === 0 || slot === 1) setField(CLIENT_PROVIDER_FIELDS[slot], next.ids[slot]);
    else setBabyDraft(next.draft);
  };

  const releaseDecidedPeriod = () => {
    setContractServiceDecision((decision) => decision === "service-and-period" ? "service" : decision);
  };

  const writeServiceChoice = (...[field, value]: ["duration", number | null] | [typeof PRICE_FIELDS[number], string]) => {
    if (field === "duration") {
      setField(field, value);
      if (contractFields?.has(field)) keptDerivationsRef.current.duration = value;
    } else {
      setField(field, value);
      if (contractFields?.has(field)) keptDerivationsRef.current.prices[field] = { value };
    }
  };

  const handleTypeChange = (newType: string) => {
    previousTableFillRef.current = null;
    setContractServiceDecision(null);
    hasUserEditedServicePeriodRef.current = true;
    clearAllocationFields("type", "fetalType", "babyCount");
    setField("type", newType);
    writeServiceChoice("duration", null);
    if (!pricesManuallyEdited) {
      for (const field of PRICE_FIELDS) writeServiceChoice(field, "");
    }
  };

  const handleVoucherYearChange = (newYear: string) => {
    previousTableFillRef.current = null;
    setContractServiceDecision(null);
    hasUserEditedServicePeriodRef.current = true;
    clearAllocationFields("voucherYear", "type");
    const parsedYear = Number(newYear);
    setVoucherYear(Number.isNaN(parsedYear) ? null : parsedYear);
    writeServiceChoice("duration", null);
    if (!pricesManuallyEdited) {
      for (const field of PRICE_FIELDS) writeServiceChoice(field, "");
    }
  };

  const handlePriceChange = (field: "fullPrice" | "grant" | "actualPrice", value: string) => {
    setContractServiceDecision(null);
    hasUserEditedServicePeriodRef.current = true;
    setPricesManuallyEdited(true);
    writeServiceChoice(field, value);
  };

  const handleVoucherClientChange = (voucherClient: boolean) => {
    previousTableFillRef.current = null;
    setContractServiceDecision(null);
    hasUserEditedServicePeriodRef.current = true;
    clearAllocationFields("type");
    setPricesManuallyEdited(false);
    setField("voucherClient", voucherClient);
    setField("type", "");
    writeServiceChoice("duration", null);
    for (const field of PRICE_FIELDS) writeServiceChoice(field, "");
  };

  const isStepSatisfied = (step: number): boolean => {
    switch (step) {
      case 0:
        if (!store.name.trim()) return false;
        if (fieldMessages.invalidFields(STEP_VALIDATED_FIELDS[0]).length > 0) return false;
        if (isUsingOriginalPhone) return true;

        if (isCheckingPhoneDuplicate) {
          return false;
        }

        if (hasPhoneDuplicateCheckFailed) {
          return false;
        }

        if (lastCheckedPhoneDigits !== phoneDigits) {
          return false;
        }

        if (isPhoneDuplicate) return false;

        return true;
      case 1:
        return !allocationProblem;
      case 2:
        return fieldMessages.invalidFields(STEP_VALIDATED_FIELDS[2]).length === 0;
      case 3:
        return true;
      default:
        return true;
    }
  };

  const validateStep = (step: number): boolean => {
    if (isStepSatisfied(step)) return true;

    if (step === 1 && allocationProblemField) {
      setValidatedAllocationField(allocationProblemField);
      focusWizardField(allocationProblemField);
      return false;
    }

    // Each problem is already shown in its own field's message slot; reveal them
    // all and take the user to the first one. Only the failed duplicate-check
    // request (which belongs to no single field) is reported as a toast.
    fieldMessages.markSubmitted();
    const invalidFields = fieldMessages.invalidFields(STEP_VALIDATED_FIELDS[step] ?? []);
    if (invalidFields.length > 0) {
      focusFirstInvalidField(invalidFields);
    } else if (step === 0) {
      if (hasPhoneDuplicateCheckFailed) {
        showErrorToast(PHONE_DUPLICATE_CHECK_FAILED_MESSAGE);
      }
      focusFirstInvalidField(["phone"]);
    }

    return false;
  };

  const handleStepChange = (newStep: number) => {
    if (newStep > currentStep && (!canMoveForwardTo(newStep) || !validateStep(currentStep))) return;
    setCurrentStep(newStep);
  };

  const handleMutationError = async (
    err: unknown,
    endDateGuardSent: boolean,
    allowStartDateConfirmation: boolean,
    capturedKey: string,
    updateDto?: UpdateClientDto,
    confirmedPeriod?: string,
    submitted?: ClientAllocationWrite,
  ): Promise<void> => {
    const responseData = (err as { response?: { data?: unknown } } | null)?.response?.data;
    if (
      editingClientId === null
      && responseData
      && typeof responseData === "object"
      && !Array.isArray(responseData)
      && (responseData as { code?: unknown }).code === "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED"
      && Array.isArray((responseData as { unavailableEmployees?: unknown }).unavailableEmployees)
    ) {
      const unavailableEmployees = (
        responseData as { unavailableEmployees: unknown[] }
      ).unavailableEmployees.flatMap((employee) => {
        if (!employee || typeof employee !== "object" || Array.isArray(employee)) return [];
        const { id, name } = employee as { id?: unknown; name?: unknown };
        return Number.isInteger(id) && typeof name === "string"
          ? [{ id: id as number, name }]
          : [];
      });
      if (unavailableEmployees.length > 0) {
        setPendingUnavailableEmployeeConfirmation({
          employees: unavailableEmployees,
          ...(confirmedPeriod ? { confirmedPeriod } : {}),
        });
        setErrorState(null);
        setHasUnknownMutationOutcome(false);
        return;
      }
    }
    const normalized = normalizeApiError(err, {
      locale: locale === "en" ? "en-US" : "ko-KR",
      operation: "mutation",
    });
    if (capturedKey !== lastInitializedFormKeyRef.current || !mountedRef.current) return;
    const problem = normalized.problem;
    if (editingClientId !== null && normalized.status === 409
      && problem?.errors?.some(({ pointer }) => pointer === "/expectedAllocationVersion")) {
      // Refetch the cache without changing the open draft or its original version.
      // Mobile blocks saves until reopen. Desktop can resend and get another 409.
      setHasStaleAllocation(true);
      setFailedAllocation(submitted);
      setClearedAllocationFields(new Set());
      setCurrentStep(1);
      setErrorState({
        ...normalized,
        message: CLIENT_ALLOCATION_STALE_MESSAGE,
        problem: { ...problem, errors: problem.errors.filter(({ pointer }) => pointer !== "/expectedAllocationVersion") },
      });
      void refetchClient();
      return;
    }
    // Only the initial update may open confirmations or silently retry a lock.
    const lock = normalized.problem?.startDateLock;
    if (
      allowStartDateConfirmation && editingClientId !== null && updateDto
      && normalized.status === 409
      && normalized.problem?.code === "SERVICE_RECORD_START_DATE_LOCKED"
      && lock
    ) {
      if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
      setErrorState(null);
      if (!lock.serviceStarted && lock.recordedSessionCount === 0) {
        await retryStartDateChange("CONFIRM_STARTED", { id: editingClientId, dto: updateDto });
      } else {
        setStartDateConfirmation({
          id: editingClientId,
          dto: updateDto,
          lock,
          step: lock.serviceStarted ? "started" : "records",
        });
      }
      return;
    }
    // The save carried the end date this form was opened with and the backend found it moved.
    if (
      endDateGuardSent
      && normalized.status === 409
      && normalized.problem?.code === END_DATE_CHANGED_PROBLEM_CODE
    ) {
      setErrorState({ ...normalized, message: CLIENT_END_DATE_CHANGED_MESSAGE });
      setHasUnknownMutationOutcome(false);
      return;
    }
    // A handover the server cannot re-lay on its own: send the admin to the schedule editor.
    if (
      normalized.status === 409
      && responseData
      && typeof responseData === "object"
      && (responseData as { scheduleCode?: unknown }).scheduleCode === MANUAL_SCHEDULE_REQUIRED_CODE
    ) {
      setErrorState({ ...normalized, message: t(locale, "clients.form.error-manual-schedule") });
      setHasUnknownMutationOutcome(false);
      return;
    }
    setFailedAllocation(submitted);
    setClearedAllocationFields(new Set());
    if (submitted && normalized.problem?.errors?.some((error) => {
      const field = getClientWizardFieldId(error, submitted);
      return field !== undefined && getClientWizardFieldStep(field) === 1;
    })) {
      setCurrentStep(1);
    }
    setErrorState(normalized);
    if (normalized.outcome === "UNKNOWN" || normalized.outcome === "PARTIALLY_APPLIED") {
      setHasUnknownMutationOutcome(true);
    }
  };

  const rejectOversizedAllocationBody = (dto: CreateClientDto | UpdateClientDto): boolean => {
    if (dto.providers === undefined || !isClientAllocationBodyTooLarge(dto)) return false;
    setAllocationBodyTooLarge(true);
    focusWizardField("babyCount");
    return true;
  };

  const retryStartDateChange = async (
    startDateChangeMode: NonNullable<UpdateClientDto["startDateChangeMode"]>,
    request?: { id: number; dto: UpdateClientDto },
  ) => {
    const remembered = request ?? startDateConfirmation;
    const capturedKey = formSessionKey;
    if (!remembered || startDateRetryInFlightRef.current
      || !mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
    startDateRetryInFlightRef.current = true;
    setIsRetryingStartDate(true);
    try {
      const { startDateDto, employeeDto } = splitEmployeeChangeFromStartDateChange(remembered.dto);
      const retryDto: UpdateClientDto = { ...startDateDto, startDateChangeMode };
      if (rejectOversizedAllocationBody(retryDto)) {
        setStartDateConfirmation(null);
        return;
      }
      await updateClient.mutateAsync({
        id: remembered.id,
        dto: retryDto,
      });
      if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
      if (employeeDto) {
        try {
          await updateClient.mutateAsync({ id: remembered.id, dto: employeeDto });
        } catch (err: unknown) {
          if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
          setStartDateConfirmation(null);
          const normalized = normalizeApiError(err, {
            locale: locale === "en" ? "en-US" : "ko-KR",
            operation: "mutation",
          });
          if (normalized.outcome === "UNKNOWN") {
            setErrorState(normalized);
          } else {
            const msg = t(locale, "clients.form.error-employee-after-start-date");
            setErrorState({ ...normalized, message: msg });
          }
          if (normalized.outcome === "UNKNOWN" || normalized.outcome === "PARTIALLY_APPLIED") {
            setHasUnknownMutationOutcome(true);
          }
          return;
        }
        if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
      }
      setStartDateConfirmation(null);
      setErrorState(null);
      setHasUnknownMutationOutcome(false);
      startNavigation();
      router.push(clientsReturnHref);
    } catch (err: unknown) {
      if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
      setStartDateConfirmation(null);
      const submitted = remembered.dto.providers === undefined ? undefined : remembered.dto;
      await handleMutationError(err, remembered.dto.expectedEndDate !== undefined, false, capturedKey, undefined, undefined, submitted);
    } finally {
      startDateRetryInFlightRef.current = false;
      setIsRetryingStartDate(false);
    }
  };

  const dismissStartDateConfirmation = () => {
    if (!startDateRetryInFlightRef.current) setStartDateConfirmation(null);
  };

  const handleComplete = async (
    confirmedPeriod?: string,
    confirmedUnavailableEmployeeIds?: number[],
  ) => {
    if (submissionInFlightRef.current || hasUnknownMutationOutcome
      || startDateConfirmation || startDateRetryInFlightRef.current
      || hasStaleAllocation || isLoadingEditForm || waiting) return;
    setAllocationSaveMessage(null);
    setAllocationBodyTooLarge(false);
    // The saved period and its duration check depend on the branch calendar.
    if (!calendarReady || endDateUnsupported) {
      // Close the confirmations so they do not hide the calendar notice.
      setPendingDurationConfirmation(null);
      setPendingUnavailableEmployeeConfirmation(null);
      return;
    }
    if (!validateStep(currentStep)) return;
    if (currentStep !== 1 && !validateStep(1)) {
      setPendingDurationConfirmation(null);
      setPendingUnavailableEmployeeConfirmation(null);
      return;
    }

    setPendingUnavailableEmployeeConfirmation(null);
    const submittedAllocation = shouldWriteAllocation ? resolvedDraft.payload : undefined;
    if (allocationSaveGate.missingPayload) {
      setPendingDurationConfirmation(null);
      setAllocationSaveMessage(CLIENT_ALLOCATION_STALE_MESSAGE);
      return;
    }
    if (isFirstMultiBabyAllocation({
      isEditMode,
      client: allocationSnapshot,
      shouldWriteAllocation,
      allocation: resolvedDraft.allocation,
    })) {
      setPendingDurationConfirmation(null);
      setErrorState(null);
      setAllocationSaveMessage(FIRST_MULTI_BABY_ALLOCATION_MESSAGE);
      return;
    }
    if (allocationSaveGate.requiresRetirement(confirmedBabyRetirementRef.current)) {
      setPendingDurationConfirmation(null);
      setPendingBabyRetirement(retirementKey);
      return;
    }
    submissionInFlightRef.current = true;
    let endDateGuardSent = false;
    let updateDto: UpdateClientDto | undefined;
    const capturedKey = formSessionKey;

    try {
      const fresh = await refreshForSave();
      if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
      setCalendarSaveFailed(!fresh.ok);
      if (!fresh.ok) {
        // Close the duration dialog so it does not hide the calendar notice.
        setPendingDurationConfirmation(null);
        return;
      }
      // An explicit save still refreshes and, if needed, recalculates the
      // period. Save gates likewise use the current lookups, not the decision.
      let recalculatedEnd = store.endDate;
      const freshServiceCalendar = fresh.calendar.withServiceDays(serviceDays);
      if (autoEndDateRef.current === store.endDate
        && (hasUserEditedServicePeriodRef.current || serviceDaysEditedRef.current)
        && store.startDate && chosenDuration) {
        try {
          recalculatedEnd = freshServiceCalendar.calcEndDateBusinessDays(store.startDate, chosenDuration) ?? store.endDate;
        } catch {
          setEndDateUnsupported(true);
          setPendingDurationConfirmation(null);
          return;
        }
      }
      if (fresh.changed || recalculatedEnd !== store.endDate) {
        if (recalculatedEnd !== store.endDate) {
          autoEndDateRef.current = recalculatedEnd;
          setField("endDate", recalculatedEnd);
        }
        setCalendarSaveMessage(CALENDAR_CHANGED_FOR_SAVE_MESSAGE);
        setPendingDurationConfirmation(null);
        return;
      }
      setCalendarSaveMessage(null);
      // What this save would write, as the update body sees the form.
      const currentForm: ClientUpdateFormFields = {
        name: store.name,
        birthday: store.birthday || null,
        dueDate: isoOrNull(store.dueDate) ?? "",
        birthDate: isoOrNull(store.birthDate) ?? "",
        address: store.address || null,
        phone: store.phone || null,
        primaryEmployeeId: store.primaryEmployeeId,
        secondaryEmployeeId: store.secondaryEmployeeId,
        type: store.type,
        duration: chosenDuration,
        fullPrice: store.fullPrice,
        grant: store.grant,
        actualPrice: store.actualPrice,
        startDate: isoOrNull(store.startDate) ?? "",
        endDate: isoOrNull(store.endDate) ?? "",
        careCenter: store.careCenter,
        voucherClient: store.voucherClient,
        breastPump: store.breastPump,
        allowSaturdayService: store.allowSaturdayService,
        allowSundayService: store.allowSundayService,
        allowHolidayService: store.allowHolidayService,
        serviceStatus: store.serviceStatus || null,
        areaId: store.areaId,
      };
      const storedBaseline = editingClientId !== null ? editBaselineRef.current : null;
      const editBaseline = getEditBaselineForSave(storedBaseline, openingTablePricesRef.current, hasUserEditedServicePeriodRef.current);
      if (editingClientId !== null && !editBaseline) {
        // The client has not been loaded into the form yet; there is nothing to compare against.
        setPendingDurationConfirmation(null);
        return;
      }
      const startDate = isoOrNull(store.startDate);
      const endDate = isoOrNull(store.endDate);
      const periodKey = getServiceDateDurationPeriodKey(startDate, endDate, chosenDuration);
      const hasMismatch = needsPeriodConfirmation({
        startDate, endDate, duration: chosenDuration, calendar: freshServiceCalendar, baseline: editBaseline, form: currentForm,
      });
      if (hasMismatch && confirmedPeriod !== periodKey) {
        setPendingDurationConfirmation(periodKey);
        return;
      }
      setPendingDurationConfirmation(null);
      const durationConfirmation = hasMismatch && confirmedPeriod === periodKey
        ? { allowBusinessDayMismatch: true } : {};
      const createFields = {
        name: store.name,
        birthday: store.birthday || null,
        dueDate: isoOrNull(store.dueDate),
        birthDate: isoOrNull(store.birthDate),
        address: store.address || null,
        phone: store.phone || null,
        duration: chosenDuration || null,
        ...durationConfirmation,
        ...(confirmedUnavailableEmployeeIds
          ? { confirmedUnavailableEmployeeIds }
          : {}),
        fullPrice: store.fullPrice || null,
        grant: store.voucherClient ? store.grant || null : "0",
        actualPrice: store.voucherClient ? store.actualPrice || null : store.fullPrice || null,
        startDate: isoOrNull(store.startDate),
        endDate: isoOrNull(store.endDate),
        careCenter: store.careCenter,
        voucherClient: store.voucherClient,
        breastPump: store.breastPump,
        allowSaturdayService: store.allowSaturdayService,
        allowSundayService: store.allowSundayService,
        allowHolidayService: store.allowHolidayService,
        // 고객-04: creating always starts at 예약 전, whatever a prefill carried.
        serviceStatus: "pre_booking",
        areaId: store.areaId || null,
      } satisfies Omit<CreateClientDto, "primaryEmployeeId" | "secondaryEmployeeId" | "type">;
      if (editingClientId !== null && editBaseline) {
        // Send only what the user changed since the form was opened; see `editBaselineRef`.
        updateDto = buildClientUpdatePayload({
          baseline: editBaseline,
          current: {
            ...currentForm,
            primaryEmployeeId: getProviderSlotView({
              slot: 0, capacity: providerCapacity, hasHistoricalEmployee: Boolean(historicalStaff?.[0]),
            }) === "autocomplete" ? currentForm.primaryEmployeeId : editBaseline.primaryEmployeeId,
            secondaryEmployeeId: getProviderSlotView({
              slot: 1, capacity: providerCapacity, hasHistoricalEmployee: Boolean(historicalStaff?.[1]),
            }) === "autocomplete" ? currentForm.secondaryEmployeeId : editBaseline.secondaryEmployeeId,
          },
          allowBusinessDayMismatch: hasMismatch && confirmedPeriod === periodKey,
          allocation: submittedAllocation && allocationVersion
            ? { ...submittedAllocation, expectedAllocationVersion: allocationVersion }
            : undefined,
        });
        endDateGuardSent = updateDto.expectedEndDate !== undefined;
        if (rejectOversizedAllocationBody(updateDto)) return;
        await updateClient.mutateAsync({ id: editingClientId, dto: updateDto });
      } else {
        const voucherType = store.voucherClient ? store.type || null : null;
        if (submittedAllocation && !voucherType) {
          setAllocationSaveMessage(CLIENT_ALLOCATION_STALE_MESSAGE);
          return;
        }
        const dto: CreateClientDto = submittedAllocation && voucherType
          ? { ...createFields, ...submittedAllocation, voucherClient: true, type: voucherType }
          : {
              ...createFields,
              primaryEmployeeId: store.primaryEmployeeId,
              secondaryEmployeeId: store.secondaryEmployeeId,
              type: voucherType,
            };
        if (rejectOversizedAllocationBody(dto)) return;
        await createClient.mutateAsync(dto);
      }
      setErrorState(null);
      setHasUnknownMutationOutcome(false);
      startNavigation();
      router.push(clientsReturnHref);
    } catch (err: unknown) {
      await handleMutationError(err, endDateGuardSent, true, capturedKey, updateDto, confirmedPeriod, submittedAllocation);
    } finally {
      submissionInFlightRef.current = false;
    }
  };

  const handleEmployeeCreated = (newEmployee: Employee) => {
    if (employeeDialogTarget !== null) changeProvider(employeeDialogTarget, newEmployee.id);
  };

  const activeStep = Math.min(currentStep, WIZARD_STEPS.length - 1);
  const isFirstStep = activeStep === 0;
  const isLastStep = activeStep === WIZARD_STEPS.length - 1;
  const activeStepMeta = WIZARD_STEPS[activeStep];
  const progress = ((activeStep + 1) / WIZARD_STEPS.length) * 100;
  // 고객-04: a new client is always 예약 전, and a save can no longer move a client between 예약 전 and
  // 대기·진행·완료 (only [예약 확정] does), so the select offers only what the server accepts.
  const serviceStatusOptions = getServiceStatusFormOptions({
    isCreate: !isEditMode,
    bookingConfirmedAt: editingClient?.bookingConfirmedAt,
    currentStatus: editingClient?.serviceStatus ?? "pre_booking",
  });
  const isBookingUnconfirmed = !isEditMode || editingClient?.bookingConfirmedAt == null;
  const clientsReturnHref = editingClientId !== null ? `/clients?id=${editingClientId}` : "/clients";
  const isSaving = createClient.isPending || updateClient.isPending || isNavigationPending || isRetryingStartDate;
  const saveProblemMessage = errorState?.message ?? allocationSaveMessage;
  const structuredErrors = useMemo(
    () => presentClientWizardErrors(errorState?.problem?.errors ?? [], locale, failedAllocation)
      .filter(({ fieldId }) => !fieldId || !clearedAllocationFields.has(fieldId)),
    [errorState, locale, failedAllocation, clearedAllocationFields],
  );
  const fieldErrorMessageIds = useMemo(() => {
    const ids: Record<LegacyClientWizardFieldId, string[]> & Partial<Record<ClientWizardFieldId, string[]>> = {
      name: [],
      phone: [],
      birthday: [],
      dueDate: [],
      birthDate: [],
      address: [],
      primaryEmployeeId: [],
      secondaryEmployeeId: [],
      type: [],
      duration: [],
      fullPrice: [],
      grant: [],
      actualPrice: [],
      startDate: [],
      endDate: [],
      careCenter: [],
      voucherClient: [],
      breastPump: [],
      allowSaturdayService: [],
      allowSundayService: [],
      allowHolidayService: [],
      serviceStatus: [],
    };
    structuredErrors.forEach((problemError) => {
      if (problemError.fieldId) {
        (ids[problemError.fieldId] ??= []).push(problemError.summaryId);
      }
    });
    return ids;
  }, [structuredErrors]);
  // The slot's own error plus any server-reported error on the same field.
  const fieldHasError = (
    field: WizardValidatedField,
    slot: SlotMessage | null = fieldMessages.slot(field),
  ): boolean => slot?.tone === "err" || fieldErrorMessageIds[field].length > 0;
  const describedBy = (field: WizardValidatedField): string =>
    [`${field}-message`, ...fieldErrorMessageIds[field]].join(" ");
  const durationMessage = pickSlotMessage(
    (store.voucherClient ? isVoucherPriceUnavailable : isOutOfPocketPriceError)
      ? { text: "요금 정보를 불러오지 못했어요", tone: "err" }
      : null,
  );
  const allocationMessage = (field: ClientWizardFieldId): SlotMessage | null => {
    if (allocationProblem && allocationProblemField === field && validatedAllocationField === field) {
      return { text: allocationProblem.text, tone: "err" };
    }
    if (field === "babyCount" && allocationBodyTooLarge) {
      return { text: CLIENT_BABY_COUNT_LIMIT_MESSAGE, tone: "err" };
    }
    const problem = failedAllocation && structuredErrors.find(({ fieldId }) => fieldId === field);
    return problem ? { text: problem.detail, tone: "err" } : null;
  };
  const allocationControlProps = (field: ClientWizardFieldId, slot: SlotMessage | null) => ({
    "aria-invalid": slot?.tone === "err" || Boolean(fieldErrorMessageIds[field]?.length),
    "aria-describedby": slot ? `${field}-message` : [`${field}-message`, ...(fieldErrorMessageIds[field] ?? [])].join(" "),
  });

  useEffect(() => {
    if (!saveProblemMessage) return;

    const timeoutId = window.setTimeout(() => {
      errorSummaryRef.current?.scrollIntoView?.({ block: "start" });
      errorSummaryRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [errorState, saveProblemMessage]);

  const focusWizardField = (fieldId: ClientWizardFieldId) => {
    // A fixed-count reduction has no numeric control. The fetal type drives its count.
    if (fieldId === "babyCount" && resolvedDraft.minimumCount === undefined) fieldId = "fetalType";
    const focusTarget = () => {
      const element = document.getElementById(fieldId);
      const target = element?.matches("input,select,button,textarea,[tabindex]")
        ? element
        : element?.querySelector<HTMLElement>("input,select,button,textarea,[tabindex]");
      if (target?.matches(":disabled")) {
        const row = target.closest<HTMLElement>('[data-slot="form-row"]');
        window.setTimeout(() => row?.focus(), 0);
      } else {
        target?.focus();
      }
    };

    const targetStep = getClientWizardFieldStep(fieldId);
    if (targetStep !== activeStep) {
      if (targetStep > activeStep && !canMoveForwardTo(targetStep)) return;
      setCurrentStep(targetStep);
      window.setTimeout(focusTarget, 0);
      return;
    }

    focusTarget();
  };

  const goBackToClients = () => {
    if (isSaving) return;
    if (isContractWaiting) setContractWait(null);
    router.push(clientsReturnHref);
  };

  const handlePrev = () => {
    if (isFirstStep) return;
    setCurrentStep(activeStep - 1);
  };

  const handleNext = () => {
    if (isLastStep) {
      void handleComplete();
      return;
    }

    handleStepChange(activeStep + 1);
  };

  const isWaitingForPrimaryAction = isContractWaiting && (isLastStep || !canMoveForwardTo(activeStep + 1));
  const isPrimaryLoading = isSaving || isWaitingForPrimaryAction;
  const isPrimaryDisabled = isPrimaryLoading || isLoadingEditForm || hasUnknownMutationOutcome
    || (isLastStep && (hasStaleAllocation || !calendarReady || endDateUnsupported));
  const fetalTypeMessage = allocationMessage("fetalType")
    ?? (resolvedDraft.minimumCount === undefined ? allocationMessage("babyCount") : null);
  const savedBabySlots = pendingBabyRetirement && allocationSnapshot
    ? new Map(getSavedClientBabyRows(allocationSnapshot).map(({ field, providerSlot }) => [field, providerSlot]))
    : undefined;
  const savedProviderIds = savedBabySlots && allocationSnapshot
    && (allocationSnapshot.providers !== undefined || allocationSnapshot.serviceStatus !== "terminated")
    ? getInitialClientProviderIds(allocationSnapshot)
    : undefined;

  return (
    <>
      <div
        className={styles.pageRoot}
        data-component="mobile_clients-new_screen_root"
        data-slot="clients-new-page-shell"
      >
        <div className={styles.navPage} data-component="mobile_clients-new_screen_root_page">
          <header className={styles.navbar} data-component="mobile_clients-new_screen_root_page_navbar">
            <button
              type="button"
              onClick={goBackToClients}
              disabled={isSaving}
              className={styles.navbarIconButton}
              aria-label="고객 목록으로 돌아가기"
            >
              <ChevronLeft aria-hidden="true" size={20} strokeWidth={2.5} />
            </button>

            <div className={styles.navbarTitle} data-component="mobile_clients-new_screen_root_page_navbar_title">{isEditMode ? "고객 정보 수정" : "새 고객 추가"}</div>

            <button
              type="button"
              onClick={goBackToClients}
              disabled={isSaving}
              className={styles.navbarIconButton}
              aria-label={isEditMode ? "고객 정보 수정 닫기" : "새 고객 추가 닫기"}
            >
              <X aria-hidden="true" size={20} strokeWidth={2.5} />
            </button>
          </header>

          <section className={styles.wizardContent} data-component="mobile_clients-new_screen_root_page_wizard">
            <div className={styles.wizardHeader} data-component="mobile_clients-new_screen_root_page_wizard_header">
              <div className={styles.progressRow} data-component="mobile_clients-new_screen_root_page_wizard_header_progress-row">
                <div className={styles.progressTrack} data-component="mobile_clients-new_screen_root_page_wizard_header_progress-row_progress-track" aria-hidden="true">
                  <div className={styles.progressFill} data-component="mobile_clients-new_screen_root_page_wizard_header_progress-row_progress-track_progress-fill" style={{ width: `${progress}%` }} />
                </div>
                <div className={styles.stepCount} data-component="mobile_clients-new_screen_root_page_wizard_header_progress-row_step-count">
                  <span>{activeStep + 1}</span> / {WIZARD_STEPS.length} 단계
                </div>
              </div>
              <h1 className={styles.stepTitle}>{activeStepMeta.title}</h1>
              <p className={styles.stepDesc}>{activeStepMeta.desc}</p>
            </div>

            <div className={styles.formScroll} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll">
              {saveProblemMessage ? (
                <Alert
                  ref={errorSummaryRef}
                  id={CLIENT_WIZARD_ERROR_SUMMARY_ID}
                  data-component={CLIENT_WIZARD_ERROR_SUMMARY_ID}
                  dataComponents={{
                    root: CLIENT_WIZARD_ERROR_SUMMARY_ID,
                    icon: `${CLIENT_WIZARD_ERROR_SUMMARY_ID}_icon`,
                    content: `${CLIENT_WIZARD_ERROR_SUMMARY_ID}_content`,
                  }}
                  variant="destructive"
                  tabIndex={-1}
                >
                  <AlertDescription data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_description`}>
                    <p data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_message`}>{saveProblemMessage}</p>
                    {structuredErrors.length > 0 ? (
                      <ul data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_items`}>
                        {structuredErrors.map((problemError, index) => {
                          const message = `${problemError.label}: ${problemError.detail}`;
                          const fieldId = problemError.fieldId;
                          return (
                            <li
                              key={problemError.summaryId}
                              id={problemError.summaryId}
                              data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_items_item-${index}`}
                            >
                              {fieldId ? (
                                <Button
                                  asChild
                                  variant="link"
                                  size="sm"
                                  data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_items_item-${index}_link`}
                                >
                                  <a
                                    href={`#${fieldId}`}
                                    onClick={(event) => {
                                      event.preventDefault();
                                      focusWizardField(fieldId);
                                    }}
                                  >
                                    {message}
                                  </a>
                                </Button>
                              ) : message}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {errorState?.problem?.requestId ? (
                      <p data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_request-id`}>
                        {locale === "en" ? "Request ID" : "요청 ID"}: {errorState.problem.requestId}
                      </p>
                    ) : null}
                    {hasUnknownMutationOutcome ? (
                      <p data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_status-guidance`}>
                        {resolveProblemPresentation(locale).checkStatus}
                      </p>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}

              {isLoadingEditForm ? (
                failedToLoadClient && !isFetchingClient ? (
                  <QueryErrorState
                    dataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_client-load-error"
                    onRetry={() => { void refetchClient(); }}
                  />
                ) : (
                  <LoadingState label="불러오는 중" data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_client-loading" />
                )
              ) : activeStep === 0 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_name-field" label="이름" htmlFor="name" required slot={fieldMessages.slot("name")}>
                      <Input
                        id="name"
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_name-field_name-input"
                        value={store.name}
                        onChange={(e) => setField("name", e.target.value)}
                        {...fieldMessages.bind("name")}
                        placeholder="홍길동"
                        error={fieldHasError("name")}
                        aria-invalid={fieldHasError("name")}
                        aria-describedby={describedBy("name")}
                      />
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_phone-field" label="연락처" htmlFor="phone" required slot={phoneMessage}>
                      <Input
                        id="phone"
                        {...waitingInputProps("phone")}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_phone-field_phone-input"
                        value={store.phone}
                        onChange={(e) => setField("phone", formatKoreanPhoneNumber(e.target.value))}
                        {...fieldMessages.bind("phone")}
                        type="tel"
                        inputMode="numeric"
                        maxLength={20}
                        placeholder="010-1234-5678"
                        error={fieldHasError("phone", phoneMessage)}
                        aria-invalid={fieldHasError("phone", phoneMessage)}
                        aria-describedby={describedBy("phone")}
                      />
                    </Field>
                  </div>

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birthday-field" label="생년월일" htmlFor="birthday" required slot={fieldMessages.slot("birthday")}>
                      <Input
                        id="birthday"
                        {...waitingInputProps("birthday")}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birthday-field_birthday-input"
                        value={store.birthday}
                        onChange={(e) => setField("birthday", formatIsoDateInput(e.target.value))}
                        {...fieldMessages.bind("birthday")}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="1958-03-03"
                        error={fieldHasError("birthday")}
                        aria-invalid={fieldHasError("birthday")}
                        aria-describedby={describedBy("birthday")}
                      />
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_due-date-field" label="출산 예정일" htmlFor="dueDate" slot={fieldMessages.slot("dueDate")}>
                      <Input
                        id="dueDate"
                        {...waitingInputProps("dueDate")}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_due-date-field_due-date-input"
                        value={store.dueDate}
                        onChange={(e) => setField("dueDate", formatIsoDateInput(e.target.value))}
                        {...fieldMessages.bind("dueDate")}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="2026-11-20"
                        error={fieldHasError("dueDate")}
                        aria-invalid={fieldHasError("dueDate")}
                        aria-describedby={describedBy("dueDate")}
                      />
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birth-date-field" label="출산일" htmlFor="birthDate" slot={fieldMessages.slot("birthDate")}>
                      <Input
                        id="birthDate"
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birth-date-field_birth-date-input"
                        value={store.birthDate}
                        onChange={(e) => setField("birthDate", formatIsoDateInput(e.target.value))}
                        {...fieldMessages.bind("birthDate")}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="2026-11-20"
                        error={fieldHasError("birthDate")}
                        aria-invalid={fieldHasError("birthDate")}
                        aria-describedby={describedBy("birthDate")}
                      />
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_address-field" label="주소" htmlFor="address" slot={fieldMessages.slot("address")}>
                      <Input
                        id="address"
                        {...waitingInputProps("address")}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_address-field_address-input"
                        value={store.address}
                        onChange={(e) => setField("address", e.target.value)}
                        {...fieldMessages.bind("address")}
                        placeholder="서울시 강남구..."
                        error={fieldHasError("address")}
                        aria-invalid={fieldHasError("address")}
                        aria-describedby={describedBy("address")}
                      />
                    </Field>
                  </div>
                </>
              ) : null}

              {activeStep === 1 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field" label="고객 유형" htmlFor="voucherClient">
                      <div id="voucherClient" className="flex justify-center pb-3">
                        <TogglePill
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle"
                        value={store.voucherClient}
                        disabled={Boolean(waiting)}
                        onValueChange={handleVoucherClientChange}
                        leftLabel="바우처 고객"
                        rightLabel="자부담 고객"
                        ariaLabel="고객 유형"
                        indicatorDataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle_indicator"
                        leftButtonDataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle_voucher-button"
                        rightButtonDataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle_self-pay-button"
                        aria-invalid={fieldErrorMessageIds.voucherClient.length > 0}
                        aria-describedby={fieldErrorMessageIds.voucherClient.join(" ") || undefined}
                      />
                    </div>
                    </Field>
                    <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_card-title">
                      {store.voucherClient ? "바우처" : "자부담"}
                    </div>
                    {store.voucherClient ? <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field" label="바우처 연도" htmlFor="voucherYear" slot={allocationMessage("voucherYear")}>
                      <FormNativeSelect
                        id="voucherYear"
                        disabled={Boolean(waiting)}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field_select-wrap"
                        value={resolvedVoucherYear.toString()}
                        onValueChange={handleVoucherYearChange}
                        options={voucherYearOptions}
                        {...allocationControlProps("voucherYear", allocationMessage("voucherYear"))}
                      />
                    </Field> : null}
                    {store.voucherClient ? <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-type-field" label="바우처 유형" htmlFor="type" slot={allocationMessage("type")}>
                      <FormNativeSelect
                        id="type"
                        disabled={Boolean(waiting)}
                        aria-busy={isFieldWaiting("type") || undefined}
                        hideIcon={isFieldWaiting("type")}
                        wrapClassName={isFieldWaiting("type") ? styles.loadingSelect : undefined}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-type-field_select-wrap"
                        value={store.type}
                        onValueChange={handleTypeChange}
                        options={[
                          { value: "", label: "선택하세요" },
                          ...VOUCHER_TYPE_SELECT_OPTIONS,
                          ...(showsVoucherAllocation ? D_VOUCHER_TYPE_OPTIONS : []),
                        ]}
                        {...allocationControlProps("type", allocationMessage("type"))}
                      />
                    </Field> : null}
                    {showsVoucherAllocation ? (
                      <Field
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_fetal-type-field"
                        label="태아 유형"
                        htmlFor="fetalType"
                        slot={fetalTypeMessage}
                      >
                        <FormNativeSelect
                          id="fetalType"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_fetal-type-field_select-wrap"
                          disabled={!resolvedDraft.rules || resolvedDraft.rules.voucher.family === "A"}
                          value={resolvedDraft.option?.fetalType ?? ""}
                          placeholder={resolvedDraft.rules?.voucher.family === "A" ? undefined : "태아 유형 선택"}
                          options={(resolvedDraft.rules?.fetalTypeOptions ?? []).map(({ fetalType, label }) => ({
                            value: fetalType,
                            label,
                          }))}
                          onValueChange={(value) => {
                            const option = resolvedDraft.rules?.fetalTypeOptions.find(({ fetalType }) => fetalType === value);
                            if (!option) return;
                            clearAllocationFields("fetalType", "babyCount");
                            setBabyDraft((current) => ({ ...current, fetalType: option.fetalType }));
                          }}
                          {...allocationControlProps("fetalType", fetalTypeMessage)}
                        />
                      </Field>
                    ) : null}
                    {showsVoucherAllocation && resolvedDraft.minimumCount !== undefined ? (
                      <Field
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_baby-count-field"
                        label="실제 아기 수"
                        htmlFor="babyCount"
                        slot={allocationMessage("babyCount")}
                      >
                        <Input
                          id="babyCount"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_baby-count-field_input"
                          type="number"
                          inputMode="numeric"
                          min={resolvedDraft.minimumCount}
                          max={MAX_CLIENT_BABY_COUNT}
                          value={babyDraft.count}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            if (value !== "" && !/^\d+$/.test(value)) return;
                            clearAllocationFields("babyCount");
                            setBabyDraft((current) => ({ ...current, count: value }));
                          }}
                          error={Boolean(allocationMessage("babyCount"))}
                          {...allocationControlProps("babyCount", allocationMessage("babyCount"))}
                        />
                      </Field>
                    ) : null}
                    <Field
                      data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_duration-field"
                      label="기간"
                      htmlFor="duration"
                      slot={durationMessage}
                      guidance={store.voucherClient ? "유형에 따라 기간이 달라져요" : undefined}
                    >
                      <FormNativeSelect
                        id="duration"
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_duration-field_select-wrap"
                        value={chosenDuration?.toString() || ""}
                        onValueChange={(value) => {
                          const duration = value ? Number(value) : null;
                          previousTableFillRef.current = null;
                          setContractServiceDecision(null);
                          hasUserEditedServicePeriodRef.current = true;
                          if (waiting && duration !== chosenDuration) durationEditedDuringWaitRef.current = true;
                          writeServiceChoice("duration", duration);
                          setPricesManuallyEdited(false);
                        }}
                        disabled={isFieldWaiting("duration") || (store.voucherClient
                          ? !store.type || isPriceLoading || isVoucherPriceUnavailable
                          : isOutOfPocketPriceLoading || isOutOfPocketPriceError)}
                        aria-busy={isFieldWaiting("duration") || undefined}
                        hideIcon={isFieldWaiting("duration") || (store.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading)}
                        className={!isFieldWaiting("duration") && (store.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading)
                          ? "disabled:!bg-transparent disabled:!opacity-100"
                          : undefined}
                        wrapClassName={isFieldWaiting("duration") || (store.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading)
                          ? styles.loadingSelect
                          : undefined}
                        options={[
                          { value: "", label: "선택하세요" },
                          ...durationOptions,
                        ]}
                        aria-invalid={durationMessage?.tone === "err" || fieldErrorMessageIds.duration.length > 0}
                        aria-describedby={["duration-message", ...fieldErrorMessageIds.duration].join(" ")}
                      />
                    </Field>
                  </div>

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_employee-card">
                    <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_employee-card_card-title">담당 제공인력</div>
                    {CLIENT_PROVIDER_SLOTS.map((slot) => {
                      const field = CLIENT_PROVIDER_FIELDS[slot];
                      const message = allocationMessage(field);
                      const historicalEmployee = slot === 0 || slot === 1 ? historicalStaff?.[slot] : undefined;
                      const view = getProviderSlotView({
                        slot, capacity: providerCapacity, hasHistoricalEmployee: Boolean(historicalEmployee), hasMessage: Boolean(message),
                      });
                      if (view === "hidden") return null;
                      const suffix = slot === 0 ? "primary-field" : slot === 1 ? "secondary-field" : `provider-${slot}-field`;
                      const base = `mobile_clients-new_screen_root_page_wizard_form-scroll_employee-card_${suffix}`;
                      const legacyEmployee = slot === 0 ? editingClient?.primaryEmployee
                        : slot === 1 ? editingClient?.secondaryEmployee : undefined;
                      const label = clientProviderLabel(slot);
                      const controlProps = allocationControlProps(field, message);
                      const busy = (slot === 0 || slot === 1) && isFieldWaiting(CLIENT_PROVIDER_FIELDS[slot]);
                      return (
                        <Field key={slot} data-component={base} label={label} htmlFor={field} slot={message}>
                          {view === "disabled" ? (
                            <Input id={field} data-component={`${base}_input`} disabled aria-busy={busy || undefined} value={historicalEmployee?.name ?? ""} error={Boolean(message)} {...controlProps} />
                          ) : (
                            <EmployeeAutocomplete
                              data-component={`${base}_autocomplete`}
                              refreshOnMount
                              disabled={busy || undefined}
                              aria-busy={busy || undefined}
                              value={providerIds[slot]}
                              fallbackLabel={legacyEmployee?.id === providerIds[slot] ? legacyEmployee?.name : undefined}
                              onChange={(id) => changeProvider(slot, id)}
                              inputId={field}
                              ariaDescribedBy={controlProps["aria-describedby"]}
                              label=""
                              error={controlProps["aria-invalid"]}
                              excludeIds={getClientProviderExcludeIds(slot, providerIds, providerCapacity ?? 2)}
                              allowManualEntry
                              onManualEntry={() => {
                                setEmployeeDialogTarget(slot);
                                setIsEmployeeDialogOpen(true);
                              }}
                            />
                          )}
                        </Field>
                      );
                    })}
                  </div>

                  {showsRecordOwners ? (
                    <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card" data-slot="form-card">
                      <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card_card-title" data-slot="form-card-title">
                        서비스 제공기록지 담당
                      </div>
                      {resolvedDraft.rows.map((row, index) => {
                        const rank = index + 1;
                        const label = clientRecordLabel(rank, resolvedDraft.rows.length);
                        const base = `mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card_baby-${rank}-field`;
                        const message = allocationMessage(row.field)
                          ?? (row.needsReplacement ? { text: "담당 제공인력을 다시 선택해 주세요.", tone: "err" } : null);
                        return (
                          <Field key={row.field} data-component={base} label={label} htmlFor={row.field} slot={message}>
                            <ClientBabyRecordOwnerControl
                              id={row.field}
                              data-component={base}
                              recordLabel={label}
                              row={row}
                              providerLabels={providerLabels}
                              hasMessage={Boolean(message)}
                              describedBy={allocationControlProps(row.field, message)["aria-describedby"]}
                              onChange={(slot) => {
                                clearAllocationFields(row.field);
                                setBabyDraft((current) => ({ ...current, owners: { ...current.owners, [row.field]: slot } }));
                              }}
                            />
                          </Field>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card">
                    <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_card-title">
                      요금 정보
                      {selectedPriceInfo && !pricesManuallyEdited ? (
                        <span className={styles.autoBadge}>자동입력</span>
                      ) : null}
                    </div>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_full-price-field" label="총 서비스 금액" htmlFor="fullPrice">
                      <div className={styles.priceInput} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_full-price-field_input-wrap">
                        <Input
                          id="fullPrice"
                          {...waitingInputProps("fullPrice")}
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_full-price-field_input-wrap_input"
                          value={showsFullPrice ? formatPrice(store.fullPrice) : ""}
                          onChange={(e) => handlePriceChange("fullPrice", e.target.value.replace(/,/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          disabled={isFieldWaiting("fullPrice") || arePriceInputsLocked}
                          error={fieldErrorMessageIds.fullPrice.length > 0}
                          aria-invalid={fieldErrorMessageIds.fullPrice.length > 0}
                          aria-describedby={fieldErrorMessageIds.fullPrice.join(" ") || undefined}
                        />
                        <span>원</span>
                      </div>
                    </Field>
                    {store.voucherClient ? <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_grant-field" label="정부지원금" htmlFor="grant">
                      <div className={styles.priceInput} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_grant-field_input-wrap">
                        <Input
                          id="grant"
                          {...waitingInputProps("grant")}
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_grant-field_input-wrap_input"
                          value={formatPrice(store.grant)}
                          onChange={(e) => handlePriceChange("grant", e.target.value.replace(/,/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          error={fieldErrorMessageIds.grant.length > 0}
                          aria-invalid={fieldErrorMessageIds.grant.length > 0}
                          aria-describedby={fieldErrorMessageIds.grant.join(" ") || undefined}
                        />
                        <span>원</span>
                      </div>
                    </Field> : null}
                    {store.voucherClient ? <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_actual-price-field" label="본인부담금" htmlFor="actualPrice">
                      <div className={styles.priceInput} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_actual-price-field_input-wrap">
                        <Input
                          id="actualPrice"
                          {...waitingInputProps("actualPrice")}
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_actual-price-field_input-wrap_input"
                          value={formatPrice(store.actualPrice)}
                          onChange={(e) => handlePriceChange("actualPrice", e.target.value.replace(/,/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          error={fieldErrorMessageIds.actualPrice.length > 0}
                          aria-invalid={fieldErrorMessageIds.actualPrice.length > 0}
                          aria-describedby={fieldErrorMessageIds.actualPrice.join(" ") || undefined}
                        />
                        <span>원</span>
                      </div>
                    </Field> : null}
                  </div>

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_options-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_options-card_options-field" label="추가 옵션">
                    <div className={styles.toggleChipRow} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_options-card_options-field_option-chips">
                      {([
                        { key: "careCenter" as const, label: "조리원 이용" },
                        { key: "breastPump" as const, label: "유축기 대여" },
                        { key: "allowSaturdayService" as const, label: "토요일 서비스" },
                        { key: "allowSundayService" as const, label: "일요일 서비스" },
                        { key: "allowHolidayService" as const, label: "공휴일 서비스" },
                      ]).map(({ key, label }) => (
                        <button
                          key={key}
                          id={key}
                          type="button"
                          onClick={() => {
                            // A service-day switch changes which days count, so the auto end date
                            // is recalculated, same as when the duration changes.
                            if (isServiceDayField(key)) {
                              releaseDecidedPeriod();
                              serviceDaysEditedRef.current = true;
                            }
                            setField(key, !store[key]);
                          }}
                          className={cn(styles.toggleChip, store[key] && styles.selected)}
                          aria-describedby={fieldErrorMessageIds[key].join(" ") || undefined}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    </Field>
                  </div>
                </>
              ) : null}

              {activeStep === 2 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_contract-status-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_contract-status-card_status-field" label="계약 상태" htmlFor="serviceStatus"
                      slot={fieldErrorMessageIds.serviceStatus.length > 0 ? { text: SERVICE_STATUS_BOOKING_REFUSAL, tone: "err" } : null}
                      guidance={isBookingUnconfirmed ? SERVICE_STATUS_BOOKING_HELPER : undefined}>
                      <FormNativeSelect
                        id="serviceStatus"
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_contract-status-card_select-wrap"
                        value={isEditMode ? store.serviceStatus : "pre_booking"}
                        onValueChange={(value) => setField("serviceStatus", value as ServiceStatus)}
                        options={serviceStatusOptions}
                        disabled={!isEditMode}
                        aria-invalid={fieldErrorMessageIds.serviceStatus.length > 0}
                        aria-describedby={["serviceStatus-message", ...fieldErrorMessageIds.serviceStatus].join(" ")}
                      />
                    </Field>
                  </div>

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card">
                    <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_card-title">서비스 기간</div>
                    <CalendarLoadNotice
                      indicator="spinner"
                      error={calendarError ?? (calendarSaveFailed ? "load-failed" : endDateUnsupported ? "unsupported-year" : null)}
                      onRetry={() => { setCalendarSaveFailed(false); retryCalendar(); }}
                      message={calendarSaveMessage}
                      loading={!calendarReady && !calendarError}
                      dataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_calendar-notice"
                    />
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_start-date-field" label="시작일" htmlFor="startDate" slot={fieldMessages.slot("startDate")}>
                      <Input
                        id="startDate"
                        {...waitingInputProps("startDate")}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_start-date-field_start-date-input"
                        value={store.startDate}
                        onChange={(e) => {
                          releaseDecidedPeriod();
                          hasUserEditedServicePeriodRef.current = true;
                          if (waiting) startEditedDuringWaitRef.current = true;
                          setField("startDate", formatIsoDateInput(e.target.value));
                        }}
                        {...fieldMessages.bind("startDate")}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="2026-12-01"
                        error={fieldHasError("startDate")}
                        aria-invalid={fieldHasError("startDate")}
                        aria-describedby={describedBy("startDate")}
                      />
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_end-date-field" label="종료일" htmlFor="endDate" slot={fieldMessages.slot("endDate")}>
                      <Input
                        id="endDate"
                        {...waitingInputProps("endDate")}
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_end-date-field_end-date-input"
                        value={store.endDate}
                        onChange={(e) => {
                          releaseDecidedPeriod();
                          hasUserEditedServicePeriodRef.current = true;
                          // A manual end date wins over a calculation that was waiting for the calendar.
                          autoEndDateRef.current = null;
                          endDateCalcSkippedRef.current = false;
                          setEndDateUnsupported(false);
                          setField("endDate", formatIsoDateInput(e.target.value));
                        }}
                        {...fieldMessages.bind("endDate")}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="2026-12-19"
                        error={fieldHasError("endDate")}
                        aria-invalid={fieldHasError("endDate")}
                        aria-describedby={describedBy("endDate")}
                      />
                    </Field>
                  </div>
                </>
              ) : null}
            </div>

            <div className={styles.wizardActions} data-component="mobile_clients-new_screen_root_page_wizard_actions">
              <button
                type="button"
                onClick={handlePrev}
                disabled={isFirstStep}
                className={cn(styles.wizardButton, styles.secondaryButton)}
              >
                이전
              </button>
              <button
                type="button"
                onClick={handleNext}
                disabled={isPrimaryDisabled}
                aria-busy={isPrimaryLoading || undefined}
                data-loading={isPrimaryLoading ? "" : undefined}
                className={cn(isPrimaryLoading && "relative", styles.wizardButton, styles.primaryButton)}
              >
                <ButtonLoadingContent loading={isPrimaryLoading} loadingLabel={isWaitingForPrimaryAction ? undefined : isEditMode ? "저장 중" : "등록 중"}>
                  {isLastStep ? (isEditMode ? "저장" : "등록") : "다음"}
                </ButtonLoadingContent>
              </button>
            </div>
          </section>
        </div>
      </div>

      <EmployeeFormDialog
        open={isEmployeeDialogOpen}
        onClose={() => {
          setIsEmployeeDialogOpen(false);
          setEmployeeDialogTarget(null);
        }}
        onSuccess={handleEmployeeCreated}
        assignmentLabel={`${clientProviderLabel(employeeDialogTarget ?? 0)}에 배정`}
      />
      <MobileTwoButtonModal
        data-component="mobile_clients-new_screen_root_start-date-started-confirmation"
        open={startDateConfirmation?.step === "started"}
        title="서비스 시작 후 변경"
        description="서비스가 이미 시작되었어요. 그래도 변경할까요?"
        cancelLabel="취소"
        confirmLabel="진행"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isSaving}
        onOpenChange={(isOpen) => { if (!isOpen) dismissStartDateConfirmation(); }}
        onCancel={dismissStartDateConfirmation}
        onConfirm={() => {
          if (!startDateConfirmation || startDateRetryInFlightRef.current) return;
          if (startDateConfirmation.lock.recordedSessionCount > 0) {
            setStartDateConfirmation({ ...startDateConfirmation, step: "records" });
          } else {
            void retryStartDateChange("CONFIRM_STARTED");
          }
        }}
      />
      <MobileTwoButtonModal
        data-component="mobile_clients-new_screen_root_start-date-records-confirmation"
        open={startDateConfirmation?.step === "records"}
        title="제공기록지 회차 처리"
        description="이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?"
        cancelLabel="처음부터 시작"
        confirmLabel="모두 옮기기"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isSaving}
        onOpenChange={(isOpen) => { if (!isOpen) dismissStartDateConfirmation(); }}
        onCancel={() => { void retryStartDateChange("RESTART"); }}
        onConfirm={() => retryStartDateChange("MOVE")}
      />
      <MobileTwoButtonModal
        data-component={BABY_RETIREMENT_MODAL_BASE}
        open={pendingBabyRetirement !== null && pendingBabyRetirement === retirementKey}
        title="아기 수 변경 확인"
        description="아기 수를 줄이면 아래 아기의 담당 배정이 해제돼요. 계속할까요?"
        cancelLabel="취소"
        confirmLabel="확인"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        onOpenChange={(open) => { if (!open) setPendingBabyRetirement(null); }}
        onCancel={() => setPendingBabyRetirement(null)}
        onConfirm={() => {
          if (pendingBabyRetirement === null || pendingBabyRetirement !== retirementKey) return;
          confirmedBabyRetirementRef.current = pendingBabyRetirement;
          setPendingBabyRetirement(null);
          void handleComplete();
        }}
      >
        {savedBabySlots ? (
          <ul data-component={`${BABY_RETIREMENT_MODAL_BASE}_affected-babies`} data-slot="affected-babies" className="grid gap-1">
            {resolvedDraft.retiringBabies.map(({ babyId, rank }) => {
              const slot = savedBabySlots.get(babyField({ babyId }));
              const employeeId = slot === 0 || slot === 1 ? savedProviderIds?.[slot]
                : allocationSnapshot?.providers?.find((provider) => provider.slot === slot)?.employeeId;
              const owner = slot == null ? "미배정"
                : (employeeId == null ? undefined : employeeNames.get(employeeId)) ?? clientProviderLabel(slot);
              return (
                <li key={babyId} data-component={`${BABY_RETIREMENT_MODAL_BASE}_affected-babies_baby-${rank}`}>
                  {clientRecordRankLabel(rank)} · {owner}
                </li>
              );
            })}
          </ul>
        ) : null}
      </MobileTwoButtonModal>
      <MobileTwoButtonModal
        data-component="mobile_clients-new_screen_root_duration-confirmation"
        open={pendingDurationConfirmation !== null}
        title="서비스 기간 확인"
        description="평일 기준으로 서비스 기간이 맞지 않아요. 그래도 저장할까요?"
        cancelLabel="취소"
        confirmLabel="확인"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isSaving}
        onOpenChange={(open) => {
          if (!open) setPendingDurationConfirmation(null);
        }}
        onCancel={() => setPendingDurationConfirmation(null)}
        onConfirm={() => {
          if (pendingDurationConfirmation !== null) {
            void handleComplete(pendingDurationConfirmation);
          }
        }}
      />
      <MobileTwoButtonModal
        data-component="mobile_clients-new_screen_root_unavailable-employee-confirmation"
        open={pendingUnavailableEmployeeConfirmation !== null}
        title="제공인력 배정 확인"
        description={`${pendingUnavailableEmployeeConfirmation?.employees.map((employee) => employee.name).join(", ") ?? "선택한"} 제공인력은 현재 배정이 불가한 상태입니다. 배정 가능 상태로 전환하고 배정을 진행할까요?`}
        cancelLabel="취소"
        confirmLabel="확인"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isSaving}
        onOpenChange={(open) => {
          if (!open) setPendingUnavailableEmployeeConfirmation(null);
        }}
        onCancel={() => setPendingUnavailableEmployeeConfirmation(null)}
        onConfirm={() => {
          if (pendingUnavailableEmployeeConfirmation !== null) {
            void handleComplete(
              pendingUnavailableEmployeeConfirmation.confirmedPeriod,
              pendingUnavailableEmployeeConfirmation.employees.map((employee) => employee.id),
            );
          }
        }}
      />
    </>
  );
}
