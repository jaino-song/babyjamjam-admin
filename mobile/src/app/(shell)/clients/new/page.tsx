"use client";
import { normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { formatIsoDateInput } from "@babyjamjam/shared/utils/date-input";
import { getStartDateChangeStep, type StartDateChangeStep } from "@babyjamjam/shared/utils/start-date-change-step";
import { isSessionCutClient } from "@babyjamjam/shared/client/session-cut-display";
import {
  getUserErrorMessage,
  normalizeApiError,
  resolveProblemMessage,
  resolveProblemPresentation,
  isMutationFailureMessage,
  type ProviderSlot,
} from "@babyjamjam/shared";
import type { NormalizedApiError } from "@babyjamjam/shared/errors/problem-details";
import type { ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";


import { useState, useMemo, useEffect, useEffectEvent, useLayoutEffect, useRef, useCallback, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, X } from "lucide-react";
import {
  findOutOfPocketPriceInfo,
  formatOutOfPocketDurationLabel,
} from "@babyjamjam/shared";
import { useClient, useCreateClient, useTerminateClient, useUpdateClient } from "@/hooks/useClients";
import { useClientServiceRecords } from "@/hooks/useServiceRecords";
import { activeServiceRecordBabyLabel, isConfirmedMultipleBirth } from "@/lib/service-records/baby-display";
import { useNavigationPending } from "@/hooks/use-navigation-pending";
import { toast } from "@/hooks/use-toast";
import {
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
} from "@/components/app/clients/client-baby-allocation";
import { ClientLegacyRecordField } from "@/components/app/clients/ClientLegacyRecordField";
import {
  hasLegacyLinkPeriodChange,
  isDefiniteLegacyBindingRejection,
  LEGACY_PERIOD_UNCHANGED_MESSAGE,
  LEGACY_RECORD_CHANGED_MESSAGE,
  LEGACY_RECORD_FIELD_ID,
  LEGACY_RECORD_VALIDATION_MESSAGE,
} from "@/components/app/clients/first-allocation-gate";
import { useFirstAllocation, type FirstAllocationSaveToken } from "@/components/app/clients/use-first-allocation";
import { ClientEndDateChangeModal } from "@/components/app/clients/ClientEndDateChangeModal";
import { ClientTerminationConfirmation } from "@/components/app/clients/ClientTerminationConfirmation";
import { hasMixedClientTerminationEdits, MIXED_TERMINATION_MESSAGE } from "@/components/app/clients/client-termination-edits";
import { hasTrimPricingChange, isEndDateOnlyChange, TRIM_PRICING_CHANGE_MESSAGE } from "@/components/app/clients/end-date-change";
import { useClientEndDateChange, type EndDateDecision } from "@/components/app/clients/use-client-end-date-change";
import {
  buildClientUpdatePayload,
  splitEmployeeChangeFromStartDateChange,
  CLIENT_END_DATE_CHANGED_MESSAGE,
  CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE,
  END_DATE_CHANGED_PROBLEM_CODE,
  hasServicePeriodChange,
  type ClientUpdateFormFields,
} from "@/components/app/clients/client-update-payload";
import {
  ClientDocumentConfirmation,
  ClientServicePeriodConfirmation,
  useClientDocumentConfirmation,
} from "@/components/app/clients/client-save-confirmations";
import {
  getDocumentConfirmationForSave,
} from "@/components/app/clients/contract-info-changes";
import { EmployeeFormDialog } from "@/components/app/employees/EmployeeFormDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, ButtonLoadingContent } from "@/components/ui/button";
import { FormNativeSelect } from "@/components/app/ui/form-section";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { TogglePill } from "@/components/app/ui/toggle-pill";
import { Input } from "@/components/app/v3/Input";
import { useEmployees, type Employee } from "@/hooks/useEmployees";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import { useClientWizardStore } from "@/stores/client-wizard-store";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import {
  isStrictIsoDate,
  normalizeIsoDate,
  toIsoDate,
} from "@/lib/contracts/date-input";
import { parsePositiveIntQueryParam } from "@/lib/query-params";
import { cn } from "@/lib/utils";
import { useFieldMessages } from "@/hooks/use-field-messages";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { ServiceDayPolicy } from "@/lib/date/business-days";
import {
  CALENDAR_CHANGED_FOR_SAVE_MESSAGE,
  VOUCHER_PRICE_CHANGED_FOR_SAVE_MESSAGE,
} from "@/hooks/calendar-save-message";
import { CalendarLoadNotice } from "@/components/app/holidays/calendar-load-notice";
import {
  focusFirstInvalidField,
  pickSlotMessage,
  type FieldSpec,
  type SlotMessage,
  type SlotTone,
} from "@/lib/validations/field-message";
import { getVoucherRepricingOpening, keepsHandChangedAmounts, resolveVoucherLookupYear, resolveVoucherRepricing } from "@/lib/voucher-year";
import { calendarYearsForDates, getServiceDateDurationCheck } from "@/components/app/clients/duration-mismatch";
import { holdServicePeriod, matchesStoredServiceDayCount, slideServicePeriodEnd, type HeldServicePeriod } from "@/components/app/clients/service-period-slide";
import {
  CLIENT_WIZARD_ERROR_SUMMARY_ID,
  getClientWizardFieldId,
  getClientWizardFieldStep,
  presentClientWizardErrors,
  type ClientWizardFieldId,
  type LegacyClientWizardFieldId,
} from "./error-presentation";
import { PendingControl, PendingTitle } from "./PendingControl";
import styles from "./page.module.css";

const NO_VOUCHER_YEARS: readonly number[] = [];
const PHONE_DUPLICATE_CHECK_MAX_RETRIES = 3;
const PHONE_DUPLICATE_CHECK_RETRY_DELAY_MS = 1000;
// Backend `scheduleCode` on a 409 when a service-day change cannot be re-laid automatically.
const MANUAL_SCHEDULE_REQUIRED_CODE = "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE";
const PHONE_DUPLICATE_CHECK_FAILED_MESSAGE = "문제가 발생했어요. 새로고침 해주세요.";
const BABY_RETIREMENT_MODAL_BASE = "mobile_clients-new_screen_root_baby-retirement-confirmation";
const MIXED_TERMINATION_MESSAGE_ID = "mobile_clients-new_screen_root_page_wizard_form-scroll_contract-status-card_status-field_mixed-termination";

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

type WizardValidatedField = "name" | "phone" | "birthday" | "dueDate" | "birthDate" | "address" | "startDate" | "endDate" | "copaymentReceivedDate";

// DOM order of the validated fields per wizard step; the first invalid one is focused.
const STEP_VALIDATED_FIELDS: Readonly<Record<number, readonly WizardValidatedField[]>> = {
  0: ["name", "phone", "birthday", "dueDate", "birthDate", "address"],
  2: ["startDate", "endDate", "copaymentReceivedDate"],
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
  messagePlacement = "above",
  guidance,
  reserved = false,
}: {
  "data-component": string;
  label: ReactNode;
  htmlFor?: string;
  messageFor?: string;
  required?: boolean;
  children: ReactNode;
  /** The field's one error/hint/status message. Wins over `guidance` while it is set. */
  slot?: SlotMessage | null;
  messagePlacement?: "above" | "underneath";
  /** Always-on explanation of the field; shown only while `slot` has nothing to say. */
  guidance?: string;
  /** Keeps the row's exact height and place but hides and disables it: a row that resolved to "not applicable" must not move what follows. */
  reserved?: boolean;
}) {
  const shown: SlotMessage | null = slot ?? (guidance ? { text: guidance, tone: "muted" } : null);
  const message = (
    <span
      id={messageFor ? `${messageFor}-message` : undefined}
      className={cn(messagePlacement === "above" ? styles.formSlot : styles.formSlotUnderneath, SLOT_TONE_CLASS_NAMES[shown?.tone ?? "muted"])}
      aria-live="polite"
      data-component={`${dataComponent}_helper`}
      data-slot={messagePlacement === "above" ? "form-slot" : "form-slot-underneath"}
      data-placement={messagePlacement === "underneath" ? messagePlacement : undefined}
    >
      {shown?.tone === "ok" ? "✓ " : null}
      {shown?.text}
    </span>
  );
  return (
    <div
      className={cn(styles.formRow, reserved && styles.formRowReserved)}
      data-component={dataComponent}
      data-slot="form-row"
      data-reserved={reserved ? "true" : undefined}
      aria-hidden={reserved || undefined}
      inert={reserved ? true : undefined}
      tabIndex={slot?.tone === "err" ? -1 : undefined}
    >
      <div className={styles.formFieldHeader} data-component={`${dataComponent}_header`} data-slot="form-field-header">
        <label className={styles.formLabel} htmlFor={htmlFor} data-slot="form-label">
          {label}
          {required ? <span className={styles.requiredMark}>*</span> : null}
        </label>
        {messagePlacement === "above" ? message : null}
      </div>
      {children}
      {messagePlacement === "underneath" ? message : null}
    </div>
  );
}

/** The form and the prices as they were when staff pressed save. */
interface PressedSave {
  draftSignature: string;
  voucherPriceSaveKey: string | null;
}

interface StartDateConfirmation {
  id: number;
  dto: UpdateClientDto;
  voucherPriceSaveKey: string | null;
  firstAllocationToken?: FirstAllocationSaveToken;
  lock: NonNullable<NonNullable<NormalizedApiError["problem"]>["startDateLock"]>;
  /** A finalized household always has written sessions, so it goes straight to "records". */
  step: StartDateChangeStep;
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

/** The wizard holds these as YYYY-MM-DD; an incomplete one is sent as null. */
const isoOrNull = (value: string | null | undefined): string | null => {
  const normalized = normalizeIsoDate(value);
  return normalized || null;
};

const normalizePriceDigits = (value: string | null | undefined): string => (value ?? "").replace(/\D/g, "");
const PRICE_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
const PRICE_LOAD_FAILED_MESSAGE = "요금 정보를 불러오지 못했어요";

function getDraftSignature(includePrices = true) {
  return JSON.stringify(Object.entries(useClientWizardStore.getState()).filter(
    ([key, value]) => key !== "currentStep" && typeof value !== "function"
      && (includePrices || (key !== "fullPrice" && key !== "grant" && key !== "actualPrice")),
  ));
}

// What an update would write, shared by the record-link gate and the save.
function getClientUpdateForm(
  store: ReturnType<typeof useClientWizardStore.getState>,
  chosenDuration: ClientUpdateFormFields["duration"],
): ClientUpdateFormFields {
  return {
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
    copaymentReceivedDate: store.copaymentReceivedDate,
    careCenter: store.careCenter,
    voucherClient: store.voucherClient,
    breastPump: store.breastPump,
    allowSaturdayService: store.allowSaturdayService,
    allowSundayService: store.allowSundayService,
    allowHolidayService: store.allowHolidayService,
    serviceStatus: store.serviceStatus || null,
    areaId: store.areaId,
  };
}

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

export default function NewClientPage() {
  const router = useRouter();
  const { isNavigationPending, startNavigation } = useNavigationPending();
  const searchParams = useSearchParams();
  const editingClientId = parsePositiveIntQueryParam(searchParams.get("clientId"));
  const isEditMode = editingClientId !== null;

  const locale = useLocale();
  const createClient = useCreateClient();
  const updateClient = useUpdateClient();
  const terminateClient = useTerminateClient();
  const {
    data: fetchedClient,
    isError: failedToLoadClient,
    isFetching: isFetchingClient,
    refetch: refetchClient,
  } = useClient(editingClientId ?? 0, { freshOnMount: true });
  const fetchedClientRef = useRef(fetchedClient);
  useLayoutEffect(() => {
    fetchedClientRef.current = fetchedClient;
  }, [fetchedClient]);
  // Do not replace the opening snapshot when the query refetches under an open draft.
  const [openedClient, setOpenedClient] = useState<Client>();
  const editingClient = openedClient?.id === editingClientId ? openedClient : undefined;
  const isCut = editingClient !== undefined && isSessionCutClient(editingClient);
  const isLoadingEditForm = isEditMode && !editingClient;
  const allocationSnapshot = editingClient && hasClientAllocationProjection(editingClient) ? editingClient : undefined;
  const recordOverviewClientId = isConfirmedMultipleBirth(editingClient) ? editingClientId : null;
  const { data: recordOverview, isPlaceholderData: isRecordOverviewPlaceholder } = useClientServiceRecords(recordOverviewClientId);
  const recordCases = recordOverviewClientId !== null && !isRecordOverviewPlaceholder ? recordOverview?.cases : undefined;
  const recordLabelsByBabyId = useMemo(() => {
    const labels = new Map<string, string>();
    for (const record of recordCases ?? []) {
      const label = activeServiceRecordBabyLabel(record);
      if (record.babyId && label) labels.set(record.babyId, `${label} 기록지`);
    }
    return labels;
  }, [recordCases]);
  const allocationVersion = allocationSnapshot?.allocationVersion;
  const { data: employees = [] } = useEmployees({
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
    address: { kind: "text", label: "주소", required: true },
    startDate: { kind: "date", label: "시작일" },
    endDate: { kind: "date", label: "종료일", dateRange: { notBefore: store.startDate } },
    copaymentReceivedDate: { kind: "date", label: "본인부담금 수령일" },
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
      copaymentReceivedDate: store.copaymentReceivedDate,
    },
    specs: fieldSpecs,
    locale,
  });
  const { reset: resetFieldMessages } = fieldMessages;
  // The branch holiday calendar. The service period is saved, so its
  // computations wait for `ready`; before then `calendar` is the built-in list.
  const calendarYears = useMemo(
    () => calendarYearsForDates(store.startDate, store.endDate),
    [store.endDate, store.startDate],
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
  const calendarRef = useRef({ base: calendar, service: serviceCalendar, serviceDays });
  calendarRef.current = { base: calendar, service: serviceCalendar, serviceDays };
  const endDateCalcSkippedRef = useRef<"start" | "duration" | "service-days" | null>(null);
  const autoEndDateRef = useRef<string | null>(null);
  const heldServicePeriodRef = useRef<HeldServicePeriod | null>(null);
  const autoDayCountRef = useRef<number | null>(null);
  const [isSaveInProgress, setIsSaveInProgress] = useState(false);
  const [isRefreshingEndDateDecision, setIsRefreshingEndDateDecision] = useState(false);
  const [calendarSaveFailed, setCalendarSaveFailed] = useState(false);
  const [calendarSaveMessage, setCalendarSaveMessage] = useState<string | null>(null);
  const [hasTypedAmounts, setHasTypedAmounts] = useState(false);
  // The auto calculation reached a year the branch calendar does not cover. The end date is
  // cleared (never left stale), a notice is shown and saving is blocked until it is resolved.
  const [endDateUnsupported, setEndDateUnsupported] = useState(false);
  const {
    data: voucherYearList,
    isError: voucherYearsQueryFailed,
    isFetching: isFetchingVoucherYears,
    refetch: refetchVoucherYears,
  } = useVoucherYears();
  // A retry without cached data clears the query's error while it fetches. The failure is remembered until the
  // list arrives, so the notice (and its scroll position) stays mounted with a disabled retry instead of unmounting.
  const [voucherYearsFailedBefore, setVoucherYearsFailedBefore] = useState(false);
  if (voucherYearList === undefined && voucherYearsQueryFailed && !voucherYearsFailedBefore) {
    setVoucherYearsFailedBefore(true);
  } else if (voucherYearList !== undefined && voucherYearsFailedBefore) {
    setVoucherYearsFailedBefore(false);
  }
  const voucherYearsFailed = voucherYearList === undefined && (voucherYearsQueryFailed || voucherYearsFailedBefore);
  const voucherYears = voucherYearList ?? NO_VOUCHER_YEARS;
  const yearOptions = { availableYears: voucherYears, currentYear: new Date().getFullYear() };
  const yearStartDate = isCut ? normalizeIsoDate(editingClient?.startDate) : store.startDate;
  const yearEndDate = isCut ? normalizeIsoDate(editingClient?.endDate) : store.endDate;
  const resolvedVoucherYear = (isCut ? null : voucherYear) ?? resolveVoucherLookupYear({
    ...yearOptions,
    startDate: yearStartDate,
    endDate: yearEndDate,
  });
  // The year is only a guess (today's year) until the voucher year was picked or a service date names it.
  const hasConfirmedVoucherYear = (!isCut && voucherYear !== null) || isStrictIsoDate(yearStartDate) || isStrictIsoDate(yearEndDate);
  // The list of selectable years is still on its way: the select keeps its place but cannot open.
  const isVoucherYearListPending = voucherYearList === undefined && !voucherYearsFailed;
  const isVoucherYearListUnavailable = isVoucherYearListPending || voucherYearsFailed;
  const voucherYearOptions = useMemo(() => {
    if (voucherYearList === undefined) {
      return hasConfirmedVoucherYear ? [{ value: String(resolvedVoucherYear), label: `${resolvedVoucherYear}년` }] : [];
    }
    return voucherYearList.map((year) => ({ value: String(year), label: `${year}년` }));
  }, [hasConfirmedVoucherYear, resolvedVoucherYear, voucherYearList]);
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
  const { pending, isChecking, request, takeDecision, dismiss: dismissEndDatePreview, markStale } = useClientEndDateChange();
  const endDateDecisionSaveRef = useRef<PressedSave | null>(null);
  const dismiss = useCallback(() => {
    endDateDecisionSaveRef.current = null;
    dismissEndDatePreview();
  }, [dismissEndDatePreview]);
  const documentEndDateDecisionRef = useRef<(EndDateDecision & PressedSave) | undefined>(undefined);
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
  const {
    pending: pendingDocumentConfirmation,
    shown: shownDocumentConfirmation,
    setPending: setPendingDocumentConfirmation,
  } = useClientDocumentConfirmation();
  const [unavailableEmployeeConfirmation, setUnavailableEmployeeConfirmation] = useState<{
    open: boolean;
    employees: Array<{ id: number; name: string }>;
    confirmedPeriod?: string;
  }>({ open: false, employees: [] });
  const closeUnavailableEmployeeConfirmation = useCallback(() => {
    setUnavailableEmployeeConfirmation((current) => current.open ? { ...current, open: false } : current);
  }, []);
  const [errorState, setErrorState] = useState<NormalizedApiError | null>(null);
  const [terminationDraft, setTerminationDraft] = useState<string | null>(null);
  const [mixedTerminationDraft, setMixedTerminationDraft] = useState<string | null>(null);
  const endDatePreviewErrorRef = useRef<NormalizedApiError | null>(null);
  const [allocationSaveMessage, setAllocationSaveMessage] = useState<string | null>(null);
  const [allocationBodyTooLarge, setAllocationBodyTooLarge] = useState(false);
  const [hasStaleAllocation, setHasStaleAllocation] = useState(false);
  const [failedAllocation, setFailedAllocation] = useState<ClientAllocationWrite>();
  const [clearedAllocationFields, setClearedAllocationFields] = useState<ReadonlySet<ClientWizardFieldId>>(() => new Set());
  const [validatedAllocationField, setValidatedAllocationField] = useState<ClientWizardFieldId>();
  const [hasUnknownMutationOutcome, setHasUnknownMutationOutcome] = useState(false);
  const lastInitializedFormKeyRef = useRef<string | null>(null);
  const lastHydratedIdRef = useRef<number | null>(null);
  const hasUserEditedServicePeriodRef = useRef(false);
  const hasTouchedVoucherPricingRef = useRef(false);
  // A service-day switch was flipped. It re-runs the auto end date like a duration change does, but it is
  // not a price edit, so it must not flip `hasUserEditedServicePeriodRef` (which re-baselines the prices).
  const serviceDaysEditedRef = useRef(false);
  // The client as the edit form was opened on it. An edit sends only what differs from it, so a field the
  // backend changed meanwhile (the end date, on a session delay) is not written back. Cleared with the form.
  const editBaselineRef = useRef<ClientUpdateFormFields | null>(null);
  const [openingEditBaseline, setOpeningEditBaseline] = useState<ClientUpdateFormFields | null>(null);
  const babyDraftBaselineRef = useRef<ClientBabyDraft | null>(null);
  // The prices the form filled in from its price table while staff had touched nothing, so the table's own
  // fill on open is not mistaken for an edit. `editBaselineRef` keeps the STORED prices untouched.
  const openingTablePricesRef = useRef<Pick<ClientUpdateFormFields, "fullPrice" | "grant" | "actualPrice"> | null>(null);
  const previousServicePeriodRef = useRef<{
    startDate: string;
    duration: number | null | undefined;
    serviceDaysKey: string;
  } | null>(null);
  const submissionInFlightRef = useRef(false);
  const leavingFormRef = useRef(false);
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


  const formSessionKey = isEditMode ? `edit:${editingClientId}` : "create";
  const draftSignature = getDraftSignature();
  const startsTermination = isEditMode && editingClient !== undefined
    && editingClient.serviceStatus !== "terminated" && store.serviceStatus === "terminated";
  const terminationConfirmationOpen = startsTermination && terminationDraft === draftSignature;
  const showMixedTermination = startsTermination && mixedTerminationDraft === draftSignature;

  useEffect(() => {
    setTerminationDraft((current) => current === draftSignature ? current : null);
    setMixedTerminationDraft((current) => current === draftSignature ? current : null);
  }, [draftSignature]);

  useEffect(() => {
    if (lastInitializedFormKeyRef.current === formSessionKey) return;
    lastInitializedFormKeyRef.current = formSessionKey;
    lastHydratedIdRef.current = null;
    hasUserEditedServicePeriodRef.current = false;
    hasTouchedVoucherPricingRef.current = false;
    serviceDaysEditedRef.current = false;
    editBaselineRef.current = null;
    setOpeningEditBaseline(null);
    setHasTypedAmounts(false);
    babyDraftBaselineRef.current = null;
    setOpenedClient(undefined);
    openingTablePricesRef.current = null;
    previousServicePeriodRef.current = null;
    heldServicePeriodRef.current = null;
    autoDayCountRef.current = null;
    submissionInFlightRef.current = false;
    leavingFormRef.current = false;
    setIsSaveInProgress(false);
    setIsRefreshingEndDateDecision(false);
    setPendingDurationConfirmation(null);
    setPendingDocumentConfirmation(null);
    closeUnavailableEmployeeConfirmation();
    setPendingBabyRetirement(null);
    confirmedBabyRetirementRef.current = null;
    setStartDateConfirmation(null);
    startDateRetryInFlightRef.current = false;
    setIsRetryingStartDate(false);
    setTerminationDraft(null);
    setMixedTerminationDraft(null);
    dismiss();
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
  }, [formSessionKey, reset, resetFieldMessages, setPendingDocumentConfirmation, closeUnavailableEmployeeConfirmation, dismiss]);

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
    openingTablePricesRef.current = null;
    previousServicePeriodRef.current = null;
    heldServicePeriodRef.current = null;
    autoDayCountRef.current = null;
    setPendingDurationConfirmation(null);
    dismiss();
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
  }, [prefillClient, clearPrefillClient, isEditMode, reset, resetFieldMessages, setField, setPricesManuallyEdited, dismiss]);

  // 편집 모드: 기존 client 데이터를 wizard store에 1회 하이드레이트 (editingClient.id 변경 시 재실행).
  // pricesManuallyEdited=true 로 두어 voucherPriceInfos 자동 입력 effect가 저장된 요금을 덮어쓰지 못하게 한다.
  useEffect(() => {
    const editingClient = fetchedClient?.id === editingClientId ? fetchedClient : undefined;
    if (!editingClient) return;
    if (lastHydratedIdRef.current === editingClient.id) return;
    lastHydratedIdRef.current = editingClient.id;
    setOpenedClient(editingClient);
    const providerIds = getInitialClientProviderIds(editingClient);
    const nextBabyDraft = openClientBabyDraft(editingClient);
    babyDraftBaselineRef.current = nextBabyDraft;
    setBabyDraft(nextBabyDraft);
    hasUserEditedServicePeriodRef.current = false;
    hasTouchedVoucherPricingRef.current = false;
    serviceDaysEditedRef.current = false;
    openingTablePricesRef.current = null;
    previousServicePeriodRef.current = null;
    heldServicePeriodRef.current = null;
    autoDayCountRef.current = null;
    const baseline = {
      name: editingClient.name,
      // Normalized exactly like getClientUpdateForm, so an untouched field compares equal.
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
      copaymentReceivedDate: editingClient.copaymentReceivedDate ?? "",
      careCenter: editingClient.careCenter,
      voucherClient: editingClient.voucherClient,
      breastPump: editingClient.breastPump,
      allowSaturdayService: editingClient.allowSaturdayService ?? false,
      allowSundayService: editingClient.allowSundayService ?? false,
      allowHolidayService: editingClient.allowHolidayService ?? false,
      serviceStatus: editingClient.serviceStatus ?? "pre_booking",
      areaId: editingClient.areaId ?? "",
    } satisfies ClientUpdateFormFields;

    editBaselineRef.current = baseline;
    heldServicePeriodRef.current = holdServicePeriod(baseline.startDate, baseline.endDate, {
      saturday: baseline.allowSaturdayService,
      sunday: baseline.allowSundayService,
      holiday: baseline.allowHolidayService,
    });
    setOpeningEditBaseline(baseline);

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
    setField("copaymentReceivedDate", baseline.copaymentReceivedDate);
    setField("careCenter", editingClient.careCenter);
    setField("voucherClient", editingClient.voucherClient);
    setField("breastPump", editingClient.breastPump);
    setField("allowSaturdayService", editingClient.allowSaturdayService ?? false);
    setField("allowSundayService", editingClient.allowSundayService ?? false);
    setField("allowHolidayService", editingClient.allowHolidayService ?? false);
    setField("serviceStatus", editingClient.serviceStatus ?? "pre_booking");
    setField("areaId", editingClient.areaId ?? "");
    setPricesManuallyEdited(Boolean(editingClient.fullPrice || editingClient.grant || editingClient.actualPrice));
  }, [editingClientId, fetchedClient, setBabyDraft, setField, setPricesManuallyEdited]);

  const canRepriceStoredAmounts = isEditMode && !isLoadingEditForm && !isCut && voucherYear === null
    && !hasTouchedVoucherPricingRef.current;
  const openingPricing = getVoucherRepricingOpening(
    canRepriceStoredAmounts ? openingEditBaseline : null, store.startDate, resolvedVoucherYear, yearOptions,
  );
  const allYearsLookup = useVoucherPriceInfos(openingPricing?.type ?? "", openingPricing ? undefined : resolvedVoucherYear); // no year = all years
  const voucherLookup = useVoucherPriceInfos(store.type || "", resolvedVoucherYear);
  const repricing = resolveVoucherRepricing(openingPricing, allYearsLookup, voucherLookup);
  const {
    data: voucherPriceInfos,
    isLoading: isPriceLoading,
    isPaused: isPricePaused,
    isError: isVoucherPriceError,
  } = voucherLookup;
  const repricedPrices = repricing?.prices ?? null;
  const displayedPrices = repricedPrices ?? store;
  const showsVoucherAllocation = store.voucherClient && (!isEditMode || Boolean(allocationSnapshot));
  // While the saved record loads the customer type is unknown: the voucher rows keep their place (as locked frames) so resolving moves nothing.
  // A saved private-pay client keeps the same two rows as hidden, inert frames so the fields below never move when the record resolves.
  const reservesVoucherRows = isEditMode && !store.voucherClient && !isLoadingEditForm;
  const showsVoucherSelects = store.voucherClient || isLoadingEditForm || reservesVoucherRows;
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
  const allocationProblem = getClientAllocationProblem({ shouldWriteAllocation, resolvedDraft, isEditMode, allocationVersion });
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
  const retirementKey = resolvedDraft.payload && resolvedDraft.retiringBabies.length > 0
    ? JSON.stringify([store.type, resolvedDraft.payload.fetalType, resolvedDraft.payload.babyCount])
    : null;
  const {
    data: outOfPocketPriceInfos,
    isLoading: isOutOfPocketPriceLoading,
    isPaused: isOutOfPocketPricePaused,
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

  const usesStoredVoucherDuration = repricing !== null;
  const inferredDurationFromPrices = useMemo(() => {
    if (isCut || usesStoredVoucherDuration || !store.voucherClient || !voucherPriceInfos || hasValidStoreDuration) return null;
    // An explicit duration takes precedence over matching last year's table amounts.
    if (!pricesManuallyEdited && store.duration !== null && store.duration > 0) return null;

    const matchedVoucherPrice = findVoucherPriceByAmounts(voucherPriceInfos, {
      fullPrice: store.fullPrice,
      grant: store.grant,
      actualPrice: store.actualPrice,
    });
    const matchedDuration = matchedVoucherPrice?.duration ? Number(matchedVoucherPrice.duration) : undefined;
    return matchedDuration !== undefined && Number.isFinite(matchedDuration) ? matchedDuration : null;
  }, [hasValidStoreDuration, isCut, pricesManuallyEdited, store.actualPrice, store.duration, store.fullPrice, store.grant, store.voucherClient, usesStoredVoucherDuration, voucherPriceInfos]);
  const effectiveDuration = hasValidStoreDuration ? store.duration : inferredDurationFromPrices;
  // A duration the client already carries (an edit, or a prefill) counts as chosen
  // even when it is no longer on the current price list: it stays in the select
  // and in the payload until the user picks another one. A type/year/customer-type
  // change clears it, so it can never be a stale leftover.
  const storedDuration = store.duration != null && store.duration > 0 ? store.duration : null;
  const chosenDuration = effectiveDuration ?? storedDuration;
  const autoEndDateDurationTrigger = isEditMode ? chosenDuration : effectiveDuration;
  const { gate, select, retry, beginSave, isSaveCurrent, recheck, offerOptOut, endSave, isBusy } = useFirstAllocation({
    isFirstAllocation: isFirstMultiBabyAllocation({
      isEditMode,
      client: allocationSnapshot,
      shouldWriteAllocation,
      allocation: resolvedDraft.allocation,
    }),
    clientId: editingClientId,
    allocationVersion,
    voucherType: store.type,
    providerIds,
    openingSecondaryProviderId: openingEditBaseline?.secondaryEmployeeId ?? null,
    periodChanged: openingEditBaseline !== null
      && hasLegacyLinkPeriodChange(openingEditBaseline, getClientUpdateForm(store, chosenDuration)),
    rows: resolvedDraft.rows,
    allocationPayload: resolvedDraft.payload,
    draftSignature,
  });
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

  const canAutoFillVoucherPrices = !isLoadingEditForm && !isCut && !pricesManuallyEdited
    && store.voucherClient && Boolean(store.type && chosenDuration);
  const isPriceLookupPending = isPriceLoading || (isPricePaused && !voucherPriceInfos);
  const savesTablePrices = canAutoFillVoucherPrices && (!isEditMode || hasUserEditedServicePeriodRef.current);
  const isAutoFillPending = repricing?.pending || (savesTablePrices && isPriceLookupPending);
  const arePriceInputsLocked = store.voucherClient
    ? isAutoFillPending || !store.type || !chosenDuration || isPriceLoading
    : !chosenDuration || isOutOfPocketPriceLoading || isOutOfPocketPriceError;
  // A locked full price still shows what a save will send; it is blank only while its price lookup is pending.
  const isFullPriceLookupPending = store.voucherClient
    ? isAutoFillPending || isPriceLookupPending
    : isOutOfPocketPriceLoading || (isOutOfPocketPricePaused && !outOfPocketPriceInfos);
  const isFullPriceBlank = !isCut && arePriceInputsLocked && isFullPriceLookupPending;

  const shouldClearVoucherPrices = canAutoFillVoucherPrices && !isPriceLookupPending && !selectedPriceInfo;
  const voucherPriceSaveKey = repricing
    ? JSON.stringify([resolvedVoucherYear, repricing])
    : savesTablePrices
      ? JSON.stringify([resolvedVoucherYear, store.type, chosenDuration, isAutoFillPending, selectedPriceInfo])
      : null;
  // An awaited calendar check or start-date confirmation can outlive the lookup it used.
  const latestVoucherPriceSaveKey = useRef(voucherPriceSaveKey);
  useLayoutEffect(() => {
    latestVoucherPriceSaveKey.current = voucherPriceSaveKey;
  }, [voucherPriceSaveKey]);
  // A save dropped because its prices changed says so where a changed calendar does.
  const announcePriceChange = (...pressedKeys: (string | null)[]): boolean => {
    if (pressedKeys.every((key) => key === latestVoucherPriceSaveKey.current)) return false;
    setCalendarSaveMessage(VOUCHER_PRICE_CHANGED_FOR_SAVE_MESSAGE);
    setPendingDurationConfirmation(null);
    setPendingDocumentConfirmation(null);
    return true;
  };

  // Initialization and prefill can replace the wizard store before these effects run.
  const isServiceSelectionCurrent = useCallback(() => {
    if (isLoadingEditForm && lastHydratedIdRef.current === editingClientId) return false;
    const live = useClientWizardStore.getState();
    return live.type === store.type && live.duration === store.duration && live.voucherClient === store.voucherClient
      && live.startDate === store.startDate && live.endDate === store.endDate && live.voucherYear === voucherYear;
  }, [editingClientId, isLoadingEditForm, store.type, store.duration, store.voucherClient, store.startDate, store.endDate, voucherYear]);

  // Read the live selection without treating every date edit as a new table fill.
  const isPriceFillCurrent = useEffectEvent(() =>
    isServiceSelectionCurrent() && !useClientWizardStore.getState().pricesManuallyEdited);

  useEffect(() => {
    if (isCut || pricesManuallyEdited || (!selectedPriceInfo && !shouldClearVoucherPrices)) return;
    if (!isPriceFillCurrent()) return;
    const fullPrice = parsePrice(selectedPriceInfo?.fullPrice);
    const hasVoucherAmounts = store.voucherClient && selectedPriceInfo
      && "grant" in selectedPriceInfo && "actualPrice" in selectedPriceInfo;
    const grant = shouldClearVoucherPrices ? "" : hasVoucherAmounts ? parsePrice(selectedPriceInfo.grant) : "0";
    const actualPrice = hasVoucherAmounts ? parsePrice(selectedPriceInfo.actualPrice) : fullPrice;
    setField("fullPrice", fullPrice);
    setField("grant", grant);
    setField("actualPrice", actualPrice);
    if (!hasUserEditedServicePeriodRef.current) {
      openingTablePricesRef.current = { fullPrice, grant, actualPrice };
    }
  }, [isCut, selectedPriceInfo, pricesManuallyEdited, setField, shouldClearVoucherPrices, store.voucherClient,
    isLoadingEditForm, prefillClient]);

  useEffect(() => {
    if (!store.type || inferredDurationFromPrices === null || !isServiceSelectionCurrent()) return;
    const live = useClientWizardStore.getState();
    if (live.fullPrice !== store.fullPrice || live.grant !== store.grant || live.actualPrice !== store.actualPrice) return;
    setField("duration", inferredDurationFromPrices);
  }, [inferredDurationFromPrices, setField, store.type, store.fullPrice, store.grant, store.actualPrice, isServiceSelectionCurrent]);

  // 시작일(YYYY-MM-DD) + 바우처 기간이 정해지면 평일(주말+지점 휴일 캘린더 기준 공휴일 제외)로 종료일 자동 계산.
  // 사용자가 종료일을 수동 편집해도 startDate/duration이 다시 바뀌어야만 덮어쓴다.
  // 편집에서는 가격표를 다시 불러와도 선택한 기간이 그대로면 재계산하지 않는다.
  // 생성에서는 가격표가 처음 준비됐을 때도 재계산한다.
  // 종료일은 저장되는 값이라 지점 캘린더가 로드된 뒤에만 계산한다. 로드 중에 건너뛴 계산은
  // 캘린더가 준비되는 순간 한 번만 실행하고, 캘린더 객체/버전이 바뀌어도 다시 계산하지 않는다.
  useEffect(() => {
    if (!isServiceSelectionCurrent()) return;
    const live = useClientWizardStore.getState();
    if (live.allowSaturdayService !== store.allowSaturdayService || live.allowSundayService !== store.allowSundayService
      || live.allowHolidayService !== store.allowHolidayService) return;
    const previousServicePeriod = previousServicePeriodRef.current;
    const pending = endDateCalcSkippedRef.current;
    const reason = previousServicePeriod === null || previousServicePeriod.duration !== autoEndDateDurationTrigger || pending === "duration"
      ? "duration"
      : previousServicePeriod.startDate !== store.startDate
        ? "start"
        : pending ?? (previousServicePeriod.serviceDaysKey !== serviceDaysKey ? "service-days" : null);
    previousServicePeriodRef.current = {
      startDate: store.startDate,
      duration: autoEndDateDurationTrigger,
      serviceDaysKey,
    };
    if (!reason) return;
    // Hydration can also produce a "duration" reason, but its loaded period is authoritative.
    if (isEditMode && reason === "duration" && hasUserEditedServicePeriodRef.current) {
      heldServicePeriodRef.current = null;
      autoDayCountRef.current = null;
    }
    if (!store.startDate || !chosenDuration) {
      endDateCalcSkippedRef.current = null;
      setEndDateUnsupported(false);
      return;
    }
    // Only once the whole date has been typed — a half-entered one would
    // otherwise keep recomputing the end date under the user's cursor.
    if (!isStrictIsoDate(store.startDate)) {
      endDateCalcSkippedRef.current = null;
      setEndDateUnsupported(false);
      return;
    }
    // Existing and explicitly prefilled periods are authoritative until the
    // operator changes the start date or duration in this form.
    if (!hasUserEditedServicePeriodRef.current && !serviceDaysEditedRef.current && store.endDate) {
      endDateCalcSkippedRef.current = null;
      return;
    }
    if (!calendarReady) {
      endDateCalcSkippedRef.current = reason;
      return;
    }
    endDateCalcSkippedRef.current = null;
    const { base, service, serviceDays } = calendarRef.current;
    const held = heldServicePeriodRef.current;
    let days = isEditMode && reason === "service-days" ? autoDayCountRef.current ?? chosenDuration : chosenDuration;
    let endIso: string;
    try {
      const slid = isEditMode && reason === "start" && held
        ? slideServicePeriodEnd({
          heldCalendar: base.withServiceDays(held.serviceDays),
          calendar: service,
          held,
          nextStartDate: store.startDate,
        })
        : null;
      days = slid?.days ?? days;
      endIso = slid?.endDate ?? service.calcEndDateBusinessDays(store.startDate, days);
    } catch {
      // A year the branch calendar does not cover: clear the end date instead of keeping the
      // previous one, and leave it to the user (the server validates a typed date).
      setEndDateUnsupported(true);
      if (store.endDate) setField("endDate", "");
      return;
    }
    setEndDateUnsupported(false);
    if (!endIso) return;
    autoEndDateRef.current = endIso;
    const nextHeld = holdServicePeriod(store.startDate, endIso, serviceDays);
    if (nextHeld) {
      heldServicePeriodRef.current = nextHeld;
      autoDayCountRef.current = days;
    }
    if (store.endDate === endIso) return;
    setField("endDate", endIso);
  }, [autoEndDateDurationTrigger, calendarReady, chosenDuration, isEditMode, serviceDaysKey, setField,
    store.endDate, store.startDate, isServiceSelectionCurrent, store.allowSaturdayService, store.allowSundayService, store.allowHolidayService]);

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
    if (slot === 0 && employeeId !== null && employeeId === current.secondaryEmployeeId
      && (latestProviderCapacity.current ?? 2) < 2) setField("secondaryEmployeeId", null);
    clearAllocationFields(CLIENT_PROVIDER_FIELDS[slot]);
    if (slot === 0 || slot === 1) setField(CLIENT_PROVIDER_FIELDS[slot], next.ids[slot]);
    else setBabyDraft(next.draft);
  };

  const handleTypeChange = (newType: string) => {
    if (isCut) return;
    hasTouchedVoucherPricingRef.current = true;
    hasUserEditedServicePeriodRef.current = true;
    clearAllocationFields("type", "fetalType", "babyCount");
    setField("type", newType);
    setField("duration", null);
    if (!pricesManuallyEdited) {
      setField("fullPrice", "");
      setField("grant", "");
      setField("actualPrice", "");
    }
  };

  const handleVoucherYearChange = (newYear: string) => {
    if (isCut) return;
    hasTouchedVoucherPricingRef.current = true;
    hasUserEditedServicePeriodRef.current = true;
    clearAllocationFields("voucherYear", "type");
    const parsedYear = Number(newYear);
    setVoucherYear(Number.isNaN(parsedYear) ? null : parsedYear);
    setField("duration", null);
    if (!pricesManuallyEdited) {
      setField("fullPrice", "");
      setField("grant", "");
      setField("actualPrice", "");
    }
  };

  const handlePriceChange = (field: "fullPrice" | "grant" | "actualPrice", value: string) => {
    if (isCut) return;
    hasTouchedVoucherPricingRef.current = true;
    hasUserEditedServicePeriodRef.current = true;
    setHasTypedAmounts(true);
    useClientWizardStore.setState({ ...repricedPrices, [field]: value, pricesManuallyEdited: true });
  };

  const handleVoucherClientChange = (voucherClient: boolean) => {
    if (isCut) return;
    hasTouchedVoucherPricingRef.current = true;
    hasUserEditedServicePeriodRef.current = true;
    clearAllocationFields("type");
    setPricesManuallyEdited(false);
    setHasTypedAmounts(false);
    setField("voucherClient", voucherClient);
    setField("type", "");
    setField("duration", null);
    setField("fullPrice", "");
    setField("grant", "");
    setField("actualPrice", "");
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
    if (newStep > currentStep && !validateStep(currentStep)) return;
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
    firstAllocationToken?: FirstAllocationSaveToken,
    confirmedDocumentChanges = false,
    confirmedDurationMismatch = false,
    attemptedVoucherPriceSaveKey: string | null = null,
  ): Promise<NormalizedApiError | null> => {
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
        setUnavailableEmployeeConfirmation({
          open: true,
          employees: unavailableEmployees,
          ...(confirmedPeriod ? { confirmedPeriod } : {}),
        });
        setErrorState(null);
        setHasUnknownMutationOutcome(false);
        return null;
      }
    }
    const normalized = normalizeApiError(err, {
      locale: locale === "en" ? "en-US" : "ko-KR",
      operation: "mutation",
    });
    if (capturedKey !== lastInitializedFormKeyRef.current || !mountedRef.current) return null;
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
      return null;
    }
    // Only the initial update may open confirmations or silently retry a lock.
    const lock = normalized.problem?.startDateLock;
    if (
      allowStartDateConfirmation && editingClientId !== null && updateDto
      && normalized.status === 409
      && normalized.problem?.code === "SERVICE_RECORD_START_DATE_LOCKED"
      && lock
      && latestVoucherPriceSaveKey.current === attemptedVoucherPriceSaveKey
    ) {
      if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return null;
      setErrorState(null);
      const otherConfirmationShown = confirmedDurationMismatch || confirmedDocumentChanges;
      const step = getStartDateChangeStep(lock, editingClient?.endDate, { otherConfirmationShown });
      const retry = { id: editingClientId, dto: updateDto, firstAllocationToken, voucherPriceSaveKey: attemptedVoucherPriceSaveKey };
      if (step === null) {
        await retryStartDateChange("CONFIRM_STARTED", retry);
      } else {
        setStartDateConfirmation({ ...retry, lock, step });
      }
      return null;
    }
    // The save carried the end date this form was opened with and the backend found it moved.
    if (
      endDateGuardSent
      && normalized.status === 409
      && normalized.problem?.code === END_DATE_CHANGED_PROBLEM_CODE
    ) {
      const displayedError = { ...normalized, message: CLIENT_END_DATE_CHANGED_MESSAGE };
      setErrorState(displayedError);
      setHasUnknownMutationOutcome(false);
      return displayedError;
    }
    if (
      normalized.status === 409
      && normalized.problem?.code === "REQUEST_CONFLICT"
      && normalized.problem.errors?.some(({ pointer }) => pointer === "/endDateChange")
    ) {
      setErrorState({
        ...normalized,
        message: CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE,
        problem: { ...normalized.problem, errors: [] },
      });
      setHasUnknownMutationOutcome(false);
      return null;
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
      return null;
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
    return null;
  };

  const rejectOversizedAllocationBody = (dto: CreateClientDto | UpdateClientDto): boolean => {
    if (dto.providers === undefined || !isClientAllocationBodyTooLarge(dto)) return false;
    setAllocationBodyTooLarge(true);
    focusWizardField("babyCount");
    return true;
  };

  const holdChangedFirstAllocation = () => {
    setPendingDurationConfirmation(null);
    setErrorState(null);
    setAllocationSaveMessage(LEGACY_RECORD_CHANGED_MESSAGE);
    setCurrentStep(1);
  };

  const retryStartDateChange = async (
    startDateChangeMode: NonNullable<UpdateClientDto["startDateChangeMode"]>,
    request?: Pick<StartDateConfirmation, "id" | "dto" | "firstAllocationToken" | "voucherPriceSaveKey">,
  ) => {
    const remembered = request ?? startDateConfirmation;
    const capturedKey = formSessionKey;
    const capturedBaseline = editBaselineRef.current;
    const isFormCurrent = () => mountedRef.current && lastInitializedFormKeyRef.current === capturedKey
      && editBaselineRef.current === capturedBaseline;
    if (!remembered || remembered.id !== editingClientId || startDateRetryInFlightRef.current || !isFormCurrent()) return;
    startDateRetryInFlightRef.current = true;
    setIsRetryingStartDate(true);
    const token = remembered.firstAllocationToken;
    const busy = token?.saveKey != null ? beginSave() : undefined;
    try {
      const { startDateDto, employeeDto } = splitEmployeeChangeFromStartDateChange(remembered.dto);
      const retryDto: UpdateClientDto = { ...startDateDto, startDateChangeMode };
      if (rejectOversizedAllocationBody(retryDto)) {
        setStartDateConfirmation(null);
        return;
      }
      if (token?.saveKey != null) {
        const outcome = await recheck(token);
        if (!isFormCurrent()) return;
        if (outcome === "stale") {
          setStartDateConfirmation(null);
          announcePriceChange(remembered.voucherPriceSaveKey);
          return;
        }
        if (outcome === "changed") {
          setStartDateConfirmation(null);
          holdChangedFirstAllocation();
          announcePriceChange(remembered.voucherPriceSaveKey);
          return;
        }
        if (!isSaveCurrent(token)) {
          if (announcePriceChange(remembered.voucherPriceSaveKey)) setStartDateConfirmation(null);
          return;
        }
      }
      if (announcePriceChange(remembered.voucherPriceSaveKey)) {
        setStartDateConfirmation(null);
        return;
      }
      await updateClient.mutateAsync({
        id: remembered.id,
        dto: retryDto,
      });
      if (!isFormCurrent()) return;
      if (employeeDto) {
        try {
          await updateClient.mutateAsync({ id: remembered.id, dto: employeeDto });
        } catch (err: unknown) {
          if (!isFormCurrent()) return;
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
        if (!isFormCurrent()) return;
      }
      setStartDateConfirmation(null);
      setErrorState(null);
      setHasUnknownMutationOutcome(false);
      startNavigation();
      router.push(clientsReturnHref);
    } catch (err: unknown) {
      if (!isFormCurrent()) return;
      setStartDateConfirmation(null);
      const submitted = remembered.dto.providers === undefined ? undefined : remembered.dto;
      await handleMutationError(err, remembered.dto.expectedEndDate !== undefined, false, capturedKey, undefined, undefined, submitted);
    } finally {
      if (busy) endSave(busy);
      if (isFormCurrent()) {
        startDateRetryInFlightRef.current = false;
        setIsRetryingStartDate(false);
      }
    }
  };

  const dismissStartDateConfirmation = () => {
    if (!startDateRetryInFlightRef.current) setStartDateConfirmation(null);
  };

  const handleEndDatePreviewResult = async (
    result: Awaited<ReturnType<typeof request>>,
    capturedKey: string,
    capturedDraft: string,
    capturedPreviewError: NormalizedApiError | null,
  ): Promise<boolean> => {
    if (result.status === "pending") {
      endDateDecisionSaveRef.current = { draftSignature: capturedDraft, voucherPriceSaveKey };
    }
    const currentPreviewError = endDatePreviewErrorRef.current;
    if (result.status === "none" || result.status === "pending"
      || (result.status === "superseded" && capturedPreviewError !== null && currentPreviewError === capturedPreviewError)) {
      endDatePreviewErrorRef.current = null;
      if (currentPreviewError) {
        setErrorState((current) => (current === currentPreviewError ? null : current));
      }
    }
    if (result.status === "none") return true;
    if (result.status === "superseded") return false;

    // A fresh decision or preview error replaces any duration confirmation.
    setPendingDurationConfirmation(null);
    if (result.status === "refused") {
      const previewError: NormalizedApiError = {
        origin: "client", verified: false, canceled: false, suppress: false, message: result.message,
      };
      endDatePreviewErrorRef.current = previewError;
      setErrorState(previewError);
    } else if (result.status === "failed") {
      const normalized = normalizeApiError(result.error, {
        locale: locale === "en" ? "en-US" : "ko-KR",
        operation: "read",
      });
      if (result.reason === "stale" || normalized.problem?.code === END_DATE_CHANGED_PROBLEM_CODE) {
        const previewError = await handleMutationError(result.error, true, false, capturedKey);
        if (previewError) endDatePreviewErrorRef.current = previewError;
      } else {
        // A preview never writes, so an unknown outcome must not lock the save button.
        endDatePreviewErrorRef.current = normalized;
        setErrorState(normalized);
      }
    }
    return false;
  };

  const getEffectiveEditBaseline = (storedBaseline: ClientUpdateFormFields | null) => {
    // Until staff edit a price or its lookup fields, opening table fills must not overwrite newer saved prices.
    return storedBaseline && openingTablePricesRef.current && !hasUserEditedServicePeriodRef.current
      ? { ...storedBaseline, ...openingTablePricesRef.current }
      : storedBaseline;
  };

  // An opening table fill can arrive while an end-date preview is in flight.
  const getSaveDraftSignature = () => getDraftSignature(!isEditMode || hasUserEditedServicePeriodRef.current);

  const isCurrentTerminationDraft = () => mountedRef.current && !leavingFormRef.current
    && lastInitializedFormKeyRef.current === formSessionKey && getDraftSignature() === draftSignature;

  const confirmTermination = async () => {
    const capturedKey = formSessionKey;
    const capturedBaseline = editBaselineRef.current;
    const isFormCurrent = () => mountedRef.current && !leavingFormRef.current
      && lastInitializedFormKeyRef.current === capturedKey && editBaselineRef.current === capturedBaseline;
    if (editingClientId === null || !terminationConfirmationOpen || submissionInFlightRef.current
      || !isCurrentTerminationDraft()) return;

    submissionInFlightRef.current = true;
    try {
      await terminateClient.mutateAsync(editingClientId);
      if (!isFormCurrent()) return;
      setTerminationDraft(null);
      setErrorState(null);
      setHasUnknownMutationOutcome(false);
      startNavigation();
      router.push(clientsReturnHref);
    } catch (err) {
      if (!isFormCurrent()) return;
      setTerminationDraft(null);
      await handleMutationError(err, false, false, capturedKey);
    } finally {
      if (isFormCurrent()) submissionInFlightRef.current = false;
    }
  };

  const handleComplete = async (
    confirmedPeriod?: string,
    confirmedUnavailableEmployeeIds?: number[],
    confirmedContractKey?: string,
    confirmedRecordKey?: string,
    decision?: EndDateDecision & PressedSave,
  ) => {
    if (submissionInFlightRef.current || leavingFormRef.current || hasUnknownMutationOutcome
      || startDateConfirmation || startDateRetryInFlightRef.current
      || (hasStaleAllocation && !startsTermination) || terminationConfirmationOpen || isLoadingEditForm) return;
    if (isAutoFillPending) {
      if (decision) announcePriceChange(decision.voucherPriceSaveKey);
      return;
    }
    setAllocationSaveMessage(null);
    setAllocationBodyTooLarge(false);
    if (startsTermination) {
      const baseline = getEffectiveEditBaseline(editBaselineRef.current);
      if (!baseline) return;
      setErrorState(null);
      const current = { ...getClientUpdateForm(store, chosenDuration), ...repricedPrices };
      const update = buildClientUpdatePayload({ baseline, current });
      if (!hasUserEditedServicePeriodRef.current && !serviceDaysEditedRef.current) {
        // Inferred duration and auto-filled end dates can differ from the stored period on open.
        delete update.startDate;
        delete update.endDate;
        delete update.duration;
        delete update.expectedEndDate;
        delete update.allowBusinessDayMismatch;
      }
      // The serializer omits a cleared primary provider, but that still counts as a form edit.
      const clearedPrimary = baseline.primaryEmployeeId !== null && current.primaryEmployeeId === null;
      if (hasMixedClientTerminationEdits(update, shouldWriteAllocation || clearedPrimary)) {
        setMixedTerminationDraft(draftSignature);
        return;
      }
      setMixedTerminationDraft(null);
      setTerminationDraft(draftSignature);
      return;
    }
    // The saved period and its duration check depend on the branch calendar.
    if (!calendarReady || endDateUnsupported) {
      // Close the confirmations so they do not hide the calendar notice.
      setPendingDurationConfirmation(null);
      setPendingDocumentConfirmation(null);
      closeUnavailableEmployeeConfirmation();
      return;
    }
    if (!validateStep(currentStep)) return;
    if (currentStep !== 1 && !validateStep(1)) {
      setPendingDurationConfirmation(null);
      closeUnavailableEmployeeConfirmation();
      return;
    }

    closeUnavailableEmployeeConfirmation();
    const submittedAllocation = shouldWriteAllocation ? resolvedDraft.payload : undefined;
    if (shouldWriteAllocation && (!submittedAllocation || (isEditMode && !allocationVersion))) {
      setPendingDurationConfirmation(null);
      setAllocationSaveMessage(CLIENT_ALLOCATION_STALE_MESSAGE);
      return;
    }
    if (gate.hold === "attention") {
      setPendingDurationConfirmation(null);
      if (gate.view.kind === "choice") setValidatedAllocationField(LEGACY_RECORD_FIELD_ID);
      focusWizardField(LEGACY_RECORD_FIELD_ID);
      return;
    }
    if (gate.hold === "period") {
      setPendingDurationConfirmation(null);
      setErrorState(null);
      setAllocationSaveMessage(LEGACY_PERIOD_UNCHANGED_MESSAGE);
      return;
    }
    if (submittedAllocation && retirementKey !== null && confirmedBabyRetirementRef.current !== retirementKey) {
      setPendingDurationConfirmation(null);
      if (!decision) setPendingBabyRetirement(retirementKey);
      return;
    }
    submissionInFlightRef.current = true;
    if (gate.view.kind === "choice" && gate.view.canOptOut && !gate.optsOut && gate.binding) {
      select("");
      select(String(gate.binding.babyOrdinal));
    }
    const firstAllocationToken = beginSave();
    let endDateGuardSent = false;
    let updateDto: UpdateClientDto | undefined;
    let confirmedDocumentChanges = false;
    let confirmedDurationMismatch = false;
    let appliedDecision: typeof decision;
    let requestedPreview = false;
    let trimPricingChanged = false;
    const capturedKey = formSessionKey;
    const capturedDraft = decision?.draftSignature ?? getSaveDraftSignature();
    const storedBaseline = editingClientId !== null ? editBaselineRef.current : null;
    const editBaseline = getEffectiveEditBaseline(storedBaseline);
    const isFormCurrent = () => mountedRef.current && !leavingFormRef.current
      && lastInitializedFormKeyRef.current === capturedKey && editBaselineRef.current === storedBaseline;
    const isCurrent = () => isFormCurrent() && getSaveDraftSignature() === capturedDraft
      && latestVoucherPriceSaveKey.current === voucherPriceSaveKey;
    // Every place that drops this save calls this; it says why only when the price key moved.
    const explainDroppedSave = () => {
      if (!isFormCurrent()) return;
      announcePriceChange(voucherPriceSaveKey, ...(decision ? [decision.voucherPriceSaveKey] : []));
    };
    const getConfirmationBlock = (answer: ClientEndDateChangePreview) =>
      answer.kind === "TRIM" && trimPricingChanged ? TRIM_PRICING_CHANGE_MESSAGE : undefined;

    try {
      // A pending end-date decision can be abandoned while its calendar is checked.
      // Save still owns the submission slot, so another press cannot start a write.
      if (decision) setIsRefreshingEndDateDecision(true);
      else setIsSaveInProgress(true);
      const fresh = await refreshForSave();
      if (!isFormCurrent()) return;
      if (latestVoucherPriceSaveKey.current !== voucherPriceSaveKey) {
        // An earlier failed calendar check must not stay in the place of the price message.
        setCalendarSaveFailed(false);
        explainDroppedSave();
        return;
      }
      if (firstAllocationToken.saveKey !== null && !isSaveCurrent(firstAllocationToken)) {
        explainDroppedSave();
        return;
      }
      if ((decision || repricing) && !isCurrent()) {
        explainDroppedSave();
        return;
      }
      setCalendarSaveFailed(!fresh.ok);
      if (!fresh.ok) {
        // Close the duration dialog so it does not hide the calendar notice.
        setPendingDurationConfirmation(null);
        setPendingDocumentConfirmation(null);
        explainDroppedSave();
        return;
      }
      let recalculatedEnd = store.endDate;
      const freshServiceCalendar = fresh.calendar.withServiceDays(serviceDays);
      if (autoEndDateRef.current === store.endDate
        && (hasUserEditedServicePeriodRef.current || serviceDaysEditedRef.current)
        && store.startDate && chosenDuration) {
        try {
          const days = isEditMode ? autoDayCountRef.current ?? chosenDuration : chosenDuration;
          recalculatedEnd = freshServiceCalendar.calcEndDateBusinessDays(store.startDate, days) ?? store.endDate;
        } catch {
          setEndDateUnsupported(true);
          setPendingDurationConfirmation(null);
          setPendingDocumentConfirmation(null);
          explainDroppedSave();
          return;
        }
      }
      if (fresh.changed || recalculatedEnd !== store.endDate) {
        if (recalculatedEnd !== store.endDate) {
          autoEndDateRef.current = recalculatedEnd;
          const held = holdServicePeriod(store.startDate, recalculatedEnd, serviceDays);
          if (held) heldServicePeriodRef.current = held;
          setField("endDate", recalculatedEnd);
        }
        setCalendarSaveMessage(CALENDAR_CHANGED_FOR_SAVE_MESSAGE);
        setPendingDurationConfirmation(null);
        setPendingDocumentConfirmation(null);
        // A moved end date keeps the calendar sentence: nothing else would tell staff why it moved.
        if (recalculatedEnd === store.endDate) explainDroppedSave();
        return;
      }
      setCalendarSaveMessage(null);
      setIsRefreshingEndDateDecision(false);
      setIsSaveInProgress(true);
      const currentForm = { ...getClientUpdateForm(store, chosenDuration), ...repricedPrices };
      if (editingClientId !== null && !editBaseline) {
        // The client has not been loaded into the form yet; there is nothing to compare against.
        setPendingDurationConfirmation(null);
        setPendingDocumentConfirmation(null);
        return;
      }
      const allocation = submittedAllocation && allocationVersion
        ? {
            ...submittedAllocation,
            expectedAllocationVersion: allocationVersion,
            ...(gate.binding ? { legacyRecordBinding: gate.binding } : {}),
          }
        : undefined;
      const endDate = currentForm.endDate;
      if (editingClientId !== null && editBaseline && endDate && !allocation && isEndDateOnlyChange(editBaseline, currentForm)) {
        if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey) return;
        trimPricingChanged = hasTrimPricingChange(editBaseline, currentForm, pricesManuallyEdited || repricedPrices !== null);
        if (decision?.endDate === endDate) {
          appliedDecision = decision;
        } else {
          requestedPreview = true;
          const capturedPreviewError = endDatePreviewErrorRef.current;
          const result = await request({
            clientId: editingClientId,
            endDate,
            expectedEndDate: editBaseline.endDate || null,
            locale,
            isCurrent,
            getConfirmationBlock,
          });
          if (!isFormCurrent()) return;
          // A replacement preview must not resume a confirmed save without its decision, even for NONE.
          if (!await handleEndDatePreviewResult(result, capturedKey, capturedDraft, capturedPreviewError) || decision) {
            // A pending answer asks staff to confirm again, so the save is not dropped yet.
            if (result.status !== "pending") explainDroppedSave();
            return;
          }
          if (!isCurrent()) {
            explainDroppedSave();
            return;
          }
        }
      }
      if (decision && !appliedDecision && !requestedPreview) {
        explainDroppedSave();
        return;
      }
      const { hasMismatch: periodMismatch, periodKey, businessDays } = getServiceDateDurationCheck(
        isoOrNull(store.startDate), isoOrNull(store.endDate), chosenDuration, freshServiceCalendar,
      );
      // An edit that leaves the service period alone sends no period field, so a period whose length
      // differs from its business days (a delayed client) needs no confirmation to save an address.
      const hasMismatch = periodMismatch && !appliedDecision
        && (!editBaseline || hasServicePeriodChange(editBaseline, currentForm));
      confirmedDurationMismatch = hasMismatch && confirmedPeriod === periodKey;
      if (hasMismatch && !confirmedDurationMismatch &&
        !matchesStoredServiceDayCount(fresh.calendar, storedBaseline, chosenDuration, businessDays)) {
        setPendingDocumentConfirmation(null);
        setPendingDurationConfirmation(periodKey);
        return;
      }
      setPendingDurationConfirmation(null);
      const durationConfirmation = hasMismatch
        ? { allowBusinessDayMismatch: true } : {};
      if (editingClient && editBaseline) {
        const documentConfirmation = getDocumentConfirmationForSave(
          editingClient, editBaseline, currentForm,
          confirmedPeriod, confirmedContractKey, confirmedRecordKey,
          appliedDecision?.kind === "TRIM" ? appliedDecision.sessionCut : undefined,
        );
        documentEndDateDecisionRef.current = documentConfirmation.pending && appliedDecision
          ? { ...appliedDecision, draftSignature: capturedDraft } : undefined;
        setPendingDocumentConfirmation(documentConfirmation.pending);
        if (documentConfirmation.pending) return;
        confirmedDocumentChanges = documentConfirmation.confirmed;
      }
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
        ...(store.copaymentReceivedDate && { copaymentReceivedDate: store.copaymentReceivedDate }),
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
        // 선택기는 현재 값, 잠긴 슬롯은 열었을 때의 값으로 비교한다.
        // 단, 저장 시 정원이 1명이고 배정이 미확정이면 이력 표시가 아닌 보조 슬롯을 비운다.
        updateDto = buildClientUpdatePayload({
          baseline: editBaseline,
          current: {
            ...currentForm,
            primaryEmployeeId: getProviderSlotView({
              slot: 0, capacity: providerCapacity, hasHistoricalEmployee: Boolean(historicalStaff?.[0]),
            }) === "autocomplete" ? currentForm.primaryEmployeeId : editBaseline.primaryEmployeeId,
            secondaryEmployeeId: getProviderSlotView({
              slot: 1, capacity: providerCapacity, hasHistoricalEmployee: Boolean(historicalStaff?.[1]),
            }) === "autocomplete" ? currentForm.secondaryEmployeeId
              : !historicalStaff?.[1] && providerCapacity === 1 && !hasSavedAllocation ? null
                : editBaseline.secondaryEmployeeId,
          },
          allowBusinessDayMismatch: hasMismatch,
          allocation,
        });
        // Write all three amounts together, including any equal across the two years.
        Object.assign(updateDto, repricedPrices);
        // A TRIM applies to stored prices even if the form filled in amounts from the table.
        if (isCut || appliedDecision?.kind === "TRIM") {
          delete updateDto.voucherClient;
          delete updateDto.type;
          delete updateDto.fullPrice;
          delete updateDto.grant;
          delete updateDto.actualPrice;
        }
        if (appliedDecision) {
          const { kind, decisionKey } = appliedDecision;
          updateDto.endDateChange = { kind, decisionKey };
        }
        endDateGuardSent = updateDto.expectedEndDate !== undefined;
        if (updateDto.legacyRecordBinding !== undefined && (
          updateDto.startDate !== undefined || updateDto.endDate !== undefined || updateDto.duration !== undefined
          || updateDto.serviceStatus !== undefined || updateDto.allowSaturdayService !== undefined
          || updateDto.allowSundayService !== undefined || updateDto.allowHolidayService !== undefined
        )) {
          setPendingDurationConfirmation(null);
          setErrorState(null);
          setAllocationSaveMessage(LEGACY_PERIOD_UNCHANGED_MESSAGE);
          return;
        }
        if (rejectOversizedAllocationBody(updateDto)) return;
        if (firstAllocationToken.saveKey !== null) {
          const outcome = await recheck(firstAllocationToken);
          if (outcome === "stale") {
            explainDroppedSave();
            return;
          }
          if (outcome === "changed") {
            holdChangedFirstAllocation();
            explainDroppedSave();
            return;
          }
          if (!mountedRef.current || lastInitializedFormKeyRef.current !== capturedKey
            || !isSaveCurrent(firstAllocationToken) || !isCurrent() || decision !== undefined) {
            explainDroppedSave();
            return;
          }
        }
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
      if (!isFormCurrent()) return;
      setErrorState(null);
      setHasUnknownMutationOutcome(false);
      startNavigation();
      router.push(clientsReturnHref);
    } catch (err: unknown) {
      if (!isFormCurrent()) return;
      if (editingClientId !== null && appliedDecision && normalizeApiError(err).problem?.code === "CLIENT_END_DATE_CHANGE_STALE") {
        markStale(appliedDecision.decisionKey, err);
        const capturedPreviewError = endDatePreviewErrorRef.current;
        setIsSaveInProgress(false);
        const result = await request({
          clientId: editingClientId,
          endDate: appliedDecision.endDate,
          expectedEndDate: updateDto?.expectedEndDate ?? null,
          locale,
          isCurrent,
          getConfirmationBlock,
        });
        if (!isFormCurrent()) return;
        await handleEndDatePreviewResult(result, capturedKey, capturedDraft, capturedPreviewError);
        if (result.status !== "pending") explainDroppedSave();
        return;
      }
      const latestClient = fetchedClientRef.current;
      if (firstAllocationToken.saveKey !== null && !firstAllocationToken.optsOut
        && mountedRef.current && lastInitializedFormKeyRef.current === capturedKey
        && (latestClient?.id !== editingClientId || latestClient?.allocationVersion === allocationVersion)
        && isDefiniteLegacyBindingRejection(normalizeApiError(err, {
          locale: locale === "en" ? "en-US" : "ko-KR",
          operation: "mutation",
        }))) {
        offerOptOut(firstAllocationToken);
      }
      await handleMutationError(
        err, endDateGuardSent, !firstAllocationToken.optsOut, capturedKey, updateDto, confirmedPeriod,
        submittedAllocation, firstAllocationToken, confirmedDocumentChanges, confirmedDurationMismatch, voucherPriceSaveKey,
      );
    } finally {
      endSave(firstAllocationToken);
      if (mountedRef.current && lastInitializedFormKeyRef.current === capturedKey && editBaselineRef.current === storedBaseline) {
        setIsSaveInProgress(false);
        setIsRefreshingEndDateDecision(false);
        submissionInFlightRef.current = false;
      }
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
  const isSaving = createClient.isPending || updateClient.isPending || terminateClient.isPending
    || isNavigationPending || isRetryingStartDate || isBusy || isSaveInProgress;
  const isSaveButtonBusy = isSaving || isChecking || isRefreshingEndDateDecision;
  const saveProblemMessage = errorState?.message ?? allocationSaveMessage;
  const structuredErrors = useMemo(
    () => presentClientWizardErrors(errorState?.problem?.errors ?? [], locale, failedAllocation, recordLabelsByBabyId)
      .filter(({ fieldId }) => !fieldId || !clearedAllocationFields.has(fieldId)),
    [errorState, locale, failedAllocation, clearedAllocationFields, recordLabelsByBabyId],
  );
  const fieldErrorMessageIds = useMemo(() => {
    const ids: Record<LegacyClientWizardFieldId | WizardValidatedField, string[]> & Partial<Record<ClientWizardFieldId, string[]>> = {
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
      copaymentReceivedDate: [],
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
    !isCut && (store.voucherClient ? isVoucherPriceUnavailable : isOutOfPocketPriceError)
      ? { text: PRICE_LOAD_FAILED_MESSAGE, tone: "err" }
      : null,
  );
  const storedAmounts = openingEditBaseline;
  const keepsStoredAmounts = storedAmounts !== null
    && PRICE_FIELDS.some((key) => normalizePriceDigits(storedAmounts[key]) !== "")
    && PRICE_FIELDS.every((key) => normalizePriceDigits(store[key]) === normalizePriceDigits(storedAmounts[key]))
    && store.type === storedAmounts.type
    && resolvedVoucherYear === resolveVoucherLookupYear({
      ...yearOptions, startDate: storedAmounts.startDate, endDate: storedAmounts.endDate,
    });
  // A start-year change the lookups could not re-price, or a chosen type that never loaded.
  const isStartDatePriceUnloaded = repricing
    ? allYearsLookup.isError || (isVoucherPriceError && !keepsHandChangedAmounts(openingPricing, allYearsLookup))
    : !isCut && isVoucherPriceUnavailable && !voucherPriceInfos?.length && !hasTypedAmounts && !keepsStoredAmounts;
  // Not part of the field's validation: the date itself is fine and saving stays open.
  const startDatePriceMessage: SlotMessage | null = isStartDatePriceUnloaded
    ? { text: PRICE_LOAD_FAILED_MESSAGE, tone: "err" }
    : null;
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

    const targetStep = getClientWizardFieldStep(fieldId);
    const sourceStep = Math.min(useClientWizardStore.getState().currentStep, WIZARD_STEPS.length - 1);
    // Mark a skipped step current before validation to prevent recursive allocation validation.
    for (let step = sourceStep; step < targetStep; step += 1) {
      if (step > sourceStep) setCurrentStep(step);
      if (!validateStep(step)) return;
    }
    if (targetStep !== sourceStep) setCurrentStep(targetStep);

    const focusTarget = () => {
      const selector = "input,select,button,textarea,[tabindex]";
      const element = document.getElementById(fieldId);
      const target = element?.matches(selector) ? element : element?.querySelector<HTMLElement>(selector);
      if (!target?.matches(":disabled")) return target?.focus();
      const row = target.closest<HTMLElement>('[data-slot="form-row"]');
      window.setTimeout(() => row?.focus(), 0);
    };

    if (targetStep !== activeStep) window.setTimeout(focusTarget, 0);
    else focusTarget();
  };

  const goBackToClients = () => {
    if (isSaving || leavingFormRef.current) return;
    leavingFormRef.current = true;
    dismiss();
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

  // Until the saved record arrives its fields are locked and empty: nothing typed can be lost or saved over it.
  const pendingInputProps = isLoadingEditForm
    ? { value: "", placeholder: undefined, disabled: true, "aria-busy": true as const }
    : null;
  const isPrimaryDisabled = isSaveButtonBusy || isLoadingEditForm || hasUnknownMutationOutcome
    || (isLastStep && isAutoFillPending)
    || terminationConfirmationOpen || (isLastStep && !startsTermination && (hasStaleAllocation || !calendarReady || endDateUnsupported));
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
                  className="mb-2.5"
                  tabIndex={-1}
                >
                  <AlertDescription
                    data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_description`}
                    wordBreak="keep"
                  >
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
                    {hasUnknownMutationOutcome && !isMutationFailureMessage(saveProblemMessage) ? (
                      <p data-component={`${CLIENT_WIZARD_ERROR_SUMMARY_ID}_status-guidance`}>
                        {resolveProblemPresentation(locale).checkStatus}
                      </p>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}

              {isLoadingEditForm && failedToLoadClient && !isFetchingClient ? (
                <QueryErrorState
                  dataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_client-load-error"
                  onRetry={() => { void refetchClient(); }}
                />
              ) : activeStep === 0 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_name-field" label="이름" htmlFor="name" required slot={fieldMessages.slot("name")}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_name-field_name-pending" pending={isLoadingEditForm}>
                        <Input
                          id="name"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_name-field_name-pending_name-input"
                          value={store.name}
                          onChange={(e) => setField("name", e.target.value)}
                          {...fieldMessages.bind("name")}
                          placeholder="홍길동"
                          error={fieldHasError("name")}
                          aria-invalid={fieldHasError("name")}
                          aria-describedby={describedBy("name")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_phone-field" label="연락처" htmlFor="phone" required slot={phoneMessage}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_phone-field_phone-pending" pending={isLoadingEditForm}>
                        <Input
                          id="phone"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-contact-card_phone-field_phone-pending_phone-input"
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
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                  </div>

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birthday-field" label="생년월일" htmlFor="birthday" required slot={fieldMessages.slot("birthday")}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birthday-field_birthday-pending" pending={isLoadingEditForm}>
                        <Input
                          id="birthday"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birthday-field_birthday-pending_birthday-input"
                          value={store.birthday}
                          onChange={(e) => setField("birthday", formatIsoDateInput(e.target.value))}
                          {...fieldMessages.bind("birthday")}
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="1958-03-03"
                          error={fieldHasError("birthday")}
                          aria-invalid={fieldHasError("birthday")}
                          aria-describedby={describedBy("birthday")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_due-date-field" label="출산 예정일" htmlFor="dueDate" slot={fieldMessages.slot("dueDate")}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_due-date-field_due-date-pending" pending={isLoadingEditForm}>
                        <Input
                          id="dueDate"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_due-date-field_due-date-pending_due-date-input"
                          value={store.dueDate}
                          onChange={(e) => setField("dueDate", formatIsoDateInput(e.target.value))}
                          {...fieldMessages.bind("dueDate")}
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="2026-11-20"
                          error={fieldHasError("dueDate")}
                          aria-invalid={fieldHasError("dueDate")}
                          aria-describedby={describedBy("dueDate")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birth-date-field" label="출산일" htmlFor="birthDate" slot={fieldMessages.slot("birthDate")}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birth-date-field_birth-date-pending" pending={isLoadingEditForm}>
                        <Input
                          id="birthDate"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_birth-date-field_birth-date-pending_birth-date-input"
                          value={store.birthDate}
                          onChange={(e) => setField("birthDate", formatIsoDateInput(e.target.value))}
                          {...fieldMessages.bind("birthDate")}
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="2026-11-20"
                          error={fieldHasError("birthDate")}
                          aria-invalid={fieldHasError("birthDate")}
                          aria-describedby={describedBy("birthDate")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_address-field" label="주소" htmlFor="address" required slot={fieldMessages.slot("address")}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_address-field_address-pending" pending={isLoadingEditForm}>
                        <Input
                          id="address"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_basic-details-card_address-field_address-pending_address-input"
                          value={store.address}
                          onChange={(e) => setField("address", e.target.value)}
                          {...fieldMessages.bind("address")}
                          placeholder="서울시 강남구..."
                          error={fieldHasError("address")}
                          aria-invalid={fieldHasError("address")}
                          aria-describedby={describedBy("address")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                  </div>
                </>
              ) : null}

              {activeStep === 1 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card">
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field" label="고객 유형" htmlFor="voucherClient">
                      <div id="voucherClient" className="flex justify-center pb-3">
                        <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle-pending" pending={isLoadingEditForm} kind="selection">
                        <TogglePill
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle-pending_toggle"
                        value={store.voucherClient}
                        onValueChange={handleVoucherClientChange}
                        disabled={isCut || isLoadingEditForm}
                        leftLabel="바우처 고객"
                        rightLabel="자부담 고객"
                        ariaLabel="고객 유형"
                        indicatorDataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle-pending_toggle_indicator"
                        leftButtonDataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle-pending_toggle_voucher-button"
                        rightButtonDataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_customer-type-field_toggle-pending_toggle_self-pay-button"
                        aria-invalid={fieldErrorMessageIds.voucherClient.length > 0}
                        aria-describedby={fieldErrorMessageIds.voucherClient.join(" ") || undefined}
                      />
                        </PendingControl>
                    </div>
                    </Field>
                    <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_card-title">
                      {isLoadingEditForm
                        ? <PendingTitle data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_card-title_skeleton" />
                        : store.voucherClient ? "바우처" : "자부담"}
                    </div>
                    {showsVoucherSelects ? <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field" label="바우처 연도" htmlFor="voucherYear" slot={allocationMessage("voucherYear")} reserved={reservesVoucherRows}>
                      <PendingControl
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field_pending"
                        pending={isLoadingEditForm || (isVoucherYearListPending && !hasConfirmedVoucherYear)}
                      >
                        <FormNativeSelect
                          id="voucherYear"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field_pending_select-wrap"
                          value={!isLoadingEditForm && voucherYearOptions.length > 0 ? resolvedVoucherYear.toString() : ""}
                          onValueChange={handleVoucherYearChange}
                          disabled={isCut || isLoadingEditForm || isVoucherYearListUnavailable || voucherYearOptions.length === 0}
                          placeholder={!isLoadingEditForm && voucherYearList?.length === 0 ? "선택 가능한 연도가 없어요" : undefined}
                          options={isLoadingEditForm ? [] : voucherYearOptions}
                          {...allocationControlProps("voucherYear", allocationMessage("voucherYear"))}
                        />
                        {!isLoadingEditForm && store.voucherClient && voucherYearsFailed && voucherYearList === undefined ? (
                          <div
                            className={styles.voucherYearLoadFailure}
                            data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field_pending_load-failure"
                            data-slot="voucher-year-load-failure"
                          >
                            {voucherYearOptions.length > 0 ? (
                              <span
                                className={styles.voucherYearLoadFailureYear}
                                aria-hidden="true"
                                data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field_pending_load-failure_year"
                                data-slot="voucher-year-confirmed"
                              >
                                {voucherYearOptions[0].label}
                              </span>
                            ) : null}
                            <QueryErrorState
                              dataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-year-field_pending_load-failure_error"
                              size="inline"
                              title="바우처 연도를 불러오지 못했어요"
                              className={cn(styles.voucherYearLoadError, "py-0")}
                              onRetry={() => { void refetchVoucherYears(); }}
                              isRetrying={isFetchingVoucherYears}
                            />
                          </div>
                        ) : null}
                      </PendingControl>
                    </Field> : null}
                    {showsVoucherSelects ? <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-type-field" label="바우처 유형" htmlFor="type" slot={allocationMessage("type")} reserved={reservesVoucherRows}>
                      <PendingControl
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-type-field_pending"
                        pending={isLoadingEditForm}
                      >
                        <FormNativeSelect
                          id="type"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_voucher-type-field_pending_select-wrap"
                          value={isLoadingEditForm ? "" : store.type}
                          onValueChange={handleTypeChange}
                          disabled={isCut || isLoadingEditForm}
                          options={isLoadingEditForm ? [] : [
                            { value: "", label: "선택하세요" },
                            ...VOUCHER_TYPE_SELECT_OPTIONS,
                            ...(showsVoucherAllocation ? D_VOUCHER_TYPE_OPTIONS : []),
                          ]}
                          {...allocationControlProps("type", allocationMessage("type"))}
                        />
                      </PendingControl>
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
                      guidance={isCut ? "회차 조정으로 바뀐 값이에요" : store.voucherClient ? "유형에 따라 기간이 달라져요" : undefined}
                    >
                      <FormNativeSelect
                        id="duration"
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_voucher-card_duration-field_select-wrap"
                        value={chosenDuration?.toString() || ""}
                        onValueChange={(value) => {
                          if (isCut) return;
                          hasTouchedVoucherPricingRef.current = true;
                          hasUserEditedServicePeriodRef.current = true;
                          setField("duration", value ? Number(value) : null);
                          if (!value) {
                            // No duration, no price: held amounts would be saved and would infer the duration back.
                            setField("fullPrice", "");
                            setField("grant", "");
                            setField("actualPrice", "");
                          }
                          setPricesManuallyEdited(false);
                          setHasTypedAmounts(false);
                        }}
                        disabled={isCut || (store.voucherClient
                          ? !store.type || isPriceLoading || isVoucherPriceUnavailable
                          : isOutOfPocketPriceLoading || isOutOfPocketPriceError)}
                        hideIcon={store.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading}
                        className={(store.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading)
                          ? "disabled:!bg-transparent disabled:!opacity-100"
                          : undefined}
                        wrapClassName={(store.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading)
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
                      return (
                        <Field key={slot} data-component={base} label={label} htmlFor={field} slot={message}>
                          {view === "disabled" ? (
                            <Input id={field} data-component={`${base}_input`} disabled value={historicalEmployee?.name ?? ""} error={Boolean(message)} {...controlProps} />
                          ) : (
                            <EmployeeAutocomplete
                              data-component={`${base}_autocomplete`}
                              refreshOnMount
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
                        const label = (row.babyId ? recordLabelsByBabyId.get(row.babyId) : undefined)
                          ?? clientRecordLabel(rank, resolvedDraft.rows.length);
                        const base = `mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card_baby-${rank}-field`;
                        const message = allocationMessage(row.field)
                          ?? (row.needsReplacement ? { text: "담당 제공인력을 다시 선택해 주세요.", tone: "err" } : null);
                        return (
                          <Field key={row.field} data-component={base} label={label} htmlFor={row.field} slot={message}>
                            <ClientBabyRecordOwnerControl
                              id={row.field}
                              data-component={`${base}_record-owner`}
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
                      <ClientLegacyRecordField
                        id={LEGACY_RECORD_FIELD_ID}
                        dataComponent="mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card_legacy-record-field"
                        view={gate.view}
                        errorMessage={allocationMessage(LEGACY_RECORD_FIELD_ID)?.text
                          ?? (validatedAllocationField === LEGACY_RECORD_FIELD_ID
                            && gate.view.kind === "choice" && gate.view.value === ""
                            ? LEGACY_RECORD_VALIDATION_MESSAGE : undefined)}
                        disabled={isSaving}
                        onSelect={(value) => {
                          if (submissionInFlightRef.current) return;
                          clearAllocationFields(LEGACY_RECORD_FIELD_ID);
                          select(value);
                        }}
                        onRetry={() => {
                          if (submissionInFlightRef.current) return;
                          retry();
                        }}
                      />
                    </div>
                  ) : null}

                  <div className={styles.formCard} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card">
                    <div className={styles.formCardTitle} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_card-title">
                      요금 정보
                      {repricedPrices || (!isCut && selectedPriceInfo && !pricesManuallyEdited) ? (
                        <span className={styles.autoBadge}>자동입력</span>
                      ) : null}
                    </div>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_full-price-field" label="총 서비스 금액" htmlFor="fullPrice">
                      <div className={styles.priceInput} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_full-price-field_input-wrap">
                        <Input
                          id="fullPrice"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_full-price-field_input-wrap_input"
                          value={isFullPriceBlank ? "" : formatPrice(displayedPrices.fullPrice)}
                          onChange={(e) => handlePriceChange("fullPrice", e.target.value.replace(/,/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          disabled={arePriceInputsLocked || isCut}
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
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_grant-field_input-wrap_input"
                          value={isAutoFillPending ? "" : formatPrice(displayedPrices.grant)}
                          onChange={(e) => handlePriceChange("grant", e.target.value.replace(/,/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          disabled={isCut || isAutoFillPending}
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
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_pricing-card_actual-price-field_input-wrap_input"
                          value={isAutoFillPending ? "" : formatPrice(displayedPrices.actualPrice)}
                          onChange={(e) => handlePriceChange("actualPrice", e.target.value.replace(/,/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          disabled={isCut || isAutoFillPending}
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
                    <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_options-card_options-field_option-chips-pending" pending={isLoadingEditForm} kind="selection">
                    <div className={styles.toggleChipRow} data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_options-card_options-field_option-chips-pending_option-chips">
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
                            if (isServiceDayField(key)) serviceDaysEditedRef.current = true;
                            setField(key, !store[key]);
                          }}
                          className={cn(styles.toggleChip, !isLoadingEditForm && store[key] && styles.selected)}
                          disabled={isLoadingEditForm}
                          aria-describedby={fieldErrorMessageIds[key].join(" ") || undefined}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    </PendingControl>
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
                        data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_contract-status-card_status-field_select-wrap"
                        value={isEditMode ? store.serviceStatus : "pre_booking"}
                        onValueChange={(value) => setField("serviceStatus", value as ServiceStatus)}
                        options={serviceStatusOptions}
                        disabled={!isEditMode}
                        aria-invalid={showMixedTermination || fieldErrorMessageIds.serviceStatus.length > 0}
                        aria-describedby={[
                          "serviceStatus-message", ...fieldErrorMessageIds.serviceStatus,
                          ...(showMixedTermination ? [MIXED_TERMINATION_MESSAGE_ID] : []),
                        ].join(" ")}
                      />
                      {showMixedTermination && (
                        <p
                          id={MIXED_TERMINATION_MESSAGE_ID}
                          data-component={MIXED_TERMINATION_MESSAGE_ID}
                          data-slot="mixed-termination"
                          className={styles.mixedTermination}
                        >
                          {MIXED_TERMINATION_MESSAGE}
                        </p>
                      )}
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
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_start-date-field" label="시작일" htmlFor="startDate" slot={fieldMessages.slot("startDate") ?? startDatePriceMessage}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_start-date-field_pending" pending={isLoadingEditForm}>
                        <Input
                          id="startDate"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_start-date-field_pending_start-date-input"
                          value={store.startDate}
                          onChange={(e) => {
                            hasUserEditedServicePeriodRef.current = true;
                            setField("startDate", formatIsoDateInput(e.target.value));
                          }}
                          {...fieldMessages.bind("startDate")}
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="2026-12-01"
                          error={fieldHasError("startDate")}
                          aria-invalid={fieldHasError("startDate")}
                          aria-describedby={describedBy("startDate")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_end-date-field" label="종료일" htmlFor="endDate" slot={fieldMessages.slot("endDate")}>
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_end-date-field_pending" pending={isLoadingEditForm}>
                        <Input
                          id="endDate"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_end-date-field_pending_end-date-input"
                          value={store.endDate}
                          onChange={(e) => {
                            hasUserEditedServicePeriodRef.current = true;
                            // A manual end date wins over a calculation that was waiting for the calendar.
                            autoEndDateRef.current = null;
                            autoDayCountRef.current = null;
                            endDateCalcSkippedRef.current = null;
                            setEndDateUnsupported(false);
                            const endDate = formatIsoDateInput(e.target.value);
                            const held = holdServicePeriod(store.startDate, endDate, serviceDays);
                            if (held) heldServicePeriodRef.current = held;
                            setField("endDate", endDate);
                          }}
                          {...fieldMessages.bind("endDate")}
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="2026-12-19"
                          error={fieldHasError("endDate")}
                          aria-invalid={fieldHasError("endDate")}
                          aria-describedby={describedBy("endDate")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                    <Field data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_copayment-received-date-field" label="본인부담금 수령일" htmlFor="copaymentReceivedDate" slot={fieldMessages.slot("copaymentReceivedDate")} messagePlacement="underneath">
                      <PendingControl data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_copayment-received-date-field_pending" pending={isLoadingEditForm}>
                        <Input
                          id="copaymentReceivedDate"
                          data-component="mobile_clients-new_screen_root_page_wizard_form-scroll_service-period-card_copayment-received-date-field_pending_copayment-received-date-input"
                          value={store.copaymentReceivedDate}
                          onChange={(event) => setField("copaymentReceivedDate", formatIsoDateInput(event.target.value))}
                          {...fieldMessages.bind("copaymentReceivedDate")}
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="2026-12-05"
                          error={fieldHasError("copaymentReceivedDate")}
                          aria-invalid={fieldHasError("copaymentReceivedDate")}
                          aria-describedby={describedBy("copaymentReceivedDate")}
                          {...pendingInputProps}
                        />
                      </PendingControl>
                    </Field>
                  </div>
                </>
              ) : null}
            </div>

            <div className={styles.wizardActions} data-component="mobile_clients-new_screen_root_page_wizard_actions">
              <button
                type="button"
                onClick={handlePrev}
                disabled={isFirstStep || isSaving}
                className={cn(styles.wizardButton, styles.secondaryButton)}
              >
                이전
              </button>
              <button
                type="button"
                onClick={handleNext}
                disabled={isPrimaryDisabled}
                aria-busy={isSaveButtonBusy || undefined}
                data-loading={isSaveButtonBusy ? "" : undefined}
                className={cn(isSaveButtonBusy && "relative", styles.wizardButton, styles.primaryButton)}
              >
                <ButtonLoadingContent loading={isSaveButtonBusy} loadingLabel={isEditMode ? "저장 중" : "등록 중"}>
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
          void retryStartDateChange("CONFIRM_STARTED");
        }}
      />
      <MobileTwoButtonModal
        data-component="mobile_clients-new_screen_root_start-date-records-confirmation"
        open={startDateConfirmation?.step === "records"}
        title="제공기록지 회차 처리"
        description="이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?"
        cancelLabel="처음부터 시작"
        // Starting over would delete a finalized household's signed sessions, so it only moves them.
        cancelDisabled={startDateConfirmation?.lock.finalized === true}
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
                  {recordLabelsByBabyId.get(babyId) ?? clientRecordRankLabel(rank)} · {owner}
                </li>
              );
            })}
          </ul>
        ) : null}
      </MobileTwoButtonModal>
      <ClientServicePeriodConfirmation
        data-component="mobile_clients-new_screen_root_duration-confirmation"
        open={pendingDurationConfirmation !== null}
        loading={isSaving}
        onCancel={() => setPendingDurationConfirmation(null)}
        onConfirm={() => {
          if (pendingDurationConfirmation !== null) {
            void handleComplete(pendingDurationConfirmation);
          }
        }}
      />
      <ClientDocumentConfirmation
        data-component="mobile_clients-new_screen_root_document-change-confirmation"
        open={pendingDocumentConfirmation !== null}
        locale={locale}
        pending={shownDocumentConfirmation}
        loading={isSaving}
        onCancel={() => setPendingDocumentConfirmation(null)}
        onConfirm={() => {
          if (pendingDocumentConfirmation) {
            void handleComplete(
              pendingDocumentConfirmation.confirmedPeriod,
              undefined,
              pendingDocumentConfirmation.contractKey,
              pendingDocumentConfirmation.recordKey,
              documentEndDateDecisionRef.current,
            );
          }
        }}
      />
      <ClientEndDateChangeModal
        data-component="mobile_clients-new_screen_root_end-date-change"
        cases={recordCases}
        pending={pending}
        loading={isSaving}
        onConfirm={() => {
          const decision = takeDecision();
          const pressed = endDateDecisionSaveRef.current;
          endDateDecisionSaveRef.current = null;
          if (!decision || !pressed) return;
          if (pressed.draftSignature === getSaveDraftSignature()) {
            void handleComplete(undefined, undefined, undefined, undefined, { ...decision, ...pressed });
          } else {
            announcePriceChange(pressed.voucherPriceSaveKey);
          }
        }}
        onDismiss={dismiss}
      />
      {editingClientId !== null && (
        <ClientTerminationConfirmation
          data-component="mobile_clients-new_screen_root_termination-confirmation"
          clientId={editingClientId}
          open={terminationConfirmationOpen}
          loading={terminateClient.isPending}
          onConfirm={confirmTermination}
          onCancel={() => setTerminationDraft(null)}
          onPreviewError={(error) => {
            if (!isCurrentTerminationDraft()) return;
            setTerminationDraft(null);
            setErrorState(normalizeApiError(error, {
              locale: locale === "en" ? "en-US" : "ko-KR",
              operation: "read",
            }));
          }}
          onStale={() => {
            if (!isCurrentTerminationDraft()) return;
            setTerminationDraft(null);
            terminateClient.refreshAfterStale(editingClientId);
            setErrorState({
              origin: "client", verified: false, canceled: false, suppress: false,
              message: resolveProblemMessage("REQUEST_CONFLICT", locale === "en" ? "en-US" : "ko-KR"),
            });
          }}
        />
      )}
      <MobileTwoButtonModal
        data-component="mobile_clients-new_screen_root_unavailable-employee-confirmation"
        open={unavailableEmployeeConfirmation.open}
        title="제공인력 배정 확인"
        description={`${unavailableEmployeeConfirmation.employees.map((employee) => employee.name).join(", ")} 제공인력은 현재 배정이 불가한 상태입니다. 배정 가능 상태로 전환하고 배정을 진행할까요?`}
        cancelLabel="취소"
        confirmLabel="확인"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isSaving}
        onOpenChange={(open) => {
          if (!open) closeUnavailableEmployeeConfirmation();
        }}
        onCancel={closeUnavailableEmployeeConfirmation}
        onConfirm={() => {
          if (unavailableEmployeeConfirmation.open) {
            void handleComplete(
              unavailableEmployeeConfirmation.confirmedPeriod,
              unavailableEmployeeConfirmation.employees.map((employee) => employee.id),
            );
          }
        }}
      />
    </>
  );
}
