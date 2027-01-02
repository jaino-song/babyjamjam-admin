"use client";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { formatBirthdayInput, normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";

import dayjs from "dayjs";
import { isAxiosError } from "axios";
import "dayjs/locale/ko";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n/translations";
import { useFormStore } from "@/stores/form-store";
import { useActiveBranchId } from "@/features/system-templates/branch-context";
import { useLocale } from "@/providers/LocaleProvider";
import { Button } from "@/components/ui/button";
import { Input, V3_INPUT_CONTROL_CLASS_NAME } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { WizardStep } from "@/components/app/v3";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { FormHelperText, FormNativeSelect } from "@/components/app/ui/form-section";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCallback, useState, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useToast } from "@/hooks/use-toast";
import { useEnqueueEformsignDocumentCreation } from "@/hooks/useEformsignDocumentJobs";
import type { ContractDataDto } from "@/backend/application/dto/contract.dto";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import {
  CALENDAR_LOAD_FAILED_NOTICE_TEXT,
  CalendarLoadNotice,
  UNSUPPORTED_YEAR_NOTICE_TEXT,
} from "@/components/app/holidays/CalendarLoadNotice";
import {
  HeadlessProgressStepper,
  type HeadlessProgressState,
  type HeadlessProgressStep,
} from "@/components/app/eformsign/HeadlessProgressStepper";

import { formatIsoDateInput } from "@/lib/date/format-iso-input";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { useFieldInputStates } from "@/hooks/useFieldInputStates";
import {
  FIELD_MESSAGE_LABEL_ROW_CLASS_NAME,
  FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME,
  FieldMessageText,
} from "@/components/app/ui/field-message";
import { isRealIsoDate } from "@babyjamjam/shared/utils/field-validation-message";
import {
  CONTRACT_CUSTOMER_INFO_STEP_INDEX,
  CONTRACT_INPUT_FIELDS,
  CONTRACT_INPUT_FIELDS_BY_STEP,
  CONTRACT_INPUT_FIELD_CONFIG,
  hasContractPhoneProblem,
  resolveContractFieldMessage,
  toRealIsoDate,
  type ContractFocusTarget,
  type ContractInputField,
} from "@/components/app/contracts/contract-field-messages";
import type { FieldMessageView } from "@/lib/forms/field-message-text";

