import { resolveProblemPresentation } from "@babyjamjam/shared";
import type { ProblemError } from "@babyjamjam/shared/errors/problem-details";

import {
  allocationFieldForPointer,
  babyField,
  clientProviderLabel,
  clientRecordLabel,
  CLIENT_ALLOCATION_PRIMARY_PROVIDER_REQUIRED_MESSAGE,
  CLIENT_PROVIDER_FIELDS,
  CLIENT_PROVIDER_SLOTS,
  type ClientBabyField,
} from "@/components/app/clients/client-baby-allocation";
import { LEGACY_RECORD_FIELD_ID, LEGACY_RECORD_FIELD_LABEL } from "@/components/app/clients/first-allocation-gate";
import type { ClientAllocationWrite } from "@/lib/client/types";
import { t, type Locale } from "@/lib/i18n/translations";
import { SERVICE_STATUS_BOOKING_REFUSAL } from "@/lib/client/service-status-form-options";

export const CLIENT_WIZARD_ERROR_SUMMARY_ID = "mobile_clients-new_screen_root_error-summary";

export const CLIENT_WIZARD_FIELD_IDS = [
  "name",
  "phone",
  "birthday",
  "dueDate",
  "birthDate",
  "address",
  "primaryEmployeeId",
  "secondaryEmployeeId",
  "type",
  "duration",
  "fullPrice",
  "grant",
  "actualPrice",
  "startDate",
  "endDate",
  "careCenter",
  "voucherClient",
  "breastPump",
  "allowSaturdayService",
  "allowSundayService",
  "allowHolidayService",
  "serviceStatus",
] as const;

export type LegacyClientWizardFieldId = typeof CLIENT_WIZARD_FIELD_IDS[number];
export type ClientWizardFieldId = LegacyClientWizardFieldId
  | "voucherYear" | "fetalType" | "babyCount" | "provider-2" | "provider-3" | ClientBabyField | typeof LEGACY_RECORD_FIELD_ID;

export interface ClientWizardStructuredError {
  detail: string;
  fieldId?: ClientWizardFieldId;
  label: string;
  pointer: string;
  summaryId: string;
}

const FIELD_POINTERS: Readonly<Record<string, ClientWizardFieldId>> = {
  "/name": "name",
  "/phone": "phone",
  "/birthday": "birthday",
  "/dueDate": "dueDate",
  "/due_date": "dueDate",
  "/birthDate": "birthDate",
  "/birth_date": "birthDate",
  "/address": "address",
  "/primaryEmployeeId": "primaryEmployeeId",
  "/primary_employee_id": "primaryEmployeeId",
  "/secondaryEmployeeId": "secondaryEmployeeId",
  "/secondary_employee_id": "secondaryEmployeeId",
  "/type": "type",
  "/duration": "duration",
  "/fullPrice": "fullPrice",
  "/full_price": "fullPrice",
  "/grant": "grant",
  "/actualPrice": "actualPrice",
  "/actual_price": "actualPrice",
  "/startDate": "startDate",
  "/start_date": "startDate",
  "/endDate": "endDate",
  "/end_date": "endDate",
  "/careCenter": "careCenter",
  "/care_center": "careCenter",
  "/voucherClient": "voucherClient",
  "/voucher_client": "voucherClient",
  "/breastPump": "breastPump",
  "/breast_pump": "breastPump",
  "/allowSaturdayService": "allowSaturdayService",
  "/allow_saturday_service": "allowSaturdayService",
  "/allowSundayService": "allowSundayService",
  "/allow_sunday_service": "allowSundayService",
  "/allowHolidayService": "allowHolidayService",
  "/allow_holiday_service": "allowHolidayService",
  "/serviceStatus": "serviceStatus",
  "/service_status": "serviceStatus",
};

const FIELD_LABEL_KEYS: Readonly<Record<LegacyClientWizardFieldId, string>> = {
  name: "clients.form.name",
  phone: "clients.form.phone",
  birthday: "clients.form.birthday",
  dueDate: "clients.form.due-date",
  birthDate: "clients.form.birth-date",
  address: "clients.form.address",
  primaryEmployeeId: "clients.form.primary-employee",
  secondaryEmployeeId: "clients.form.secondary-employee",
  type: "clients.form.voucher-type",
  duration: "clients.form.duration",
  fullPrice: "clients.form.full-price",
  grant: "clients.form.grant",
  actualPrice: "clients.form.actual-price",
  startDate: "clients.form.start-date",
  endDate: "clients.form.end-date",
  careCenter: "clients.form.care-center",
  voucherClient: "clients.form.voucher-client",
  breastPump: "clients.form.breast-pump",
  allowSaturdayService: "clients.form.service-day-saturday",
  allowSundayService: "clients.form.service-day-sunday",
  allowHolidayService: "clients.form.service-day-holiday",
  serviceStatus: "clients.form.contract-status",
};

