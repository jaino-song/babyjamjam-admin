"use client";
import { isValidBirthdayIsoDate, normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { formatIsoDateInput } from "@babyjamjam/shared/utils/date-input";
import { isRealIsoDate, resolveFieldMessage } from "@babyjamjam/shared/utils/field-validation-message";
import {
  normalizeApiError,
  type ProblemOutcome,
} from "@babyjamjam/shared";

import { useState, useMemo, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, X } from "lucide-react";
import dayjs from "dayjs";
import { isAxiosError } from "axios";
import { useQueryClient } from "@tanstack/react-query";

import { useFormStore } from "@/stores/form-store";
import { useEformsign } from "@/hooks/useEformsign";
import { useNavigationPending } from "@/hooks/use-navigation-pending";
import { toast } from "@/hooks/use-toast";
import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";
import { useVoucherYears, useVoucherPriceInfos, useAreaTemplates, useAllVoucherPrices } from "@/hooks";
import { clientQueryKeys, useAllClients, useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { useEmployees, type Employee } from "@/hooks/useEmployees";
import { eformsignQueryKeys } from "@/hooks/useEformsignDocuments";
import { eformsignApi, type ContractDataDto } from "@/services/api";
import type { EformsignDocumentOption } from "@/lib/eformsign/types";
import type { Client } from "@/lib/client/types";

import { ClientAutocomplete } from "@/components/app/clients/ClientAutocomplete";
import { EmployeeAutocomplete } from "@/components/app/clients/EmployeeAutocomplete";

import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import { isStrictIsoDate, normalizeIsoDate, toIsoDate, todayIsoDate } from "@/lib/contracts/date-input";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { CalendarLoadNotice } from "@/components/app/holidays/calendar-load-notice";
import { buildInitialSignRequestDocRecord } from "@/lib/eformsign/document-record";
import { formatKoreanPhoneNumber, normalizeKoreanPhoneDigits } from "@/lib/phone";
import {
  CONTRACT_CREATION_PROGRESS_STEPS,
  INITIAL_HEADLESS_PROGRESS,
  createHeadlessProgressId,
  getSafeHeadlessFailureMessage,
  getLockedHeadlessFailureHint,
  isHeadlessProgressStepKey,
  resolveFailedHeadlessProgress,
  resolveNextHeadlessProgress,
  type HeadlessProgressEvent,
  type HeadlessProgressState,
} from "@/lib/eformsign/headless-progress";
import { HeadlessProgressModal } from "@/components/app/eformsign/HeadlessProgressModal";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { ContractFieldLabelMessage, type FieldLabelMessage } from "@/components/app/contracts/contract-field-label-message";
import {
  ContractFormField,
  type ContractFormFieldMessage,
} from "@/components/app/contracts/contract-form-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, ButtonLoadingContent } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  buildContractSubmissionAlert,
  buildHeadlessProviderFailureAlert,
  canUseContractIframeFallback,
  CONTRACT_OUTCOME_COPY,
  focusContractValidationErrors,
  isHeadlessSuccessResponse,
  isRecord,
  isSafeClientId,
  isValidIframeSuccessResponse,
  type ContractSubmissionAlert,
} from "./page.helpers";
import {
  CLIENT_DIFF_PERIOD_LOCKED_NOTE,
  CLIENT_PERIOD_DIFF_KEYS,
  REGISTERED_VALUE_DIFF_HINT,
  buildClientDiffSnapshotFromClient,
  buildClientDiffSnapshotFromForm,
  diffClientSnapshots,
  getRegisteredDiffKeys,
  serializeClientDiffSnapshot,
  type ClientDiffDecision,
  type ClientDiffKey,
  type ClientDiffPrompt,
  type ClientDiffSnapshot,
  type LoadedClientBaseline,
} from "./client-diff";
import {
  BIRTHDAY_PLACEHOLDER,
  END_DATE_AUTO_CALC_INFO,
  END_DATE_PLACEHOLDER,
  PAYMENT_DATE_PLACEHOLDER,
  PHONE_PLACEHOLDER,
  START_DATE_PLACEHOLDER,
  focusContractField,
  getBirthdayMessageText,
  getBirthdayProblem,
  getContractDateProblem,
  getContractDateValues,
  getFieldMessageText,
  PRICE_LOAD_FAILED_MESSAGE,
  getPhoneProblem,
  resolveBirthdayMessage,
  useFieldInteractions,
  type ContractFieldKey,
} from "./field-messages";
import { readHeadlessOutcome } from "../contract-operation-guard";
import styles from "./page.module.css";

const WIZARD_STEPS = [
  { title: "이용자 정보", desc: "기존 고객을 검색하거나 정보를 입력해주세요." },
  { title: "제공인력 정보", desc: "계약에 배정될 제공인력을 선택해주세요." },
  { title: "바우처 정보", desc: "바우처 유형과 기간, 요금을 확인해주세요." },
  { title: "계약 정보", desc: "서비스 기간과 본인부담금 수령 날짜를 입력해주세요." },
] as const;
const SUCCESS_REDIRECT_DELAY_MS = 3_000;
const CONTRACT_START_DATE_INPUT_ID = "contracts-new-review-start-date";
const CONTRACT_END_DATE_INPUT_ID = "contracts-new-review-end-date";
const CONTRACT_PAYMENT_DATE_INPUT_ID = "contracts-new-review-payment-date";
const CONTRACT_DATE_ERROR_TEST_ID = "contract-creation-date-range-error";
const PHONE_INPUT_SELECTOR = "[data-component=\"mobile_contracts-new_screen_root_page_root_form-scroll_card_phone-input\"]";
const BIRTHDAY_INPUT_SELECTOR = "[data-component=\"mobile_contracts-new_screen_root_page_root_form-scroll_card_birthday-input\"]";
const CONTRACT_DATE_INPUT_SELECTORS = {
  startDate: `#${CONTRACT_START_DATE_INPUT_ID}`,
  endDate: `#${CONTRACT_END_DATE_INPUT_ID}`,
  paymentDate: `#${CONTRACT_PAYMENT_DATE_INPUT_ID}`,
} as const;
const NO_REGISTERED_DIFF_KEYS: ReadonlySet<ClientDiffKey> = new Set();
const CLIENT_PERIOD_DTO_KEYS: ReadonlySet<string> = new Set(["duration", "startDate", "endDate"]);

function getRegisteredDiffHintId(key: ClientDiffKey): string {
  return `contracts-new-registered-diff-hint-${key}`;
}
const AREA_TEMPLATE_DISPLAY_LABELS: Record<string, string> = {
  Namdonggu: "남동구",
  Seogu: "서구",
};

function getAreaTemplateDisplayLabel(areaId: string, templateName?: string | null): string {
  const mappedLabel = AREA_TEMPLATE_DISPLAY_LABELS[areaId];
  if (mappedLabel) return mappedLabel;

  return templateName?.replace(/\s*계약서.*$/, "").trim() || areaId;
}

const formatPhoneNumber = formatKoreanPhoneNumber;

// 저장된 계약서 유형이 불러온 템플릿 목록에 있을 때만 값으로 돌려줘요. 없으면 빈 값이에요.
function resolveStoredAreaId(
  storedAreaId: string | null | undefined,
  areaTemplates: ReadonlyArray<{ areaId: string }> | undefined,
): string {
  const trimmed = storedAreaId?.trim() ?? "";
  if (!trimmed) return "";
  return areaTemplates?.some((template) => template.areaId === trimmed) ? trimmed : "";
}

// `hint` is the specific reason behind a failure whose alert message does not already say it.
type PageSubmissionAlert = ContractSubmissionAlert & { hint?: string };

type ClientWithBirthdayAliases = Client & Partial<Record<
  "birthDate" | "birth_date" | "dateOfBirth" | "customerBirthDate" | "customerDOB",
  string | null
>>;

const clientBirthdayValue = (client: ClientWithBirthdayAliases | null | undefined): string | null | undefined =>
  client?.birthday ??
  client?.birthDate ??
  client?.birth_date ??
  client?.dateOfBirth ??
  client?.customerBirthDate ??
  client?.customerDOB;

const normalizeBirthdayInput = (value: string | null | undefined): string =>
  normalizeBirthdayIsoDate(value) ?? value ?? "";

// Index of the wizard step that shows the voucher amounts.
const PRICE_STEP_INDEX = 2;

/**
 * Calendar years the form's own dates need on top of the default window: the
 * year of each complete date, plus the year after the start date because a
 * period that starts in December ends in January.
 */
const calendarYearsForDates = (startDate: string, endDate: string): number[] => {
  const years = new Set<number>();
  const start = normalizeIsoDate(startDate);
  const end = normalizeIsoDate(endDate);
  if (isStrictIsoDate(start)) {
    years.add(Number(start.slice(0, 4)));
    years.add(Number(start.slice(0, 4)) + 1);
  }
  if (isStrictIsoDate(end)) years.add(Number(end.slice(0, 4)));
  return [...years];
};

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

const normalizeAmount = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\D/g, "");
};

const normalizeClientIdentityName = (value: string | null | undefined): string =>
  (value ?? "").trim().replace(/\s+/g, " ");

const normalizeClientIdentityPhone = (value: string | null | undefined): string =>
  normalizeKoreanPhoneDigits(value);