// API가 내려주는 날짜는 "2026-07-31T00:00:00.000Z" 같은 풀 ISO 타임스탬프일 수
// 있으므로, 표시·전자문서 payload에 쓰기 전에 날짜 부분만 잘라낸다.
function toIsoDateOnly(value: string): string {
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

/**
 * Carries a locally authored, user-safe message across the submission catch
 * boundary. Upstream bodies are never wrapped, so only explicitly authored
 * copy survives the catch for rendering; everything else resolves through the
 * verified problem contract or the generic fallback.
 */
class AuthoredSubmissionError extends Error {}

function parseOptionalInteger(value: string): number | null {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function hasPositivePrice(value: string): boolean {
  const parsed = Number.parseInt(parsePrice(value), 10);
  return Number.isFinite(parsed) && parsed > 0;
}

function isFutureDate(value: string): boolean {
  const parsed = dayjs(value, "YYYY-MM-DD", true);
  if (!parsed.isValid()) return false;
  return parsed.startOf("day").isAfter(dayjs().startOf("day"));
}

const AREA_TEMPLATE_DISPLAY_LABELS: Record<string, string> = {
  Namdonggu: "남동구",
  Seogu: "서구",
};

// 계약서 선택 필드의 메시지는 모두 라벨 줄 오른쪽 한 줄 자리에 들어가므로 짧게 써요.
const AREA_TEMPLATES_LOADING_MESSAGE = "계약서 유형을 불러오는 중이에요";
const AREA_TEMPLATES_ERROR_MESSAGE = "계약서 유형을 불러오지 못했어요";
const AREA_TEMPLATES_EMPTY_MESSAGE = "설정된 계약서 유형이 없어요";
const AREA_TEMPLATE_SELECTION_INVALID_MESSAGE = "계약서 선택을 다시 확인해 주세요";
const AREA_TEMPLATE_MESSAGE_ID = "contract-creation-area-template-message";
const AREA_TEMPLATE_REQUIRED_MESSAGE = "계약서를 선택해 주세요";
const CLIENT_NAME_REQUIRED_MESSAGE = "산모님 성함을 입력해 주세요";
const EMPLOYEE_REQUIRED_MESSAGE = "제공인력을 선택해 주세요";
const VOUCHER_TYPE_REQUIRED_MESSAGE = "바우처 유형을 선택해 주세요";
const VOUCHER_DURATION_REQUIRED_MESSAGE = "기간을 선택해 주세요";
const PRICE_REQUIRED_MESSAGE = "금액을 입력해 주세요";
const PRICE_LOAD_FAILED_MESSAGE_KEY = "price-info-msg.load-failed";
const CREATION_FAILED_MESSAGE = "계약서 생성 중 오류가 발생했어요.";

function getAreaTemplateDisplayLabel(areaId: string, templateName?: string | null): string {
  const mappedLabel = AREA_TEMPLATE_DISPLAY_LABELS[areaId];
  if (mappedLabel) return mappedLabel;

  return templateName?.replace(/\s*계약서.*$/, "").trim() || areaId;
}

import { useVoucherPriceInfos, useVoucherYears, useAreaTemplates } from "@/hooks";
import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import { ContactInput } from "@/components/app/messages/forms/form-components/ContactInput";
import { TitleTextInputMolecule } from "@/components/app/messages/forms/form-components/TitleTextInputMolecule";
import { ContractClientSelector } from "@/components/app/contracts/ContractClientSelector";
import { ContractEmployeeSelector } from "@/components/app/contracts/ContractEmployeeSelector";
import { useAllClients, useCreateClient, useDeleteClient, useUpdateClient } from "@/hooks/useClients";
import { useEmployees } from "@/hooks/useEmployees";
import type { Client } from "@/lib/client/types";
import type { Employee } from "@/hooks/useEmployees";
import {
  SteppedWizardPanelContent,
} from "@/components/app/v3/SteppedWizardPanelLayout";
import {
  DETAIL_PANEL_FOOTER_ACTIONS_CLASS_NAME,
  DETAIL_PANEL_FOOTER_CLASS_NAME,
  DETAIL_PANEL_FOOTER_PROGRESS_CLASS_NAME,
} from "@/components/app/v3/DetailPanel";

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

function pricesMatch(value: string, tableValue: string | null): boolean {
  const amount = parsePrice(value).trim();
  const tableAmount = parsePrice(tableValue?.toString()).trim();
  return amount !== "" && tableAmount !== ""
    && Number.isFinite(Number(amount)) && Number(amount) === Number(tableAmount);
}

const COMPLETED_PILL =
  "inline-flex items-center gap-1.5 px-3 py-2 rounded-2xl bg-v3-green-light border-[1.5px] border-[hsl(137,40%,85%)] text-[0.85rem] font-semibold text-v3-dark";

const INPUT_CLS = "bg-white";

const LABEL_CLS = "text-[calc(12px*var(--glint-ui-scale,1))] font-semibold leading-[1.3] text-v3-text-muted";
const PANEL_GRID_CLASS_NAME =
  "grid w-full grid-cols-1 gap-[calc(16px*var(--glint-ui-scale,1))] pb-[calc(24px*var(--glint-ui-scale,1))] md:grid-cols-2";
const PANEL_THREE_COLUMN_GRID_CLASS_NAME =
  "grid w-full grid-cols-1 gap-[calc(16px*var(--glint-ui-scale,1))] md:grid-cols-3";

const SELECT_CLS =
  cn(
    V3_INPUT_CONTROL_CLASS_NAME,
    "w-full focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
  );

export interface ContractCreationFormLayoutParts {
  content: ReactNode;
  footer: ReactNode;
  footerClassName?: string;
}

export interface ContractCreationFormProps {
  onClose?: () => void;
  onSuccess?: () => void;
  onSessionStateChange?: (hasSession: boolean) => void;
  onProcessingFailureChange?: (failed: boolean) => void;
  onSubmissionStateChange?: (submitting: boolean) => void;
  activeStep?: number;
  onActiveStepChange?: (step: number) => void;
  contentClassName?: string;
  stepContentClassName?: string;
  footerClassName?: string;
  renderLayout?: (parts: ContractCreationFormLayoutParts) => ReactNode;
  initialClient?: Client;
  /** Payment date (YYYY-MM-DD) to prefill for initialClient instead of leaving it empty. */
  initialPaymentDate?: string;
  /** Unsigned contract to cancel once the new one has been sent (contract re-issue). */
  supersedeDocumentId?: string;
}

const CONTRACT_CREATION_PROGRESS_STEPS: readonly HeadlessProgressStep[] = [
  { key: "client-started", label: "전자문서 클라이언트 시작", errorLabel: "전자문서 클라이언트 시작 실패" },
  { key: "info-inserted", label: "이용자 정보 입력 완료", errorLabel: "이용자 정보 입력 실패" },
  { key: "creating", label: "전자문서 생성 중", errorLabel: "전자문서 생성 실패" },
  { key: "sent", label: "전자문서 전송 완료", errorLabel: "전자문서 전송 실패" },
];

export const CONTRACT_CREATION_STEPPER_STEPS = [
  { label: "이용자\n정보" },
  { label: "제공인력\n정보" },
  { label: "바우처\n정보" },
  { label: "계약\n정보" },
  { label: "전자문서 생성" },
] as const;

const CONTRACT_INFO_STEP_INDEX = 3;
const CONTRACT_CREATION_PROCESSING_STEP_INDEX = 4;

const INITIAL_CREATION_PROGRESS: HeadlessProgressState = {
  step: null,
  completed: false,
  failed: false,
};

function createHeadlessProgressId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `contract-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// 저장된 고객과 계약서 입력값을 비교하기 위한 정규화 값. value는 비교용, display는 안내창 표시용이에요.
type ClientDiffKey =
  | "name"
  | "phone"
  | "birthday"
  | "address"
  | "dueDate"
  | "birthDate"
  | "areaId"
  | "primaryEmployeeId"
  | "secondaryEmployeeId"
  | "type"
  | "duration"
  | "fullPrice"
  | "grant"
  | "actualPrice"
  | "startDate"
  | "endDate";

interface ClientDiffValue {
  value: string | null;
  display: string | null;
}

type ClientDiffSnapshot = Record<ClientDiffKey, ClientDiffValue>;

interface ClientDiffRow {
  key: ClientDiffKey;
  label: string;
  oldDisplay: string;
  newDisplay: string;
}

type ClientDiffDecision = "contract-only" | "update-client" | "cancel";

interface ClientDiffPrompt {
  rows: ClientDiffRow[];
  showPeriodLockedNote: boolean;
}

interface LoadedClientBaseline {
  id: number;
  snapshot: ClientDiffSnapshot;
  periodLocked: boolean;
}

const CLIENT_DIFF_KEYS: readonly ClientDiffKey[] = [
  "name",
  "phone",
  "birthday",
  "address",
  "dueDate",
  "birthDate",
  "areaId",
  "primaryEmployeeId",
  "secondaryEmployeeId",
  "type",
  "duration",
  "fullPrice",
  "grant",
  "actualPrice",
  "startDate",
  "endDate",
];

// 서비스 기록이 확정된 고객은 이 항목을 고객 정보에 저장할 수 없어요.
const CLIENT_PERIOD_DIFF_KEYS: ReadonlySet<ClientDiffKey> = new Set(["duration", "startDate", "endDate"]);

const CLIENT_DIFF_EMPTY_DISPLAY = "(없음)";
const CLIENT_DIFF_PERIOD_LOCKED_NOTE = "서비스 기록이 확정된 고객이라 계약 기간은 계약서에만 반영돼요.";

function getClientDiffLabel(locale: Parameters<typeof t>[0], key: ClientDiffKey): string {
  switch (key) {
    case "name": return "산모님 성함";
    case "phone": return t(locale, "contract-msg.phone-label");
    case "birthday": return t(locale, "contract-msg.birthday-label");
    case "address": return t(locale, "contract-msg.address-label");
    case "dueDate": return t(locale, "clients.form.due-date");
    case "birthDate": return "출산일";
    case "areaId": return "지역";
    case "primaryEmployeeId": return "제공인력 1";
    case "secondaryEmployeeId": return "제공인력 2";
    case "type": return t(locale, "price-info-msg.voucher-type-label");
    case "duration": return t(locale, "price-info-msg.duration-label");
    case "fullPrice": return t(locale, "contract-msg.full-price-label");
    case "grant": return t(locale, "contract-msg.grant-label");
    case "actualPrice": return t(locale, "contract-msg.actual-price-label");
    case "startDate": return t(locale, "contract-msg.start-date-label");
    case "endDate": return t(locale, "contract-msg.end-date-label");
  }
}

function diffText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function diffDate(value: string | null | undefined): string | null {
  return diffText(toIsoDateOnly(value ?? ""));
}

function diffBirthday(value: string | null | undefined): string | null {
  const trimmed = diffText(value);
  return trimmed ? normalizeBirthdayIsoDate(trimmed) ?? trimmed : null;
}

function diffPrice(value: string | null | undefined): string | null {
  return diffText(parsePrice(value));
}

function diffNumber(value: number | string | null | undefined): string | null {
  return value === null || value === undefined ? null : diffText(String(value));
}

function diffValue(value: string | null, display: string | null = value): ClientDiffValue {
  return { value, display };
}

function priceDisplay(value: string | null): string | null {
  return value === null ? null : `${formatPrice(value)}원`;
}

function areaDisplay(areaId: string | null, templateName?: string | null): string | null {
  return areaId === null ? null : getAreaTemplateDisplayLabel(areaId, templateName);
}

function buildClientDiffSnapshotFromClient(client: Client): ClientDiffSnapshot {
  const duration = diffNumber(client.duration);
  const fullPrice = diffPrice(client.fullPrice);
  const grant = diffPrice(client.grant);
  const actualPrice = diffPrice(client.actualPrice);
  const areaId = diffText(client.areaId);
  return {
    name: diffValue(diffText(client.name)),
    phone: diffValue(diffText(client.phone?.replace(/\D/g, "")), diffText(client.phone)),
    birthday: diffValue(diffBirthday(client.birthday)),
    address: diffValue(diffText(client.address)),
    dueDate: diffValue(diffDate(client.dueDate)),
    birthDate: diffValue(diffDate(client.birthDate)),
    areaId: diffValue(areaId, areaDisplay(areaId)),
    primaryEmployeeId: diffValue(
      diffNumber(client.primaryEmployee?.id),
      diffText(client.primaryEmployee?.name) ?? diffNumber(client.primaryEmployee?.id),
    ),
    secondaryEmployeeId: diffValue(
      diffNumber(client.secondaryEmployee?.id),
      diffText(client.secondaryEmployee?.name) ?? diffNumber(client.secondaryEmployee?.id),
    ),
    type: diffValue(diffText(client.type)),
    duration: diffValue(duration, duration === null ? null : `${duration}일`),
    fullPrice: diffValue(fullPrice, priceDisplay(fullPrice)),
    grant: diffValue(grant, priceDisplay(grant)),
    actualPrice: diffValue(actualPrice, priceDisplay(actualPrice)),
    startDate: diffValue(diffDate(client.startDate)),
    endDate: diffValue(diffDate(client.endDate)),
  };
}

interface ClientDiffFormValues {
  name: string;
  phone: string;
  birthday: string;
  address: string;
  dueDate: string;
  birthDate: string;
  areaId: string;
  areaTemplateName?: string | null;
  primaryEmployeeId: number | null;
  primaryEmployeeName: string;
  secondaryEmployeeId: number | null;
  secondaryEmployeeName: string;
  type: string;
  duration: string;
  fullPrice: string;
  grant: string;
  actualPrice: string;
  startDate: string;
  endDate: string;
}

function buildClientDiffSnapshotFromForm(form: ClientDiffFormValues): ClientDiffSnapshot {
  const duration = diffNumber(parseOptionalInteger(form.duration));
  const fullPrice = diffPrice(form.fullPrice);
  const grant = diffPrice(form.grant);
  const actualPrice = diffPrice(form.actualPrice);
  const areaId = diffText(form.areaId);
  return {
    name: diffValue(diffText(form.name)),
    phone: diffValue(diffText(form.phone.replace(/\D/g, "")), diffText(form.phone)),
    birthday: diffValue(diffBirthday(form.birthday)),
    address: diffValue(diffText(form.address)),
    dueDate: diffValue(diffDate(form.dueDate)),
    birthDate: diffValue(diffDate(form.birthDate)),
    areaId: diffValue(areaId, areaDisplay(areaId, form.areaTemplateName)),
    primaryEmployeeId: diffValue(
      diffNumber(form.primaryEmployeeId),
      diffText(form.primaryEmployeeName) ?? diffNumber(form.primaryEmployeeId),
    ),
    secondaryEmployeeId: diffValue(
      diffNumber(form.secondaryEmployeeId),
      diffText(form.secondaryEmployeeName) ?? diffNumber(form.secondaryEmployeeId),
    ),
    type: diffValue(diffText(form.type)),
    duration: diffValue(duration, duration === null ? null : `${duration}일`),
    fullPrice: diffValue(fullPrice, priceDisplay(fullPrice)),
    grant: diffValue(grant, priceDisplay(grant)),
    actualPrice: diffValue(actualPrice, priceDisplay(actualPrice)),
    startDate: diffValue(diffDate(form.startDate)),
    endDate: diffValue(diffDate(form.endDate)),
  };
}

function buildLoadedClientBaseline(client: Client): LoadedClientBaseline {
  return {
    id: client.id,
    snapshot: buildClientDiffSnapshotFromClient(client),
    periodLocked: client.serviceRecordPeriodLocked === true,
  };
}

function diffClientSnapshots(
  locale: Parameters<typeof t>[0],
  stored: ClientDiffSnapshot,
  form: ClientDiffSnapshot,
): ClientDiffRow[] {
  return CLIENT_DIFF_KEYS.filter((key) => stored[key].value !== form[key].value).map((key) => ({
    key,
    label: getClientDiffLabel(locale, key),
    oldDisplay: stored[key].display ?? CLIENT_DIFF_EMPTY_DISPLAY,
    newDisplay: form[key].display ?? CLIENT_DIFF_EMPTY_DISPLAY,
  }));
}

function serializeClientDiffSnapshot(snapshot: ClientDiffSnapshot): string {
  return JSON.stringify(CLIENT_DIFF_KEYS.map((key) => snapshot[key].value));
}

const REGISTERED_VALUE_DIFF_HINT = "등록된 정보와 달라요.";
const NO_REGISTERED_DIFF_KEYS: ReadonlySet<ClientDiffKey> = new Set();

function getRegisteredValueDiffHintId(key: ClientDiffKey): string {
  return `contract-creation-registered-diff-hint-${key}`;
}

// 필드 값이 선택한 고객의 등록값과 다를 때 라벨 줄 오른쪽에 보여주는 힌트예요. 등록 폼의 연락처 안내와 같은 자리·크기이고 색만 초록이에요.
function RegisteredValueDiffHint({ diffKey }: { diffKey: ClientDiffKey }) {
  return (
    <FormHelperText
      id={getRegisteredValueDiffHintId(diffKey)}
      data-component={`desktop_contracts_creation_${diffKey.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}_registered-value-diff-hint`}
      data-slot="registered-value-diff-hint"
      className="m-0 truncate text-right text-v3-green"
    >
      {REGISTERED_VALUE_DIFF_HINT}
    </FormHelperText>
  );
}

// 힌트가 있을 때만 라벨과 힌트를 한 줄에 놓아요. 힌트가 없으면 라벨 마크업은 그대로예요.
// 오른쪽 자리는 라벨 한 줄 높이로 고정이고, 넘치는 메시지는 말줄임표로 잘려요. 라벨은 줄어들거나 줄바꿈되지 않아요.
function LabelWithHint({ hint, children }: { hint: ReactNode; children: ReactNode }) {
  if (!hint) return <>{children}</>;
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 [&>label]:shrink-0 [&>label]:whitespace-nowrap",
        FIELD_MESSAGE_LABEL_ROW_CLASS_NAME,
      )}
    >
      {children}
      <div className={cn("flex items-center", FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME)}>{hint}</div>
    </div>
  );
}

function getVoucherTypeLabel(type: string): string {
  for (const types of Object.values(voucherOptions.voucherOptions) as Array<Record<string, { label: string }>>) {
    if (types[type]) return types[type].label;
  }
  return type;
}

// 제출을 시작한 초안이 이미 다른 초안으로 바뀌었는지. 바뀌었으면 늦게 온 응답으로 화면과 store를 건드리지 않아요.
function isDraftReplaced(draftToken: number): boolean {
  return useFormStore.getState().draftToken !== draftToken;
}

// 그 초안을 직원이 직접 버렸는지. 화면 초기화처럼 다른 이유로 바뀐 초안과 구분해요.
function isDraftDiscarded(draftToken: number): boolean {
  return useFormStore.getState().discardedDraftTokens.includes(draftToken);
}

// 지금 초안의 고객 이름·연락처가 그때 보낸 것과 같은지. 비교 방식은 buildClientDiffSnapshotFromForm과 같아요.
function draftStillNamesCustomer(sent: { name: string; phone: string }): boolean {
  const draft = useFormStore.getState();
  return diffText(draft.name) === diffText(sent.name)
    && draft.phone.replace(/\D/g, "") === sent.phone.replace(/\D/g, "");
}

// 지금 초안의 고객이 이 실행이 맡은 고객과 다른지. 고객 없이 시작한 실행에게, 같은 초안의 다른 제출이 등록하거나 다시 써서 붙인 고객은 다른 고객이 아니에요.
// 직원이 setClientId로 고객을 다시 쓰면, 같은 id여도 formAttachedClientId가 지워져요.
function draftHoldsOtherClient(runClientId: number | null): boolean {
  const { clientId, formAttachedClientId } = useFormStore.getState();
  if (clientId === runClientId) return false;
  return runClientId !== null || clientId !== formAttachedClientId;
}

// 영업일 달력에 미리 받아 둘 연도예요. 시작일·종료일이 속한 해와, 시작일 다음 해(종료일이 해를 넘길 수 있어요)를 포함해요.
function getContractCalendarYears(startDate: string, endDate: string): number[] {
  const years = new Set<number>();
  if (isRealIsoDate(startDate)) {
    const startYear = Number.parseInt(startDate.slice(0, 4), 10);
    years.add(startYear);
    years.add(startYear + 1);
  }
  if (isRealIsoDate(endDate)) years.add(Number.parseInt(endDate.slice(0, 4), 10));
  return [...years];
}

const ContractCreationFormBody = ({
  onClose,
  onSuccess,
  onSessionStateChange,
  onProcessingFailureChange,
  onSubmissionStateChange,
  activeStep: controlledActiveStep,
  onActiveStepChange,
  contentClassName,
  stepContentClassName,
  footerClassName,
  renderLayout,
  initialClient,
  initialPaymentDate,
  supersedeDocumentId,
}: ContractCreationFormProps = {}) => {
  const router = useRouter();
  const locale = useLocale();
  const { toast } = useToast();
  const { data: authUser } = useGetAuthUser();
  const [internalActiveStep, setInternalActiveStep] = useState(0);
  const activeStep = controlledActiveStep ?? internalActiveStep;
  const setActiveStep = useCallback(
    (nextStep: number) => {
      if (controlledActiveStep === undefined) {
        setInternalActiveStep(nextStep);
      }
      onActiveStepChange?.(nextStep);
    },
    [controlledActiveStep, onActiveStepChange],
  );
  const confirmationResolverRef = useRef<((approved: boolean) => void) | null>(null);
  const [confirmationMessage, setConfirmationMessage] = useState<string | null>(null);
  const requestConfirmation = (message: string): Promise<boolean> => {
    setConfirmationMessage(message);
    return new Promise((resolve) => {
      confirmationResolverRef.current = resolve;
    });
  };
  const resolveConfirmation = (approved: boolean) => {
    confirmationResolverRef.current?.(approved);
    confirmationResolverRef.current = null;
    setConfirmationMessage(null);
  };
  // 기존 고객을 선택했는데 계약서 입력값이 저장된 고객 정보와 다르면, 제출 전에 고객 정보도 수정할지 물어봐요.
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
  // 선택된 기존 고객의 저장값. 고객 정보를 함께 수정하면 수정된 값으로 갱신해요.
  const loadedClientBaselineRef = useRef<LoadedClientBaseline | null>(null);
  // 위 ref와 같은 저장값을 렌더링에서 쓰기 위한 복사본이에요. 필드별 "등록된 정보와 달라요." 힌트와 placeholder가 읽어요.
  const [registeredBaseline, setRegisteredBaseline] = useState<LoadedClientBaseline | null>(null);
  // "계약서에만 반영"을 고른 입력값. 같은 입력으로 다시 제출하면 다시 묻지 않아요.
  const contractOnlyChoiceRef = useRef<{ clientId: number; formKey: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  // 직원이 폼을 떠난 뒤에도 눌러 둔 제출은 이어져요.
  const isFormMountedRef = useRef(true);
  useEffect(() => {
    isFormMountedRef.current = true;
    return () => {
      isFormMountedRef.current = false;
    };
  }, []);
  // 다른 지점의 초안으로 바뀌어 이 화면이 사라졌는지. 그 뒤의 진행 상태는 이 화면을 둔 쪽에 알리지 않아요.
  const isLeftForOtherBranchRef = useRef(false);
  const draftBranchIdRef = useRef<string | null>(null);
  useEffect(() => {
    isLeftForOtherBranchRef.current = false;
    return () => {
      isLeftForOtherBranchRef.current = useFormStore.getState().draftBranchId !== draftBranchIdRef.current;
    };
  }, []);
  const reportSubmissionState = (submitting: boolean) => {
    if (!isLeftForOtherBranchRef.current) onSubmissionStateChange?.(submitting);
  };
  const [submitError, setSubmitError] = useState<string | null>(null);
  const creationRequestRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const hadUncertainEnqueueRef = useRef(false);
  const [creationProgress, setCreationProgress] = useState<HeadlessProgressState>(INITIAL_CREATION_PROGRESS);
  const [dueDateInput, setDueDateInput] = useState("");
  const [birthDateInput, setBirthDateInput] = useState("");
  const [startDateInput, setStartDateInput] = useState("");
  const [endDateInput, setEndDateInput] = useState("");
  const voucherYearPickedRef = useRef(false);
  const voucherAmountsEditedRef = useRef(false);
  // 이 화면에서 고객을 골라 불러온 금액인지. 이런 금액은 날짜를 직접 입력한 때에만 다시 계산해요.
  const voucherAmountsFromClientRef = useRef(false);
  const editedServiceDateRef = useRef<{ field: "startDate" | "endDate"; value: string } | null>(null);
  const [voucherRepriceFromYear, updateVoucherRepriceFromYear] = useState<number | null>(null);
  const voucherRepriceFromYearRef = useRef<number | null>(null);
  const setVoucherRepriceFromYear = useCallback((year: number | null) => {
    voucherRepriceFromYearRef.current = year;
    updateVoucherRepriceFromYear(year);
  }, []);

  useEffect(() => () => {
    // 가격표를 기다리다 나가면 이전 연도 금액을 비우고, 다시 열었을 때 새 연도 금액을 채워요.
    // 이미 버린 초안에는 유형이 없어서 기다림을 남기지 않아요.
    if (voucherRepriceFromYearRef.current !== null && useFormStore.getState().voucherType) {
      useFormStore.getState().startAmountFill();
    }
  }, []);

  // 제공인력 목록을 받기 전에 고른 고객이에요.
  const pendingEmployeeFillRef = useRef<{ client: Client; draftToken: number } | null>(null);
  const [paymentDateInput, setPaymentDateInput] = useState("");
  const paymentDateTouchedRef = useRef(false);
  // 필드별 입력 이력(값을 가졌었는지, 떠났는지, 포커스 중인지). 메시지는 이 이력으로 정해져요.
  const fields = useFieldInputStates<ContractInputField>();
  const resetFieldStates = fields.reset;
  const onFieldInputChange = fields.onChange;
  // 계속하기/제출을 눌러 본 단계. 이 단계의 문제 필드는 모두 메시지를 보여줘요.
  const [attemptedSteps, setAttemptedSteps] = useState<readonly number[]>([]);
  const pendingFocusRef = useRef<{ target: ContractFocusTarget; step: number } | null>(null);

  const {
    clientId,
    name,
    phone,
    birthday,
    address,
    dueDate,
    birthDate,
    employeeId,
    employeeName,
    employeePhone,
    showEmployee2,
    employee2Id,
    employee2Name,
    employee2Phone,
    startDate,
    endDate,
    paymentDate,
    fullPrice,
    grant,
    actualPrice,
    amountFillPending,
    voucherType,
    voucherDuration,
    voucherYear,
    area,
    draftBranchId,
    setClientId,
    setClientIdKeepingEndDate,
    setRegisteredClientId,
    setName,
    setPhone,
    setBirthday,
    setAddress,
    setDueDate,
    setBirthDate,
    setIsEmployeeManualEntry,
    setEmployeePhone,
    setEmployeeSelection,
    resetEmployeeFields,
    setShowEmployee2,
    setIsEmployee2ManualEntry,
    setEmployee2Phone,
    setEmployee2Selection,
    resetEmployee2Fields,
    setStartDate,
    setEndDate,
    setPaymentDate,
    setFullPrice,
    setGrant,
    setActualPrice,
    startAmountFill,
    setVoucherType,
    setVoucherDuration,
    setVoucherYear,
    setArea,
    setClientArea,
    startNewDraft,
    discardDraft,
    resetAll,
  } = useFormStore();
  draftBranchIdRef.current = draftBranchId;
  const { data: clients, isLoading: isClientsLoading } = useAllClients();
  const selectedClient = clients?.find((client) => client.id === clientId);
  const initialClientSelected = Boolean(initialClient && initialClient.id === clientId);
  const historicalPaymentDate = initialClientSelected ? initialPaymentDate : undefined;
  const savedPaymentDate = selectedClient?.copaymentReceivedDate
    ?? (initialClientSelected ? initialClient?.copaymentReceivedDate : undefined);

  // 종료일은 계약서와 고객 정보에 저장되므로 지점 달력을 다 받은 뒤에만 자동 계산해요.
  const {
    calendar: businessDayCalendar,
    ready: isCalendarReady,
    error: calendarError,
    retry: retryCalendar,
    refreshForSave,
  } = useBusinessDayCalendar({ extraYears: getContractCalendarYears(startDate, endDate) });
  // 달력을 기다리는 동안 건너뛴 자동 계산이 있는지. 달력이 준비되면 한 번만 다시 계산해요.
  const pendingAutoEndDateRef = useRef(false);
  const autoEndDateOwnedRef = useRef(false);
  const [calendarRefreshFailed, setCalendarRefreshFailed] = useState(false);
  const [clientSelectionRevision, setClientSelectionRevision] = useState(0);
  // 고객 정보의 종료일을 쓰거나 계산에 필요한 정보가 없으면, 시작일 또는 기간을 고칠 때까지 계산하지 않아요.
  // 폼이 다시 열려도 이어지도록 초안에 남긴 값에서 시작해요.
  const keptEndDateInputsRef = useRef(useFormStore.getState().keptEndDateInputs);
  // 자동 계산이 달력이 지원하지 않는 연도에 닿아 종료일을 계산하지 못했는지. 이전 종료일을 남기지 않고 비운 채 안내해요.
  const [isEndDateUnsupported, setIsEndDateUnsupported] = useState(false);

  // Sync display inputs when external date state changes (e.g., client autofill).
  useEffect(() => { setDueDateInput(toIsoDateOnly(dueDate)); }, [dueDate]);
  useEffect(() => { setBirthDateInput(toIsoDateOnly(birthDate)); }, [birthDate]);
  useEffect(() => { setStartDateInput(startDate); }, [startDate]);
  useEffect(() => { setEndDateInput(endDate); }, [endDate]);
  useEffect(() => {
    if (!paymentDateTouchedRef.current) setPaymentDateInput(paymentDate);
  }, [paymentDate]);

  // 출산 예정일·출산일은 YYYY-MM-DD로 입력해요. 실제 있는 날짜가 되면 같은 ISO 문자열이 저장돼요.
  const handleDueDateInputChange = useCallback((value: string) => {
    const nextInput = formatIsoDateInput(value);
    onFieldInputChange("dueDate", dueDateInput, nextInput);
    setDueDateInput(nextInput);

    if (nextInput.length === 0) {
      setDueDate("");
    } else if (isRealIsoDate(nextInput)) {
      setDueDate(nextInput);
    }
  }, [dueDateInput, onFieldInputChange, setDueDate]);

  const handleBirthDateInputChange = useCallback((value: string) => {
    const nextInput = formatIsoDateInput(value);
    onFieldInputChange("birthDate", birthDateInput, nextInput);
    setBirthDateInput(nextInput);

    if (nextInput.length === 0) {
      setBirthDate("");
    } else if (isRealIsoDate(nextInput)) {
      setBirthDate(nextInput);
    }
  }, [birthDateInput, onFieldInputChange, setBirthDate]);

  // 시작일과 서비스 기간이 모두 정해지면 평일(주말+지점 공휴일 제외) 기준으로 종료일 자동 계산.
  // 사용자가 종료일을 수동 편집하면 시작일이나 기간을 바꾸거나 고객을 다시 선택할 때만 덮어써요.
  // 달력이 아직 없으면 건너뛰고, 준비되는 순간 한 번만 다시 계산한다(달력 객체가 바뀌어도 다시 계산하지 않는다).
  const applyAutoEndDate = useCallback(() => {
    if (!startDate || !voucherDuration) return;
    const n = parseInt(voucherDuration, 10);
    if (!Number.isFinite(n) || n <= 0) return;
    autoEndDateOwnedRef.current = true;
    try {
      const computed = businessDayCalendar.calcEndDateBusinessDays(startDate, n);
      if (computed) setEndDate(computed);
      setIsEndDateUnsupported(false);
    } catch {
      // 달력이 지원하지 않는 연도면 이전 종료일이 남지 않게 비우고, 직접 입력하거나 기간을 바꾸도록 안내해요.
      setEndDate("");
      setIsEndDateUnsupported(true);
    }
  }, [businessDayCalendar, startDate, voucherDuration, setEndDate]);
  const applyAutoEndDateRef = useRef(applyAutoEndDate);
  applyAutoEndDateRef.current = applyAutoEndDate;

  useEffect(() => {
    // 이 렌더 뒤에 초안의 시작일·기간이 이미 바뀌었으면(StrictMode는 화면을 열 때 effect를 첫 값으로 다시 실행해요),
    // 바뀐 값의 렌더에서 정해요. 지난 값으로 지키는 종료일을 버리거나 계산하지 않아요.
    const draft = useFormStore.getState();
    if (draft.startDate !== startDate || draft.voucherDuration !== voucherDuration) return;
    const kept = keptEndDateInputsRef.current;
    if (kept) {
      if (kept.startDate === startDate && kept.voucherDuration === voucherDuration) {
        autoEndDateOwnedRef.current = false;
        pendingAutoEndDateRef.current = false;
        setIsEndDateUnsupported(false);
        return;
      }
      keptEndDateInputsRef.current = null;
    }
    // 여기부터는 지금 종료일을 지키지 않아요. 시작일·기간을 되돌린 뒤 폼을 다시 열어도 같아요.
    useFormStore.getState().clearKeptEndDateInputs();
    if (!startDate || !voucherDuration) {
      autoEndDateOwnedRef.current = false;
      pendingAutoEndDateRef.current = false;
      setIsEndDateUnsupported(false);
      return;
    }
    if (!isCalendarReady) {
      pendingAutoEndDateRef.current = true;
      return;
    }
    pendingAutoEndDateRef.current = false;
    applyAutoEndDateRef.current();
    // 시작일·기간 변경과 고객 선택 시 계산해요. 달력 준비 여부는 아래 effect가 따로 봐요.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, voucherDuration, clientSelectionRevision]);

  useEffect(() => {
    if (!isCalendarReady || !pendingAutoEndDateRef.current) return;
    pendingAutoEndDateRef.current = false;
    applyAutoEndDateRef.current();
  }, [isCalendarReady]);

  const isProcessingStep = activeStep === CONTRACT_CREATION_PROCESSING_STEP_INDEX;
  const hasCreationSession = isProcessingStep && creationProgress.step !== null;
  const hasProcessingFailure = hasCreationSession && creationProgress.failed;
  const hasProcessingSuccess = hasCreationSession && creationProgress.completed;

  useEffect(() => {
    onSessionStateChange?.(hasCreationSession);
  }, [hasCreationSession, onSessionStateChange]);

  useEffect(() => {
    onProcessingFailureChange?.(hasProcessingFailure);
  }, [hasProcessingFailure, onProcessingFailureChange]);

  const {
    data: voucherPriceInfos = [],
    isLoading: isVoucherPriceInfosLoading,
    isPending: isVoucherPriceInfosPending,
    isError: isVoucherPriceInfosError,
  } = useVoucherPriceInfos(
    voucherType,
    voucherYear
  );
  const {
    data: areaTemplates = [],
    isError: isAreaTemplatesError,
    isFetching: isAreaTemplatesFetching,
    isLoading: isAreaTemplatesLoading,
    refetch: refetchAreaTemplates,
  } = useAreaTemplates();
  // The select picks an AREA, so several templates for one area must show as one option.
  const areaTemplateOptions = areaTemplates.filter(
    (template, index) => areaTemplates.findIndex((other) => other.areaId === template.areaId) === index,
  );
  const isAreaTemplatesEmpty = !isAreaTemplatesLoading && !isAreaTemplatesError && areaTemplates.length === 0;
  const isAreaTemplateSelectDisabled = isAreaTemplatesLoading || isAreaTemplatesError || isAreaTemplatesEmpty;
  const isAreaTemplateSelectionValid =
    !isAreaTemplatesLoading &&
    !isAreaTemplatesError &&
    areaTemplates.some((template) => template.areaId === area);
  const { data: voucherYears = [], isLoading: isVoucherYearsLoading } = useVoucherYears();
  const storedVoucherYear = selectedClient?.voucherIssuanceYear
    ?? (initialClientSelected ? initialClient?.voucherIssuanceYear : null);
  const automaticVoucherYear = storedVoucherYear ?? resolveVoucherLookupYear({
    startDate,
    endDate,
    availableYears: voucherYears,
  });
  // 고른 고객의 저장 연도는 고객 목록을 받아야 알 수 있어요. initialClient로 연 고객은 이미 알고 있어요.
  const isStoredVoucherYearLoading = clientId !== null && !initialClientSelected && isClientsLoading;

  useEffect(() => {
    const editedDate = editedServiceDateRef.current;
    const serviceDateEdited = editedDate !== null && editedDate.value === (
      editedDate.field === "startDate" ? startDate : endDate
    );
    if (voucherYearPickedRef.current) {
      if (serviceDateEdited) editedServiceDateRef.current = null;
      return;
    }

    // 연도 목록이나 고객 목록을 불러오는 중에 계산한 자동 연도로는 아무것도 정하지 않고, 입력한 날짜도 기억해 둬요.
    if (!isVoucherYearsLoading && !isStoredVoucherYearLoading) {
      if (automaticVoucherYear !== voucherYear) {
        if (voucherRepriceFromYear === automaticVoucherYear) {
          // 계약 기간이 원래 가격 연도로 돌아왔어요. 화면의 금액도 그 연도 값이에요.
          setVoucherRepriceFromYear(null);
        } else if (
          voucherRepriceFromYear === null
          && !voucherAmountsEditedRef.current
          && (!voucherAmountsFromClientRef.current || serviceDateEdited)
          && voucherType && voucherDuration && fullPrice && grant && actualPrice
        ) {
          // 화면 연도의 요금표를 받아야 비교할 수 있어요. 그때까지 연도를 바꾸지 않아요.
          if (isVoucherPriceInfosLoading || isVoucherPriceInfosPending) return;
          const previousRow = voucherPriceInfos.find((row) => row.duration === voucherDuration);
          if (previousRow
            && pricesMatch(fullPrice, previousRow.fullPrice)
            && pricesMatch(grant, previousRow.grant)
            && pricesMatch(actualPrice, previousRow.actualPrice)) {
            setVoucherRepriceFromYear(voucherYear);
          }
        }
        if (serviceDateEdited) editedServiceDateRef.current = null;
        setVoucherYear(automaticVoucherYear);
        return;
      }
      if (serviceDateEdited) editedServiceDateRef.current = null;
    }

    if (voucherRepriceFromYear === null || isVoucherPriceInfosLoading || isVoucherPriceInfosPending) return;
    // 금액을 비우고 채우기를 기다려요. 새 연도 행이 있으면 바로 채우고, 조회가 실패했으면 행을 받는 대로 채워요.
    startAmountFill();
    setVoucherRepriceFromYear(null);
  }, [
    startDate, endDate, automaticVoucherYear, voucherYear, voucherRepriceFromYear, isVoucherYearsLoading,
    isStoredVoucherYearLoading,
    voucherPriceInfos, isVoucherPriceInfosLoading, isVoucherPriceInfosPending,
    voucherType, voucherDuration, fullPrice, grant, actualPrice,
    setVoucherYear, startAmountFill, setVoucherRepriceFromYear,
  ]);
  // 고객 목록을 기다리거나 자동 연도가 화면 연도와 다른 동안은 연도와 금액이 정해지지 않아 제출하지 않아요.
  const isVoucherYearUndecided = !voucherYearPickedRef.current
    && (isStoredVoucherYearLoading || automaticVoucherYear !== voucherYear);

  // 저장된 금액이 없는 고객은 화면 연도의 요금표 행을 받으면 그 금액을 채워요.
  useEffect(() => {
    if (!amountFillPending || isVoucherYearUndecided) return;
    // 조회 중이거나 실패했거나 행이 없으면 아직 채우지 않고 기다려요.
    const row = voucherPriceInfos.find((price) => price.duration === voucherDuration);
    if (!row) return;
    voucherAmountsFromClientRef.current = false;
    setFullPrice(row.fullPrice?.toString() ?? "");
    setGrant(row.grant?.toString() ?? "");
    setActualPrice(row.actualPrice?.toString() ?? "");
  }, [amountFillPending, isVoucherYearUndecided, voucherPriceInfos, voucherDuration, setFullPrice, setGrant, setActualPrice]);

  const { data: employees } = useEmployees();
  const createClientMutation = useCreateClient();
  const deleteClientMutation = useDeleteClient();
  const updateClientMutation = useUpdateClient();
  const enqueueCreationMutation = useEnqueueEformsignDocumentCreation();
  const stepLabels = t(locale, "contract-msg.pagination-steps") as unknown as string[];

  const handleVoucherYearChange = (value: number) => {
    voucherYearPickedRef.current = true;
    voucherAmountsEditedRef.current = false;
    voucherAmountsFromClientRef.current = false;
    setVoucherRepriceFromYear(null);
    setVoucherYear(value);
    setVoucherType("");
    setVoucherDuration("");
    setFullPrice("");
    setGrant("");
    setActualPrice("");
  };

  const handleVoucherTypeChange = (value: string) => {
    voucherAmountsEditedRef.current = false;
    voucherAmountsFromClientRef.current = false;
    setVoucherRepriceFromYear(null);
    setVoucherType(value);
    setVoucherDuration("");
    setFullPrice("");
    setGrant("");
    setActualPrice("");
  };

  const handleDurationChange = (duration: string) => {
    const selectedVoucher = voucherPriceInfos.find((v) => v.duration === duration);
    if (selectedVoucher) {
      voucherAmountsEditedRef.current = false;
      voucherAmountsFromClientRef.current = false;
      setVoucherRepriceFromYear(null);
      setVoucherDuration(duration);
      setFullPrice(selectedVoucher.fullPrice?.toString() ?? "");
      setGrant(selectedVoucher.grant?.toString() ?? "");
      setActualPrice(selectedVoucher.actualPrice?.toString() ?? "");
    }
  };

  const handleVoucherAmountChange = (setAmount: (amount: string) => void, value: string) => {
    if (voucherRepriceFromYearRef.current !== null) return;
    voucherAmountsEditedRef.current = true;
    setAmount(parsePrice(value));
  };

  const resetVoucherYearSelection = () => {
    voucherYearPickedRef.current = false;
    voucherAmountsEditedRef.current = false;
    voucherAmountsFromClientRef.current = false;
    editedServiceDateRef.current = null;
    setVoucherRepriceFromYear(null);
  };

  const resetCreationSession = () => {
    resetVoucherYearSelection();
    paymentDateTouchedRef.current = false;
    setPaymentDateInput("");
    setIsSubmitting(false);
    setSubmitError(null);
    creationRequestRef.current = null;
    hadUncertainEnqueueRef.current = false;
    setCreationProgress(INITIAL_CREATION_PROGRESS);
    contractOnlyChoiceRef.current = null;
    resetFieldStates();
    setAttemptedSteps([]);
    pendingFocusRef.current = null;
  };

  const handleCancel = () => {
    discardDraft();
    setDueDateInput("");
    resetCreationSession();
    setActiveStep(0);
    onSessionStateChange?.(false);
    if (onClose) onClose();
    else router.push("/contracts");
  };

  const handleStartNewContractCreation = () => {
    discardDraft();
    setDueDateInput("");
    resetCreationSession();
    setActiveStep(0);
    onSessionStateChange?.(false);
  };

  // 고객에게 저장된 제공인력을 채워요. 목록에 없는 사람은 비워 둬요.
  const fillStoredEmployees = useCallback((client: Client, list: Employee[]) => {
    if (client.primaryEmployee) {
      const primaryEmp = list.find((e) => e.id === client.primaryEmployee?.id);
      if (primaryEmp) {
        setEmployeeSelection(primaryEmp.id, primaryEmp.name, primaryEmp.phone);
        setIsEmployeeManualEntry(false);
      }
    }

    if (client.secondaryEmployee) {
      const secondaryEmp = list.find((e) => e.id === client.secondaryEmployee?.id);
      if (secondaryEmp) {
        setShowEmployee2(true);
        setEmployee2Selection(secondaryEmp.id, secondaryEmp.name, secondaryEmp.phone);
        setIsEmployee2ManualEntry(false);
      }
    }
  }, [
    setEmployeeSelection, setIsEmployeeManualEntry, setShowEmployee2, setEmployee2Selection, setIsEmployee2ManualEntry,
  ]);

  const handleClientSelect = (selectedClientId: number | null, client: Client | null) => {
    resetVoucherYearSelection();
    contractOnlyChoiceRef.current = null;
    // 다른 고객의 값으로 바뀌므로 이전 입력 이력과 메시지는 비워요.
    resetFieldStates();
    setAttemptedSteps([]);
    const nextBaseline = selectedClientId !== null && client ? buildLoadedClientBaseline(client) : null;
    loadedClientBaselineRef.current = nextBaseline;
    keptEndDateInputsRef.current = null;
    setRegisteredBaseline(nextBaseline);
    // 다른 고객을 고르거나 선택을 해제하면 새 초안이에요. 이전 초안의 실패 안내는 남기지 않아요.
    if (useFormStore.getState().clientId !== selectedClientId) {
      startNewDraft();
      setSubmitError(null);
      setCalendarRefreshFailed(false);
      hadUncertainEnqueueRef.current = false;
      pendingFocusRef.current = null;
    }
    setClientId(selectedClientId);
    // 직원이 고른 고객은, 이 폼이 등록했던 고객이어도 이제부터 고른 고객이에요.
    setRegisteredClientId(null);
    if (selectedClientId !== clientId || !paymentDateTouchedRef.current) {
      paymentDateTouchedRef.current = false;
      const isInitialClient = Boolean(client && initialClient?.id === selectedClientId);
      const nextPaymentDate = (isInitialClient ? initialPaymentDate : undefined)
        || client?.copaymentReceivedDate
        || (isInitialClient ? "" : toIsoDateOnly(client?.startDate ?? ""));
      setPaymentDate(nextPaymentDate);
      setPaymentDateInput(nextPaymentDate);
    }
    resetEmployeeFields();
    resetEmployee2Fields();
    // 지역은 계약서 템플릿도 정해요. 지역이 없는 고객에게 앞 고객에게서 온 지역은 넘기지 않고, 직원이 고른 지역은 남겨요.
    if (client?.areaId) setClientArea(client.areaId);
    else if (useFormStore.getState().isAreaFromClient) setArea("");

    if (client) {
      voucherAmountsFromClientRef.current = true;
      setName(client.name);
      setPhone(client.phone || "");
      setBirthday(normalizeBirthdayIsoDate(client.birthday) ?? client.birthday ?? "");
      setAddress(client.address || "");
      setDueDate(client.dueDate || "");
      setDueDateInput(toIsoDateOnly(client.dueDate || ""));
      setBirthDate(client.birthDate || "");
      setBirthDateInput(toIsoDateOnly(client.birthDate || ""));

      setVoucherType(client.type ?? "");
      setVoucherDuration(client.duration ? client.duration.toString() : "");
      setFullPrice(client.fullPrice ?? "");
      setGrant(client.grant ?? "");
      setActualPrice(client.actualPrice ?? "");
      // 저장된 금액이 하나도 없으면 유형·기간의 요금표 금액으로 채워요.
      if ([client.fullPrice, client.grant, client.actualPrice].every((amount) => !amount?.trim())) {
        startAmountFill();
      }
      const clientStartDate = toIsoDateOnly(client.startDate ?? "");
      const clientEndDate = toIsoDateOnly(client.endDate ?? "");
      setStartDate(clientStartDate);
      setStartDateInput(clientStartDate);
      setEndDate(clientEndDate);
      setEndDateInput(clientEndDate);
      setVoucherYear(client.voucherIssuanceYear ?? resolveVoucherLookupYear({
        startDate: clientStartDate,
        endDate: clientEndDate,
        availableYears: voucherYears,
      }));
      if (clientEndDate || !client.duration) {
        keptEndDateInputsRef.current = {
          startDate: clientStartDate,
          voucherDuration: useFormStore.getState().voucherDuration,
        };
        useFormStore.getState().markEndDateKept();
      }
      setClientSelectionRevision((revision) => revision + 1);

      if (employees) fillStoredEmployees(client, employees);
      else pendingEmployeeFillRef.current = { client, draftToken: useFormStore.getState().draftToken };
    } else {
      setName("");
      setPhone("");
      setBirthday("");
      setAddress("");
      setDueDate("");
      setDueDateInput("");
      setBirthDate("");
      setBirthDateInput("");
      setVoucherType("");
      setVoucherDuration("");
      setFullPrice("");
      setGrant("");
      setActualPrice("");
      setStartDate("");
      setEndDate("");
      resetEmployeeFields();
      resetEmployee2Fields();
    }
  };

  // 고객 id가 있는 초안에서 이름을 바꾸면 직접 입력한 고객이에요. 그 고객이 불러온 목록에 없어도 id를 남기지 않아요.
  const handleClientNameInput = (nextName: string) => {
    const draft = useFormStore.getState();
    if (draft.clientId !== null && nextName !== draft.name) handleClientSelect(null, null);
    setName(nextName);
  };

  const initialClientAppliedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!initialClient || initialClientAppliedRef.current === initialClient.id) return;
    initialClientAppliedRef.current = initialClient.id;
    if (initialClient.id === useFormStore.getState().clientId && paymentDateTouchedRef.current) return;

    resetAll();
    setDueDateInput("");
    setBirthDateInput("");
    resetCreationSession();

    handleClientSelect(initialClient.id, initialClient);
  }, [initialClient]);

  useEffect(() => {
    if (paymentDateTouchedRef.current || useFormStore.getState().clientId !== clientId) return;
    const nextPaymentDate = historicalPaymentDate || savedPaymentDate;
    if (!nextPaymentDate) return;
    setPaymentDate(nextPaymentDate);
    setPaymentDateInput(nextPaymentDate);
  }, [clientId, historicalPaymentDate, savedPaymentDate, setPaymentDate]);

  // 목록을 받기 전에 고른 고객의 제공인력은 목록을 받으면 채워요. 그사이 초안을 새로 시작했으면 채우지 않아요.
  useEffect(() => {
    const pending = pendingEmployeeFillRef.current;
    if (!pending || !employees) return;
    pendingEmployeeFillRef.current = null;
    if (pending.draftToken === useFormStore.getState().draftToken) fillStoredEmployees(pending.client, employees);
  }, [employees, fillStoredEmployees]);

  // 직원이 제공인력을 만지면 늦게 온 목록으로 채우지 않아요. 두 번째 제공인력은 토글을 켠 뒤에만 고를 수 있어요.
  const handleEmployeeSelect = (selectedEmployeeId: number | null, employee: Employee | null) => {
    pendingEmployeeFillRef.current = null;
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

  const handleToggleShowEmployee2 = () => {
    pendingEmployeeFillRef.current = null;
    if (showEmployee2) {
      resetEmployee2Fields();
    } else {
      setShowEmployee2(true);
    }
  };

  const markCreationProgressFailed = () => {
    setCreationProgress((current) => ({
      step: current.step ?? "client-started",
      completed: false,
      failed: true,
    }));
  };

  const markStepAttempted = (step: number) => {
    setAttemptedSteps((previous) => (previous.includes(step) ? previous : [...previous, step]));
  };

  // 저장하기 전에 초안이 바뀌어 그만두는 제출이에요. 직원이 직접 버린 게 아니면 실패를 알려요.
  const reportDroppedSubmission = (draftToken: number) => {
    if (isDraftDiscarded(draftToken)) return;
    toast({ variant: "destructive", description: CREATION_FAILED_MESSAGE });
  };

  // 폼에 보일 실패 문장은, 직원이 폼을 떠난 뒤면 아무도 못 봐서 같은 문장을 토스트로 알려요.
  const toastIfFormLeft = (description: string) => {
    if (!isFormMountedRef.current) toast({ variant: "destructive", description });
  };

  const handleContractCreation = async (draftToken: number) => {
    if (isSubmittingRef.current) return;
    const dateProblem = getFirstProblemTarget(CONTRACT_INFO_STEP_INDEX);
    if (dateProblem) {
      requestFieldFocus(dateProblem, CONTRACT_INFO_STEP_INDEX);
      return;
    }
    if (!isAreaTemplateSelectionValid) {
      // 문제는 계약서 선택 필드의 라벨 줄 메시지로 보여줘요.
      markStepAttempted(CONTRACT_CUSTOMER_INFO_STEP_INDEX);
      setActiveStep(CONTRACT_CUSTOMER_INFO_STEP_INDEX);
      return;
    }
    isSubmittingRef.current = true;
    reportSubmissionState(true);
    // 이 실행이 보낸 고객과 초안의 고객이 달라졌는지. store의 draftToken은 다시 연 폼의 제출도 함께 쓰므로 여기서만 기억해요.
    let customerChanged = false;
    // 이 실행이 맡은 고객 id. 이 실행이 고객을 붙이거나 떼면 따라 바뀌어요.
    let runClientId = clientId;
    const isReplaced = (): boolean =>
      customerChanged || isDraftReplaced(draftToken) || draftHoldsOtherClient(runClientId);
    try {
      if (employeeId === null || (showEmployee2 && employee2Id === null)) {
        // 문제는 제공인력 선택 필드의 라벨 줄 메시지로 보여줘요.
        markStepAttempted(1);
        setActiveStep(1);
        return;
      }

      setIsSubmitting(true);
      setSubmitError(null);
      setCreationProgress(INITIAL_CREATION_PROGRESS);

      let autoRegisteredClientId: number | null = null;
      try {
        let finalClientId = clientId;
        const normalizedDueDate = toRealIsoDate(dueDateInput) ?? "";
        const normalizedBirthDate = toRealIsoDate(birthDateInput) ?? "";
        const assignment = {
          primaryEmployeeId: employeeId,
          secondaryEmployeeId: showEmployee2 ? employee2Id : null,
        };
        // 기존 고객을 골랐고 입력값이 저장된 고객 정보와 다르면 어떻게 반영할지 먼저 물어봐요.
        // 자동 등록·새로 만든 고객은 이 확인을 거치지 않아요.
        let loadedBaseline = clientId !== null && loadedClientBaselineRef.current?.id === clientId
          ? loadedClientBaselineRef.current
          : null;
        // 폼을 닫았다 다시 열면 초안에는 고객이 남고 저장값은 없어요. 불러온 목록의 기록으로 다시 만들어요.
        // 이 폼이 새로 등록한 고객은 비교하지 않아요.
        if (!loadedBaseline && selectedClient && selectedClient.id !== useFormStore.getState().registeredClientId) {
          loadedBaseline = buildLoadedClientBaseline(selectedClient);
          loadedClientBaselineRef.current = loadedBaseline;
          setRegisteredBaseline(loadedBaseline);
        }
        const omitPeriodFields = loadedBaseline?.periodLocked === true;
        let clientUpdateMode: "full" | "assignment-only" | "skip" = "full";
        let formDiffSnapshot: ClientDiffSnapshot | null = null;
        if (loadedBaseline && clientId !== null) {
          const formSnapshot = buildClientDiffSnapshotFromForm({
            name,
            phone,
            birthday,
            address,
            dueDate: normalizedDueDate,
            birthDate: normalizedBirthDate,
            areaId: area,
            areaTemplateName: areaTemplates.find((template) => template.areaId === area)?.templateName,
            primaryEmployeeId: assignment.primaryEmployeeId,
            primaryEmployeeName: employeeName,
            secondaryEmployeeId: assignment.secondaryEmployeeId,
            secondaryEmployeeName: employee2Name,
            type: voucherType,
            duration: voucherDuration,
            fullPrice,
            grant,
            actualPrice,
            startDate,
            endDate,
          });
          formDiffSnapshot = formSnapshot;
          const diffRows = diffClientSnapshots(locale, loadedBaseline.snapshot, formSnapshot);
          const formKey = serializeClientDiffSnapshot(formSnapshot);
          const previousChoice = contractOnlyChoiceRef.current;
          let decision: ClientDiffDecision = "update-client";
          if (diffRows.length === 0) {
            clientUpdateMode = "skip";
          } else if (previousChoice?.clientId === clientId && previousChoice.formKey === formKey) {
            decision = "contract-only";
          } else {
            // 떠난 폼은 물을 수 없어요. 답을 정하지 않고 거절한 것처럼 끝내요.
            if (!isFormMountedRef.current) {
              toastIfFormLeft(CREATION_FAILED_MESSAGE);
              setActiveStep(CONTRACT_INFO_STEP_INDEX);
              return;
            }
            decision = await requestClientDiffDecision({
              rows: diffRows,
              showPeriodLockedNote: omitPeriodFields && diffRows.some((row) => CLIENT_PERIOD_DIFF_KEYS.has(row.key)),
            });
            // 아직 아무것도 저장하지 않았어요. 초안이 바뀌었으면 여기서 그만둬요.
            if (isReplaced()) {
              if (decision !== "cancel") reportDroppedSubmission(draftToken);
              return;
            }
            if (decision === "cancel") {
              setActiveStep(CONTRACT_INFO_STEP_INDEX);
              return;
            }
          }
          if (decision === "contract-only") {
            contractOnlyChoiceRef.current = { clientId, formKey };
            // 저장된 고객에 주 담당 인력이 없으면 배정만은 저장해요.
            clientUpdateMode = loadedBaseline.snapshot.primaryEmployeeId.value === null
              && assignment.primaryEmployeeId !== null
              ? "assignment-only"
              : "skip";
          }
        }

        if (!clientId) {
          const autoRegistrationPayload = {
            name,
            phone,
            birthday: birthday || undefined,
            address: address || undefined,
            dueDate: normalizedDueDate || undefined,
            birthDate: normalizedBirthDate || undefined,
            ...assignment,
            type: voucherType || null,
            duration: parseOptionalInteger(voucherDuration),
            fullPrice: fullPrice || null,
            grant: grant || null,
            actualPrice: actualPrice || null,
            startDate: startDate || null,
            endDate: endDate || null,
            careCenter: null,
            voucherClient: hasPositivePrice(grant),
            breastPump: false,
            serviceStatus: isFutureDate(startDate) ? "waiting" as const : null,
            areaId: area || null,
            source: "contract_auto_registration" as const,
          };
          // 등록 요청이 끝났을 때(실패 포함) 초안의 고객이 달라졌으면 이 실행에는 바뀐 초안이에요. 이후 결과는 지금 폼에 반영하지 않아요.
          const registerClient = async (payload: typeof autoRegistrationPayload & { reuseExistingClient?: boolean }) => {
            try {
              return await createClientMutation.mutateAsync(payload);
            } finally {
              if (!draftStillNamesCustomer(payload)) customerChanged = true;
            }
          };
          let newClient;
          let reusedExistingClient = false;
          try {
            newClient = await registerClient(autoRegistrationPayload);
          } catch (error) {
            if (!isAxiosError<{ message?: string; error?: string; clientId?: number; code?: string }>(error) || error.response?.status !== 409) throw error;
            const conflict = error.response.data;
            // 중복 판별은 공개 계약 코드로 하고, 배포 전환 구간에는 레거시
            // clientId 페이로드도 받아든다.
            const isDuplicatePhone = conflict.code === "CLIENT_PHONE_ALREADY_REGISTERED" || Boolean(conflict.clientId);
            // 초안이 바뀌었으면 기존 고객으로 진행할지 물을 수 없어서 등록 실패로 끝내요.
            if (!isDuplicatePhone || isReplaced()) {
              // Locally authored copy — the upstream conflict body is never
              // stringified into the error.
              throw new AuthoredSubmissionError("고객 자동 등록에 실패했어요.");
            }
            if (!isFormMountedRef.current) {
              toastIfFormLeft(CREATION_FAILED_MESSAGE);
              return;
            }
            const shouldReuse = await requestConfirmation("이미 같은 전화번호의 고객이 있습니다. 기존 고객으로 계약을 진행할까요?");
            if (!shouldReuse) return;
            if (isReplaced()) {
              reportDroppedSubmission(draftToken);
              return;
            }
            reusedExistingClient = true;
            newClient = await registerClient({ ...autoRegistrationPayload, reuseExistingClient: true });
          }
          finalClientId = newClient.id;
          if (!reusedExistingClient) autoRegisteredClientId = newClient.id;
          if (!isReplaced()) {
            setClientIdKeepingEndDate(newClient.id);
            runClientId = newClient.id;
            if (!reusedExistingClient) setRegisteredClientId(newClient.id);
            // 다시 쓴 고객은 이미 저장된 고객이라, 다음 제출부터는 고른 고객처럼 저장값과 비교해요.
            if (reusedExistingClient) {
              const reusedBaseline: LoadedClientBaseline = {
                id: newClient.id,
                // 응답에는 담당 인력이 없어서 방금 보낸 배정을 써요.
                snapshot: buildClientDiffSnapshotFromClient({
                  ...newClient,
                  primaryEmployee: { id: employeeId, name: employeeName, phone: employeePhone },
                  secondaryEmployee: assignment.secondaryEmployeeId === null
                    ? null
                    : { id: assignment.secondaryEmployeeId, name: employee2Name, phone: employee2Phone },
                }),
                periodLocked: clients?.find((client) => client.id === newClient.id)?.serviceRecordPeriodLocked === true,
              };
              loadedClientBaselineRef.current = reusedBaseline;
              setRegisteredBaseline(reusedBaseline);
            }
          }
        }
        const shouldUpdatePersistedClient = clientUpdateMode !== "skip" && clientId !== null;
        if (shouldUpdatePersistedClient) {
          if (finalClientId === null) {
            throw new Error("고객 정보를 먼저 선택하거나 등록해 주세요.");
          }
          await updateClientMutation.mutateAsync({
            id: finalClientId,
            dto: clientUpdateMode === "assignment-only"
              ? { ...assignment }
              : {
                ...assignment,
                name,
                phone,
                birthday: birthday || undefined,
                address: address || null,
                dueDate: normalizedDueDate || undefined,
                birthDate: normalizedBirthDate || null,
                type: voucherType || null,
                fullPrice: fullPrice || null,
                grant: grant || null,
                actualPrice: actualPrice || null,
                // 서비스 기록이 확정된 고객은 계약 기간을 계약서에만 반영해요. 키를 빼면 저장된 값이 그대로 남아요.
                ...(omitPeriodFields
                  ? {}
                  : {
                    duration: parseOptionalInteger(voucherDuration),
                    startDate: startDate || null,
                    endDate: endDate || null,
                  }),
                voucherClient: hasPositivePrice(grant),
                areaId: area || null,
              },
          });
          // 저장된 값이 바뀌었으니 다음 비교는 방금 저장한 값을 기준으로 해요.
          if (loadedBaseline && formDiffSnapshot && !isReplaced()) {
            const persistedSnapshot: ClientDiffSnapshot = { ...loadedBaseline.snapshot };
            for (const key of CLIENT_DIFF_KEYS) {
              const isAssignmentKey = key === "primaryEmployeeId" || key === "secondaryEmployeeId";
              if (clientUpdateMode === "assignment-only" && !isAssignmentKey) continue;
              if (omitPeriodFields && CLIENT_PERIOD_DIFF_KEYS.has(key)) continue;
              persistedSnapshot[key] = formDiffSnapshot[key];
            }
            loadedBaseline.snapshot = persistedSnapshot;
            setRegisteredBaseline({ ...loadedBaseline, snapshot: persistedSnapshot });
          }
        }
        if (finalClientId === null) {
          throw new AuthoredSubmissionError("고객 정보를 먼저 선택하거나 등록해 주세요.");
        }
        const start = dayjs(startDate);
        const end = endDate ? dayjs(endDate) : null;
        const contractData: ContractDataDto = {
          customerName: name,
          customerContact: phone,
          customerDOB: birthday,
          customerAddress: address,
          // 발급자 연락처 메타데이터는 유지하며, 계약서 이용자 연락처는 customerContact를 사용합니다.
          issuerPhone: authUser?.phone ?? undefined,
          caretaker1Name: employeeName,
          caretaker1Contact: employeePhone,
          type: voucherType,
          days: voucherDuration,
          area,
          contractDuration: end
            ? `${start.format("YYYY-MM-DD")} ~ ${end.format("YYYY-MM-DD")}`
            : `${start.format("YYYY-MM-DD")} ~`,
          startYear: start.format("YY"),
          startMonth: start.format("MM"),
          startDay: start.format("DD"),
          startDate,
          endYear: end ? end.format("YY") : "",
          endMonth: end ? end.format("MM") : "",
          endDay: end ? end.format("DD") : "",
          endDate,
          paymentYear: paymentDateInput.slice(2, 4),
          paymentMonth: paymentDateInput.slice(5, 7),
          paymentDay: paymentDateInput.slice(8, 10),
          copaymentReceivedDate: paymentDateInput,
          fullPrice,
          grant,
          actualPrice,
        };

        // An accepted job may exist even if its response was lost. Retain the
        // persisted client and request key until acceptance is confirmed.
        autoRegisteredClientId = null;
        const request = {
          clientId: finalClientId,
          contractData,
          ...(supersedeDocumentId ? { supersedeDocumentId } : {}),
        };
        const fingerprint = JSON.stringify(request);
        const previousRequest = creationRequestRef.current;
        const isRetry = previousRequest?.fingerprint === fingerprint;
        const requestKey = isRetry ? previousRequest.key : createHeadlessProgressId();
        creationRequestRef.current = { fingerprint, key: requestKey };
        let accepted;
        try {
          accepted = await enqueueCreationMutation.mutateAsync({ ...request, requestKey });
        } catch (error) {
          // An earlier uncertain enqueue remains unsafe even if a later request is rejected.
          const status = isAxiosError(error) ? error.response?.status : undefined;
          const wasRejected = status !== undefined && ((status >= 400 && status < 500) || status === 503);
          // 바뀐 초안의 불확실한 전송은 지금 초안의 다음 실패 안내로 이어지지 않아요.
          if (!wasRejected && !isReplaced()) hadUncertainEnqueueRef.current = true;
          if (!wasRejected || hadUncertainEnqueueRef.current) {
            throw new AuthoredSubmissionError("전송 여부를 확인하지 못했어요. 처리중 목록에서 이 고객의 작업을 확인해 주세요.");
          }
          throw error;
        }
        if (!isReplaced()) {
          creationRequestRef.current = null;
          hadUncertainEnqueueRef.current = false;
        }
        if (accepted.status === "failed" || accepted.status === "requires_attention") {
          throw new AuthoredSubmissionError("전자문서 작업을 완료하지 못했어요. 처리중 목록에서 확인해 주세요.");
        }
        if (accepted.existing && !isRetry && ["queued", "processing", "reconciling"].includes(accepted.status)) {
          throw new AuthoredSubmissionError("이 고객의 전자문서 작업이 이미 진행 중이에요. 처리중 목록에서 확인해 주세요.");
        }
        toast({ description: supersedeDocumentId ? "계약서 재발행을 시작했어요" : "전자문서 생성을 시작했어요" });
        if (isReplaced()) return;
        handleVoucherTypeChange("");
        if (onSuccess) onSuccess();
        else onClose?.();
      } catch (error) {
        // Locally authored copy keeps its message; otherwise the registered
        // problem message (verified) or the generic fallback is rendered —
        // upstream internals are never surfaced.
        const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
        const creationFailureCopy = error instanceof AuthoredSubmissionError
          ? error.message
          : normalized.verified ? normalized.message : CREATION_FAILED_MESSAGE;
        const remainingClientCopy = `${creationFailureCopy} 방금 자동 등록된 고객이 남아 있어요.`;
        console.error("Error creating contract:", summarizeErrorForLog(error));
        // 초안이 바뀐 뒤의 실패는 지금 폼에 표시하지 않고 토스트로만 알려요.
        if (isReplaced()) {
          toast({
            variant: "destructive",
            description: autoRegisteredClientId ? remainingClientCopy : creationFailureCopy,
          });
          return;
        }
        toastIfFormLeft(autoRegisteredClientId ? remainingClientCopy : creationFailureCopy);
        // 떠난 폼은 삭제할지 물을 수 없어요. 고객이 남아 있다는 것은 위 토스트가 알려요.
        if (autoRegisteredClientId && isFormMountedRef.current) {
          setSubmitError(remainingClientCopy);
          if (await requestConfirmation("방금 자동 등록된 고객이 남아 있습니다. 고객을 삭제할까요?")) {
            try {
              await deleteClientMutation.mutateAsync(autoRegisteredClientId);
              if (!isReplaced()) {
                setClientIdKeepingEndDate(null);
                runClientId = null;
              }
            } catch (deleteError) {
              if (isAxiosError(deleteError)) {
                const normalizedDelete = normalizeApiError(deleteError, { locale: "ko-KR", operation: "mutation" });
                const deleteFailureCopy = normalizedDelete.verified ? normalizedDelete.message : "고객 삭제에 실패했어요.";
                if (isReplaced()) toast({ variant: "destructive", description: deleteFailureCopy });
                else {
                  setSubmitError(deleteFailureCopy);
                  toastIfFormLeft(deleteFailureCopy);
                }
              }
            }
          }
          if (isReplaced()) return;
        }
        setActiveStep(CONTRACT_INFO_STEP_INDEX);
        markCreationProgressFailed();
        if (!autoRegisteredClientId) {
          setSubmitError(creationFailureCopy);
        }
      } finally {
        setIsSubmitting(false);
      }
    } finally {
      isSubmittingRef.current = false;
      reportSubmissionState(false);
    }
  };

  const isStep1Valid = Boolean(name.trim() && phone.trim() && isAreaTemplateSelectionValid);
  const isEmployee1Valid = employeeId !== null;
  const isEmployee2Valid = !showEmployee2 || employee2Id !== null;
  const isStep2Valid = isEmployee1Valid && isEmployee2Valid;
  const isStep3Valid = Boolean(voucherType && voucherDuration && fullPrice && grant && actualPrice);
  // 날짜·연락처 형식 문제는 다음/제출을 막는 대신 눌렀을 때 해당 필드에 메시지를 보여주고 그 필드로 이동해요.
  // endDate는 이용자 서명 후 직원이 Step 3에서 사후 입력하므로 발급 시점에는 옵셔널.
  const isCurrentStepValid = [isStep1Valid, isStep2Valid, isStep3Valid, true][activeStep] ?? true;
  const requiredFieldProgressText = `필수 항목 11개 중 ${
    [
      Boolean(name.trim()),
      Boolean(phone.trim()),
      Boolean(area),
      isEmployee1Valid,
      Boolean(voucherType),
      Boolean(voucherDuration),
      Boolean(fullPrice),
      Boolean(grant),
      Boolean(actualPrice),
      Boolean(startDate),
      Boolean(paymentDate),
    ].filter(Boolean).length
  }개 입력됨`;
  const canSelectVoucherDuration = Boolean(voucherType && voucherPriceInfos.length > 0);
  const hasVoucherPricingSelection = Boolean(voucherType && voucherDuration);
  const canEditVoucherAmounts = hasVoucherPricingSelection && voucherRepriceFromYear === null;
  const voucherDurationOptions = voucherPriceInfos.map((price) => ({
    value: String(price.duration),
    label: `${price.duration}일`,
  }));
  if (voucherDuration && !voucherDurationOptions.some(({ value }) => value === voucherDuration)) {
    voucherDurationOptions.push({ value: voucherDuration, label: `${voucherDuration}일` });
  }

  // 기존 고객을 골라 저장값이 있을 때만 필드별 힌트와 저장값 placeholder를 보여줘요. 새 고객·자동 등록 고객·고객 미선택이면 없어요.
  const registeredSnapshot = clientId !== null && registeredBaseline?.id === clientId
    ? registeredBaseline.snapshot
    : null;
  // 제출 시 확인창과 같은 비교(diffClientSnapshots)를 쓰되, 저장값이 비어 있는 항목(채워 넣는 것)과
  // 지금 비어 있는 항목(저장값은 placeholder로 보여줘요)은 제외해요.
  const registeredFormSnapshot = registeredSnapshot
    ? buildClientDiffSnapshotFromForm({
      name,
      phone,
      birthday,
      address,
      dueDate: toRealIsoDate(dueDateInput) ?? "",
      birthDate: toRealIsoDate(birthDateInput) ?? "",
      areaId: area,
      areaTemplateName: areaTemplates.find((template) => template.areaId === area)?.templateName,
      primaryEmployeeId: employeeId,
      primaryEmployeeName: employeeName,
      secondaryEmployeeId: showEmployee2 ? employee2Id : null,
      secondaryEmployeeName: employee2Name,
      type: voucherType,
      duration: voucherDuration,
      fullPrice,
      grant,
      actualPrice,
      startDate,
      endDate,
    })
    : null;
  const registeredDiffKeys = registeredSnapshot && registeredFormSnapshot
    ? new Set(
      diffClientSnapshots(locale, registeredSnapshot, registeredFormSnapshot)
        .map((row) => row.key)
        .filter((key) => registeredSnapshot[key].value !== null && registeredFormSnapshot[key].value !== null),
    )
    : NO_REGISTERED_DIFF_KEYS;
  const registeredDiffHint = (key: ClientDiffKey): ReactNode =>
    registeredDiffKeys.has(key) ? <RegisteredValueDiffHint diffKey={key} /> : null;
  const registeredDiffDescribedBy = (key: ClientDiffKey): string | undefined =>
    registeredDiffKeys.has(key) ? getRegisteredValueDiffHintId(key) : undefined;
  // 라벨 줄 오른쪽 한 줄 자리: 오류 > 진행 상태 > 등록값 다름 힌트 순으로 하나만 보여줘요.
  // 비어 있는 필수 항목은 그 단계에서 계속하기/제출을 눌러 본 뒤에 오류로 알려줘요.
  const getRequiredMessage = (step: number, missing: boolean, text: string): FieldMessageView | null =>
    missing && attemptedSteps.includes(step) ? { tone: "error", text } : null;
  const renderFieldSlot = (
    message: FieldMessageView | null,
    id: string,
    diffKey: ClientDiffKey | null,
    dataComponent: string,
  ): ReactNode => message ? (
    <FieldMessageText id={id} tone={message.tone} data-component={dataComponent}>
      {message.text}
    </FieldMessageText>
  ) : diffKey ? registeredDiffHint(diffKey) : null;
  const getSlotDescribedBy = (
    message: FieldMessageView | null,
    id: string,
    diffKey: ClientDiffKey | null,
  ): string | undefined => message ? id : diffKey ? registeredDiffDescribedBy(diffKey) : undefined;

  const areaTemplateMessage: FieldMessageView | null = isAreaTemplatesError
    ? { tone: "error", text: AREA_TEMPLATES_ERROR_MESSAGE }
    : isAreaTemplatesEmpty
      ? { tone: "error", text: AREA_TEMPLATES_EMPTY_MESSAGE }
      : isAreaTemplatesLoading
        ? { tone: "hint", text: AREA_TEMPLATES_LOADING_MESSAGE }
        : area && !isAreaTemplateSelectionValid
          ? { tone: "error", text: AREA_TEMPLATE_SELECTION_INVALID_MESSAGE }
          : getRequiredMessage(CONTRACT_CUSTOMER_INFO_STEP_INDEX, !area, AREA_TEMPLATE_REQUIRED_MESSAGE);
  const areaTemplateSlot: ReactNode = areaTemplateMessage ? (
    <>
      <FieldMessageText
        id={AREA_TEMPLATE_MESSAGE_ID}
        tone={areaTemplateMessage.tone}
        data-component={`desktop_contracts_creation_doc-type-field_status_${isAreaTemplatesError ? "error" : isAreaTemplatesEmpty ? "empty" : isAreaTemplatesLoading ? "loading" : "message"}`}
      >
        {isAreaTemplatesLoading && !isAreaTemplatesError ? (
          <LoadingState inline label={AREA_TEMPLATES_LOADING_MESSAGE} data-component="desktop_contracts_creation_doc-type-field_status_loading_indicator" size="sm" />
        ) : areaTemplateMessage.text}
      </FieldMessageText>
      {isAreaTemplatesError ? (
        <Button
          loading={isAreaTemplatesFetching}
          loadingLabel="재시도 중"
          type="button"
          variant="link"
          size="sm"
          data-component="desktop_contracts_creation_doc-type-field_status_error_retry"
          className="ml-2 h-auto shrink-0 p-0 text-[calc(12px*var(--glint-ui-scale,1))]"
          onClick={() => void refetchAreaTemplates()}
          disabled={isAreaTemplatesFetching}
        >
          다시 시도
        </Button>
      ) : null}
    </>
  ) : registeredDiffHint("areaId");
  const clientNameMessage = getRequiredMessage(CONTRACT_CUSTOMER_INFO_STEP_INDEX, !name.trim(), CLIENT_NAME_REQUIRED_MESSAGE);
  const employeeMessage = getRequiredMessage(1, employeeId === null, EMPLOYEE_REQUIRED_MESSAGE);
  const employee2Message = getRequiredMessage(1, showEmployee2 && employee2Id === null, EMPLOYEE_REQUIRED_MESSAGE);
  const voucherTypeMessage = getRequiredMessage(2, !voucherType, VOUCHER_TYPE_REQUIRED_MESSAGE);
  // 고른 유형의 요금표를 받지 못하면 누를 수 없는 버튼만 남으므로, 누르지 않아도 이유를 보여줘요.
  const priceLoadFailedMessage: FieldMessageView | null =
    voucherType && isVoucherPriceInfosError && voucherPriceInfos.length === 0
      ? { tone: "error", text: t(locale, PRICE_LOAD_FAILED_MESSAGE_KEY) }
      : null;
  const voucherDurationMessage = priceLoadFailedMessage
    ?? getRequiredMessage(2, !voucherDuration, VOUCHER_DURATION_REQUIRED_MESSAGE);
  const fullPriceMessage = getRequiredMessage(2, hasVoucherPricingSelection && !fullPrice, PRICE_REQUIRED_MESSAGE);
  const grantMessage = getRequiredMessage(2, hasVoucherPricingSelection && !grant, PRICE_REQUIRED_MESSAGE);
  const actualPriceMessage = getRequiredMessage(2, hasVoucherPricingSelection && !actualPrice, PRICE_REQUIRED_MESSAGE);

  // 저장값이 있으면 입력칸을 비워도 저장값이 보이도록 placeholder로 써요. 없으면 기본 placeholder를 그대로 둬요.
  const registeredPlaceholder = (
    key: ClientDiffKey,
    fallback: string,
    format: (value: string) => string = (value) => value,
  ): string => {
    const stored = registeredSnapshot?.[key].value;
    return stored ? format(stored) : fallback;
  };

  const contractFieldValues: Record<ContractInputField, string> = {
    birthday,
    dueDate: dueDateInput,
    birthDate: birthDateInput,
    startDate: startDateInput,
    endDate: endDateInput,
    paymentDate: paymentDateInput,
  };
  // 필드가 속한 단계에서 계속하기/제출을 눌러 봤으면 모든 문제 필드가 메시지를 보여줘요.
  // settled는 "필드를 떠나고 제출까지 눌렀다면"의 판정이에요. 제출 시 첫 문제 필드를 찾는 데 써요.
  const resolveContractField = (field: ContractInputField, settled = false): FieldMessageView | null => {
    const state = fields.stateOf(field, contractFieldValues[field]);
    return resolveContractFieldMessage({
      locale,
      field,
      state: settled ? { ...state, focused: false } : state,
      submitted: settled || attemptedSteps.includes(CONTRACT_INPUT_FIELD_CONFIG[field].step),
      startDate: startDateInput,
    });
  };
  const contractFieldMessages = Object.fromEntries(
    CONTRACT_INPUT_FIELDS.map((field) => [field, resolveContractField(field)]),
  ) as Record<ContractInputField, FieldMessageView | null>;
  const getContractFieldMessageId = (field: ContractInputField) => `${CONTRACT_INPUT_FIELD_CONFIG[field].inputId}-message`;
  // 라벨 줄 오른쪽 자리에는 검증 메시지(빨강/회색) > 등록값 다름 힌트(초록) 중 하나만 보여줘요.
  // formNotice는 이 입력값의 문제가 아니어서 입력칸을 오류로 표시하지 않고, 필드 메시지가 없을 때만 자리를 써요.
  const getContractFieldSlotProps = (
    field: ContractInputField,
    diffKey: ClientDiffKey | null,
    dataComponent: string,
    formNotice: FieldMessageView | null = null,
  ) => {
    const fieldMessage = contractFieldMessages[field];
    const message = fieldMessage ?? formNotice;
    return {
      slot: message ? (
        <FieldMessageText
          id={getContractFieldMessageId(field)}
          tone={message.tone}
          data-component={`${dataComponent}_helper`}
        >
          {message.text}
        </FieldMessageText>
      ) : diffKey ? registeredDiffHint(diffKey) : null,
      inputProps: {
        id: CONTRACT_INPUT_FIELD_CONFIG[field].inputId,
        error: fieldMessage?.tone === "error",
        "aria-invalid": fieldMessage?.tone === "error" ? true : undefined,
        "aria-describedby": message
          ? getContractFieldMessageId(field)
          : diffKey ? registeredDiffDescribedBy(diffKey) : undefined,
        ...fields.focusProps(field, contractFieldValues[field]),
      },
    };
  };
  const birthdaySlot = getContractFieldSlotProps("birthday", "birthday", "desktop_contracts_creation_client-birthday-input");
  const dueDateSlot = getContractFieldSlotProps("dueDate", "dueDate", "desktop_contracts_creation_client-due-date-input");
  const birthDateSlot = getContractFieldSlotProps("birthDate", "birthDate", "desktop_contracts_creation_client-birth-date-input");
  // 단계가 하나씩만 보이므로, 요금표를 받지 못해 금액이 빈 경우는 계약 정보 단계의 시작일 자리에도 알려줘요.
  const startDateSlot = getContractFieldSlotProps(
    "startDate",
    "startDate",
    "desktop_contracts_creation_form_start-date-input",
    !fullPrice || !grant || !actualPrice ? priceLoadFailedMessage : null,
  );
  const endDateSlot = getContractFieldSlotProps("endDate", "endDate", "desktop_contracts_creation_form_end-date-input");
  const paymentDateSlot = getContractFieldSlotProps("paymentDate", null, "desktop_contracts_creation_form_payment-date-input");

  // 단계의 첫 문제 필드. 연락처는 ContactInput 안에서 검증하므로 여기서는 같은 규칙으로 판정만 해요.
  const getFirstProblemTarget = (step: number): ContractFocusTarget | null => {
    if (step === CONTRACT_CUSTOMER_INFO_STEP_INDEX && hasContractPhoneProblem(phone, registeredSnapshot?.phone.value)) return "phone";
    return CONTRACT_INPUT_FIELDS_BY_STEP[step]?.find((field) => resolveContractField(field, true)?.tone === "error") ?? null;
  };

  const focusContractTarget = (target: ContractFocusTarget): boolean => {
    const element = target === "phone"
      ? document.querySelector<HTMLInputElement>('[data-component="desktop_messages_form_contact-input"] input')
      : document.getElementById(CONTRACT_INPUT_FIELD_CONFIG[target].inputId);
    if (!element) return false;
    element.scrollIntoView?.({ block: "center" });
    element.focus();
    return true;
  };

  // 해당 단계의 모든 문제 필드가 메시지를 보여주게 하고, 첫 문제 필드로 스크롤·포커스해요. 다른 단계면 그 단계로 이동한 뒤 포커스해요.
  const requestFieldFocus = (target: ContractFocusTarget, step: number) => {
    setAttemptedSteps((previous) => (previous.includes(step) ? previous : [...previous, step]));
    if (activeStep !== step) {
      pendingFocusRef.current = { target, step };
      setActiveStep(step);
      return;
    }
    if (!focusContractTarget(target)) pendingFocusRef.current = { target, step };
  };

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || activeStep !== pending.step) return;
    if (focusContractTarget(pending.target)) pendingFocusRef.current = null;
  });

  const handleStepChange = (nextStep: number) => {
    if (nextStep > activeStep) {
      const problemTarget = getFirstProblemTarget(activeStep);
      if (problemTarget) {
        requestFieldFocus(problemTarget, activeStep);
        return;
      }
      if (isStepIncomplete(activeStep)) {
        markStepAttempted(activeStep);
        return;
      }
    }
    setSubmitError(null);
    setActiveStep(nextStep);
  };

  // 비어 있는 필수 항목은 각 필드의 라벨 줄 메시지로 보여줘요. 계약 날짜 문제도 같아요.
  const isStepIncomplete = (step: number): boolean =>
    (step === 0 && !isStep1Valid)
    || (step === 1 && !isStep2Valid)
    || (step === 2 && !isStep3Valid);

  const handleWizardComplete = async () => {
    if (isSubmittingRef.current || !isCalendarReady || isEndDateUnsupported || voucherRepriceFromYear !== null || isVoucherYearUndecided) return;
    const problemTarget = getFirstProblemTarget(CONTRACT_INFO_STEP_INDEX);
    if (problemTarget) {
      requestFieldFocus(problemTarget, CONTRACT_INFO_STEP_INDEX);
      return;
    }
    if (isStepIncomplete(CONTRACT_INFO_STEP_INDEX)) {
      markStepAttempted(CONTRACT_INFO_STEP_INDEX);
      return;
    }
    isSubmittingRef.current = true;
    reportSubmissionState(true);
    const draftToken = useFormStore.getState().draftToken;
    try {
      const fresh = await refreshForSave();
      // 달력을 확인하는 동안 초안이 바뀌었으면 아무것도 저장하거나 보내지 않아요.
      // 고객 id가 달라진 초안과, 이름·연락처가 달라진 새 고객 초안도 다른 초안이에요.
      if (
        isDraftReplaced(draftToken)
        || draftHoldsOtherClient(clientId)
        || (clientId === null && !draftStillNamesCustomer({ name, phone }))
      ) {
        reportDroppedSubmission(draftToken);
        return;
      }
      setCalendarRefreshFailed(!fresh.ok);
      if (!fresh.ok) {
        toastIfFormLeft(CALENDAR_LOAD_FAILED_NOTICE_TEXT);
        return;
      }
      let recalculated = false;
      if (!keptEndDateInputsRef.current && (autoEndDateOwnedRef.current || pendingAutoEndDateRef.current)) {
        try {
          const next = fresh.calendar.calcEndDateBusinessDays(startDate, parseInt(voucherDuration, 10));
          recalculated = next !== endDate;
          if (recalculated) setEndDate(next);
          setIsEndDateUnsupported(false);
        } catch {
          setEndDate("");
          setIsEndDateUnsupported(true);
          toastIfFormLeft(UNSUPPORTED_YEAR_NOTICE_TEXT);
          return;
        }
      }
      if (fresh.changed || recalculated) {
        const calendarChangedCopy = t(locale, "common.calendar-changed-before-save");
        setSubmitError(calendarChangedCopy);
        toastIfFormLeft(calendarChangedCopy);
        return;
      }
    } finally {
      isSubmittingRef.current = false;
      reportSubmissionState(false);
    }
    setActiveStep(CONTRACT_CREATION_PROCESSING_STEP_INDEX);
    void handleContractCreation(draftToken);
  };

  const handleRetryContractCreation = () => {
    setActiveStep(CONTRACT_CREATION_PROCESSING_STEP_INDEX);
    void handleContractCreation(useFormStore.getState().draftToken);
  };

  const wizardSteps: WizardStep[] = [
    {
      label: stepLabels[0] ?? "이용자 정보",
      content: (
        <div className={PANEL_GRID_CLASS_NAME}>
          <ContractClientSelector
            value={clientId}
            onChange={handleClientSelect}
            label="산모님 성함"
            placeholder="새로 입력 또는 기존 고객 선택"
            manualValue={name}
            onManualValueChange={handleClientNameInput}
            disabled={Boolean(initialClient)}
            required
            labelMessage={clientNameMessage}
          />

          <ContactInput
            phone={phone}
            setPhone={setPhone}
            label={t(locale, "contract-msg.phone-label")}
            placeholder={registeredPlaceholder("phone", t(locale, "contract-msg.phone-placeholder"), formatKoreanPhoneNumber)}
            labelTrailing={registeredDiffHint("phone")}
            labelTrailingId={getRegisteredValueDiffHintId("phone")}
            required
            acceptedPhone={registeredSnapshot?.phone.value}
            submitted={attemptedSteps.includes(CONTRACT_CUSTOMER_INFO_STEP_INDEX)}
          />
          <TitleTextInputMolecule
            label={t(locale, "contract-msg.birthday-label")}
            value={birthday}
            onValueChange={(value) => {
              const nextBirthday = formatBirthdayInput(value);
              fields.onChange("birthday", birthday, nextBirthday);
              setBirthday(nextBirthday);
            }}
            placeholder={registeredPlaceholder("birthday", CONTRACT_INPUT_FIELD_CONFIG.birthday.placeholder)}
            inputMode="numeric"
            maxLength={10}
            {...birthdaySlot.inputProps}
            labelTrailing={birthdaySlot.slot}
            labelRowClassName={FIELD_MESSAGE_LABEL_ROW_CLASS_NAME}
            labelTrailingClassName={FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME}
            dataComponent="desktop_contracts_creation_client-birthday-input"
          />
          <TitleTextInputMolecule
            label={t(locale, "contract-msg.address-label")}
            value={address}
            onValueChange={setAddress}
            placeholder={registeredPlaceholder("address", t(locale, "contract-msg.address-placeholder"))}
            labelTrailing={registeredDiffHint("address")}
            labelRowClassName={FIELD_MESSAGE_LABEL_ROW_CLASS_NAME}
            labelTrailingClassName={FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME}
            aria-describedby={registeredDiffDescribedBy("address")}
            dataComponent="desktop_contracts_creation_client-address-input"
          />
          <TitleTextInputMolecule
            type="text"
            inputMode="numeric"
            maxLength={10}
            label={t(locale, "clients.form.due-date")}
            value={dueDateInput}
            onValueChange={handleDueDateInputChange}
            placeholder={registeredPlaceholder("dueDate", CONTRACT_INPUT_FIELD_CONFIG.dueDate.placeholder)}
            {...dueDateSlot.inputProps}
            labelTrailing={dueDateSlot.slot}
            labelRowClassName={FIELD_MESSAGE_LABEL_ROW_CLASS_NAME}
            labelTrailingClassName={FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME}
            dataComponent="desktop_contracts_creation_client-due-date-input"
          />
          <TitleTextInputMolecule
            type="text"
            inputMode="numeric"
            maxLength={10}
            label="출산일"
            value={birthDateInput}
            onValueChange={handleBirthDateInputChange}
            placeholder={registeredPlaceholder("birthDate", CONTRACT_INPUT_FIELD_CONFIG.birthDate.placeholder)}
            {...birthDateSlot.inputProps}
            labelTrailing={birthDateSlot.slot}
            labelRowClassName={FIELD_MESSAGE_LABEL_ROW_CLASS_NAME}
            labelTrailingClassName={FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME}
            dataComponent="desktop_contracts_creation_client-birth-date-input"
          />

          <div className="grid gap-[calc(7px*var(--glint-ui-scale,1))]" data-component="desktop_contracts_creation_doc-type-field">
            <LabelWithHint hint={areaTemplateSlot}>
              <Label className={LABEL_CLS} data-component="desktop_contracts_creation_doc-type-field_label">
                {t(locale, "contract-msg.doc-type-label")}
                <span className="text-destructive ml-1">*</span>
              </Label>
            </LabelWithHint>
            <Select
              value={area}
              onValueChange={setArea}
              disabled={isAreaTemplateSelectDisabled}
              data-component="desktop_contracts_creation_doc-type-field_select"
            >
              <SelectTrigger
                aria-label={t(locale, "contract-msg.doc-type-label")}
                aria-describedby={areaTemplateMessage ? AREA_TEMPLATE_MESSAGE_ID : registeredDiffDescribedBy("areaId")}
                aria-invalid={areaTemplateMessage?.tone === "error" ? true : undefined}
                className="w-full"
                data-component="desktop_contracts_creation_doc-type-field_select_trigger"
              >
                <SelectValue
                  placeholder={registeredPlaceholder(
                    "areaId",
                    t(locale, "contract-msg.doc-type-label"),
                    (areaId) => getAreaTemplateDisplayLabel(
                      areaId,
                      areaTemplates.find((template) => template.areaId === areaId)?.templateName,
                    ),
                  )}
                />
              </SelectTrigger>
              <SelectContent data-component="desktop_contracts_creation_doc-type-field_select_dropdown">
                {areaTemplateOptions.map((template) => (
                  <SelectItem
                    key={template.areaId}
                    value={template.areaId}
                    data-component="desktop_contracts_creation_doc-type-field_select_dropdown_option"
                  >
                    {getAreaTemplateDisplayLabel(template.areaId, template.templateName)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      ),
      summary: (
        <div className="flex gap-3 flex-wrap">
          {name && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {name}
            </span>
          )}
          {phone && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {phone}
            </span>
          )}
          {area && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {getAreaTemplateDisplayLabel(
                area,
                areaTemplates.find((template) => template.areaId === area)?.templateName,
              )}
            </span>
          )}
        </div>
      ),
    },
    {
      label: stepLabels[1] ?? "제공인력 정보",
      content: (
        <div className="grid gap-[calc(18px*var(--glint-ui-scale,1))]">
          <div className={PANEL_GRID_CLASS_NAME}>
            <ContractEmployeeSelector
              value={employeeId}
              onChange={handleEmployeeSelect}
              label={t(locale, "contract-msg.employee-select-label")}
              required
              excludeIds={employee2Id !== null ? [employee2Id] : []}
              placeholder={registeredSnapshot?.primaryEmployeeId.display ?? undefined}
              labelTrailing={registeredDiffHint("primaryEmployeeId")}
              describedBy={employeeMessage === null ? registeredDiffDescribedBy("primaryEmployeeId") : undefined}
              error={employeeMessage !== null}
              helperText={employeeMessage?.text}
            />
            <ContactInput
              phone={employeePhone}
              setPhone={setEmployeePhone}
              label={t(locale, "contract-msg.employee-phone-label")}
              placeholder={t(locale, "contract-msg.employee-phone-placeholder")}
              disabled
            />
          </div>

          <Separator className="my-1" />
          <div className="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]">
            <Checkbox id="add-employee2" checked={showEmployee2} onCheckedChange={handleToggleShowEmployee2} />
            <Label htmlFor="add-employee2" className="cursor-pointer">
              {t(locale, "contract-msg.add-employee2-toggle")}
            </Label>
          </div>

          {showEmployee2 && (
            <div className={PANEL_GRID_CLASS_NAME}>
              <ContractEmployeeSelector
                value={employee2Id}
                onChange={handleEmployee2Select}
                label={t(locale, "contract-msg.employee2-select-label")}
                excludeIds={employeeId !== null ? [employeeId] : []}
                placeholder={registeredSnapshot?.secondaryEmployeeId.display ?? undefined}
                labelTrailing={registeredDiffHint("secondaryEmployeeId")}
                describedBy={employee2Message === null ? registeredDiffDescribedBy("secondaryEmployeeId") : undefined}
                error={employee2Message !== null}
                helperText={employee2Message?.text}
              />
              <ContactInput
                phone={employee2Phone}
                setPhone={setEmployee2Phone}
                label={t(locale, "contract-msg.employee2-phone-label")}
                placeholder={t(locale, "contract-msg.employee-phone-placeholder")}
                disabled
              />
            </div>
          )}
        </div>
      ),
      summary: (
        <div className="flex gap-3 flex-wrap">
          {(employeeName || employeeId !== null) && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {employeeName || `ID ${employeeId}`}
            </span>
          )}
          {showEmployee2 && (employee2Name || employee2Id !== null) && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {employee2Name || `ID ${employee2Id}`}
            </span>
          )}
        </div>
      ),
    },
    {
      label: stepLabels[2] ?? "바우처 정보",
      content: (
        <div className="grid gap-[calc(18px*var(--glint-ui-scale,1))]">
          <div className={PANEL_THREE_COLUMN_GRID_CLASS_NAME}>
            <div className="space-y-2 flex-1 min-w-0">
              <Label className={LABEL_CLS}>{t(locale, "price-info-msg.voucher-year-label")}</Label>
              <FormNativeSelect
                className={SELECT_CLS}
                value={String(voucherYear)}
                onValueChange={(value) => handleVoucherYearChange(Number(value))}
                disabled={isVoucherYearsLoading}
                options={voucherYears.map((year) => ({ value: String(year), label: `${year}년` }))}
              />
            </div>

            <div className="space-y-2 flex-1 min-w-0">
              <LabelWithHint hint={renderFieldSlot(voucherTypeMessage, "contract-creation-voucher-type-message", "type", "desktop_contracts_creation_voucher-type-field_message")}>
                <Label className={LABEL_CLS}>{t(locale, "price-info-msg.voucher-type-label")}</Label>
              </LabelWithHint>
              <div className="relative">
                <FormNativeSelect
                  className={SELECT_CLS}
                  value={voucherType}
                  onValueChange={handleVoucherTypeChange}
                  hideIcon={isVoucherPriceInfosLoading}
                  aria-describedby={getSlotDescribedBy(voucherTypeMessage, "contract-creation-voucher-type-message", "type")}
                  aria-invalid={voucherTypeMessage ? true : undefined}
                  placeholder={registeredPlaceholder("type", t(locale, "price-info-msg.voucher-type-label"), getVoucherTypeLabel)}
                  options={Object.entries(voucherOptions.voucherOptions).map(([groupName, types]) => ({
                    label: groupName,
                    options: Object.entries(types).map(([typeValue, typeData]) => ({
                      value: typeValue,
                      label: typeData.label,
                    })),
                  }))}
                />
                {isVoucherPriceInfosLoading && (
                  <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2">
                    <LoadingState inline label="요금 정보를 불러오는 중" data-component="desktop_contracts_creation_voucher-type-field_loading" size="sm" />
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-2 flex-1 min-w-0">
              <LabelWithHint hint={renderFieldSlot(voucherDurationMessage, "contract-creation-voucher-duration-message", "duration", "desktop_contracts_creation_voucher-duration-field_message")}>
                <Label className={LABEL_CLS}>{t(locale, "price-info-msg.duration-label")}</Label>
              </LabelWithHint>
              <FormNativeSelect
                className={SELECT_CLS}
                value={voucherDuration}
                onValueChange={handleDurationChange}
                disabled={!canSelectVoucherDuration || isVoucherPriceInfosLoading}
                aria-describedby={getSlotDescribedBy(voucherDurationMessage, "contract-creation-voucher-duration-message", "duration")}
                aria-invalid={voucherDurationMessage ? true : undefined}
                placeholder={registeredPlaceholder("duration", t(locale, "price-info-msg.duration-label"), (duration) => `${duration}일`)}
                options={voucherDurationOptions}
              />
            </div>
          </div>

          <div
            data-component="desktop_contracts_creation_price-fields"
            className={cn(PANEL_THREE_COLUMN_GRID_CLASS_NAME, "animate-v3-slide-up")}
          >
            <div className="space-y-2">
              <LabelWithHint hint={renderFieldSlot(fullPriceMessage, "contract-creation-full-price-message", "fullPrice", "desktop_contracts_creation_full-price-field_message")}>
                <Label className={LABEL_CLS}>{t(locale, "contract-msg.full-price-label")}</Label>
              </LabelWithHint>
              <div className="relative">
                <Input
                  variant="v3"
                  value={formatPrice(canEditVoucherAmounts ? fullPrice : "")}
                  onChange={(e) => handleVoucherAmountChange(setFullPrice, e.target.value)}
                  placeholder={voucherRepriceFromYear === null ? registeredPlaceholder("fullPrice", "0", formatPrice) : undefined}
                  aria-describedby={getSlotDescribedBy(fullPriceMessage, "contract-creation-full-price-message", "fullPrice")}
                  aria-invalid={fullPriceMessage ? true : undefined}
                  disabled={!canEditVoucherAmounts}
                  className={`${INPUT_CLS} pr-12`}
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">원</span>
              </div>
            </div>
            <div className="space-y-2">
              <LabelWithHint hint={renderFieldSlot(grantMessage, "contract-creation-grant-message", "grant", "desktop_contracts_creation_grant-field_message")}>
                <Label className={LABEL_CLS}>{t(locale, "contract-msg.grant-label")}</Label>
              </LabelWithHint>
              <div className="relative">
                <Input
                  variant="v3"
                  value={formatPrice(canEditVoucherAmounts ? grant : "")}
                  onChange={(e) => handleVoucherAmountChange(setGrant, e.target.value)}
                  placeholder={voucherRepriceFromYear === null ? registeredPlaceholder("grant", "0", formatPrice) : undefined}
                  aria-describedby={getSlotDescribedBy(grantMessage, "contract-creation-grant-message", "grant")}
                  aria-invalid={grantMessage ? true : undefined}
                  disabled={!canEditVoucherAmounts}
                  className={`${INPUT_CLS} pr-12`}
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">원</span>
              </div>
            </div>
            <div className="space-y-2">
              <LabelWithHint hint={renderFieldSlot(actualPriceMessage, "contract-creation-actual-price-message", "actualPrice", "desktop_contracts_creation_actual-price-field_message")}>
                <Label className={LABEL_CLS}>{t(locale, "contract-msg.actual-price-label")}</Label>
              </LabelWithHint>
              <div className="relative">
                <Input
                  variant="v3"
                  value={formatPrice(canEditVoucherAmounts ? actualPrice : "")}
                  onChange={(e) => handleVoucherAmountChange(setActualPrice, e.target.value)}
                  placeholder={voucherRepriceFromYear === null ? registeredPlaceholder("actualPrice", "0", formatPrice) : undefined}
                  aria-describedby={getSlotDescribedBy(actualPriceMessage, "contract-creation-actual-price-message", "actualPrice")}
                  aria-invalid={actualPriceMessage ? true : undefined}
                  disabled={!canEditVoucherAmounts}
                  className={`${INPUT_CLS} pr-12`}
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">원</span>
              </div>
            </div>
          </div>
        </div>
      ),
      summary: (
        <div className="flex gap-3 flex-wrap">
          {voucherType && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {voucherType}
            </span>
          )}
          {voucherDuration && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {voucherDuration}일
            </span>
          )}
          {hasVoucherPricingSelection && actualPrice && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {formatPrice(actualPrice)}원
            </span>
          )}
        </div>
      ),
    },
    {
      label: stepLabels[3] ?? "계약 정보",
      content: (
        <div className="grid gap-[calc(16px*var(--glint-ui-scale,1))]">
          <div className={PANEL_THREE_COLUMN_GRID_CLASS_NAME}>
            <div className="space-y-2 flex-1 min-w-0">
              <LabelWithHint hint={startDateSlot.slot}>
                <Label
                  htmlFor="contract-creation-start-date"
                  className={LABEL_CLS}
                >
                  {t(locale, "contract-msg.start-date-label")}
                </Label>
              </LabelWithHint>
              <Input
                {...startDateSlot.inputProps}
                variant="v3"
                type="text"
                inputMode="numeric"
                maxLength={10}
                placeholder={registeredPlaceholder("startDate", CONTRACT_INPUT_FIELD_CONFIG.startDate.placeholder)}
                value={startDateInput}
                required
                onChange={(e) => {
                  const formatted = formatIsoDateInput(e.target.value);
                  fields.onChange("startDate", startDateInput, formatted);
                  setStartDateInput(formatted);
                  if (formatted !== startDate && (formatted.length === 10 || formatted.length === 0)) {
                    editedServiceDateRef.current = { field: "startDate", value: formatted };
                    setStartDate(formatted);
                  }
                }}
                data-component="desktop_contracts_creation_form_start-date-input"
                className={INPUT_CLS}
              />
            </div>
            <div className="space-y-2 flex-1 min-w-0">
              <LabelWithHint hint={endDateSlot.slot}>
                <Label
                  htmlFor="contract-creation-end-date"
                  className={LABEL_CLS}
                >
                  {t(locale, "contract-msg.end-date-label")}
                </Label>
              </LabelWithHint>
              <Input
                {...endDateSlot.inputProps}
                variant="v3"
                type="text"
                inputMode="numeric"
                maxLength={10}
                placeholder={registeredPlaceholder("endDate", CONTRACT_INPUT_FIELD_CONFIG.endDate.placeholder)}
                value={endDateInput}
                onChange={(e) => {
                  const formatted = formatIsoDateInput(e.target.value);
                  fields.onChange("endDate", endDateInput, formatted);
                  pendingAutoEndDateRef.current = false;
                  autoEndDateOwnedRef.current = false;
                  setIsEndDateUnsupported(false);
                  setEndDateInput(formatted);
                  if (formatted.length === 10 || formatted.length === 0) {
                    if (formatted !== endDate) {
                      editedServiceDateRef.current = { field: "endDate", value: formatted };
                      setEndDate(formatted);
                    }
                    // 직원이 적거나 비운 종료일은 폼을 다시 열어도 그대로 둬요.
                    useFormStore.getState().markEndDateKept();
                  }
                }}
                data-component="desktop_contracts_creation_form_end-date-input"
                className={INPUT_CLS}
              />
            </div>
            <div className="space-y-2 flex-1 min-w-0">
              <LabelWithHint hint={paymentDateSlot.slot}>
                <Label
                  htmlFor="contract-creation-payment-date"
                  className={LABEL_CLS}
                >
                  {t(locale, "contract-msg.payment-date-label")}
                </Label>
              </LabelWithHint>
              <Input
                {...paymentDateSlot.inputProps}
                variant="v3"
                type="text"
                inputMode="numeric"
                maxLength={10}
                placeholder={CONTRACT_INPUT_FIELD_CONFIG.paymentDate.placeholder}
                value={paymentDateInput}
                required
                onChange={(e) => {
                  const formatted = formatIsoDateInput(e.target.value);
                  paymentDateTouchedRef.current = true;
                  fields.onChange("paymentDate", paymentDateInput, formatted);
                  setPaymentDateInput(formatted);
                  if (formatted.length === 10) setPaymentDate(formatted);
                  else if (formatted.length === 0) setPaymentDate("");
                }}
                data-component="desktop_contracts_creation_form_payment-date-input"
                className={INPUT_CLS}
              />
            </div>
          </div>
          <CalendarLoadNotice
            indicator="spinner"
            error={calendarError ?? (calendarRefreshFailed ? "load-failed" : isEndDateUnsupported ? "unsupported-year" : null)}
            onRetry={() => { setCalendarRefreshFailed(false); retryCalendar(); }}
            loading={!isCalendarReady && !calendarError}
            dataComponent="desktop_contracts_creation_form_calendar-load-notice"
          />
        </div>
      ),
      summary: (
        <div className="flex gap-3 flex-wrap">
          {startDate && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              {startDate} ~ {endDate || "(직원 입력 예정)"}
            </span>
          )}
          {paymentDate && (
            <span className={COMPLETED_PILL}>
              <Check className="w-4 h-4 text-v3-green" strokeWidth={2} />
              결제일 {paymentDate}
            </span>
          )}
        </div>
      ),
    },
    {
      label: "전자문서 생성",
      content: (
        <div className="flex h-full w-full items-stretch justify-center py-2">
          <HeadlessProgressStepper
            steps={CONTRACT_CREATION_PROGRESS_STEPS}
            progress={creationProgress}
            ariaLabel="전자계약서 생성 진행 상태"
            dataComponentPrefix="contract-creation-processing"
            testIdPrefix="contract-creation-progress"
            spinnerClassName="contract-creation-processing-spinner"
            className="h-full w-full max-w-[22rem] [&>li:not(:last-child)]:flex-1"
          />
        </div>
      ),
    },
  ];

  const content = (
    <SteppedWizardPanelContent
      dataComponent="desktop_contracts_creation_form"
      className={contentClassName}
      stepContentClassName={cn(stepContentClassName, isProcessingStep && "flex min-h-0 flex-1")}
      feedback={
        <>
          {submitError && (
            <Alert variant="destructive" data-component="desktop_messages_sections_contract-form-error">
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}
        </>
      }
    >
      {wizardSteps[activeStep]?.content}
    </SteppedWizardPanelContent>
  );

  const footer = (
    <div className="flex w-full flex-wrap items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))]">
      <span className={DETAIL_PANEL_FOOTER_PROGRESS_CLASS_NAME}>{requiredFieldProgressText}</span>
      <div className={DETAIL_PANEL_FOOTER_ACTIONS_CLASS_NAME}>
        {activeStep === 0 && !hasProcessingSuccess ? (
          <Button
            type="button"
            variant="neutral"
            size="sm"
            onClick={handleCancel}
            disabled={hasCreationSession && !hasProcessingFailure}
            className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
          >
            취소
          </Button>
        ) : (
          null
        )}
        {activeStep > 0 && !isProcessingStep && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="contract-creation-back"
            onClick={() => handleStepChange(activeStep - 1)}
            className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
          >
            이전
          </Button>
        )}
        {activeStep < CONTRACT_INFO_STEP_INDEX ? (
          <Button
            type="button"
            size="sm"
            data-testid="contract-creation-next"
            onClick={() => handleStepChange(activeStep + 1)}
            disabled={!isCurrentStepValid}
            className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
          >
            다음
          </Button>
        ) : activeStep === CONTRACT_INFO_STEP_INDEX ? (
          <>
            <Button
              loading={isSubmitting}
              loadingLabel="처리 중"
              type="button"
              size="sm"
              data-testid="contract-creation-submit"
              onClick={handleWizardComplete}
              disabled={!isStep1Valid || !isStep2Valid || !isStep3Valid || isSubmitting || !isCalendarReady || isEndDateUnsupported || voucherRepriceFromYear !== null || isVoucherYearUndecided}
              className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
            >
              {t(locale, "contract-msg.contract-creation")}
            </Button>
          </>
        ) : hasProcessingSuccess ? (
          <Button
            type="button"
            size="sm"
            data-testid="contract-creation-new-send"
            data-component="desktop_contracts_creation_new-send"
            onClick={handleStartNewContractCreation}
            className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
          >
            새 전자문서 발송
          </Button>
        ) : hasProcessingFailure ? (
          <>
            <Button
              loading={isSubmitting}
              loadingLabel="재시도 중"
              type="button"
              size="sm"
              data-testid="contract-creation-retry"
              onClick={handleRetryContractCreation}
              disabled={isSubmitting}
              className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
            >
              재시도
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );

  return (
    <>
      {renderLayout ? renderLayout({ content, footer, footerClassName }) : (
        <>
          {content}
          <footer
            data-component="desktop_contracts_creation_form_footer"
            data-slot="detail-panel-footer"
            className={cn(DETAIL_PANEL_FOOTER_CLASS_NAME, footerClassName)}
          >
            {footer}
          </footer>
        </>
      )}

      <Dialog
        open={clientDiffPrompt !== null}
        onOpenChange={(open: boolean) => {
          if (!open) resolveClientDiffDecision("cancel");
        }}
      >
        <DialogContent
          data-component="desktop_contracts_creation_client-diff-dialog"
          showCloseButton
          className="sm:max-w-[420px]"
        >
          <DialogHeader data-component="desktop_contracts_creation_client-diff-dialog_header">
            <DialogTitle data-component="desktop_contracts_creation_client-diff-dialog_title">
              고객 정보와 다른 내용이 있어요
            </DialogTitle>
            <DialogDescription data-component="desktop_contracts_creation_client-diff-dialog_description">
              계약서에 입력한 내용이 저장된 고객 정보와 달라요. 고객 정보도 함께 수정할까요?
            </DialogDescription>
          </DialogHeader>
          <ul
            data-component="desktop_contracts_creation_client-diff-dialog_list"
            className="max-h-[calc(50vh)] space-y-2 overflow-y-auto text-sm"
          >
            {clientDiffPrompt?.rows.map((row) => (
              <li
                key={row.key}
                data-component="desktop_contracts_creation_client-diff-dialog_row"
                className="grid grid-cols-[calc(96px*var(--glint-ui-scale,1))_1fr] gap-2"
              >
                <span
                  data-component="desktop_contracts_creation_client-diff-dialog_row_label"
                  className="font-semibold text-v3-text-muted"
                >
                  {row.label}
                </span>
                <span
                  data-component="desktop_contracts_creation_client-diff-dialog_row_value"
                  className="break-words"
                >
                  {row.oldDisplay} → {row.newDisplay}
                </span>
              </li>
            ))}
          </ul>
          {clientDiffPrompt?.showPeriodLockedNote ? (
            <p
              data-component="desktop_contracts_creation_client-diff-dialog_period-locked-note"
              className="text-sm text-v3-text-muted"
            >
              {CLIENT_DIFF_PERIOD_LOCKED_NOTE}
            </p>
          ) : null}
          <DialogFooter data-component="desktop_contracts_creation_client-diff-dialog_footer">
            <Button
              type="button"
              variant="neutral"
              className="text-v3-text-secondary"
              data-component="desktop_contracts_creation_client-diff-dialog_contract-only"
              onClick={() => resolveClientDiffDecision("contract-only")}
            >
              계약서에만 반영
            </Button>
            <Button
              type="button"
              data-component="desktop_contracts_creation_client-diff-dialog_update-client"
              onClick={() => resolveClientDiffDecision("update-client")}
            >
              고객 정보도 수정
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <TwoButtonModal
        open={confirmationMessage !== null}
        onOpenChange={(open) => {
          if (!open) resolveConfirmation(false);
        }}
        dataComponent="desktop_contracts_creation_confirmation"
        title="계약서 생성 확인"
        description={confirmationMessage ?? ""}
        isDescriptionVisuallyHidden={false}
        approvalLabel="확인"
        onApprove={() => resolveConfirmation(true)}
      />
    </>
  );
};

// 계약 초안은 작성한 지점의 것이에요. 다른 탭에서 지점을 바꾸면 resetAuthorityState 없이 지점이 바뀌어요.
export const ContractCreationForm = (props: ContractCreationFormProps = {}) => {
  const branchId = useActiveBranchId();
  const isOtherBranchDraft = useFormStore((state) => (
    branchId !== null && state.draftBranchId !== null && state.draftBranchId !== branchId
  ));
  // 화면에 있는 동안 지점이 바뀌면, 이전 지점에서 받은 고객은 다시 채우지 않아요.
  const [openedBranchId, setOpenedBranchId] = useState(branchId);
  if (openedBranchId === null && branchId !== null) setOpenedBranchId(branchId);
  const { onActiveStepChange, onSubmissionStateChange } = props;
  useLayoutEffect(() => {
    const previousBranchId = useFormStore.getState().draftBranchId;
    useFormStore.getState().scopeDraftToBranch(branchId);
    if (previousBranchId === null || useFormStore.getState().draftBranchId === previousBranchId) return;
    // 이전 지점 초안의 단계와 진행 상태가 이 화면을 둔 쪽에 남지 않게 해요.
    onActiveStepChange?.(0);
    onSubmissionStateChange?.(false);
  }, [branchId, onActiveStepChange, onSubmissionStateChange]);
  // 다른 지점의 초안을 비우기 전에는 그리지 않아, 화면이 따로 들고 있던 입력값도 함께 사라져요.
  if (isOtherBranchDraft) return null;
  const hasLeftBranch = openedBranchId !== null && openedBranchId !== branchId;
  return <ContractCreationFormBody {...props} initialClient={hasLeftBranch ? undefined : props.initialClient} />;
};