const FIELD_LABEL_FALLBACKS: Readonly<Record<LegacyClientWizardFieldId, Readonly<Record<Locale, string>>>> = {
  name: { ko: "이름", en: "Name" },
  phone: { ko: "연락처", en: "Phone" },
  birthday: { ko: "생년월일", en: "Birthday" },
  dueDate: { ko: "출산 예정일", en: "Expected delivery date" },
  birthDate: { ko: "출산일", en: "Birth date" },
  address: { ko: "주소", en: "Address" },
  primaryEmployeeId: { ko: "주 담당 인력", en: "Primary provider" },
  secondaryEmployeeId: { ko: "보조 담당 인력", en: "Secondary provider" },
  type: { ko: "바우처 유형", en: "Voucher type" },
  duration: { ko: "서비스 기간", en: "Service duration" },
  fullPrice: { ko: "총 서비스 금액", en: "Total service amount" },
  grant: { ko: "정부지원금", en: "Government grant" },
  actualPrice: { ko: "본인부담금", en: "Out-of-pocket amount" },
  startDate: { ko: "시작일", en: "Start date" },
  endDate: { ko: "종료일", en: "End date" },
  careCenter: { ko: "조리원 이용", en: "Postpartum care center" },
  voucherClient: { ko: "바우처 고객", en: "Voucher client" },
  breastPump: { ko: "유축기 대여", en: "Breast pump rental" },
  allowSaturdayService: { ko: "토요일 서비스", en: "Saturday service" },
  allowSundayService: { ko: "일요일 서비스", en: "Sunday service" },
  allowHolidayService: { ko: "공휴일 서비스", en: "Holiday service" },
  serviceStatus: { ko: "계약 상태", en: "Contract status" },
};

const FIELD_STEPS: Readonly<Partial<Record<ClientWizardFieldId, number>>> = {
  name: 0,
  phone: 0,
  birthday: 0,
  dueDate: 0,
  birthDate: 0,
  address: 0,
  primaryEmployeeId: 1,
  secondaryEmployeeId: 1,
  type: 1,
  duration: 1,
  fullPrice: 1,
  grant: 1,
  actualPrice: 1,
  startDate: 2,
  endDate: 2,
  careCenter: 1,
  voucherClient: 1,
  breastPump: 1,
  allowSaturdayService: 1,
  allowSundayService: 1,
  allowHolidayService: 1,
  serviceStatus: 2,
  [LEGACY_RECORD_FIELD_ID]: 1,
};

export function getClientWizardFieldId(
  problemError: ProblemError,
  submitted?: ClientAllocationWrite,
): ClientWizardFieldId | undefined {
  if (problemError.location !== undefined && problemError.location !== "body") {
    return undefined;
  }

  if (submitted) {
    const field = allocationFieldForPointer(problemError, submitted);
    if (field === "voucherIssuanceYear") return "voucherYear";
    if (field) return field;
  }
  return Object.hasOwn(FIELD_POINTERS, problemError.pointer) ? FIELD_POINTERS[problemError.pointer] : undefined;
}

export function getClientWizardFieldStep(fieldId: ClientWizardFieldId): number {
  return FIELD_STEPS[fieldId] ?? 1;
}

function getClientWizardFieldLabel(
  fieldId: ClientWizardFieldId,
  locale: Locale,
  submitted?: ClientAllocationWrite,
  recordLabelsByBabyId?: ReadonlyMap<string, string>,
): string {
  if (submitted) {
    const slot = CLIENT_PROVIDER_SLOTS.find((slot) => CLIENT_PROVIDER_FIELDS[slot] === fieldId);
    if (slot !== undefined) return clientProviderLabel(slot);
    const index = submitted.babyAssignments.findIndex((row) => babyField(row) === fieldId);
    const babyId = submitted.babyAssignments[index]?.babyId;
    if (index >= 0) return (babyId ? recordLabelsByBabyId?.get(babyId) : undefined) ?? clientRecordLabel(index + 1, submitted.babyCount);
  }
  if (fieldId === LEGACY_RECORD_FIELD_ID) return LEGACY_RECORD_FIELD_LABEL;
  if (fieldId === "fetalType") return "태아 유형";
  if (fieldId === "babyCount") return "실제 아기 수";
  if (fieldId === "voucherYear") return locale === "en" ? "Voucher year" : "바우처 연도";
  const legacyField = CLIENT_WIZARD_FIELD_IDS.find((field) => field === fieldId);
  if (!legacyField) return resolveProblemPresentation(locale).unmappedField;
  const key = FIELD_LABEL_KEYS[legacyField];
  const translated = t(locale, key);
  return translated === key ? FIELD_LABEL_FALLBACKS[legacyField][locale] : translated;
}

export function presentClientWizardErrors(
  errors: readonly ProblemError[],
  locale: Locale,
  submitted?: ClientAllocationWrite,
  recordLabelsByBabyId?: ReadonlyMap<string, string>,
): ClientWizardStructuredError[] {
  const unmappedField = resolveProblemPresentation(locale).unmappedField;

  return errors.map((problemError, index) => {
    const fieldId = getClientWizardFieldId(problemError, submitted);
    let detail = problemError.detail;
    if (fieldId === "primaryEmployeeId" && problemError.pointer === "/providers") {
      detail = CLIENT_ALLOCATION_PRIMARY_PROVIDER_REQUIRED_MESSAGE;
    }
    // 고객-04: the server's catalog text does not say what to do; the form shows its own sentence.
    if (fieldId === "serviceStatus") detail = SERVICE_STATUS_BOOKING_REFUSAL;
    return {
      detail,
      fieldId,
      label: fieldId ? getClientWizardFieldLabel(fieldId, locale, submitted, recordLabelsByBabyId) : unmappedField,
      pointer: problemError.pointer || "/",
      summaryId: `${CLIENT_WIZARD_ERROR_SUMMARY_ID}_item-${index}`,
    };
  });
}