export default function ContractCreationPage() {
  const router = useRouter();
  const { isNavigationPending, startNavigation } = useNavigationPending();
  const queryClient = useQueryClient();

  const createClientMutation = useCreateClient();
  const updateClientMutation = useUpdateClient();
  const { isLoaded: isEformsignLoaded, openDocument } = useEformsign();
  const {
    data: allClients,
    isError: isClientsError,
    error: clientsError,
    refetch: refetchClients,
    isFetching: isClientsFetching,
  } = useAllClients();
  const clientsNormalizedError = clientsError
    ? normalizeApiError(clientsError, { operation: "read", locale: "ko-KR" })
    : null;
  const showClientsError = isClientsError && Boolean(clientsNormalizedError) && !clientsNormalizedError?.suppress;
  const clientsDataUnavailable = showClientsError && allClients === undefined;
  const { data: voucherYears } = useVoucherYears();
  const { data: areaTemplates } = useAreaTemplates();
  const { data: employees } = useEmployees();

  const {
    clientId, isManualEntry, name, phone, birthday, address, dueDate, area,
    employeeId, employeeName, employeePhone,
    showEmployee2, employee2Id, employee2Name, employee2Phone,
    voucherType, voucherDuration, voucherYear,
    fullPrice, grant, actualPrice, pricesManuallyEdited,
    startDate, endDate, keptEndDateInputs, paymentDate, historicalPaymentDate, isContractReissue,
    preservePrefilledPrices,
    setClientId, setIsManualEntry, setName, setPhone, setBirthday, setAddress, setDueDate, setArea,
    setIsEmployeeManualEntry, setEmployeeSelection,
    setShowEmployee2, setIsEmployee2ManualEntry, setEmployee2Selection,
    setVoucherType, setVoucherDuration, setVoucherYear,
    setFullPrice, setGrant, setActualPrice, setPricesManuallyEdited,
    setStartDate, setEndDate, setKeptEndDateInputs, setPaymentDate,
    resetAll,
    setPreservePrefilledPrices,
    supersede, clearSupersede,
  } = useFormStore();

  // Re-issue: the replaced unsigned contract is cancelled only after the new one was
  // sent, and only when the contract just sent belongs to the same client. The target
  // is taken out of the store on entry so it never outlives this visit.
  const [supersedeTarget, setSupersedeTarget] = useState(supersede);
  useEffect(() => {
    clearSupersede();
  }, [clearSupersede]);
  useEffect(() => {
    if (supersedeTarget && clientId !== supersedeTarget.clientId) setSupersedeTarget(null);
  }, [clientId, supersedeTarget]);
  const supersedePreviousContract = (sentClientId: number | null | undefined) => {
    if (!supersedeTarget || sentClientId !== supersedeTarget.clientId) return;
    const { documentId, clientId: supersedeClientId } = supersedeTarget;
    setSupersedeTarget(null);
    eformsignApi.supersedeDocument(documentId, supersedeClientId)
      .then(() => queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() }))
      .catch(() => {
        toast({
          variant: "destructive",
          description: "새 계약서는 보냈지만 기존 계약서를 취소하지 못했어요. 전자문서 목록에서 확인해 주세요",
        });
      });
  };

  // The branch holiday calendar. The end date is saved with the contract, so
  // its auto-calculation waits for `ready`; before then `calendar` is the built-in list.
  const calendarYears = useMemo(() => calendarYearsForDates(startDate, endDate), [endDate, startDate]);
  const {
    calendar,
    ready: calendarReady,
    error: calendarError,
    retry: retryCalendar,
    refreshForSave,
  } = useBusinessDayCalendar({ extraYears: calendarYears });
  const calendarRef = useRef(calendar);
  calendarRef.current = calendar;
  const endDateCalcSkippedRef = useRef(false);
  const autoEndDateRef = useRef<string | null>(null);
  const [calendarSaveFailed, setCalendarSaveFailed] = useState(false);
  const [calendarSaveMessage, setCalendarSaveMessage] = useState<string | null>(null);
  // The auto calculation reached a year the branch calendar does not cover. The end date is
  // cleared (never left stale), a notice is shown and submitting is blocked until it is resolved.
  const [endDateUnsupported, setEndDateUnsupported] = useState(false);
  const endDateCalcInputsRef = useRef<{ startDate: string; voucherDuration: string } | null>(null);
  // The (startDate, duration) the present end date was kept for; no recalculation while they stay the same.
  // The store remembers it across visits. A copy, because the duration effects below change it in place.
  const keptEndDateInputsRef = useRef(keptEndDateInputs ? { ...keptEndDateInputs } : null);

  const pickedVoucherYearRef = useRef(false);
  // An authority reset clears the contract draft even if this page is still mounted.
  const isFormReset = clientId === null && !isManualEntry && !name && employeeId === null
    && !voucherType && !voucherDuration && !fullPrice && !grant && !actualPrice;
  const resolvedVoucherYear = !isFormReset && pickedVoucherYearRef.current && voucherYear
    ? voucherYear
    : resolveVoucherLookupYear({
      startDate: toIsoDate(startDate),
      endDate: toIsoDate(endDate),
      availableYears: voucherYears ?? [],
    });
  const {
    data: voucherPriceInfos,
    isLoading: isPriceLoading,
    isPending: isPricePending,
    isError: isPriceError,
    isFetching: isPriceFetching,
    refetch: refetchPrices,
  } = useVoucherPriceInfos(voucherType, resolvedVoucherYear);
  const { data: allVoucherPrices } = useAllVoucherPrices(resolvedVoucherYear);

  const [activeStep, setActiveStep] = useState(0);
  const [clientSelectionCount, setClientSelectionCount] = useState(0);
  const autoFilledPriceFieldsRef = useRef(new Set<"fullPrice" | "grant" | "actualPrice">());
  const canAutoFillPrices = !pricesManuallyEdited && !preservePrefilledPrices;
  const isPriceLookupPending = isPriceLoading || isPricePending;
  const isAutoFillPending = canAutoFillPrices && Boolean(voucherType && voucherDuration && isPriceLookupPending);
  // The lookup ended without a table, so the amounts will not fill themselves in: say so and offer a retry.
  const showsPriceLookupFailure = canAutoFillPrices && Boolean(voucherType) && isPriceError;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isEformsignModalOpen, setIsEformsignModalOpen] = useState(false);
  const [isProgressModalOpen, setIsProgressModalOpen] = useState(false);
  const [isExistingContractConfirmOpen, setIsExistingContractConfirmOpen] = useState(false);
  const [submissionAlert, setSubmissionAlert] = useState<PageSubmissionAlert | null>(null);
  const [submissionLock, setSubmissionLock] = useState<ContractSubmissionAlert | null>(null);
  const isMountedRef = useRef(false);
  const submissionInFlightRef = useRef(false);
  const submissionFinishedRef = useRef(false);
  // True once the current submission started writing: creating or updating the client, or sending the contract.
  const submissionWriteStartedRef = useRef(false);
  const submissionLockRef = useRef<ContractSubmissionAlert | null>(null);
  const iframeOutcomeConfirmedRef = useRef(false);
  const confirmationResolverRef = useRef<((approved: boolean) => void) | null>(null);
  // Keep the message mounted while the dismissed dialog animates out.
  const [confirmation, setConfirmation] = useState({ open: false, message: "" });
  const requestConfirmation = (message: string): Promise<boolean> => {
    setConfirmation({ open: true, message });
    return new Promise((resolve) => {
      confirmationResolverRef.current = resolve;
    });
  };
  const resolveConfirmation = (approved: boolean) => {
    confirmationResolverRef.current?.(approved);
    confirmationResolverRef.current = null;
    setConfirmation((current) => ({ ...current, open: false }));
  };
  // 기존 고객을 골랐고 계약서 입력값이 저장된 고객 정보와 다르면, 제출 전에 고객 정보도 수정할지 물어봐요.
  const clientDiffResolverRef = useRef<((decision: ClientDiffDecision) => void) | null>(null);
  const [clientDiffPrompt, setClientDiffPrompt] = useState<ClientDiffPrompt | null>(null);
  const requestClientDiffDecision = (prompt: ClientDiffPrompt): Promise<ClientDiffDecision> => {
    setClientDiffPrompt(prompt);
    return new Promise((resolve) => {
      clientDiffResolverRef.current = resolve;
    });
  };
  const resolveClientDiffDecision = (decision: ClientDiffDecision) => {
    clientDiffResolverRef.current?.(decision);
    clientDiffResolverRef.current = null;
    setClientDiffPrompt(null);
  };
  // 선택된 기존 고객의 저장값이에요. 고객 정보를 함께 수정하면 수정된 값으로 갱신해요.
  const loadedClientBaselineRef = useRef<LoadedClientBaseline | null>(null);
  // 위 ref와 같은 저장값을 렌더링에서 쓰기 위한 복사본이에요. 필드별 "등록된 정보와 달라요." 힌트와 placeholder가 읽어요.
  const [registeredBaseline, setRegisteredBaseline] = useState<LoadedClientBaseline | null>(null);
  // "계약서에만 반영"을 고른 입력값이에요. 같은 입력으로 다시 제출하면 다시 묻지 않아요.
  const contractOnlyChoiceRef = useRef<{ clientId: number; formKey: string } | null>(null);
  const [creationProgress, setCreationProgress] = useState<HeadlessProgressState>(INITIAL_HEADLESS_PROGRESS);
  const [progressErrorHint, setProgressErrorHint] = useState<string | null>(null);
  const progressSourceRef = useRef<EventSource | null>(null);
  const selectedClientRef = useRef<Pick<Client, "id" | "name"> | null>(null);
  const persistedClientIdRef = useRef<number | null>(null);
  const persistedClientSnapshotRef = useRef<string | null>(null);
  // 위 두 ref를 남긴 제출의 이름과 전화번호예요. 고객 id가 없는 초안은 둘 다 같을 때만 그 고객을 다시 써요.
  const persistedClientIdentityRef = useRef<{ name: string; phone: string } | null>(null);
  const retryWithPersistedClientRef = useRef(false);
  const defaultPaymentDate = useMemo(() => isContractReissue ? "" : todayIsoDate(), [isContractReissue]);
  const hasAppliedPaymentStepDefaultRef = useRef(false);

  // Local YYYY-MM-DD drafts so partial input doesn't trash the ISO store value
  const [startDateInput, setStartDateInput] = useState("");
  const [endDateInput, setEndDateInput] = useState("");
  const [paymentDateInput, setPaymentDateInput] = useState("");
  const paymentDateInputTouchedRef = useRef(false);
  const savedPaymentDate = allClients?.find((client) => client.id === clientId)?.copaymentReceivedDate;
  const isContractInfoStep = activeStep === WIZARD_STEPS.length - 1;
  const normalizedPaymentDate = normalizeIsoDate(paymentDate);
  const fallbackPaymentDate = normalizedPaymentDate || defaultPaymentDate;
  const shouldUseFallbackPaymentDate =
    isContractInfoStep && paymentDateInput.length === 0 && !paymentDateInputTouchedRef.current;
  const effectivePaymentDateInput = shouldUseFallbackPaymentDate ? fallbackPaymentDate : paymentDateInput;
  // 필드 메시지는 화면 상호작용(포커스·떠남·입력 이력)과 단계별 "다음/생성" 시도 여부로 결정돼요.
  const fieldInteractions = useFieldInteractions();
  const [submittedSteps, setSubmittedSteps] = useState<ReadonlySet<number>>(() => new Set());
  const contractDateValues = getContractDateValues({
    startDateInput,
    endDateInput,
    paymentDateInput: effectivePaymentDateInput,
  });
  const effectiveStartDate = contractDateValues.startDate || startDate;
  const effectiveEndDate = contractDateValues.endDate || endDate;
  const effectivePaymentDate = shouldUseFallbackPaymentDate
    ? fallbackPaymentDate
    : contractDateValues.paymentDate || paymentDate;

  useEffect(() => {
    if (isFormReset) {
      pickedVoucherYearRef.current = false;
      autoFilledPriceFieldsRef.current.clear();
    }
  }, [isFormReset]);

  useEffect(() => {
    if (!isContractInfoStep) {
      hasAppliedPaymentStepDefaultRef.current = false;
      return;
    }

    if (hasAppliedPaymentStepDefaultRef.current) return;
    hasAppliedPaymentStepDefaultRef.current = true;
    if (!paymentDateInputTouchedRef.current && !normalizedPaymentDate && defaultPaymentDate) {
      setPaymentDate(defaultPaymentDate);
    }
  }, [defaultPaymentDate, isContractInfoStep, normalizedPaymentDate, setPaymentDate]);
  // 저장소에는 예전 6자리(YYMMDD) 값이 들어올 수 있어 toIsoDate로 읽어요. 직접 입력한 값은 항상 YYYY-MM-DD예요.
  useEffect(() => { setStartDateInput(toIsoDate(startDate)); }, [startDate]);
  useEffect(() => { setEndDateInput(toIsoDate(endDate)); }, [endDate]);
  useEffect(() => {
    // Keep an invalid or partial visible draft intact while the canonical
    // payment date is updated by the step default or another store change.
    if (paymentDateInputTouchedRef.current) return;
    setPaymentDateInput(toIsoDate(paymentDate));
  }, [paymentDate]);
  useEffect(() => {
    if (paymentDateInputTouchedRef.current || !savedPaymentDate || historicalPaymentDate) return;
    setPaymentDate(savedPaymentDate);
    setPaymentDateInput(savedPaymentDate);
  }, [clientId, historicalPaymentDate, savedPaymentDate, setPaymentDate]);
  // 이전 방문에서 남은 계약서 유형은 비워요. 고객이 정해져 있으면 아래 effect가 저장된 유형을 다시 골라줘요.
  useEffect(() => {
    setArea("");
  }, [setArea]);
  // 마지막으로 계약서 유형을 직접 고른 고객이에요(없으면 undefined). 같은 고객에게는 저장된 유형을 다시 덮어쓰지 않아요.
  const manualAreaChoiceClientRef = useRef<number | null | undefined>(undefined);
  // 고객 상세·계약서 목록의 수정 발송처럼 고객이 미리 채워져 들어오거나, 템플릿·고객 목록이 늦게 도착해도 저장된 유형을 골라줘요.
  // 사용자가 직접 고른 뒤에는 같은 고객에게 다시 덮어쓰지 않아요. 저장된 유형이 템플릿에 없으면 비워 둬요.
  useEffect(() => {
    if (clientId === null || !allClients || !areaTemplates) return;
    if (manualAreaChoiceClientRef.current === clientId) return;
    const storedClient = allClients.find((candidate) => candidate.id === clientId);
    if (!storedClient) return;
    const storedAreaId = resolveStoredAreaId(storedClient.areaId, areaTemplates);
    if (area !== storedAreaId) setArea(storedAreaId);
  }, [allClients, area, areaTemplates, clientId, setArea]);
  useEffect(() => {
    if (clientId !== null && name.trim()) {
      selectedClientRef.current = { id: clientId, name };
    } else if (clientId === null) {
      selectedClientRef.current = null;
    }
  }, [clientId, name]);

  const handleDateInputChange = (
    setLocal: (v: string) => void,
    setStore: (v: string) => void,
    raw: string,
    isPaymentDate = false,
  ) => {
    if (isPaymentDate) paymentDateInputTouchedRef.current = true;
    const v = formatIsoDateInput(raw);
    setLocal(v);
    if (isRealIsoDate(v)) {
      setStore(v);
    } else if (v.length === 0) {
      setStore("");
    }
  };

  const availableDurations = useMemo(() => {
    if (!voucherPriceInfos) return [];
    const list = [...new Set(voucherPriceInfos.map((i) => String(i.duration)))];
    return list.sort((a, b) => Number(a) - Number(b));
  }, [voucherPriceInfos]);

  const durationOptions = useMemo(() => {
    if (!voucherDuration || availableDurations.includes(voucherDuration)) return availableDurations;
    return [...availableDurations, voucherDuration].sort((a, b) => Number(a) - Number(b));
  }, [availableDurations, voucherDuration]);

  const selectedPriceInfo = useMemo(() => {
    if (!voucherPriceInfos || !voucherDuration) return null;
    return voucherPriceInfos.find((i) => String(i.duration) === voucherDuration) ?? null;
  }, [voucherPriceInfos, voucherDuration]);

  const selectableVoucherTypes = useMemo(() => {
    const values = Object.values(voucherOptions.voucherOptions).flatMap((types) => Object.keys(types));
    return new Set(values);
  }, []);
  const hasSelectableVoucherType = voucherType ? selectableVoucherTypes.has(voucherType) : false;

  const storedClientByIdentity = useMemo(() => {
    const targetName = normalizeClientIdentityName(name);
    const targetPhone = normalizeClientIdentityPhone(phone);
    if (!targetName || !targetPhone || !allClients) return null;

    return allClients.find((client) =>
      normalizeClientIdentityName(client.name) === targetName &&
      normalizeClientIdentityPhone(client.phone) === targetPhone,
    ) ?? null;
  }, [allClients, name, phone]);

  const storedClientByPhone = useMemo(() => {
    const targetPhone = normalizeClientIdentityPhone(phone);
    if (!targetPhone || !allClients) return null;

    return allClients.find((client) =>
      normalizeClientIdentityPhone(client.phone) === targetPhone,
    ) ?? null;
  }, [allClients, phone]);

  const clientWithExistingContract = useMemo(() => {
    if (clientId !== null) {
      return allClients?.find((client) => client.id === clientId) ?? null;
    }

    return storedClientByIdentity ?? storedClientByPhone ?? null;
  }, [allClients, clientId, storedClientByIdentity, storedClientByPhone]);
  const hasExistingContractRecord = Boolean(clientWithExistingContract?.eDocId);

  useEffect(() => {
    if (!allClients) return;

    const targetName = normalizeClientIdentityName(name);
    const currentPhoneDigits = normalizeClientIdentityPhone(phone);
    if (!currentPhoneDigits) return;

    const selectedClient = clientId !== null
      ? allClients.find((client) => client.id === clientId)
      : allClients.find((client) => (
        targetName &&
        normalizeClientIdentityName(client.name) === targetName &&
        (
          normalizeClientIdentityPhone(client.phone) === currentPhoneDigits ||
          (
            normalizeClientIdentityPhone(client.phone).length === currentPhoneDigits.length + 1 &&
            normalizeClientIdentityPhone(client.phone).startsWith(currentPhoneDigits)
          )
        )
      ));

    if (!selectedClient) return;

    if (selectedClient.phone) {
      const selectedPhoneDigits = normalizeClientIdentityPhone(selectedClient.phone);
      const selectedPhone = formatPhoneNumber(selectedClient.phone);

      if (
        selectedPhone &&
        selectedPhone !== phone &&
        currentPhoneDigits.length > 0 &&
        selectedPhoneDigits.length === currentPhoneDigits.length + 1 &&
        selectedPhoneDigits.startsWith(currentPhoneDigits)
      ) {
        setPhone(selectedPhone);
      }
    }

    const selectedBirthday = normalizeBirthdayInput(clientBirthdayValue(selectedClient));
    if (!birthday && selectedBirthday) {
      setBirthday(selectedBirthday);
    }
  }, [allClients, birthday, clientId, name, phone, setBirthday, setPhone]);

  useEffect(() => {
    if (!preservePrefilledPrices) return;
    if (fullPrice || grant || actualPrice) setPricesManuallyEdited(true);
    setPreservePrefilledPrices(false);
  }, [
    actualPrice,
    fullPrice,
    grant,
    preservePrefilledPrices,
    setPreservePrefilledPrices,
    setPricesManuallyEdited,
  ]);

  // Keep the form year in sync with the date-based lookup or the staff's pick.
  useEffect(() => {
    if (voucherYear !== resolvedVoucherYear) {
      setVoucherYear(resolvedVoucherYear);
    }
  }, [resolvedVoucherYear, voucherYear, setVoucherYear]);

  // Auto-fill from the selected table row unless prices were edited or prefilled.
  useEffect(() => {
    if (!canAutoFillPrices || isPriceLookupPending) return;
    const row = isPriceError ? null : selectedPriceInfo;
    const priceFields = [
      ["fullPrice", setFullPrice],
      ["grant", setGrant],
      ["actualPrice", setActualPrice],
    ] as const;
    for (const [field, setPrice] of priceFields) {
      const value = row?.[field];
      if (value != null) {
        autoFilledPriceFieldsRef.current.add(field);
        setPrice(String(value));
      } else if (autoFilledPriceFieldsRef.current.delete(field)) {
        setPrice("");
      }
    }
  }, [
    canAutoFillPrices,
    clientSelectionCount,
    isPriceError,
    isPriceLookupPending,
    selectedPriceInfo,
    setFullPrice,
    setGrant,
    setActualPrice,
  ]);

  // The form store outlives this page, while the ownership of table prices does not.
  useEffect(() => {
    isMountedRef.current = true;
    const autoFilledFields = autoFilledPriceFieldsRef.current;
    return () => {
      isMountedRef.current = false;
      // Keep the submitted amounts visible while the progress modal is open.
      const awaitingConfirmation = clientDiffResolverRef.current !== null || confirmationResolverRef.current !== null;
      // Leaving before the first write is leaving without submitting, so typed amounts stay.
      const clearSubmittedPrices = submissionWriteStartedRef.current
        && (submissionFinishedRef.current || (submissionInFlightRef.current && !awaitingConfirmation));
      if (clearSubmittedPrices || autoFilledFields.has("fullPrice")) setFullPrice("");
      if (clearSubmittedPrices || autoFilledFields.has("grant")) setGrant("");
      if (clearSubmittedPrices || autoFilledFields.has("actualPrice")) setActualPrice("");
      autoFilledFields.clear();
      if (clearSubmittedPrices) setPricesManuallyEdited(false);
    };
  }, [setFullPrice, setGrant, setActualPrice, setPricesManuallyEdited]);

  // Business-day end date auto-calc from startDate + duration, on the branch
  // calendar. It runs on start/duration changes and selections without a stored
  // end date. If the calendar is loading, the skipped calculation runs once
  // when it is ready. A calendar version change alone preserves the end date.
  useEffect(() => {
    const previousInputs = endDateCalcInputsRef.current;
    endDateCalcInputsRef.current = { startDate, voucherDuration };
    const inputsChanged = previousInputs === null
      || previousInputs.startDate !== startDate
      || previousInputs.voucherDuration !== voucherDuration;
    if (!inputsChanged && !endDateCalcSkippedRef.current) return;
    const kept = keptEndDateInputsRef.current;
    if (kept) {
      if (kept.startDate === startDate && kept.voucherDuration === voucherDuration) {
        endDateCalcSkippedRef.current = false;
        setEndDateUnsupported(false);
        return;
      }
      keptEndDateInputsRef.current = null;
    }
    // From here the present end date no longer counts as kept, whether or not a new one can be calculated yet.
    setKeptEndDateInputs(null);
    if (!startDate || !voucherDuration) {
      endDateCalcSkippedRef.current = false;
      setEndDateUnsupported(false);
      return;
    }
    const n = parseInt(voucherDuration, 10);
    if (!Number.isFinite(n) || n <= 0) {
      endDateCalcSkippedRef.current = false;
      setEndDateUnsupported(false);
      return;
    }
    if (!calendarReady) {
      endDateCalcSkippedRef.current = true;
      return;
    }
    endDateCalcSkippedRef.current = false;
    try {
      const endIso = calendarRef.current.calcEndDateBusinessDays(startDate, n);
      setEndDateUnsupported(false);
      if (endIso) {
        autoEndDateRef.current = endIso;
        setEndDate(endIso);
      }
    } catch {
      // A year the branch calendar does not cover: clear the end date instead of keeping the
      // previous one, and leave it to the user (the server validates a typed date).
      setEndDate("");
      setEndDateUnsupported(true);
    }
  }, [calendarReady, clientSelectionCount, startDate, voucherDuration, setEndDate, setKeptEndDateInputs]);

  // A send that finishes after staff left ends the kept end date in the store only, so the page
  // opened since then drops its own mark and calculates.
  useEffect(() => {
    if (keptEndDateInputs !== null || keptEndDateInputsRef.current === null) return;
    keptEndDateInputsRef.current = null;
    endDateCalcInputsRef.current = null;
    setClientSelectionCount((count) => count + 1);
  }, [keptEndDateInputs]);

  // Declared after the end-date effect, which has to see the current inputs before the kept duration advances.
  useEffect(() => {
    if (hasSelectableVoucherType || !fullPrice || !grant || !actualPrice) return;

    const normalizedFullPrice = normalizeAmount(fullPrice);
    const normalizedGrant = normalizeAmount(grant);
    const normalizedActualPrice = normalizeAmount(actualPrice);
    if (!normalizedFullPrice || !normalizedGrant || !normalizedActualPrice) return;

    const matches = (allVoucherPrices ?? []).filter((priceInfo) =>
      normalizeAmount(priceInfo.fullPrice) === normalizedFullPrice &&
      normalizeAmount(priceInfo.grant) === normalizedGrant &&
      normalizeAmount(priceInfo.actualPrice) === normalizedActualPrice,
    );
    const matchedPrice =
      matches.find((priceInfo) => String(priceInfo.duration) === voucherDuration) ??
      matches[0];
    const matchedType = matchedPrice?.type?.trim();

    if (!matchedPrice || !matchedType) return;

    // As with the only available duration below, the client's stored end date stays.
    const kept = keptEndDateInputsRef.current;
    if (kept?.startDate === startDate && kept.voucherDuration === voucherDuration) {
      kept.voucherDuration = String(matchedPrice.duration);
      setKeptEndDateInputs({ ...kept });
    }
    setVoucherType(matchedType);
    setVoucherDuration(String(matchedPrice.duration));
    setPricesManuallyEdited(true);
  }, [
    actualPrice,
    allVoucherPrices,
    fullPrice,
    grant,
    setKeptEndDateInputs,
    setPricesManuallyEdited,
    setVoucherDuration,
    setVoucherType,
    hasSelectableVoucherType,
    startDate,
    voucherDuration,
  ]);

  useEffect(() => {
    if (!voucherType || voucherDuration || !voucherPriceInfos || voucherPriceInfos.length !== 1) return;
    const onlyDuration = String(voucherPriceInfos[0]?.duration ?? "");
    if (!onlyDuration) return;
    // Let the end-date effect see the current inputs before advancing the kept duration.
    const kept = keptEndDateInputsRef.current;
    if (kept?.startDate === startDate && kept.voucherDuration === voucherDuration) {
      kept.voucherDuration = onlyDuration;
      setKeptEndDateInputs({ ...kept });
    }
    setVoucherDuration(onlyDuration);
  }, [setKeptEndDateInputs, setVoucherDuration, startDate, voucherDuration, voucherPriceInfos, voucherType]);

  const showErrorToast = (message: string) => {
    // Locally authored validation copy renders verbatim — the legacy
    // getUserErrorMessage string adapter is not applied to it.
    toast({ variant: "destructive", description: message });
  };

  // The toaster outlives this page: staff who have left still learn that the submission failed.
  const toastAfterLeaving = (title: string) => {
    toast({ variant: "destructive", title });
  };

  const showSubmissionFailure = (
    error: unknown,
    fallbackOutcome: ProblemOutcome = "UNKNOWN",
    hint?: string,
  ): ContractSubmissionAlert => {
    const alert: PageSubmissionAlert = { ...buildContractSubmissionAlert(error, fallbackOutcome), hint };
    if (!isMountedRef.current) {
      toastAfterLeaving(alert.title);
      return alert;
    }
    // The progress window covers the whole page and has no close button, so the alert needs it gone.
    setIsProgressModalOpen(false);
    setSubmissionAlert(alert);
    focusContractValidationErrors(alert.errors, setActiveStep);
    if (alert.locked) {
      submissionFinishedRef.current = true;
      submissionLockRef.current = alert;
      setSubmissionLock(alert);
    }
    return alert;
  };

  useEffect(() => () => {
    progressSourceRef.current?.close();
  }, []);

  const formatAreaLabel = (areaId: string): string => getAreaTemplateDisplayLabel(
    areaId,
    areaTemplates?.find((template) => template.areaId === areaId)?.templateName,
  );

  const setLoadedClientBaseline = (baseline: LoadedClientBaseline | null) => {
    loadedClientBaselineRef.current = baseline;
    setRegisteredBaseline(baseline);
  };

  const buildLoadedBaseline = (client: Client): LoadedClientBaseline => ({
    id: client.id,
    snapshot: buildClientDiffSnapshotFromClient(
      { ...client, birthday: normalizeBirthdayInput(clientBirthdayValue(client)) },
      formatAreaLabel,
    ),
    periodLocked: client.serviceRecordPeriodLocked === true,
  });

  // 고객 상세의 "계약서 생성"처럼 스토어에 clientId가 미리 채워진 채로 들어오면 고객 선택 핸들러를 거치지 않아요.
  // 스토어 값은 이미 폼 값으로 가공돼 있으니, 저장값은 같은 /clients 목록의 고객 레코드에서 직접 읽어요.
  // 목록에 아직 없으면 기다리고, 끝내 없으면 기존 동작(비교 없이 저장) 그대로예요. 이번 제출에서 등록·재사용한 고객은 제외해요.
  useEffect(() => {
    if (clientId === null || !allClients) return;
    if (loadedClientBaselineRef.current?.id === clientId) return;
    if (persistedClientIdRef.current === clientId) return;
    const storedClient = allClients.find((candidate) => candidate.id === clientId);
    if (!storedClient) return;
    loadedClientBaselineRef.current = buildLoadedBaseline(storedClient);
    setRegisteredBaseline(loadedClientBaselineRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 고객이 바뀌거나 목록이 도착했을 때만 저장값을 만들어요.
  }, [allClients, clientId]);
  // 제출 실패 안내는 그 초안의 것이라 고객 칸에서 고객이 바뀌면 함께 지워요. 잠긴 동안에는 버튼이 막힌 이유라서 남겨요.
  const clearDraftFeedback = () => {
    if (submissionLockRef.current) return;
    setSubmissionAlert(null);
    setProgressErrorHint(null);
    setCalendarSaveMessage(null);
  };
  const resetPaymentDate = (nextPaymentDate: string) => {
    paymentDateInputTouchedRef.current = false;
    setPaymentDate(nextPaymentDate);
    setPaymentDateInput(nextPaymentDate);
  };
  const handleClientSelect = (selectedClientId: number | null, client: Client | null) => {
    clearDraftFeedback();
    pickedVoucherYearRef.current = false;
    setClientSelectionCount((count) => count + 1);
    if (selectedClientId !== clientId) {
      resetPaymentDate(client?.copaymentReceivedDate || todayIsoDate());
    } else if (!paymentDateInputTouchedRef.current && !historicalPaymentDate) {
      resetPaymentDate(client?.copaymentReceivedDate || defaultPaymentDate);
    }
    persistedClientIdRef.current = null;
    persistedClientSnapshotRef.current = null;
    retryWithPersistedClientRef.current = false;
    contractOnlyChoiceRef.current = null;
    keptEndDateInputsRef.current = null;
    setLoadedClientBaseline(selectedClientId !== null && client
      ? { ...buildLoadedBaseline(client), id: selectedClientId }
      : null);
    manualAreaChoiceClientRef.current = undefined;
    setClientId(selectedClientId);
    selectedClientRef.current = client;
    setEmployeeSelection(null, "", "");
    setEmployee2Selection(null, "", "");
    setShowEmployee2(false);
    if (client) {
      setName(client.name);
      setPhone(formatPhoneNumber(client.phone || ""));
      setBirthday(normalizeBirthdayInput(clientBirthdayValue(client)));
      setAddress(client.address || "");
      setDueDate(normalizeIsoDate(client.dueDate));
      // 이전 고객의 유형은 버리고 새 고객의 저장된 유형만 골라요. 템플릿이 아직 없으면 위 effect가 나중에 채워요.
      setArea(resolveStoredAreaId(client.areaId, areaTemplates));
      setVoucherType(client.type || "");
      const clientDuration = client.duration ? client.duration.toString() : "";
      setVoucherDuration(clientDuration);
      setFullPrice(client.fullPrice ?? "");
      setGrant(client.grant ?? "");
      setActualPrice(client.actualPrice ?? "");
      const clientStartDate = normalizeIsoDate(client.startDate);
      const clientEndDate = normalizeIsoDate(client.endDate);
      setStartDate(clientStartDate);
      setEndDate(clientEndDate);
      setEndDateUnsupported(false);
      if (clientEndDate) {
        // Show the stored end date as-is; only a start/duration edit recalculates it.
        keptEndDateInputsRef.current = {
          startDate: clientStartDate,
          voucherDuration: clientDuration,
        };
        setKeptEndDateInputs({ ...keptEndDateInputsRef.current });
        endDateCalcSkippedRef.current = false;
      } else {
        endDateCalcInputsRef.current = null;
      }
      if (client.primaryEmployee && employees) {
        const primaryEmp = employees.find((e) => e.id === client.primaryEmployee?.id);
        if (primaryEmp) {
          setEmployeeSelection(primaryEmp.id, primaryEmp.name, primaryEmp.phone);
          setIsEmployeeManualEntry(false);
        }
      }
      if (client.secondaryEmployee && employees) {
        const secondaryEmp = employees.find((e) => e.id === client.secondaryEmployee?.id);
        if (secondaryEmp) {
          setShowEmployee2(true);
          setEmployee2Selection(secondaryEmp.id, secondaryEmp.name, secondaryEmp.phone);
          setIsEmployee2ManualEntry(false);
        }
      }
      setIsManualEntry(false);
    } else {
      setName(""); setPhone(""); setBirthday(""); setAddress(""); setDueDate("");
      setVoucherType(""); setVoucherDuration("");
      setFullPrice(""); setGrant(""); setActualPrice("");
      setStartDate(""); setEndDate("");
      setArea("");
      setEmployeeSelection(null, "", "");
      setEmployee2Selection(null, "", "");
      setShowEmployee2(false);
    }
    autoFilledPriceFieldsRef.current.clear();
    setPricesManuallyEdited(false);
  };

  const clearRegisteredPrices = () => {
    const baseline = loadedClientBaselineRef.current;
    if (clientId === null || baseline?.id !== clientId) return;

    const stillRegistered = (amount: string, registered: string | null) => {
      const value = parsePrice(amount).trim();
      if (registered === null) return value === "";
      return value !== "" && Number(value) === Number(registered);
    };
    const { snapshot } = baseline;
    if (!stillRegistered(fullPrice, snapshot.fullPrice.value)
      || !stillRegistered(grant, snapshot.grant.value)
      || !stillRegistered(actualPrice, snapshot.actualPrice.value)) return;

    autoFilledPriceFieldsRef.current.clear();
    setFullPrice("");
    setGrant("");
    setActualPrice("");
    setPricesManuallyEdited(false);
    setClientSelectionCount((count) => count + 1);
  };

  // The end date is one stored for the customer the draft holds: in the record as loaded, or in the
  // client list, which also has what was saved after that. The list is read from the cache, because a
  // send that finishes late runs with the list of an earlier render.
  const holdsStoredEndDate = (draftClientId: number | null, draftEndDate: string) => {
    const baseline = loadedClientBaselineRef.current;
    if (draftClientId === null || baseline?.id !== draftClientId) return false;
    const listed = queryClient.getQueryData<Client[]>(clientQueryKeys.all)
      ?.find((client) => client.id === draftClientId);
    return draftEndDate === baseline.snapshot.endDate.value
      || (draftEndDate !== "" && draftEndDate === normalizeIsoDate(listed?.endDate));
  };

  // The end date stops being kept, and the effect above calculates one as it does for a
  // selection without a stored end date.
  const stopKeepingEndDate = () => {
    keptEndDateInputsRef.current = null;
    setKeptEndDateInputs(null);
    endDateCalcInputsRef.current = null;
    setClientSelectionCount((count) => count + 1);
  };

  // A sent contract ends what the draft kept for it, so that the next customer typed into the
  // draft gets neither its end date nor its payment date.
  const endKeptDatesOfSentContract = (sentClientId: number) => {
    // A send can finish after staff left and changed the draft, so only a date that is still the sent one ends.
    // The stored end date of a customer the draft still holds stays theirs. With nothing to end, nothing is written.
    const draft = useFormStore.getState();
    // Another stored customer's dates are their own, although one may equal a sent one.
    if (draft.clientId !== null && draft.clientId !== sentClientId) return;
    const today = todayIsoDate();
    if (draft.keptEndDateInputs && toIsoDate(draft.endDate) === effectiveEndDate
      && !holdsStoredEndDate(draft.clientId, draft.endDate)) stopKeepingEndDate();
    if (effectivePaymentDate !== today && toIsoDate(draft.paymentDate) === effectivePaymentDate) {
      resetPaymentDate(today);
    }
  };

  // The dropped customer's stored end date goes with them. One that staff typed or emptied
  // differs from the stored one and stays.
  const releaseStoredEndDate = () => {
    if (holdsStoredEndDate(clientId, endDate)) stopKeepingEndDate();
  };

  const handleClientNameInputChange = (nextName: string) => {
    const isNameChanging = nextName !== name;
    if (isNameChanging) {
      persistedClientIdRef.current = null;
      persistedClientSnapshotRef.current = null;
      retryWithPersistedClientRef.current = false;
    }
    setName(nextName);
    const matchesSelectedClient = clientId !== null && selectedClientRef.current?.name === nextName;
    const hasSelectedClientSnapshot = clientId !== null && selectedClientRef.current !== null;
    const willClearSelectedClient = hasSelectedClientSnapshot && !matchesSelectedClient;
    if (willClearSelectedClient) {
      clearDraftFeedback();
      pickedVoucherYearRef.current = false;
      resetPaymentDate(todayIsoDate());
      clearRegisteredPrices();
      releaseStoredEndDate();
      setClientId(null);
      setLoadedClientBaseline(null);
      selectedClientRef.current = null;
      setArea("");
    } else if (isNameChanging && clientId === null && area) {
      setArea("");
    }
    setIsManualEntry(Boolean(nextName.trim()) && !matchesSelectedClient && (clientId === null || willClearSelectedClient));
  };

  const handleClientManualEntry = (query: string) => {
    clearDraftFeedback();
    pickedVoucherYearRef.current = false;
    persistedClientIdRef.current = null;
    persistedClientSnapshotRef.current = null;
    retryWithPersistedClientRef.current = false;
    contractOnlyChoiceRef.current = null;
    if (clientId !== null) resetPaymentDate(todayIsoDate());
    clearRegisteredPrices();
    releaseStoredEndDate();
    setClientId(null);
    setLoadedClientBaseline(null);
    selectedClientRef.current = null;
    setName(query.trim() || name);
    setArea("");
    setIsManualEntry(true);
  };

  const handleEmployeeSelect = (selectedEmployeeId: number | null, employee: Employee | null) => {
    if (employee) {
      setEmployeeSelection(selectedEmployeeId, employee.name, employee.phone);
      setIsEmployeeManualEntry(false);
    } else {
      setEmployeeSelection(null, "", "");
      setIsEmployeeManualEntry(false);
    }
  };

  const handleEmployee2Select = (selectedEmployeeId: number | null, employee: Employee | null) => {
    if (employee) {
      setEmployee2Selection(selectedEmployeeId, employee.name, employee.phone);
      setIsEmployee2ManualEntry(false);
    } else {
      setEmployee2Selection(null, "", "");
      setIsEmployee2ManualEntry(false);
    }
  };

  const handleEmployee2VisibilityChange = (checked: boolean) => {
    setShowEmployee2(checked);
    if (!checked) {
      setEmployee2Selection(null, "", "");
    }
  };

  const handlePriceChange = (field: "fullPrice" | "grant" | "actualPrice", value: string) => {
    if (isAutoFillPending) return;
    autoFilledPriceFieldsRef.current.clear();
    setPricesManuallyEdited(true);
    if (field === "fullPrice") setFullPrice(value);
    else if (field === "grant") setGrant(value);
    else setActualPrice(value);
  };

  const handleVoucherYearChange = (next: string) => {
    pickedVoucherYearRef.current = next !== "";
    setVoucherYear(Number(next));
  };

  const handleVoucherTypeChange = (next: string) => {
    autoFilledPriceFieldsRef.current.clear();
    setVoucherType(next);
    setVoucherDuration("");
    setFullPrice(""); setGrant(""); setActualPrice("");
    setPricesManuallyEdited(false);
  };

  const handleDurationChange = (next: string) => {
    setVoucherDuration(next);
    setPricesManuallyEdited(false);
  };

  const phoneProblem = getPhoneProblem(phone);
  const birthdayProblem = getBirthdayProblem(birthday, isValidBirthdayIsoDate);
  const isStep1Valid = Boolean(
    !clientsDataUnavailable && !birthdayProblem && !phoneProblem &&
    (clientId !== null || (isManualEntry && name.trim())) && area
  );
  const isEmployee1Valid = employeeId !== null;
  const isEmployee2Valid = !showEmployee2 || employee2Id !== null;
  const isStep2Valid = isEmployee1Valid && isEmployee2Valid;
  const isStep3Valid = Boolean(voucherType && voucherDuration && fullPrice && grant && actualPrice);
  const contractDateProblem = getContractDateProblem({
    startDateInput,
    endDateInput,
    paymentDateInput: effectivePaymentDateInput,
  });
  const isStep4Valid = contractDateProblem === null;
  const isCurrentStepValid = [isStep1Valid, isStep2Valid, isStep3Valid, isStep4Valid][activeStep] ?? true;

  const buildFormDiffSnapshot = (): ClientDiffSnapshot => buildClientDiffSnapshotFromForm({
    phone,
    birthday,
    address,
    areaId: area,
    primaryEmployeeId: employeeId,
    primaryEmployeeName: employeeName,
    secondaryEmployeeId: showEmployee2 ? employee2Id : null,
    secondaryEmployeeName: employee2Name,
    type: voucherType,
    duration: voucherDuration,
    fullPrice,
    grant,
    actualPrice,
    startDate: effectiveStartDate,
    endDate: effectiveEndDate,
  }, formatAreaLabel);

  // 기존 고객을 골라 저장값이 있을 때만 필드별 힌트와 저장값 placeholder를 보여줘요. 새 고객·자동 등록 고객·고객 미선택이면 없어요.
  const registeredSnapshot = clientId !== null && registeredBaseline?.id === clientId
    ? registeredBaseline.snapshot
    : null;
  const registeredDiffKeys = registeredSnapshot
    ? getRegisteredDiffKeys(registeredSnapshot, buildFormDiffSnapshot())
    : NO_REGISTERED_DIFF_KEYS;
  // 등록값 다름 힌트(초록)예요. 필드 메시지 슬롯 안에서 오류·형식 힌트보다 뒤에 와요.
  const getRegisteredHint = (key: ClientDiffKey | null): FieldLabelMessage | null => {
    if (key === null || !registeredDiffKeys.has(key)) return null;
    return { slot: "registered-value-diff-hint", id: getRegisteredDiffHintId(key), text: REGISTERED_VALUE_DIFF_HINT };
  };
  // 필드 하나가 라벨 줄에 보여줄 메시지예요. 검증 오류·형식 힌트(primary) > 등록값 다름 힌트 중 하나만 보여줘요.
  const getLabelMessage = (
    key: ClientDiffKey | null,
    primary?: ContractFormFieldMessage | null,
  ): ContractFormFieldMessage | null => primary ?? getRegisteredHint(key);
  // 저장값이 있으면 입력칸을 비워도 저장값이 보이도록 placeholder로 써요. 없으면 기본 placeholder를 그대로 둬요.
  const registeredPlaceholder = (
    key: ClientDiffKey,
    fallback: string,
    format: (value: string) => string = (value) => value,
  ): string => {
    const stored = registeredSnapshot?.[key].value;
    return stored ? format(stored) : fallback;
  };
  // 저장된 금액은 저장된 바우처 유형·기간의 금액이에요. 다른 유형·기간을 고르면 저장 금액을 placeholder로 보여주지 않아요.
  const registeredPricePlaceholder = (key: "fullPrice" | "grant" | "actualPrice"): string => {
    const sameVoucher = registeredSnapshot !== null
      && registeredSnapshot.type.value === (voucherType || null)
      && registeredSnapshot.duration.value === (voucherDuration || null);
    return sameVoucher ? registeredPlaceholder(key, "0", formatPrice) : "0";
  };

  const isStepSubmitted = (step: number): boolean => submittedSteps.has(step);
  const revealStepMessages = (step: number) => {
    setSubmittedSteps((current) => (current.has(step) ? current : new Set(current).add(step)));
  };
  const buildFieldMessage = (
    key: ContractFieldKey,
    message: ReturnType<typeof resolveFieldMessage>,
    text?: string,
  ): ContractFormFieldMessage | null => {
    if (!message) return null;
    const isError = message.tone === "error";
    const isContractDate = key === "startDate" || key === "endDate" || key === "paymentDate";
    return {
      slot: isError ? "field-error-message" : "field-hint-message",
      id: `contracts-new-${key}-message`,
      text: text ?? getFieldMessageText(key, message),
      ...(isError && isContractDate ? { testId: CONTRACT_DATE_ERROR_TEST_ID } : {}),
    };
  };

  const phoneFieldMessage = buildFieldMessage("phone", resolveFieldMessage(
    "phone",
    fieldInteractions.getState("phone", phone),
    { required: true, submitted: isStepSubmitted(0) },
  ));
  const birthdayResolved = resolveBirthdayMessage(
    fieldInteractions.getState("birthday", birthday),
    isStepSubmitted(0),
    isValidBirthdayIsoDate,
  );
  const birthdayFieldMessage = buildFieldMessage(
    "birthday",
    birthdayResolved,
    birthdayResolved ? getBirthdayMessageText(birthdayResolved) : undefined,
  );
  // 시작일은 1단계(선택)와 4단계(필수)에 같은 값으로 나와요.
  const startDateFieldMessage = buildFieldMessage("startDate", resolveFieldMessage(
    "date",
    fieldInteractions.getState("startDate", startDateInput),
    { required: isContractInfoStep, submitted: isStepSubmitted(activeStep) },
  ));
  const endDateFieldMessage = buildFieldMessage("endDate", resolveFieldMessage(
    "date",
    fieldInteractions.getState("endDate", endDateInput),
    { required: true, submitted: isStepSubmitted(activeStep), dateRange: { notBefore: startDateInput } },
  ));
  const paymentDateFieldMessage = buildFieldMessage("paymentDate", resolveFieldMessage(
    "date",
    fieldInteractions.getState("paymentDate", effectivePaymentDateInput),
    { required: true, submitted: isStepSubmitted(activeStep) },
  ));
  // 고른 유형의 요금표를 불러오지 못한 동안에는 기간 칸에 그 이유를 보여줘요. 등록값 다름 힌트보다 먼저예요.
  const durationMessage = getLabelMessage("duration", voucherType && isPriceError
    ? { slot: "field-error-message", id: "contracts-new-duration-message", text: PRICE_LOAD_FAILED_MESSAGE }
    : null);
  const primaryEmployeeMessage = getRegisteredHint("primaryEmployeeId");
  const secondaryEmployeeMessage = getRegisteredHint("secondaryEmployeeId");
  const startDateMessage = getLabelMessage("startDate", startDateFieldMessage);
  const endDateMessage = getLabelMessage("endDate", endDateFieldMessage)
    ?? { slot: "field-info-message" as const, id: "contracts-new-endDate-info", text: END_DATE_AUTO_CALC_INFO };
  const paymentDateMessage = getLabelMessage(null, paymentDateFieldMessage);

  // 다음/생성을 눌렀는데 막혀 있으면 첫 문제 필드로 이동해요. 이 화면이 직접 메시지를 그리는 필드(연락처·생년월일·계약 날짜)만 대상이에요.
  const getFirstProblemSelector = (step: number): string | null => {
    if (step === 0) {
      if (phoneProblem) return PHONE_INPUT_SELECTOR;
      if (birthdayProblem) return BIRTHDAY_INPUT_SELECTOR;
    }
    if (step === WIZARD_STEPS.length - 1 && contractDateProblem) {
      return CONTRACT_DATE_INPUT_SELECTORS[contractDateProblem.field];
    }
    return null;
  };

  const getStepValidationMessage = (step: number): string | null => {
    if (step === 0 && clientsDataUnavailable) return "고객 목록을 불러온 뒤 다시 시도해 주세요";
    if (step === 0 && !isStep1Valid) return "고객 정보와 계약서를 선택해 주세요";
    if (step === 1 && !isStep2Valid) return "등록된 제공인력을 목록에서 선택해 주세요";
    if (step === 2 && !isStep3Valid) return "바우처 유형/기간과 금액 정보를 입력해 주세요";
    if (step === 3 && !isStep4Valid) return "계약 시작일, 종료일, 본인부담금 수령 날짜를 입력해 주세요";
    return null;
  };

  const handleNext = () => {
    if (activeStep === 0 && clientsDataUnavailable) {
      showErrorToast("고객 목록을 불러온 뒤 다시 시도해 주세요");
      return;
    }
    // The amounts on screen are pending for the selected year; the values still in the form belong to the previous lookup.
    if (activeStep === PRICE_STEP_INDEX && isAutoFillPending) return;
    if (!isCurrentStepValid) {
      revealStepMessages(activeStep);
      const selector = getFirstProblemSelector(activeStep);
      if (selector && focusContractField(selector)) return;
      const msg = getStepValidationMessage(activeStep);
      if (msg) showErrorToast(msg);
      return;
    }
    if (activeStep === WIZARD_STEPS.length - 1) {
      if (hasExistingContractRecord) {
        setIsExistingContractConfirmOpen(true);
        return;
      }
      void handleSubmit();
      return;
    }
    setActiveStep((s) => s + 1);
  };

  const handlePrev = () => {
    // 제출 중에 앞 단계에서 다른 고객을 입력하면 늦게 온 결과가 그 초안에 붙어요.
    if (activeStep === 0 || isSubmitting) return;
    setActiveStep((s) => s - 1);
  };

  const closeEformsignModal = () => {
    setIsEformsignModalOpen(false);
    setIsSubmitting(false);
    submissionInFlightRef.current = false;
    iframeOutcomeConfirmedRef.current = false;
  };

  const handleEformsignModalClose = () => {
    // Closing the signing surface without a validated callback leaves the
    // provider outcome unknown. Keep the durable submission lock in place so
    // the user cannot accidentally create a second contract.
    if (submissionInFlightRef.current && !iframeOutcomeConfirmedRef.current) {
      setCreationProgress((current) => ({
        step: current.step ?? "client-started",
        completed: false,
        failed: true,
      }));
      showSubmissionFailure(new Error("The signing result was not confirmed"), "UNKNOWN");
    }
    closeEformsignModal();
  };

  const redirectAfterSuccess = (redirect: () => void) => {
    if (!isMountedRef.current) return;
    startNavigation();
    setTimeout(() => {
      if (!isMountedRef.current) return;
      redirect();
    }, SUCCESS_REDIRECT_DELAY_MS);
  };

  const runIframeFallback = async (
    contractData: ContractDataDto,
    finalClientId: number,
    expiry: dayjs.Dayjs,
    titleIfStaffLeft: string,
  ): Promise<boolean> => {
    if (!isEformsignLoaded) {
      showErrorToast("eformsign SDK를 아직 불러오는 중이에요. 잠시 후 다시 시도해 주세요");
      return false;
    }
    const documentOption: EformsignDocumentOption = await eformsignApi.generateDocument(
      contractData,
      finalClientId,
    );
    if (!isMountedRef.current) {
      toastAfterLeaving(titleIfStaffLeft);
      return false;
    }
    if (!isRecord(documentOption) || !isRecord(documentOption.mode)) {
      throw new Error("The signing document response was invalid");
    }
    iframeOutcomeConfirmedRef.current = false;
    setIsEformsignModalOpen(true);
    setTimeout(() => {
      if (!isMountedRef.current) {
        toastAfterLeaving(titleIfStaffLeft);
        return;
      }
      openDocument(documentOption, "eformsign_iframe", {
        onSuccess: async (response) => {
          if (!isValidIframeSuccessResponse(response)) {
            showSubmissionFailure(response, "UNKNOWN");
            closeEformsignModal();
            return;
          }
          try {
            await eformsignApi.createDocRecord(buildInitialSignRequestDocRecord({
              documentId: response.document_id,
              clientId: finalClientId,
              stepRecipientName: name,
              stepRecipientSms: phone,
              expiredDate: expiry.add(30, "day").toISOString(),
              linkToClient: true,
            }));
          } catch (docError) {
            showSubmissionFailure(docError, "UNKNOWN");
            closeEformsignModal();
            return;
          }
          iframeOutcomeConfirmedRef.current = true;
          submissionFinishedRef.current = true;
          endKeptDatesOfSentContract(finalClientId);
          queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
          supersedePreviousContract(finalClientId);
          redirectAfterSuccess(() => {
            closeEformsignModal();
            router.push("/contracts");
          });
        },
        onError: (response) => {
          iframeOutcomeConfirmedRef.current = true;
          showSubmissionFailure(response, "FAILED");
          closeEformsignModal();
        },
        onAction: () => { /* noop */ },
      });
    }, 500);
    return true;
  };

  const handleSubmit = async () => {
    // The saved end date depends on the branch calendar. Auto-filled prices need the selected year's table.
    if (!calendarReady || endDateUnsupported || isAutoFillPending) return;
    if (contractDateProblem) {
      setActiveStep(WIZARD_STEPS.length - 1);
      revealStepMessages(WIZARD_STEPS.length - 1);
      window.setTimeout(() => focusContractField(CONTRACT_DATE_INPUT_SELECTORS[contractDateProblem.field]), 0);
      return;
    }
    if (birthdayProblem) {
      setActiveStep(0);
      revealStepMessages(0);
      window.setTimeout(() => focusContractField(BIRTHDAY_INPUT_SELECTOR), 0);
      return;
    }
    // React state updates are asynchronous; this ref closes the same-tick
    // double-click window before the first network mutation starts.
    if (submissionLockRef.current || submissionInFlightRef.current || isSubmitting) return;
    if (employeeId === null || (showEmployee2 && employee2Id === null)) {
      setActiveStep(1);
      showErrorToast("등록된 제공인력을 목록에서 선택해 주세요");
      return;
    }
    const priceValidationMessage = getStepValidationMessage(2);
    if (priceValidationMessage) {
      setActiveStep(2);
      showErrorToast(priceValidationMessage);
      return;
    }
    submissionInFlightRef.current = true;
    submissionWriteStartedRef.current = false;
    setIsSubmitting(true);
    setSubmissionAlert(null);
    setProgressErrorHint(null);

    let keepSubmittingUntilIframeCloses = false;
    try {
      const fresh = await refreshForSave();
      if (!isMountedRef.current) {
        toastAfterLeaving(CONTRACT_OUTCOME_COPY.NOT_APPLIED.title);
        return;
      }
      setCalendarSaveFailed(!fresh.ok);
      if (!fresh.ok) return;
      const kept = keptEndDateInputsRef.current;
      const isKept = kept?.startDate === startDate && kept.voucherDuration === voucherDuration;
      let recalculatedEnd = effectiveEndDate;
      if (!isKept && autoEndDateRef.current === effectiveEndDate && startDate && Number(voucherDuration) > 0) {
        try {
          recalculatedEnd = fresh.calendar.calcEndDateBusinessDays(startDate, Number(voucherDuration)) ?? effectiveEndDate;
        } catch {
          setEndDateUnsupported(true);
          return;
        }
      }
      if (fresh.changed || recalculatedEnd !== effectiveEndDate) {
        if (isMountedRef.current && recalculatedEnd !== effectiveEndDate) {
          autoEndDateRef.current = recalculatedEnd;
          setEndDate(recalculatedEnd);
        }
        setCalendarSaveMessage(CALENDAR_CHANGED_FOR_SAVE_MESSAGE);
        return;
      }
      setCalendarSaveMessage(null);
      // 1. Manual-entry client creation. A newly registered client's id is retained in the
      // form store so an uncertain dispatch never suggests deleting it. A client reused through
      // the duplicate-phone question was matched by phone, so its id is kept only in the
      // persisted-client refs: a retry after the draft's phone changed must not write to it.
      const persistedIdentity = persistedClientIdentityRef.current;
      const reusePersistedClient = retryWithPersistedClientRef.current
        && (clientId !== null || (persistedIdentity?.name === name && persistedIdentity.phone === phone));
      retryWithPersistedClientRef.current = false;
      let finalClientId = reusePersistedClient
        ? persistedClientIdRef.current ?? clientId ?? storedClientByIdentity?.id ?? storedClientByPhone?.id ?? null
        : clientId ?? storedClientByIdentity?.id ?? storedClientByPhone?.id ?? null;
      const assignment = {
        primaryEmployeeId: employeeId,
        secondaryEmployeeId: showEmployee2 ? employee2Id : null,
      };
      const clientData = {
        ...assignment,
        name,
        phone,
        birthday: birthday || undefined,
        address: address || null,
        dueDate: dueDate || effectiveStartDate || undefined,
        type: voucherType || null,
        duration: Number(voucherDuration) || null,
        fullPrice: fullPrice || null,
        grant: grant || null,
        actualPrice: actualPrice || null,
        startDate: effectiveStartDate || null,
        endDate: effectiveEndDate || null,
        areaId: area || null,
      };
      const clientPersistenceSnapshot = JSON.stringify(clientData);

      // 기존 고객을 골랐고 입력값이 저장된 고객 정보와 다르면 어떻게 반영할지 먼저 물어봐요.
      // 자동 등록·새로 만든 고객은 이 확인을 거치지 않아요.
      const pickedBaseline = clientId !== null && loadedClientBaselineRef.current?.id === clientId
        ? loadedClientBaselineRef.current
        : null;
      // 이름과 전화번호를 직접 입력해 기존 고객과 일치한 경우에도 고르는 경우와 같은 확인을 거쳐요.
      // 저장값은 이미 받아 둔 고객 목록의 레코드에서 만들고, 제출 단계에서 따로 불러오지 않아요.
      // 이 기준값은 이번 제출에서만 써요. 폼의 선택 고객 기준값(loadedClientBaselineRef)은 건드리지 않아요.
      // 전화번호만 일치한 고객은 어떤 고객인지 사용자가 확인하지 않았으니 기간을 쓰지 않아요.
      const identityBaseline = !pickedBaseline
        && clientId === null
        && storedClientByIdentity
        && finalClientId === storedClientByIdentity.id
        // 직전 제출에서 이미 저장했고 이후 바뀐 값이 없으면 다시 묻지 않아요.
        && !(reusePersistedClient && persistedClientSnapshotRef.current === clientPersistenceSnapshot)
        ? buildLoadedBaseline(storedClientByIdentity)
        : null;
      const loadedBaseline = pickedBaseline ?? identityBaseline;
      const omitPeriodFields = loadedBaseline?.periodLocked === true;
      let clientUpdateMode: "full" | "assignment-only" | "skip" = "full";
      let formDiffSnapshot: ClientDiffSnapshot | null = null;
      if (loadedBaseline) {
        const baselineClientId = loadedBaseline.id;
        const formSnapshot = buildFormDiffSnapshot();
        formDiffSnapshot = formSnapshot;
        const diffRows = diffClientSnapshots(loadedBaseline.snapshot, formSnapshot);
        const formKey = serializeClientDiffSnapshot(formSnapshot);
        const previousChoice = contractOnlyChoiceRef.current;
        let decision: ClientDiffDecision = "update-client";
        if (diffRows.length === 0) {
          clientUpdateMode = "skip";
        } else if (previousChoice?.clientId === baselineClientId && previousChoice.formKey === formKey) {
          decision = "contract-only";
        } else {
          decision = await requestClientDiffDecision({
            rows: diffRows,
            showPeriodLockedNote: omitPeriodFields && diffRows.some((row) => CLIENT_PERIOD_DIFF_KEYS.has(row.key)),
          });
          if (decision === "cancel" || !isMountedRef.current) return;
        }
        if (decision === "contract-only") {
          contractOnlyChoiceRef.current = { clientId: baselineClientId, formKey };
          // 저장된 고객에 주 담당 인력이 없으면 배정만은 저장해요.
          clientUpdateMode = loadedBaseline.snapshot.primaryEmployeeId.value === null
            && assignment.primaryEmployeeId !== null
            ? "assignment-only"
            : "skip";
        }
      }

      // True when the client registered by this run is no longer the one the open draft describes.
      let registeredForAnotherDraft = false;
      if (!reusePersistedClient && !finalClientId && isManualEntry) {
        const autoRegistrationPayload = {
          ...clientData,
          careCenter: false,
          voucherClient: true,
          breastPump: false,
          source: "contract_auto_registration" as const,
        };
        let newClient: unknown;
        let reusedByPhone = false;
        submissionWriteStartedRef.current = true;
        try {
          newClient = await createClientMutation.mutateAsync(autoRegistrationPayload);
        } catch (error) {
          if (!isAxiosError<{ message?: string; error?: string; clientId?: number; code?: string }>(error) || error.response?.status !== 409) {
            showSubmissionFailure(error, "UNKNOWN");
            return;
          }
          const conflict = error.response.data;
          // 중복 판별은 공개 계약 코드로 하고, 배포 전환 구간에는 레거시
          // clientId 페이로드도 받아든다.
          const isDuplicatePhone = conflict.code === "CLIENT_PHONE_ALREADY_REGISTERED" || Boolean(conflict.clientId);
          if (!isDuplicatePhone) {
            showSubmissionFailure(error, "NOT_APPLIED");
            return;
          }
          // A page that is gone cannot ask, so the submission ends here.
          if (!isMountedRef.current) {
            toastAfterLeaving(CONTRACT_OUTCOME_COPY.NOT_APPLIED.title);
            return;
          }
          const shouldReuse = await requestConfirmation("이미 같은 전화번호의 고객이 있습니다. 기존 고객으로 계약을 진행할까요?");
          if (!shouldReuse) return;
          try {
            newClient = await createClientMutation.mutateAsync({ ...autoRegistrationPayload, reuseExistingClient: true });
            reusedByPhone = true;
          } catch (reuseError) {
            showSubmissionFailure(reuseError, "UNKNOWN");
            return;
          }
        }
        if (!isRecord(newClient) || !isSafeClientId(newClient.id)) {
          showSubmissionFailure(new Error("The customer response was invalid"), "UNKNOWN");
          return;
        }
        finalClientId = newClient.id;
        const draft = useFormStore.getState();
        registeredForAnotherDraft = draft.name !== autoRegistrationPayload.name
          || draft.phone !== autoRegistrationPayload.phone;
        if (isMountedRef.current && !registeredForAnotherDraft && !reusedByPhone) setClientId(finalClientId);
      }
      if (!finalClientId) {
        showErrorToast("고객 정보를 먼저 선택하거나 등록해 주세요.");
        return;
      }
      const shouldUpdatePersistedClient = clientUpdateMode === "skip"
        ? false
        : reusePersistedClient
          ? persistedClientSnapshotRef.current !== clientPersistenceSnapshot
          : clientId !== null || storedClientByIdentity || storedClientByPhone;
      if (shouldUpdatePersistedClient) {
        submissionWriteStartedRef.current = true;
        try {
          await updateClientMutation.mutateAsync({
            id: finalClientId,
            dto: clientUpdateMode === "assignment-only"
              ? { ...assignment }
              // 서비스 기록이 확정된 고객은 계약 기간을 계약서에만 반영해요. 키를 빼면 저장된 값이 그대로 남아요.
              // 폼을 열 때 불러온 저장값(기준값)이 없으면 기간은 쓰지 않아요. 제출 직전에 다시 불러온 값을 기준으로 삼으면
              // 그사이 바뀐 종료일을 그대로 덮어쓰게 돼요.
              : omitPeriodFields || !loadedBaseline
                ? Object.fromEntries(
                  Object.entries(clientData).filter(([key]) => !CLIENT_PERIOD_DTO_KEYS.has(key)),
                ) as Partial<typeof clientData>
                // 기간 값을 함께 보내는 저장은, 폼을 열 때의 종료일을 같이 보내 그사이 종료일이 바뀌었으면 덮어쓰지 않고 거절돼요.
                : { ...clientData, expectedEndDate: loadedBaseline.snapshot.endDate.value ?? null },
          });
        } catch (error) {
          // 직접 입력으로 일치한 고객은 목록의 저장값이 오래돼서 거절됐을 수 있어요. 목록을 새로 받아 두어야
          // 다시 제출할 때 현재 저장된 종료일을 보여 주고 다시 확인받아요. 그대로 두면 매번 거절돼요.
          if (identityBaseline && isRecord(error) && isRecord(error.response) && error.response.status === 409) {
            await queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
            await queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
          }
          // 고객 저장은 계약서 발송보다 앞서요. 여기서 실패하면 계약서는 만들어지지 않았으니 다시 제출할 수 있어야 해요.
          showSubmissionFailure(error, "NOT_APPLIED");
          return;
        }
        // 저장된 값이 바뀌었으니 다음 비교는 방금 저장한 값을 기준으로 해요.
        // (직접 입력으로 일치한 고객의 기준값은 이번 제출에서만 쓰는 값이라 폼 기준값을 갱신하지 않아요.)
        if (pickedBaseline && formDiffSnapshot) {
          const persistedSnapshot: ClientDiffSnapshot = { ...pickedBaseline.snapshot };
          for (const key of Object.keys(persistedSnapshot) as ClientDiffKey[]) {
            const isAssignmentKey = key === "primaryEmployeeId" || key === "secondaryEmployeeId";
            if (clientUpdateMode === "assignment-only" && !isAssignmentKey) continue;
            if (omitPeriodFields && CLIENT_PERIOD_DIFF_KEYS.has(key)) continue;
            persistedSnapshot[key] = formDiffSnapshot[key];
          }
          pickedBaseline.snapshot = persistedSnapshot;
          setRegisteredBaseline({ ...pickedBaseline, snapshot: persistedSnapshot });
        }
      }
      if (!registeredForAnotherDraft && (!reusePersistedClient || shouldUpdatePersistedClient)) {
        persistedClientIdRef.current = finalClientId;
        persistedClientSnapshotRef.current = clientPersistenceSnapshot;
        persistedClientIdentityRef.current = { name, phone };
      }

      // Provider identity remains server-owned; this page sends only contract data.
      // 2. Build contract data for the server-mediated dispatch operation.
      const start = dayjs(effectiveStartDate);
      const end = dayjs(effectiveEndDate);
      const contractData: ContractDataDto = {
        customerName: name,
        customerContact: phone,
        customerDOB: birthday,
        customerAddress: address,
        caretaker1Name: employeeName,
        caretaker1Contact: employeePhone,
        type: voucherType,
        days: voucherDuration,
        area,
        contractDuration: `${start.format("YYYY-MM-DD")} ~ ${end.format("YYYY-MM-DD")}`,
        startYear: start.format("YY"), startMonth: start.format("MM"), startDay: start.format("DD"), startDate: effectiveStartDate,
        endYear: end.format("YY"), endMonth: end.format("MM"), endDay: end.format("DD"), endDate: effectiveEndDate,
        paymentYear: effectivePaymentDate.slice(2, 4),
        paymentMonth: effectivePaymentDate.slice(5, 7),
        paymentDay: effectivePaymentDate.slice(8, 10),
        copaymentReceivedDate: effectivePaymentDate,
        fullPrice, grant, actualPrice,
      };

      // 3. Headless dispatch (primary path).
      const progressId = createHeadlessProgressId();
      let headlessFailureReason: unknown;
      let headlessFailureStep: unknown;
      let headlessFallbackHint: unknown;
      let progressSource: EventSource | null = null;
      setCreationProgress({ step: "client-started", completed: false, failed: false });
      setIsProgressModalOpen(true);

      try {
        progressSource = await openAuthenticatedEventSource(
          `/api/eformsign-docs/dispatch-headless/progress?progressId=${encodeURIComponent(progressId)}`,
        );
        // Nothing written yet and the page is gone: stop here. The finally block closes the stream.
        if (!isMountedRef.current && !submissionWriteStartedRef.current) {
          toastAfterLeaving(CONTRACT_OUTCOME_COPY.NOT_APPLIED.title);
          return;
        }
        progressSourceRef.current = progressSource;
        progressSource.addEventListener("progress", (event) => {
          let data: HeadlessProgressEvent;
          try { data = JSON.parse((event as MessageEvent).data) as HeadlessProgressEvent; }
          catch { return; }
          if (data.step === "failed") {
            // getSafeHeadlessFailureMessage is a locally authored allowlist
            // adapter: the upstream raw reason never reaches the UI verbatim.
            const errorHint = getSafeHeadlessFailureMessage(data.reason);
            setCreationProgress((current) => {
              const next = resolveFailedHeadlessProgress(
                current,
                data.failedStep,
                CONTRACT_CREATION_PROGRESS_STEPS,
              );
              if (next !== current) setProgressErrorHint(errorHint);
              return next;
            });
            headlessFailureReason = data.reason;
            headlessFailureStep = data.failedStep;
            return;
          }
          const nextStep = data.step;
          if (!isHeadlessProgressStepKey(nextStep, CONTRACT_CREATION_PROGRESS_STEPS)) return;
          setCreationProgress((current) =>
            resolveNextHeadlessProgress(current, nextStep, CONTRACT_CREATION_PROGRESS_STEPS),
          );
        });

        submissionWriteStartedRef.current = true;
        const headless: unknown = await eformsignApi.dispatchHeadless(
          contractData,
          finalClientId,
          progressId,
        );

        if (isHeadlessSuccessResponse(headless)) {
          submissionFinishedRef.current = true;
          endKeptDatesOfSentContract(finalClientId);
          supersedePreviousContract(finalClientId);
          redirectAfterSuccess(() => {
            setIsProgressModalOpen(false);
            router.push("/contracts");
          });
          setCreationProgress({ step: "sent", completed: true, failed: false });
          queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
          return;
        }

        // A typed ProblemDetails response is already sanitized by the shared
        // parser. Preserve its request/operation ids and factual outcome.
        const normalizedHeadless = normalizeApiError(headless, {
          operation: "mutation",
          locale: "ko-KR",
        });
        const knownHeadlessFailure = !normalizedHeadless.verified
          && isRecord(headless)
          && headless.ok === false
          ? buildHeadlessProviderFailureAlert(headless.reason)
          : null;
        if (knownHeadlessFailure) {
          setCreationProgress((current) => resolveFailedHeadlessProgress(
            current,
            isRecord(headless) && typeof headless.failedStep === "string" ? headless.failedStep : undefined,
            CONTRACT_CREATION_PROGRESS_STEPS,
          ));
          setSubmissionAlert(knownHeadlessFailure);
          if (!isMountedRef.current) toastAfterLeaving(knownHeadlessFailure.title);
          setIsProgressModalOpen(false);
          retryWithPersistedClientRef.current = !registeredForAnotherDraft;
          return;
        }
        if (normalizedHeadless.verified) {
          showSubmissionFailure(headless, normalizedHeadless.problem?.outcome ?? "UNKNOWN");
          return;
        }
        if (!isRecord(headless) || headless.ok !== false) {
          showSubmissionFailure(new Error("The contract dispatch response was invalid"), "UNKNOWN");
          return;
        }

        headlessFailureReason = headless.reason;
        headlessFailureStep = headless.failedStep;
        headlessFallbackHint = headless.fallbackHint;

        // BJJ-319 5-4c: the structured outcome is the primary classification
        // when the envelope carries it. An UNKNOWN verdict means the provider
        // send boundary may already be crossed, so the response must surface
        // the 확인 필요 copy and keep the submission locked — no iframe, no
        // retry. Envelopes without the field keep the legacy branches below.
        if (readHeadlessOutcome(headless.outcome) === "UNKNOWN") {
          showSubmissionFailure(headless, "UNKNOWN");
          return;
        }

        const remoteDocumentId = typeof headless.remoteDocumentId === "string"
          && headless.remoteDocumentId.trim().length > 0
          ? headless.remoteDocumentId
          : null;
        if ((headless.reason === "local_persist_failed" || readHeadlessOutcome(headless.outcome) === "PARTIALLY_APPLIED") && remoteDocumentId) {
          try {
            const adopted = await eformsignApi.adoptDocument(remoteDocumentId, finalClientId);
            if (adopted.warnings?.includes("mirror_sync_failed")) {
              queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
              setCreationProgress((current) => ({
                step: current.step ?? "client-started",
                completed: false,
                failed: true,
              }));
              const hint = "전자문서와 PDF 동기화가 완료되지 않았습니다. 계약 목록에서 상태를 확인해 주세요.";
              showSubmissionFailure(adopted, "UNKNOWN", hint);
              return;
            }
            if (typeof adopted.documentId !== "string" || adopted.documentId.trim().length === 0) {
              showSubmissionFailure(new Error("The adopted document response was invalid"), "UNKNOWN");
              return;
            }
            submissionFinishedRef.current = true;
            endKeptDatesOfSentContract(finalClientId);
            supersedePreviousContract(finalClientId);
            redirectAfterSuccess(() => {
              setIsProgressModalOpen(false);
              router.push("/contracts");
            });
            setCreationProgress({ step: "sent", completed: true, failed: false });
            queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
          } catch {
            const hint = "전자문서 등록 상태를 확인할 수 없어 계약 목록에서 확인해 주세요.";
            // The document already exists at the provider, so this stays unknown and locked
            // whatever the adopt call threw.
            showSubmissionFailure(new Error("The document could not be adopted"), "UNKNOWN", hint);
          }
          return;
        }

        if (readHeadlessOutcome(headless.outcome) === "PARTIALLY_APPLIED") {
          // The verdict says the document exists but could not be adopted here
          // and no remote id was provided to retry the adoption with. Surface
          // the shared check-list copy and keep the submission locked.
          showSubmissionFailure(headless, "PARTIALLY_APPLIED");
          return;
        }

        if (headless.reason === "remote_unconfirmed"
          || headless.fallbackHint === "manual_check"
          || headless.fallbackHint === "adopt-or-manual"
          || headless.reason === "dispatch_uncertain_manual_reconciliation_required") {
          showSubmissionFailure(headless, "UNKNOWN");
          return;
        }
        if (headless.reason === "duplicate_pending_document") {
          const hint = "최근 생성된 진행 중 문서가 있어 계약 목록에서 상태를 확인해 주세요.";
          showSubmissionFailure(headless, "UNKNOWN", hint);
          return;
        }

        const safeFallback = canUseContractIframeFallback({
          fallbackHint: headlessFallbackHint,
          failedStep: headlessFailureStep,
          reason: headlessFailureReason,
        });
        if (safeFallback) {
          setIsProgressModalOpen(false);
          // 서명 창은 발송 전 실패에만 열려요. 다만 발송 단계에서 실패했다고 온 답은 계약서가 만들어졌는지 알 수 없어요.
          const titleIfStaffLeft = headlessFailureStep === "creating" || headlessFailureStep === "sent"
            ? CONTRACT_OUTCOME_COPY.UNKNOWN.title
            : CONTRACT_OUTCOME_COPY.NOT_APPLIED.title;
          try {
            keepSubmittingUntilIframeCloses = await runIframeFallback(
              contractData,
              finalClientId,
              end,
              titleIfStaffLeft,
            );
          } catch (error) {
            showSubmissionFailure(error, "UNKNOWN");
          }
          return;
        }

        const hint = getLockedHeadlessFailureHint(
          typeof headlessFailureReason === "string" ? headlessFailureReason : undefined,
        );
        showSubmissionFailure(headless, "UNKNOWN", hint);
      } catch (headlessError) {
        // A thrown dispatch has no server guarantee that the provider was not
        // reached. Do not open the iframe or permit a blind replay.
        setCreationProgress((current) => resolveFailedHeadlessProgress(
          current,
          undefined,
          CONTRACT_CREATION_PROGRESS_STEPS,
        ));
        showSubmissionFailure(headlessError, "UNKNOWN");
        return;
      } finally {
        progressSource?.close();
        progressSourceRef.current = null;
        void queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
        void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
      }
    } catch (error: unknown) {
      setIsProgressModalOpen(false);
      showSubmissionFailure(error, "UNKNOWN");
    } finally {
      if (!keepSubmittingUntilIframeCloses) {
        setIsSubmitting(false);
        submissionInFlightRef.current = false;
      }
    }
  };

  const goBack = () => {
    if (!submissionInFlightRef.current) {
      pickedVoucherYearRef.current = false;
      autoFilledPriceFieldsRef.current.clear();
      resetAll();
    }
    router.push("/contracts");
  };
  const progress = ((activeStep + 1) / WIZARD_STEPS.length) * 100;
  const activeStepMeta = WIZARD_STEPS[activeStep];
  const isFirstStep = activeStep === 0;
  const isBusy = isSubmitting || isNavigationPending;
  const isPrimaryDisabled = isBusy || Boolean(submissionLock)
    || (activeStep === PRICE_STEP_INDEX && isAutoFillPending)
    || (isContractInfoStep && (!calendarReady || endDateUnsupported || isAutoFillPending));

  return (
    <>
      <div
        className={styles.pageRoot}
        data-component="mobile_contracts-new_screen_root"
        data-slot="contract-creation-screen"
      >
        <div className={styles.navPage} data-component="mobile_contracts-new_screen_root_page">
          <header className={styles.navbar} data-component="mobile_contracts-new_screen_root_page_root">
            <button
              data-component="mobile_contracts-new_screen_root_page_root_back-button"
              type="button"
              onClick={goBack}
              className={styles.navbarIconButton}
              aria-label="계약 목록으로 돌아가기"
            >
              <ChevronLeft aria-hidden="true" size={20} strokeWidth={2.5} />
            </button>
            <div className={styles.navbarTitle} data-component="mobile_contracts-new_screen_root_page_root_title">계약서 생성</div>
            <button
              data-component="mobile_contracts-new_screen_root_page_root_close-button"
              type="button"
              onClick={goBack}
              className={styles.navbarIconButton}
              aria-label="계약서 생성 닫기"
            >
              <X aria-hidden="true" size={20} strokeWidth={2.5} />
            </button>
          </header>

          <section className={styles.wizardContent} data-component="mobile_contracts-new_screen_root_page_root">
            {showClientsError ? (
              <Alert
                variant="warning"
                role="status"
                aria-live="polite"
                data-component="mobile_contracts-new_screen_clients-read-error"
                className="mb-4"
              >
                <AlertTitle>고객 목록을 새로 불러오지 못했어요</AlertTitle>
                <AlertDescription>
                  <p>{clientsNormalizedError?.message}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => void refetchClients()}
                    disabled={isClientsFetching}
                  >
                    다시 시도
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            {submissionAlert ? (
              <Alert
                variant="warning"
                role="alert"
                aria-live="assertive"
                data-component="mobile_contracts-new_screen_root_submission-alert"
              >
                <AlertTitle data-component="mobile_contracts-new_screen_root_submission-alert_title">
                  {submissionAlert.title}
                </AlertTitle>
                <AlertDescription data-component="mobile_contracts-new_screen_root_submission-alert_description">
                  <p>{submissionAlert.message}</p>
                  {submissionAlert.hint ? (
                    <p data-component="mobile_contracts-new_screen_root_submission-alert_hint">
                      {submissionAlert.hint}
                    </p>
                  ) : null}
                  {submissionAlert.errors?.length ? (
                    <ul>
                      {submissionAlert.errors.map((error, index) => (
                        <li key={`${error.pointer}-${error.code}-${index}`}>{error.detail}</li>
                      ))}
                    </ul>
                  ) : null}
                  {submissionAlert.requestId ? (
                    <p data-component="mobile_contracts-new_screen_root_submission-alert_request-id">
                      요청 ID: {submissionAlert.requestId}
                    </p>
                  ) : null}
                  {submissionAlert.operationId ? (
                    <p data-component="mobile_contracts-new_screen_root_submission-alert_operation-id">
                      작업 ID: {submissionAlert.operationId}
                    </p>
                  ) : null}
                  {submissionAlert.locked ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => router.push("/contracts")}
                      data-component="mobile_contracts-new_screen_root_submission-alert_status-button"
                    >
                      계약 목록에서 상태 확인
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}
            <div className={styles.wizardHeader} data-component="mobile_contracts-new_screen_root_page_root_header">
              <div className={styles.progressRow} data-component="mobile_contracts-new_screen_root_page_root_header_progress-row">
                <div className={styles.progressTrack} data-component="mobile_contracts-new_screen_root_page_root_header_progress-row_progress-track" aria-hidden="true">
                  <div
                    className={styles.progressFill}
                    data-component="mobile_contracts-new_screen_root_page_root_header_progress-row_progress-track_progress-fill"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className={styles.stepCount} data-component="mobile_contracts-new_screen_root_page_root_header_progress-row_step-count">
                  <span>{activeStep + 1}</span> / {WIZARD_STEPS.length} 단계
                </div>
              </div>
              <h1 className={styles.stepTitle} data-component="mobile_contracts-new_screen_root_page_root_header_step-title">
                {activeStepMeta.title}
              </h1>
              <p className={styles.stepDesc} data-component="mobile_contracts-new_screen_root_page_root_header_step-description">
                {activeStepMeta.desc}
              </p>
            </div>

            <div className={styles.formScroll} data-component="mobile_contracts-new_screen_root_page_root_form-scroll">
              {activeStep === 0 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card_card-title">
                      이용자 정보
                      <span className={styles.optionalBadge}>기존 고객 또는 직접 입력</span>
                    </div>
                    <ContractFormField dataComponent="mobile_contracts-new_client_name-field" label="이름" required>
                      <ClientAutocomplete
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card_autocomplete"
                        inputId="contract-create-client-name"
                        value={clientId}
                        onChange={handleClientSelect}
                        inputValue={name}
                        onInputValueChange={handleClientNameInputChange}
                        label=""
                        allowManualEntry
                        manualEntryLabel="직접 입력으로 진행"
                        manualEntryDescription="입력한 이름으로 새 계약을 작성합니다"
                        onManualEntry={handleClientManualEntry}
                      />
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_client_phone-field"
                      label="연락처"
                      required
                      message={getLabelMessage("phone", phoneFieldMessage)}
                    >
                      <input
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card_phone-input"
                        className={styles.formInput}
                        value={phone}
                        onChange={(e) => {
                          const nextPhone = formatPhoneNumber(e.target.value);
                          fieldInteractions.onChange("phone", phone, nextPhone);
                          setPhone(nextPhone);
                        }}
                        onFocus={() => fieldInteractions.onFocus("phone")}
                        onBlur={(e) => fieldInteractions.onBlur("phone", e.currentTarget.value)}
                        type="tel"
                        inputMode="numeric"
                        maxLength={20}
                        placeholder={registeredPlaceholder("phone", PHONE_PLACEHOLDER, formatPhoneNumber)}
                        aria-invalid={phoneFieldMessage?.slot === "field-error-message" ? "true" : undefined}
                        aria-describedby={getLabelMessage("phone", phoneFieldMessage)?.id}
                      />
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_client_birthday-field"
                      label="생년월일"
                      message={getLabelMessage("birthday", birthdayFieldMessage)}
                    >
                      <input
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card_birthday-input"
                        className={styles.formInput}
                        value={birthday}
                        onChange={(e) => {
                          const nextBirthday = formatIsoDateInput(e.target.value);
                          fieldInteractions.onChange("birthday", birthday, nextBirthday);
                          setBirthday(nextBirthday);
                        }}
                        onFocus={() => fieldInteractions.onFocus("birthday")}
                        onBlur={(e) => fieldInteractions.onBlur("birthday", e.currentTarget.value)}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder={registeredPlaceholder("birthday", BIRTHDAY_PLACEHOLDER)}
                        aria-invalid={birthdayFieldMessage?.slot === "field-error-message" ? "true" : undefined}
                        aria-describedby={getLabelMessage("birthday", birthdayFieldMessage)?.id}
                      />
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_client_start-date-field"
                      label="서비스 시작일"
                      message={startDateMessage}
                    >
                      <input
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card_start-date-input"
                        className={styles.formInput}
                        value={startDateInput}
                        onChange={(e) => {
                          fieldInteractions.onChange("startDate", startDateInput, formatIsoDateInput(e.target.value));
                          handleDateInputChange(setStartDateInput, setStartDate, e.target.value);
                        }}
                        onFocus={() => fieldInteractions.onFocus("startDate")}
                        onBlur={(e) => fieldInteractions.onBlur("startDate", e.currentTarget.value)}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder={registeredPlaceholder("startDate", START_DATE_PLACEHOLDER)}
                        aria-invalid={startDateFieldMessage?.slot === "field-error-message" ? "true" : undefined}
                        aria-describedby={startDateMessage?.id}
                      />
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_client_address-field"
                      label="주소"
                      message={getLabelMessage("address")}
                    >
                      <input
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_card_address-input"
                        className={styles.formInput}
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder={registeredPlaceholder("address", "서울시 강남구...")}
                        aria-describedby={getLabelMessage("address")?.id}
                      />
                    </ContractFormField>
                  </div>

                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_area-card">
                    <ContractFormField
                      dataComponent="mobile_contracts-new_client_area-field"
                      label="계약서 유형"
                      required
                      message={getLabelMessage("areaId")}
                    >
                      <div className={styles.selectWrap}>
                        <select
                          data-component="mobile_contracts-new_screen_root_page_root_form-scroll_area-card_area-select"
                          className={styles.formInput}
                          value={area}
                          onChange={(e) => {
                            manualAreaChoiceClientRef.current = clientId;
                            setArea(e.target.value);
                          }}
                          aria-describedby={getLabelMessage("areaId")?.id}
                        >
                          <option value="">선택하세요</option>
                          {(areaTemplates ?? []).map((tpl) => (
                            <option key={tpl.areaId} value={tpl.areaId}>
                              {getAreaTemplateDisplayLabel(tpl.areaId, tpl.templateName)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </ContractFormField>
                  </div>
                </>
              ) : null}

              {activeStep === 1 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_primary-card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_primary-card_primary-card-title">
                      제공인력 1<span className={styles.requiredMark}>*</span>
                      {primaryEmployeeMessage ? (
                        <span className={styles.formCardTitleMessage}>
                          <ContractFieldLabelMessage dataComponent="mobile_contracts-new_employee_primary" message={primaryEmployeeMessage} />
                        </span>
                      ) : null}
                    </div>
                    <div className={styles.formRow} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_primary-card_primary-autocomplete-field">
                      <EmployeeAutocomplete
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_primary-card_primary-autocomplete-field_primary-autocomplete"
                        value={employeeId}
                        onChange={handleEmployeeSelect}
                        label=""
                        excludeIds={employee2Id != null ? [employee2Id] : []}
                        placeholder={registeredSnapshot?.primaryEmployeeId.display ?? undefined}
                      />
                    </div>
                    <ContractFormField dataComponent="mobile_contracts-new_employee_primary-phone-field" label="연락처" required>
                      <input
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_primary-card_primary-phone-input"
                        className={styles.formInput}
                        value={formatPhoneNumber(employeePhone)}
                        type="tel"
                        inputMode="numeric"
                        maxLength={13}
                        placeholder="010-1234-5678"
                        readOnly
                      />
                    </ContractFormField>
                  </div>

                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card">
                    <div
                      className={styles.toggleRow}
                      data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-toggle-row"
                      onClick={() => handleEmployee2VisibilityChange(!showEmployee2)}
                      role="button"
                      tabIndex={0}
                    >
                      <div className={styles.toggleText} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-toggle-row_secondary-toggle-copy">
                        <div className={styles.toggleLabel} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-toggle-row_secondary-toggle-copy_secondary-toggle-label">
                          제공인력 2 추가
                        </div>
                      </div>
                      <Switch
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-toggle-row_secondary-toggle"
                        aria-label="제공인력 2 토글"
                        checked={showEmployee2}
                        onClick={(event) => event.stopPropagation()}
                        onCheckedChange={handleEmployee2VisibilityChange}
                      />
                    </div>
                    {showEmployee2 ? (
                      <>
                        <div className={styles.dashedDivider} />
                        <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-card-title">
                          제공인력 2<span className={styles.requiredMark}>*</span>
                          {secondaryEmployeeMessage ? (
                            <span className={styles.formCardTitleMessage}>
                              <ContractFieldLabelMessage dataComponent="mobile_contracts-new_employee_secondary" message={secondaryEmployeeMessage} />
                            </span>
                          ) : null}
                        </div>
                        <div className={styles.formRow} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-autocomplete-field">
                          <EmployeeAutocomplete
                            data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-autocomplete-field_secondary-autocomplete"
                            value={employee2Id}
                            onChange={handleEmployee2Select}
                            label=""
                            excludeIds={employeeId != null ? [employeeId] : []}
                            placeholder={registeredSnapshot?.secondaryEmployeeId.display ?? undefined}
                          />
                        </div>
                        <ContractFormField dataComponent="mobile_contracts-new_employee_secondary-phone-field" label="연락처" required>
                          <input
                            data-component="mobile_contracts-new_screen_root_page_root_form-scroll_secondary-card_secondary-phone-input"
                            className={styles.formInput}
                            value={formatPhoneNumber(employee2Phone)}
                            type="tel"
                            inputMode="numeric"
                            maxLength={13}
                            placeholder="010-1234-5678"
                            readOnly
                          />
                        </ContractFormField>
                      </>
                    ) : null}
                  </div>
                </>
              ) : null}

              {activeStep === 2 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_selection-card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_selection-card-title">
                      바우처 선택
                    </div>
                    <div className={styles.formGrid2}>
                      <ContractFormField dataComponent="mobile_contracts-new_voucher_year-field" label="연도" required>
                        <div className={styles.selectWrap}>
                          <select
                            data-component="mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_year-select"
                            className={styles.formInput}
                            value={voucherYear || ""}
                            onChange={(e) => handleVoucherYearChange(e.target.value)}
                          >
                            <option value="">선택</option>
                            {(voucherYears ?? []).map((y) => (
                              <option key={y} value={y}>{y}</option>
                            ))}
                          </select>
                        </div>
                      </ContractFormField>
                      <ContractFormField
                        dataComponent="mobile_contracts-new_voucher_type-field"
                        label="바우처 유형"
                        required
                        message={getLabelMessage("type")}
                      >
                        <div className={styles.selectWrap}>
                          <select
                            data-component="mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_type-select"
                            className={styles.formInput}
                            value={voucherType}
                            onChange={(e) => handleVoucherTypeChange(e.target.value)}
                            aria-describedby={getLabelMessage("type")?.id}
                          >
                            <option value="">선택하세요</option>
                            {Object.entries(voucherOptions.voucherOptions).map(([groupName, types]) => (
                              <optgroup key={groupName} label={groupName}>
                                {Object.entries(types).map(([typeValue, typeData]) => (
                                  <option key={typeValue} value={typeValue}>
                                    {typeData.label}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        </div>
                      </ContractFormField>
                    </div>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_voucher_duration-field"
                      label="기간"
                      required
                      message={durationMessage}
                    >
                      <div className={cn(styles.selectWrap, isPriceLoading ? styles.loadingSelect : !voucherType && styles.disabledSelect)}>
                        <select
                          data-component="mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_duration-select"
                          className={styles.formInput}
                          value={voucherDuration}
                          onChange={(e) => handleDurationChange(e.target.value)}
                          disabled={!voucherType || isPriceLoading}
                          aria-describedby={durationMessage?.id}
                        >
                          <option value="">선택하세요</option>
                          {durationOptions.map((d) => (
                            <option key={d} value={d}>{d}일</option>
                          ))}
                        </select>
                      </div>
                    </ContractFormField>
                  </div>

                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_price-card-title">
                      요금 정보
                      {isAutoFillPending || (selectedPriceInfo && !pricesManuallyEdited) ? (
                        <span
                          className={cn(styles.autoBadge, isAutoFillPending && styles.autoBadgePending)}
                          data-slot="auto-badge"
                          aria-hidden={isAutoFillPending || undefined}
                        >
                          자동입력
                        </span>
                      ) : null}
                      {isAutoFillPending ? <span role="status" className="sr-only">요금을 불러오는 중</span> : null}
                    </div>
                    {showsPriceLookupFailure ? (
                      <QueryErrorState
                        dataComponent="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_lookup-error"
                        size="inline"
                        title="요금표를 불러오지 못했어요"
                        description="금액을 직접 입력하거나 다시 시도해 주세요."
                        onRetry={() => void refetchPrices()}
                        isRetrying={isPriceFetching}
                      />
                    ) : null}
                    <ContractFormField
                      dataComponent="mobile_contracts-new_voucher_full-price-field"
                      label="총 서비스 금액"
                      required
                      message={getLabelMessage("fullPrice")}
                    >
                      <div className={styles.priceInput}>
                        <input
                          data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_full-price-input"
                          className={styles.formInput}
                          value={isAutoFillPending ? "" : formatPrice(fullPrice)}
                          disabled={isAutoFillPending}
                          aria-busy={isAutoFillPending || undefined}
                          onChange={(e) => handlePriceChange("fullPrice", parsePrice(e.target.value))}
                          inputMode="numeric"
                          placeholder={isAutoFillPending ? undefined : registeredPricePlaceholder("fullPrice")}
                          aria-describedby={getLabelMessage("fullPrice")?.id}
                        />
                        {isAutoFillPending ? <Skeleton aria-hidden="true" data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_full-price-input_skeleton" data-slot="price-value-skeleton" className={styles.priceSkeleton} /> : null}
                        <span>원</span>
                      </div>
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_voucher_grant-field"
                      label="정부지원금"
                      required
                      message={getLabelMessage("grant")}
                    >
                      <div className={styles.priceInput}>
                        <input
                          data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_grant-input"
                          className={styles.formInput}
                          value={isAutoFillPending ? "" : formatPrice(grant)}
                          disabled={isAutoFillPending}
                          aria-busy={isAutoFillPending || undefined}
                          onChange={(e) => handlePriceChange("grant", parsePrice(e.target.value))}
                          inputMode="numeric"
                          placeholder={isAutoFillPending ? undefined : registeredPricePlaceholder("grant")}
                          aria-describedby={getLabelMessage("grant")?.id}
                        />
                        {isAutoFillPending ? <Skeleton aria-hidden="true" data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_grant-input_skeleton" data-slot="price-value-skeleton" className={styles.priceSkeleton} /> : null}
                        <span>원</span>
                      </div>
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_voucher_actual-price-field"
                      label="본인부담금"
                      required
                      message={getLabelMessage("actualPrice")}
                    >
                      <div className={styles.priceInput}>
                        <input
                          data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_actual-price-input"
                          className={styles.formInput}
                          value={isAutoFillPending ? "" : formatPrice(actualPrice)}
                          disabled={isAutoFillPending}
                          aria-busy={isAutoFillPending || undefined}
                          onChange={(e) => handlePriceChange("actualPrice", parsePrice(e.target.value))}
                          inputMode="numeric"
                          placeholder={isAutoFillPending ? undefined : registeredPricePlaceholder("actualPrice")}
                          aria-describedby={getLabelMessage("actualPrice")?.id}
                        />
                        {isAutoFillPending ? <Skeleton aria-hidden="true" data-component="mobile_contracts-new_screen_root_page_root_form-scroll_price-card_actual-price-input_skeleton" data-slot="price-value-skeleton" className={styles.priceSkeleton} /> : null}
                        <span>원</span>
                      </div>
                    </ContractFormField>
                  </div>
                </>
              ) : null}

              {activeStep === 3 ? (
                <>
                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_period-card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_period-card_period-card-title">
                      서비스 기간
                    </div>
                    <CalendarLoadNotice
                      indicator="spinner"
                      error={calendarError ?? (calendarSaveFailed ? "load-failed" : endDateUnsupported ? "unsupported-year" : null)}
                      onRetry={() => { setCalendarSaveFailed(false); retryCalendar(); }}
                      message={calendarSaveMessage}
                      loading={!calendarReady && !calendarError}
                      dataComponent="mobile_contracts-new_screen_root_page_root_form-scroll_period-card_calendar-notice"
                    />
                    <ContractFormField
                      dataComponent="mobile_contracts-new_review_start-date-field"
                      label="시작일"
                      htmlFor={CONTRACT_START_DATE_INPUT_ID}
                      required
                      message={startDateMessage}
                    >
                      <input
                        id={CONTRACT_START_DATE_INPUT_ID}
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_period-card_start-date-input"
                        className={styles.formInput}
                        value={startDateInput}
                        onChange={(e) => {
                          fieldInteractions.onChange("startDate", startDateInput, formatIsoDateInput(e.target.value));
                          handleDateInputChange(setStartDateInput, setStartDate, e.target.value);
                        }}
                        onFocus={() => fieldInteractions.onFocus("startDate")}
                        onBlur={(e) => fieldInteractions.onBlur("startDate", e.currentTarget.value)}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder={registeredPlaceholder("startDate", START_DATE_PLACEHOLDER)}
                        aria-invalid={startDateFieldMessage?.slot === "field-error-message" ? "true" : undefined}
                        aria-describedby={startDateMessage?.id}
                      />
                    </ContractFormField>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_review_end-date-field"
                      label="종료일"
                      htmlFor={CONTRACT_END_DATE_INPUT_ID}
                      required
                      message={endDateMessage}
                    >
                      <input
                        id={CONTRACT_END_DATE_INPUT_ID}
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_period-card_end-date-input"
                        className={styles.formInput}
                        value={endDateInput}
                        onChange={(e) => {
                          // A manual end date wins over a calculation that was waiting for the calendar.
                          autoEndDateRef.current = null;
                          endDateCalcSkippedRef.current = false;
                          setEndDateUnsupported(false);
                          fieldInteractions.onChange("endDate", endDateInput, formatIsoDateInput(e.target.value));
                          handleDateInputChange(setEndDateInput, setEndDate, e.target.value);
                          // What staff typed or emptied is kept when the page is opened again. After the
                          // write, which clears the mark.
                          const typedEndDate = formatIsoDateInput(e.target.value);
                          if (isRealIsoDate(typedEndDate) || typedEndDate.length === 0) {
                            setKeptEndDateInputs({ startDate, voucherDuration });
                          }
                        }}
                        onFocus={() => fieldInteractions.onFocus("endDate")}
                        onBlur={(e) => fieldInteractions.onBlur("endDate", e.currentTarget.value)}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder={registeredPlaceholder("endDate", END_DATE_PLACEHOLDER)}
                        aria-invalid={endDateFieldMessage?.slot === "field-error-message" ? "true" : undefined}
                        aria-describedby={endDateMessage?.id}
                      />
                    </ContractFormField>
                  </div>

                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_payment-card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_payment-card_payment-card-title">
                      결제 정보
                    </div>
                    <ContractFormField
                      dataComponent="mobile_contracts-new_review_payment-date-field"
                      label="본인부담금 수령 날짜"
                      htmlFor={CONTRACT_PAYMENT_DATE_INPUT_ID}
                      required
                      message={paymentDateMessage}
                    >
                      <input
                        id={CONTRACT_PAYMENT_DATE_INPUT_ID}
                        data-component="mobile_contracts-new_screen_root_page_root_form-scroll_payment-card_payment-date-input"
                        className={styles.formInput}
                        value={effectivePaymentDateInput}
                        onChange={(e) => {
                          fieldInteractions.onChange("paymentDate", effectivePaymentDateInput, formatIsoDateInput(e.target.value));
                          handleDateInputChange(setPaymentDateInput, setPaymentDate, e.target.value, true);
                        }}
                        onFocus={() => fieldInteractions.onFocus("paymentDate")}
                        onBlur={(e) => fieldInteractions.onBlur("paymentDate", e.currentTarget.value)}
                        inputMode="numeric"
                        maxLength={10}
                        placeholder={PAYMENT_DATE_PLACEHOLDER}
                        aria-invalid={paymentDateFieldMessage?.slot === "field-error-message" ? "true" : undefined}
                        aria-describedby={paymentDateMessage?.id}
                      />
                    </ContractFormField>
                  </div>

                  <div className={styles.formCard} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_summary-card">
                    <div className={styles.formCardTitle} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_summary-card_summary-card-title">
                      최종 확인
                    </div>
                    <div className={styles.priceSummary} data-component="mobile_contracts-new_screen_root_page_root_form-scroll_summary-card_summary-list">
                      <div className={styles.priceSummaryRow}>
                        <span>고객</span>
                        <span className={styles.amount}>{name || "-"}</span>
                      </div>
                      <div className={styles.priceSummaryRow}>
                        <span>제공인력</span>
                        <span className={styles.amount}>{employeeName || "-"}</span>
                      </div>
                      <div className={styles.priceSummaryRow}>
                        <span>바우처</span>
                        <span className={styles.amount}>
                          {voucherType ? `${voucherType} · ${voucherDuration}일` : "-"}
                        </span>
                      </div>
                      <div className={styles.priceSummaryRow}>
                        <span>기간</span>
                        <span className={styles.amount}>
                          {effectiveStartDate && effectiveEndDate
                            ? `${dayjs(effectiveStartDate).format("YYYY.MM.DD")} → ${dayjs(effectiveEndDate).format("YYYY.MM.DD")}`
                            : "-"}
                        </span>
                      </div>
                      <div className={cn(styles.priceSummaryRow, styles.total)}>
                        <span>본인부담금</span>
                        <span className={styles.amount}>{actualPrice ? `${formatPrice(actualPrice)} 원` : "-"}</span>
                      </div>
                    </div>
                  </div>

                </>
              ) : null}
            </div>

            <div className={styles.wizardActions} data-component="mobile_contracts-new_screen_root_page_root_actions">
              <button
                data-component="mobile_contracts-new_screen_root_page_root_actions_previous-button"
                type="button"
                onClick={handlePrev}
                disabled={isFirstStep || isSubmitting}
                className={cn(styles.wizardButton, styles.secondaryButton)}
              >
                이전
              </button>
              <button
                data-component="mobile_contracts-new_screen_root_page_root_actions_next-button"
                type="button"
                onClick={handleNext}
                disabled={isBusy || isPrimaryDisabled}
                aria-busy={isBusy || undefined}
                data-loading={isBusy ? "" : undefined}
                className={cn(isBusy && "relative", styles.wizardButton, styles.primaryButton)}
              >
                <ButtonLoadingContent loading={isBusy} loadingLabel="생성 중">
                  {isContractInfoStep ? "계약서 생성" : "다음"}
                </ButtonLoadingContent>
              </button>
            </div>
          </section>
        </div>
      </div>

      <HeadlessProgressModal
        open={isProgressModalOpen}
        title="전자문서 생성 중"
        steps={CONTRACT_CREATION_PROGRESS_STEPS}
        progress={creationProgress}
        errorHint={progressErrorHint}
        data-component="mobile_contracts-new_progress_modal"
      />

      <MobileTwoButtonModal
        data-component="mobile_contracts-new_confirmation_submit-modal"
        open={confirmation.open}
        title="계약서 생성 확인"
        description={confirmation.message}
        cancelLabel="취소"
        confirmLabel="확인"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        onOpenChange={(open) => {
          if (!open) resolveConfirmation(false);
        }}
        onCancel={() => resolveConfirmation(false)}
        onConfirm={() => resolveConfirmation(true)}
      />

      <MobileTwoButtonModal
        data-component="mobile_contracts-new_confirmation_client-diff-modal"
        open={clientDiffPrompt !== null}
        title="고객 정보와 다른 내용이 있어요"
        description="계약서에 입력한 내용이 저장된 고객 정보와 달라요. 고객 정보도 함께 수정할까요?"
        cancelLabel="계약서에만 반영"
        confirmLabel="고객 정보도 수정"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        onOpenChange={(open) => {
          if (!open) resolveClientDiffDecision("cancel");
        }}
        onCancel={() => resolveClientDiffDecision("contract-only")}
        onConfirm={() => resolveClientDiffDecision("update-client")}
      >
        <ul
          className={styles.clientDiffList}
          data-component="mobile_contracts-new_confirmation_client-diff-modal_list"
        >
          {clientDiffPrompt?.rows.map((row) => (
            <li
              key={row.key}
              className={styles.clientDiffRow}
              data-component="mobile_contracts-new_confirmation_client-diff-modal_row"
            >
              <span className={styles.clientDiffLabel}>{row.label}</span>
              <span className={styles.clientDiffValue}>
                <del className={styles.clientDiffOld}>{row.oldDisplay}</del>
                {" → "}
                <strong className={styles.clientDiffNew}>{row.newDisplay}</strong>
              </span>
            </li>
          ))}
        </ul>
        {clientDiffPrompt?.showPeriodLockedNote ? (
          <p
            className={styles.clientDiffNote}
            data-component="mobile_contracts-new_confirmation_client-diff-modal_period-locked-note"
          >
            {CLIENT_DIFF_PERIOD_LOCKED_NOTE}
          </p>
        ) : null}
      </MobileTwoButtonModal>

      <MobileTwoButtonModal
        data-component="mobile_contracts-new_confirmation_existing-contract-modal"
        open={isExistingContractConfirmOpen}
        title="계약서 재생성 확인"
        description="이전에 전송된 계약서가 있습니다. 그래도 새로 생성하시겠어요?"
        cancelLabel="취소"
        confirmLabel="생성"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isBusy}
        onOpenChange={(open) => {
          if (!isBusy) setIsExistingContractConfirmOpen(open);
        }}
        onCancel={() => setIsExistingContractConfirmOpen(false)}
        onConfirm={() => {
          setIsExistingContractConfirmOpen(false);
          void handleSubmit();
        }}
      />

      {isEformsignModalOpen ? (
        <div className={styles.eformsignModal} data-component="mobile_contracts-new_signing_modal">
          <div className={styles.eformsignModalHeader} data-component="mobile_contracts-new_signing_modal_header">
            <span data-component="mobile_contracts-new_signing_modal_header_title">계약서 서명</span>
            <button
              data-component="mobile_contracts-new_signing_modal_header_close-button"
              type="button"
              onClick={handleEformsignModalClose}
              className={styles.navbarIconButton}
              aria-label="닫기"
            >
              <X aria-hidden="true" size={20} strokeWidth={2.5} />
            </button>
          </div>
          <iframe
            id="eformsign_iframe"
            className={styles.eformsignIframe}
            data-component="mobile_contracts-new_signing_modal_iframe"
            title="eformsign"
          />
        </div>
      ) : null}

    </>
  );
}
