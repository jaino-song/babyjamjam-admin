"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  ClipboardList,
  FileCheck2,
  FileSignature,
  FileText,
  SquarePen,
  Workflow,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEformsignAuth } from "@/hooks/useEformsignAuth";
import { useEformsignDocumentEvents } from "@/hooks/useEformsignDocumentEvents";
import {
  useDeleteEformsignDocument,
  eformsignQueryKeys,
} from "@/hooks/useEformsignDocuments";
import { CONTRACTS_NEXT_PAGE_SIZE, useInfiniteContracts } from "@/hooks/useInfiniteContracts";
import { useEformsign } from "@/hooks/useEformsign";
import { useEmployees, type Employee } from "@/hooks/useEmployees";
import { useListInfiniteScroll } from "@/hooks/useListInfiniteScroll";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useToast } from "@/hooks/use-toast";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";
import { fetchAllMessageLogs } from "@/lib/messages/logs";
import type { EformsignDocument, EformsignDocumentOption } from "@/lib/eformsign/types";
import { type KrBusinessDayCalendar } from "@/lib/date/business-days";
import { invalidateContractDocumentQueries } from "@/lib/contracts/invalidate-document-queries";
import {
  getStatusCategory,
  isProviderReviewWorkflowStep,
  isDeletedStatusCode,
  isReviewerRejectedEformsignStatus,
  isRevokeRequestedEformsignStatus,
  isRevokedEformsignStatus,
  mapDocStatusLabel,
} from "@/lib/eformsign/status-codes";
import { isContractDocDisplayStatus } from "@babyjamjam/shared/constants/eformsign-doc-status";
import {
  UNKNOWN_CUSTOMER_NAME,
  contractDisplayName,
  customerName,
  mergeDocumentForDisplayData,
} from "@/lib/eformsign/display-name";
import {
  CONTRACT_FINALIZE_PROGRESS_STEPS,
  SERVICE_RECORD_FINALIZE_PROGRESS_STEPS,
  INITIAL_HEADLESS_PROGRESS,
  createHeadlessProgressId,
  getSafeHeadlessFailureMessage,
  isHeadlessProgressStepKey,
  resolveFailedHeadlessProgress,
  resolveNextHeadlessProgress,
  shouldOpenFinalizeIframe,
  type HeadlessProgressEvent,
  type HeadlessProgressState,
} from "@/lib/eformsign/headless-progress";
import { HeadlessProgressModal } from "@/components/app/eformsign/HeadlessProgressModal";
import { ContractDocumentJobsNotice } from "@/components/app/contracts/ContractDocumentJobsNotice";
import { ContractReviewEditPane } from "@/components/app/contracts/ContractReviewEditPane";
import { SlidingCard } from "@/components/app/mobile-redesign/sliding-card";
import { ContractLinkConfirmationsNotice } from "@/components/app/contracts/contract-link-confirmations-notice";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { StatusPill } from "@/components/app/ui/status-badge";

import type { EformsignDocClientSummary } from "@babyjamjam/shared/types/eformsign";
import { eformsignApi, type EformsignStatusCategoryParam, type EformsignStatusSignal } from "@/services/api";
import { ContractListLoadingRows } from "@/components/app/mobile-redesign/ListCardBody";
import {
  Badge,
  ListCard,
  ListItemRow,
  ListLoadMoreSentinel,
  MobileSectionNav,
} from "@/components/app/mobile-redesign/primitives";
import { MobileDetailSheet, MobileSearchBar } from "@/components/app/mobile-redesign/detail-sheet";
import { ContractAutomationsPanel } from "@/components/app/mobile-redesign/ContractAutomationsPanel";
import { ContractAutomationEditor } from "@/components/app/mobile-redesign/ContractAutomationEditor";
import {
  buildContractClientPrefill,
  buildContractCreationPrefillFromClient,
} from "@/lib/contracts/contract-client-prefill";
import { useClientDialogStore, type ClientWizardPrefill } from "@/stores/client-dialog-store";
import { useFormStore, type ContractCreationPrefill } from "@/stores/form-store";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import {
  beginContractOperation,
  cancelContractOperation,
  completeContractOperation,
  CONTRACT_FINALIZE_END_DATE_INPUT_ID,
  createUnknownContractMutationPresentation,
  getContractOperationRecord,
  isContractDeleteResponseConfirmed,
  isEformsignStaffDocumentOption,
  normalizeContractMutationError,
  parseFinalizeHeadlessResult,
  parseReceiptLinkResult,
  refreshContractMutationStatus,
  resolveFinalizeDateInput,
  settleContractOperation,
  type ContractMutationOperation,
  type ContractMutationPresentation,
  type ContractOperationGuardState,
  type ContractOperationRecord,
} from "./contract-operation-guard";
import { useContractClientRegistration } from "@/hooks/useContractClientRegistration";
import { ContractDetailContent } from "@/components/app/contracts/contract-detail-content";
import { ContractFinalizeEndDateField } from "@/components/app/contracts/contract-finalize-end-date-field";
import { ContractStaffIframeModal } from "@/components/app/contracts/contract-staff-iframe-modal";
import { CONTRACT_ROUTE_BODY_CLASS } from "@/components/app/contracts/contract-route-body-class";
import {
  CATEGORY_BY_DISPLAY_STATUS,
  SERVICE_RECORD_REVIEWER_REJECTED_LABEL,
  categorize,
  categoryTones,
  contractRecipientPhone,
  documentFieldValue,
  formatClientPhone,
  formatDate,
  hasDocumentSendFailure,
  hasOpenedDocument,
  isCustomerSignedCategory,
  isReviewNeeded,
  isReviewWindowOpen,
  normalizePhone,
  providerName,
  type ContractCategory,
  type DetailTabId,
  type NotificationLogRecord,
} from "@/components/app/contracts/contract-document-helpers";
import "@/components/app/mobile-redesign/redesign.css";
const STAFF_COMPLETION_IFRAME_ID = "contracts_staff_completion_iframe";
type ContractSectionId = "maternal-contracts" | "service-records" | "automations";
type FilterKey = "전체" | "서명 대기" | "서명 완료" | "검토 필요" | "반려됨" | "계약 완료" | "기간 만료" | "알 수 없음";

const FILTER_LABELS: FilterKey[] = ["전체", "서명 대기", "서명 완료", "검토 필요", "반려됨", "계약 완료", "기간 만료", "알 수 없음"];
const CONTRACT_SECTIONS = [
  { id: "maternal-contracts", label: "산모 계약서", icon: FileSignature },
  { id: "service-records", label: "제공기록지", icon: ClipboardList },
  { id: "automations", label: "자동화", icon: Workflow },
] as const;
const CONTRACT_LIST_INITIAL_VISIBLE_COUNT = 9;

/** 필터 pill → 서버 statusCategory 파라미터. "전체"는 상태 필터 없음(null). */
const FILTER_TO_STATUS_CATEGORY: Record<FilterKey, EformsignStatusCategoryParam | null> = {
  전체: null,
  "서명 대기": "drafting",
  "서명 완료": "in-progress",
  "검토 필요": "in-progress",
  // 071 is selected by displayStatus alone: the status-code sets list it under both in-progress and
  // rejected, so a statusCategory would only narrow what the resolved display status already decides.
  반려됨: null,
  "계약 완료": "completed",
  "기간 만료": "expired",
  "알 수 없음": "unknown",
};

const FILTER_TO_DISPLAY_STATUS = {
  "서명 완료": "signed",
  "검토 필요": "review",
  반려됨: "rejected_by_reviewer",
} as const;

const FILTER_BY_CATEGORY: Record<ContractCategory, FilterKey | null> = {
  drafting: "서명 대기",
  signed: "서명 완료",
  "in-progress": "검토 필요",
  completed: "계약 완료",
  // Filed under the server's expired filter, so the pill counts match it.
  "revoke-requested": "기간 만료",
  revoked: "기간 만료",
  // 반려됨 (071) has its own pill, selected server-side by displayStatus=rejected_by_reviewer.
  "rejected-by-reviewer": "반려됨",
  expired: "기간 만료",
  // 파기됨 has no pill of its own: it files under the server's expired filter, like revoked.
  voided: "기간 만료",
  unknown: "알 수 없음",
};

/** status-counts 신호를 문서와 동일한 규칙으로 분류한다(categorize와 같은 로직). */
function categorizeSignal(signal: EformsignStatusSignal, calendar: KrBusinessDayCalendar): ContractCategory {
  if (isContractDocDisplayStatus(signal.display_status)) {
    return CATEGORY_BY_DISPLAY_STATUS[signal.display_status] ?? "unknown";
  }
  if (isRevokeRequestedEformsignStatus(signal.status_type)) return "revoke-requested";
  if (isRevokedEformsignStatus(signal.status_type)) return "revoked";
  if (isReviewerRejectedEformsignStatus(signal.status_type)) return "rejected-by-reviewer";
  const cat = getStatusCategory(signal.status_type ?? undefined);
  if (cat === "completed" || cat === "expired" || cat === "unknown") return cat;
  if (!isProviderReviewWorkflowStep(signal)) return "drafting";
  return isReviewWindowOpen(signal.contract_end_date, calendar) ? "in-progress" : "signed";
}

/** pill 카운터: 상태 신호를 문서와 같은 규칙(categorizeSignal → FILTER_BY_CATEGORY)으로 접는다. */
function countSignalsByFilter(
  signals: readonly EformsignStatusSignal[],
  calendar: KrBusinessDayCalendar,
): Record<FilterKey, number> {
  const counts: Record<FilterKey, number> = {
    전체: signals.length,
    "서명 대기": 0,
    "서명 완료": 0,
    "검토 필요": 0,
    반려됨: 0,
    "계약 완료": 0,
    "기간 만료": 0,
    "알 수 없음": 0,
  };
  for (const signal of signals) {
    const pill = FILTER_BY_CATEGORY[categorizeSignal(signal, calendar)];
    if (pill) counts[pill] += 1;
  }
  return counts;
}

/** 서버 검색 요청을 타이핑당 1회로 묶기 위한 로컬 디바운스. */
function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function yymmddToIsoDate(value: string): string {
  const v = value.replace(/\D/g, "");
  if (v.length !== 6) return "";
  return `20${v.slice(0, 2)}-${v.slice(2, 4)}-${v.slice(4, 6)}`;
}

function yymmddPrefillToIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const iso = yymmddToIsoDate(value);
  return iso || undefined;
}

function isServiceRecordDocument(
  doc: EformsignDocument,
  serviceRecordTemplateIds: readonly string[] | null | undefined,
): boolean {
  if (
    doc.template?.id
    && serviceRecordTemplateIds?.includes(doc.template.id)
  ) {
    return true;
  }

  const documentLabel = `${doc.document_name ?? ""} ${doc.template?.name ?? ""}`;
  return documentLabel.includes("제공기록지");
}

function progressLabel(doc: EformsignDocument, calendar: KrBusinessDayCalendar): string {
  const category = categorize(doc, calendar);
  if (category === "completed") return "6/6 - 계약서 완료";
  if (category === "revoke-requested") return "철회 요청됨";
  if (category === "revoked") return "철회됨";
  if (category === "rejected-by-reviewer") return "반려됨 - 제공기관 재검토 대기";
  if (category === "expired") return "기간 만료";
  if (category === "voided") return "파기됨";
  if (category === "unknown") return "상태 알 수 없음";
  if (hasDocumentSendFailure(doc)) return "이용자 문서 전송 실패";
  if (isReviewNeeded(doc, calendar)) return "5/6 - 제공기관 검토 필요";
  if (isCustomerSignedCategory(category)) return "4/6 - 이용자 서명 완료";
  if (hasOpenedDocument(doc)) return "4/6 - 이용자 서명 대기";
  return "3/6 - 이용자 문서 열람 대기";
}

function normalizeDateToYymmdd(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const digits = value.replace(/\D/g, "");
  if (digits.length === 6) return digits;
  if (digits.length >= 8) {
    return `${digits.slice(2, 4)}${digits.slice(4, 6)}${digits.slice(6, 8)}`;
  }
  return undefined;
}

function numericText(value: string | null | undefined): string | undefined {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits || undefined;
}

function parseDuration(value: string | null | undefined): number | null | undefined {
  const digits = numericText(value);
  if (!digits) return undefined;
  const duration = Number(digits);
  return Number.isFinite(duration) && duration > 0 ? duration : undefined;
}

function twoDigitPart(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const digits = value.replace(/\D/g, "");
  if (!digits) return undefined;
  return digits.slice(-2).padStart(2, "0");
}

function documentDatePartValue(doc: EformsignDocument, fieldIds: readonly string[]): string | undefined {
  return numericText(documentFieldValue(doc, fieldIds));
}

function documentDateFromParts(
  doc: EformsignDocument,
  parts: {
    year: readonly string[];
    month: readonly string[];
    day: readonly string[];
  },
): string | undefined {
  const year = twoDigitPart(documentDatePartValue(doc, parts.year));
  const month = twoDigitPart(documentDatePartValue(doc, parts.month));
  const day = twoDigitPart(documentDatePartValue(doc, parts.day));
  if (!year || !month || !day) return undefined;
  const iso = yymmddToIsoDate(`${year}${month}${day}`);
  return iso || undefined;
}

function documentDateFieldToIso(
  doc: EformsignDocument,
  fieldIds: readonly string[],
  parts?: {
    year: readonly string[];
    month: readonly string[];
    day: readonly string[];
  },
): string | undefined {
  const date = normalizeDateToYymmdd(documentFieldValue(doc, fieldIds));
  if (date) return yymmddPrefillToIso(date);
  return parts ? documentDateFromParts(doc, parts) : undefined;
}

const PAYMENT_RECEIPT_DATE_FIELD_IDS = [
  "본인부담금 수령 날짜",
  "본인부담금수령날짜",
  "본인부담금 수령 일자",
  "본인부담금수령일자",
  "본인부담금 수령일",
  "본인부담금수령일",
  "본인 부담금 수령 날짜",
  "본인부담금 결제일",
  "본인부담금 납부일",
  "본인부담금 입금일",
  "결제 예정일",
  "결제예정일",
  "결제일",
  "수령 날짜",
  "수령일",
  "paymentDate",
  "paymentDueDate",
  "receiptDate",
  "receiveDate",
  "receivedDate",
  "actualPriceReceiptDate",
] as const;

const PAYMENT_RECEIPT_DATE_PART_IDS = {
  year: [
    "본인부담금 수령 날짜 년",
    "본인부담금수령날짜년",
    "본인부담금 수령 연도",
    "본인부담금수령연도",
    "본인부담금 수령 년도",
    "본인부담금수령년도",
    "본인부담금 수령 년",
    "본인부담금수령년",
    "본인부담금 수령일 년",
    "본인부담금수령일년",
    "본인 부담금 수령 연도",
    "수령 연도",
    "수령연도",
    "수령 년도",
    "수령년도",
    "수령 년",
    "수령년",
    "결제 연도",
    "결제연도",
    "결제 년도",
    "결제년도",
    "결제 년",
    "결제년",
    "paymentYear",
    "receiptYear",
    "receiveYear",
    "receivedYear",
    "actualPricePaymentYear",
    "actualPriceReceiptYear",
    "copayReceiptYear",
    "selfPayReceiptYear",
    "outOfPocketPaymentYear",
  ],
  month: [
    "본인부담금 수령 날짜 월",
    "본인부담금수령날짜월",
    "본인부담금 수령 월",
    "본인부담금수령월",
    "본인부담금 수령일 월",
    "본인부담금수령일월",
    "본인 부담금 수령 월",
    "수령 월",
    "수령월",
    "결제 월",
    "결제월",
    "paymentMonth",
    "receiptMonth",
    "receiveMonth",
    "receivedMonth",
    "actualPricePaymentMonth",
    "actualPriceReceiptMonth",
    "copayReceiptMonth",
    "selfPayReceiptMonth",
    "outOfPocketPaymentMonth",
  ],
  day: [
    "본인부담금 수령 날짜 일",
    "본인부담금수령날짜일",
    "본인부담금 수령 일",
    "본인부담금수령일",
    "본인부담금 수령일 일",
    "본인부담금수령일일",
    "본인 부담금 수령 일",
    "수령 일",
    "수령일",
    "결제 일",
    "결제일",
    "paymentDay",
    "receiptDay",
    "receiveDay",
    "receivedDay",
    "actualPricePaymentDay",
    "actualPriceReceiptDay",
    "copayReceiptDay",
    "selfPayReceiptDay",
    "outOfPocketPaymentDay",
  ],
} as const;

function providerRecipientPhone(
  doc: EformsignDocument,
): string | null {
  const recipients = doc.current_status?.step_recipients ?? [];
  const customer = customerName(doc);
  const provider = providerName(doc);
  const providerRecipient =
    recipients.find((recipient) => recipient.name?.trim() === provider && recipient.sms?.trim()) ??
    recipients.find((recipient) => {
      const name = recipient.name?.trim();
      return Boolean(name && name !== customer && recipient.sms?.trim());
    });
  return providerRecipient?.sms ?? null;
}

function buildClientPrefillFromContract(
  doc: EformsignDocument,
): ClientWizardPrefill {
  const name = customerName(doc);
  const phone = formatClientPhone(
    contractRecipientPhone(doc) ||
      documentFieldValue(doc, ["연락처", "휴대폰", "전화번호", "customerContact", "customerPhone"]),
  );

  const dueDate = normalizeDateToYymmdd(
    documentFieldValue(doc, ["출산 예정일", "출산예정일", "dueDate", "expectedBirthDate"]),
  );
  const startDate = normalizeDateToYymmdd(
    documentFieldValue(doc, ["서비스 시작일", "서비스시작일", "startDate", "contractStartDate"]),
  );
  const endDate = normalizeDateToYymmdd(
    documentFieldValue(doc, ["서비스 종료일", "서비스종료일", "endDate", "contractEndDate"]),
  );
  const address = documentFieldValue(doc, ["주소", "customerAddress", "address"]);
  const type = documentFieldValue(doc, [
    "바우처 유형",
    "바우처유형",
    "유형",
    "서비스 유형",
    "서비스유형",
    "type",
    "serviceType",
  ]);
  const duration = parseDuration(
    documentFieldValue(doc, [
      "바우처 기간",
      "바우처기간",
      "서비스 기간",
      "서비스기간",
      "서비스 일수",
      "서비스일수",
      "기간",
      "일수",
      "days",
      "duration",
      "contractDuration",
    ]),
  );
  const fullPrice = numericText(documentFieldValue(doc, [
    "총 서비스 금액",
    "총서비스금액",
    "서비스 비용",
    "서비스비용",
    "서비스 가격",
    "서비스가격",
    "서비스 총액",
    "서비스총액",
    "총액",
    "fullPrice",
  ]));
  const grant = numericText(documentFieldValue(doc, ["정부지원금", "지원금", "grant"]));
  const actualPrice = numericText(documentFieldValue(doc, ["본인부담금", "실결제금액", "actualPrice"]));

  return buildContractClientPrefill({
    name,
    phone,
    birthday: documentFieldValue(doc, ["생년월일", "주민번호 앞자리", "customerDOB", "customerBirthDate", "birthday"]),
    dueDate,
    address,
    type,
    duration,
    fullPrice,
    grant,
    actualPrice,
    startDate,
    endDate,
  });
}

function contractEndDateInputValue(
  doc: EformsignDocument,
  clientEndDate: string | null | undefined,
): string {
  // 서명 뒤에 종료일이 바뀔 수 있어, 계약서에 적힌 날짜보다 고객의 최종 종료일을 먼저 쓴다.
  const finalEndDate = normalizeDateToYymmdd(clientEndDate ?? "");
  if (finalEndDate) return finalEndDate;

  const clientPrefill = buildClientPrefillFromContract(doc);
  if (clientPrefill.endDate) return clientPrefill.endDate;

  const endDateIso = documentDateFieldToIso(
    doc,
    ["계약 종료일", "계약종료일", "서비스 종료일", "서비스종료일", "endDate", "contractEndDate"],
    {
      year: ["계약 종료 년도", "계약종료년도", "계약 종료 연도", "계약종료연도", "종료 연도", "종료년도", "endYear"],
      month: ["계약 종료 월", "계약종료월", "종료 월", "종료월", "endMonth"],
      day: ["계약 종료 일", "계약종료일", "종료 일", "종료일", "endDay"],
    },
  );

  return normalizeDateToYymmdd(endDateIso) ?? "";
}

function buildContractCreationPrefillFromContract(
  doc: EformsignDocument,
  metadata: EformsignDocClientSummary | undefined,
  employees: readonly Employee[],
): ContractCreationPrefill {
  const clientPrefill = buildClientPrefillFromContract(doc);
  const startDate =
    yymmddPrefillToIso(clientPrefill.startDate) ??
    documentDateFieldToIso(
      doc,
      ["계약 시작일", "계약시작일", "서비스 시작일", "서비스시작일", "startDate", "contractStartDate"],
      {
        year: ["계약 시작 년도", "계약시작년도", "계약 시작 연도", "계약시작연도", "시작 연도", "시작년도", "startYear"],
        month: ["계약 시작 월", "계약시작월", "시작 월", "시작월", "startMonth"],
        day: ["계약 시작 일", "계약시작일", "시작 일", "시작일", "startDay"],
      },
    );
  const endDate =
    yymmddPrefillToIso(clientPrefill.endDate) ??
    documentDateFieldToIso(
      doc,
      ["계약 종료일", "계약종료일", "서비스 종료일", "서비스종료일", "endDate", "contractEndDate"],
      {
        year: ["계약 종료 년도", "계약종료년도", "계약 종료 연도", "계약종료연도", "종료 연도", "종료년도", "endYear"],
        month: ["계약 종료 월", "계약종료월", "종료 월", "종료월", "endMonth"],
        day: ["계약 종료 일", "계약종료일", "종료 일", "종료일", "endDay"],
      },
    );
  const paymentDate =
    documentDateFieldToIso(
      doc,
      [...PAYMENT_RECEIPT_DATE_FIELD_IDS],
      PAYMENT_RECEIPT_DATE_PART_IDS,
    );
  const provider = providerName(doc);
  const providerPhone = formatClientPhone(
    documentFieldValue(doc, [
      "제공인력 1 연락처",
      "제공인력1연락처",
      "제공인력 연락처",
      "제공인력 전화번호",
      "관리사 연락처",
      "산후관리사 연락처",
      "caretaker1Contact",
      "caretakerContact",
      "employeePhone",
      "providerPhone",
    ]) || providerRecipientPhone(doc),
  );
  const normalizedProviderPhone = normalizePhone(providerPhone);
  const matchedEmployee =
    employees.find((employee) => {
      const nameMatches = employee.name.trim() === provider;
      if (!nameMatches) return false;
      return !normalizedProviderPhone || normalizePhone(employee.phone) === normalizedProviderPhone;
    }) ??
    employees.find((employee) => employee.name.trim() === provider);

  return { ...buildContractCreationPrefillFromClient({
    clientPrefill,
    clientId: metadata?.clientId,
    employeeId: matchedEmployee?.id,
    employeeName: matchedEmployee?.name ?? (provider !== "-" ? provider : undefined),
    employeePhone: matchedEmployee?.phone ?? providerPhone,
    dueDate: yymmddPrefillToIso(clientPrefill.dueDate),
    startDate,
    endDate,
    paymentDate,
  }), isContractReissue: true };
}

export default function ContractsPage() {
  const router = useRouter();
  const { toast } = useToast();
  // Display-only categories and labels: the built-in list is fine until the branch calendar loads.
  const { calendar } = useBusinessDayCalendar();
  const { data: employees = [] } = useEmployees();
  const clearPrefillClient = useClientDialogStore((state) => state.clearPrefillClient);
  const prefillContractCreation = useFormStore((state) => state.prefillFromContract);
  const {
    handleOpenClientFromContract,
    isClientRegistrationPending,
  } = useContractClientRegistration();
  const [activeFilter, setActiveFilter] = useState<FilterKey>("전체");
  const [activeSection, setActiveSection] = useState<ContractSectionId>("maternal-contracts");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDoc, setSelectedDoc] = useState<EformsignDocument | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTabId>("basic");
  const [deleteTargetDoc, setDeleteTargetDoc] = useState<EformsignDocument | null>(null);
  const [isDeletingDocument, setIsDeletingDocument] = useState(false);
  const [isAutomationEditorOpen, setIsAutomationEditorOpen] = useState(false);

  // Finalize (mode:"02" — staff completion) flow state
  const queryClient = useQueryClient();
  const deleteDocument = useDeleteEformsignDocument();
  const { isLoaded: isEformsignLoaded, openDocument } = useEformsign();
  const [finalizeDoc, setFinalizeDoc] = useState<EformsignDocument | null>(null);
  // null이면 직원이 고치지 않은 상태라, 고객 정보가 늦게 와도 기본 날짜가 따라 바뀐다.
  const [finalizeEndDateEdit, setFinalizeEndDateEdit] = useState<string | null>(null);
  const [isFinalizeDialogOpen, setIsFinalizeDialogOpen] = useState(false);
  const [isServiceRecordFinalizeConfirmOpen, setIsServiceRecordFinalizeConfirmOpen] = useState(false);
  const [isFinalizeSubmitting, setIsFinalizeSubmitting] = useState(false);
  const [finalizeProgress, setFinalizeProgress] = useState<HeadlessProgressState>(INITIAL_HEADLESS_PROGRESS);
  const [isFinalizeProgressOpen, setIsFinalizeProgressOpen] = useState(false);
  const [finalizeErrorHint, setFinalizeErrorHint] = useState<string | null>(null);
  const [isStaffIframeOpen, setIsStaffIframeOpen] = useState(false);
  const [staffDocumentOption, setStaffDocumentOption] = useState<EformsignDocumentOption | null>(null);
  const finalizeProgressSourceRef = useRef<EventSource | null>(null);
  const staffDocumentIdRef = useRef<string | null>(null);
  const contractOperationStateRef = useRef<ContractOperationGuardState>(new Map());
  const [, setContractOperationVersion] = useState(0);
  const isDeleteDocumentBusy = isDeletingDocument || deleteDocument.isPending;
  const canManageBranch = canManageBranchFromAuthQuery(useGetAuthUser());
  // Held apart from the button's conditions: a role refetch must not close an open editor.
  // 문서 수정 slides in inside the detail sheet. `opening` makes each visit a fresh one.
  const [valuesEdit, setValuesEdit] = useState<{ documentId: string; opening: number } | null>(null);
  const [isValuesSaving, setIsValuesSaving] = useState(false);
  const valuesEditOpeningRef = useRef(0);
  const valuesEditLeftReviewRef = useRef(false);
  // It belongs to the open document: closing the sheet or changing the document ends it.
  if (valuesEdit && valuesEdit.documentId !== selectedDoc?.id) setValuesEdit(null);

  const beginContractMutation = useCallback(
    (operation: ContractMutationOperation, resourceId: string): boolean => {
      const result = beginContractOperation(contractOperationStateRef.current, operation, resourceId);
      if (!result.accepted) return false;
      contractOperationStateRef.current = result.state;
      setContractOperationVersion((version) => version + 1);
      return true;
    },
    [],
  );

  const settleContractMutation = useCallback((presentation: ContractMutationPresentation) => {
    contractOperationStateRef.current = settleContractOperation(
      contractOperationStateRef.current,
      presentation,
    );
    setContractOperationVersion((version) => version + 1);
  }, []);

  const completeContractMutation = useCallback(
    (operation: ContractMutationOperation, resourceId: string) => {
      const next = completeContractOperation(
        contractOperationStateRef.current,
        operation,
        resourceId,
      );
      if (next === contractOperationStateRef.current) return;
      contractOperationStateRef.current = next;
      setContractOperationVersion((version) => version + 1);
    },
    [],
  );

  const cancelContractMutation = useCallback(
    (operation: ContractMutationOperation, resourceId: string) => {
      const next = cancelContractOperation(
        contractOperationStateRef.current,
        operation,
        resourceId,
      );
      if (next === contractOperationStateRef.current) return;
      contractOperationStateRef.current = next;
      setContractOperationVersion((version) => version + 1);
    },
    [],
  );

  const closeStaffIframe = useCallback(() => {
    const documentId = staffDocumentIdRef.current;
    setIsStaffIframeOpen(false);
    setIsFinalizeSubmitting(false);
    if (documentId) {
      cancelContractMutation("finalize", documentId);
      staffDocumentIdRef.current = null;
    }
  }, [cancelContractMutation]);

  useEffect(() => () => {
    finalizeProgressSourceRef.current?.close();
  }, []);

  // When iframe option is set, open the iframe + invoke SDK
  useEffect(() => {
    if (!isStaffIframeOpen || !staffDocumentOption || !isEformsignLoaded) return;
    const handle = setTimeout(() => {
      const iframeDocumentId = staffDocumentIdRef.current;
      try {
        openDocument(staffDocumentOption, STAFF_COMPLETION_IFRAME_ID, {
          onSuccess: () => {
            if (!iframeDocumentId || staffDocumentIdRef.current !== iframeDocumentId) return;
            const documentId = iframeDocumentId;
            closeStaffIframe();
            setStaffDocumentOption(null);
            setFinalizeDoc(null);
            setFinalizeEndDateEdit(null);
            completeContractMutation("finalize", documentId);
            toast({ variant: "success", description: "계약서를 완료 처리했어요" });
            queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
            [2000, 5000].forEach((delay) => {
              setTimeout(() => {
                queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
              }, delay);
            });
          },
          onError: (response) => {
            if (!iframeDocumentId || staffDocumentIdRef.current !== iframeDocumentId) return;
            const presentation = normalizeContractMutationError(response, "finalize", iframeDocumentId);
            closeStaffIframe();
            setStaffDocumentOption(null);
            settleContractMutation(presentation);
          },
          onAction: (response) => {
            if (!iframeDocumentId || staffDocumentIdRef.current !== iframeDocumentId) return;
            const t = response.type?.toLowerCase() ?? "";
            if (t.includes("cancel") || t.includes("close")) {
              closeStaffIframe();
              setStaffDocumentOption(null);
            }
          },
        });
      } catch (error) {
        if (!iframeDocumentId || staffDocumentIdRef.current !== iframeDocumentId) return;
        closeStaffIframe();
        setStaffDocumentOption(null);
        settleContractMutation(normalizeContractMutationError(error, "finalize", iframeDocumentId));
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [
    closeStaffIframe,
    isStaffIframeOpen,
    staffDocumentOption,
    isEformsignLoaded,
    openDocument,
    queryClient,
    completeContractMutation,
    settleContractMutation,
    toast,
  ]);

  // The cached summary can predate a change to the client's end date; every opening reads it again.
  const refreshDocumentClientSummaries = useCallback(() => {
    void queryClient.refetchQueries({ queryKey: ["eformsign-doc-client-names"], exact: true });
  }, [queryClient]);

  const openFinalize = (
    doc: EformsignDocument,
  ) => {
    const existingOperation = getContractOperationRecord(
      contractOperationStateRef.current,
      "finalize",
      doc.id,
    );
    if (existingOperation?.state === "in-flight" || existingOperation?.state === "blocked") {
      return;
    }
    setFinalizeDoc(doc);
    setFinalizeErrorHint(null);
    setFinalizeProgress(INITIAL_HEADLESS_PROGRESS);

    if (isServiceRecordDocument(doc, serviceRecordTemplateIds)) {
      setFinalizeEndDateEdit(null);
      setIsFinalizeDialogOpen(false);
      setIsServiceRecordFinalizeConfirmOpen(true);
      return;
    }

    refreshDocumentClientSummaries();
    setFinalizeEndDateEdit(resolveFinalizeDateInput(finalizeDoc?.id, doc.id, finalizeEndDateEdit, null));
    setIsServiceRecordFinalizeConfirmOpen(false);
    setIsFinalizeDialogOpen(true);
  };

  const closeFinalizeDialog = () => {
    setIsFinalizeDialogOpen(false);
  };

  const handleEditSendFromContract = (
    doc: EformsignDocument,
    metadata?: EformsignDocClientSummary,
  ) => {
    clearPrefillClient();
    prefillContractCreation(buildContractCreationPrefillFromContract(doc, metadata, employees));
    router.push("/contracts/new");
  };

  const handleDeleteDocumentConfirm = async () => {
    if (!deleteTargetDoc || isDeleteDocumentBusy) return;
    const target = deleteTargetDoc;
    if (!beginContractMutation("delete", target.id)) return;
    setIsDeletingDocument(true);
    try {
      const response = await deleteDocument.mutateAsync(target.id);
      if (!isContractDeleteResponseConfirmed(response, target.id)) {
        settleContractMutation(createUnknownContractMutationPresentation("delete", target.id));
        setDeleteTargetDoc(null);
        return;
      }
      completeContractMutation("delete", target.id);
      setSelectedDoc(null);
      setDeleteTargetDoc(null);
      try {
        await queryClient.invalidateQueries({ queryKey: ["eformsign-doc-client-names"] });
      } catch {
        // A confirmed delete is not made uncertain by a follow-up read refresh failure.
      }
      toast({
        variant: "success",
        description: `${contractDisplayName(
          target,
          documentClientSummaryById.get(target.id),
          true,
        )}를 삭제했어요`,
      });
    } catch (error) {
      settleContractMutation(normalizeContractMutationError(error, "delete", target.id));
      setDeleteTargetDoc(null);
    } finally {
      setIsDeletingDocument(false);
    }
  };

  const handleReceiptLinkSend = async (doc: EformsignDocument) => {
    if (!beginContractMutation("receipt", doc.id)) return;
    try {
      const result = parseReceiptLinkResult(await eformsignApi.sendReceiptLink(doc.id));
      if (result.kind !== "success") {
        settleContractMutation(createUnknownContractMutationPresentation("receipt", doc.id));
        return;
      }
      completeContractMutation("receipt", doc.id);
      toast({
        variant: "success",
        title: "서비스 종료 안내 발송 예약",
        description: `${result.clientName} 산모님께 1분 내 발송됩니다. 링크는 30일간 유효합니다.`,
      });
    } catch (error) {
      settleContractMutation(normalizeContractMutationError(error, "receipt", doc.id));
    }
  };

  const handleFinalizeSubmit = async () => {
    if (!finalizeDoc) return;
    const isServiceRecordFinalize = isServiceRecordDocument(
      finalizeDoc,
      serviceRecordTemplateIds,
    );
    const endDateIso = isServiceRecordFinalize
      ? undefined
      : yymmddToIsoDate(finalizeEndDateInput);
    const progressSteps = isServiceRecordFinalize
      ? SERVICE_RECORD_FINALIZE_PROGRESS_STEPS
      : CONTRACT_FINALIZE_PROGRESS_STEPS;
    if (!isServiceRecordFinalize && !endDateIso) {
      setFinalizeErrorHint("서비스 종료일을 6자리(YYMMDD)로 입력해주세요.");
      return;
    }
    // A refetch can start between the last render and this click; its date is not in the input yet.
    if (
      !isServiceRecordFinalize
      && finalizeEndDateEdit === null
      && queryClient.isFetching({ queryKey: ["eformsign-doc-client-names"], exact: true }) > 0
    ) return;

    const documentId = finalizeDoc.id;
    if (!beginContractMutation("finalize", documentId)) return;
    setIsFinalizeSubmitting(true);
    setFinalizeErrorHint(null);
    setIsFinalizeDialogOpen(false);
    setIsServiceRecordFinalizeConfirmOpen(false);
    setFinalizeProgress({ step: "client-started", completed: false, failed: false });
    setIsFinalizeProgressOpen(true);

    const progressId = createHeadlessProgressId("finalize");
    let progressSource: EventSource | null = null;
    let fallbackHint: "iframe" | "manual_check" | undefined;
    let transportOutcomeUnknown = false;
    let keepFinalizeSubmittingUntilIframeCloses = false;
    let operationSettled = false;

    try {
      progressSource = await openAuthenticatedEventSource(
        `/api/eformsign-docs/finalize-headless/progress?progressId=${encodeURIComponent(progressId)}`,
      );
      finalizeProgressSourceRef.current = progressSource;
      progressSource.addEventListener("progress", (event) => {
        let data: HeadlessProgressEvent;
        try { data = JSON.parse((event as MessageEvent).data) as HeadlessProgressEvent; }
        catch { return; }
        if (data.step === "failed") {
          const errorHint = getSafeHeadlessFailureMessage(data.reason);
          setFinalizeProgress((current) => {
            const next = resolveFailedHeadlessProgress(
              current,
              data.failedStep,
              progressSteps,
            );
            if (next !== current) {
              setFinalizeErrorHint(errorHint);
            }
            return next;
          });
          return;
        }
        if (!isHeadlessProgressStepKey(data.step, progressSteps)) return;
        const nextStep = data.step;
        setFinalizeProgress((current) =>
          resolveNextHeadlessProgress(current, nextStep, progressSteps),
        );
      });

      const headless = await eformsignApi.finalizeHeadless(documentId, endDateIso, progressId);
      const headlessResult = parseFinalizeHeadlessResult(headless);

      if (headlessResult.kind === "success") {
        operationSettled = true;
        completeContractMutation("finalize", documentId);
        setFinalizeProgress({ step: "sent", completed: true, failed: false });
        queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
        [2000, 5000].forEach((delay) => {
          setTimeout(() => {
            queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() });
          }, delay);
        });
        setTimeout(() => {
          setIsFinalizeProgressOpen(false);
          setIsFinalizeSubmitting(false);
          toast({
            variant: "success",
            description: `${isServiceRecordFinalize ? "제공기록지" : "계약서"}를 완료 처리했어요`,
          });
          setFinalizeDoc(null);
          setFinalizeEndDateEdit(null);
        }, 800);
        return;
      }

      fallbackHint = headlessResult.kind === "iframe" ? "iframe" : undefined;
      const unknownPresentation = headlessResult.kind === "unknown"
        ? createUnknownContractMutationPresentation("finalize", documentId)
        : undefined;
      if (unknownPresentation) {
        transportOutcomeUnknown = true;
        operationSettled = true;
        settleContractMutation(unknownPresentation);
        setIsFinalizeProgressOpen(false);
      }
      const errorHint = unknownPresentation?.message
        // The provider reason is copy-only; parser output above controls outcome and replay.
        ?? getSafeHeadlessFailureMessage(
          "reason" in headless && typeof headless.reason === "string" ? headless.reason : undefined,
        );
      setFinalizeProgress((current) => {
        const next = resolveFailedHeadlessProgress(
          current,
          undefined,
          progressSteps,
        );
        if (next !== current) {
          setFinalizeErrorHint(errorHint);
        }
        return next;
      });
    } catch (err) {
      transportOutcomeUnknown = true;
      operationSettled = true;
      const presentation = normalizeContractMutationError(err, "finalize", documentId);
      settleContractMutation(presentation);
      setIsFinalizeProgressOpen(false);
      setFinalizeProgress((current) => {
        const next = resolveFailedHeadlessProgress(
          current,
          undefined,
          progressSteps,
        );
        if (next !== current) {
          setFinalizeErrorHint(presentation.message);
        }
        return next;
      });
    } finally {
      progressSource?.close();
      finalizeProgressSourceRef.current = null;
    }

    if (!operationSettled && shouldOpenFinalizeIframe(fallbackHint, transportOutcomeUnknown)) {
      // Fallback to iframe via generateStaffDocument
      setIsFinalizeProgressOpen(false);
      try {
        // Provider credentials stay server-side; this request returns only render options.
        // Finalization fallback runs through the trusted server boundary.
        const option = await eformsignApi.generateStaffDocument(documentId, endDateIso);
        if (!isEformsignStaffDocumentOption(option)) {
          operationSettled = true;
          settleContractMutation(createUnknownContractMutationPresentation("finalize", documentId));
          setIsFinalizeProgressOpen(false);
        } else {
          staffDocumentIdRef.current = documentId;
          setStaffDocumentOption(option);
          setIsStaffIframeOpen(true);
          keepFinalizeSubmittingUntilIframeCloses = true;
        }
      } catch (fallbackErr) {
        operationSettled = true;
        settleContractMutation(normalizeContractMutationError(fallbackErr, "finalize", documentId));
      }
    }

    if (!keepFinalizeSubmittingUntilIframeCloses) {
      if (!operationSettled) {
        operationSettled = true;
        settleContractMutation(createUnknownContractMutationPresentation("finalize", documentId));
      }
      setIsFinalizeSubmitting(false);
    }
  };

  useLayoutEffect(() => { // leaving must drop the class before the next screen paints
    document.body.classList.add(CONTRACT_ROUTE_BODY_CLASS);
    return () => {
      document.body.classList.remove(CONTRACT_ROUTE_BODY_CLASS);
    };
  }, []);

  const { isAuthenticated, isLoading: isAuthLoading } = useEformsignAuth({
    requireAccessToken: false,
  });
  const refreshContractsFromEvent = useCallback(
    () => {
      invalidateContractDocumentQueries(
        queryClient,
        [
          eformsignQueryKeys.documents(),
          ["eformsign-doc-client-names"],
          ["eformsign-document-detail"],
        ],
      );
    },
    [queryClient],
  );

  useEformsignDocumentEvents({
    enabled: isAuthenticated,
    onDocsChanged: refreshContractsFromEvent,
  });

  const {
    data: serviceRecordTemplateData,
    isError: isServiceRecordTemplateQueryError,
    isFetching: isServiceRecordTemplateFetching,
    errorUpdateCount: serviceRecordTemplateErrorCount,
    refetch: refetchServiceRecordTemplate,
  } = useQuery({
    queryKey: ["eformsign-docs", "service-record-template-id"],
    queryFn: eformsignApi.getServiceRecordTemplateId,
    enabled: isAuthenticated,
    staleTime: 1000 * 60 * 5,
  });
  // react-query는 데이터가 없는 쿼리를 재조회하면 isError를 즉시 false(pending)로 되돌린다.
  // 재시도 중에도 실패 표시와 비활성 재시도 버튼이 유지되도록, 이미 실패한 적이 있는 조회가
  // 다시 진행 중인 동안은 실패로 본다.
  const isServiceRecordTemplateError =
    isServiceRecordTemplateQueryError
    || (isServiceRecordTemplateFetching && serviceRecordTemplateErrorCount > 0);

  // 제공기록지 template id는 문서 분류(제공기록지 배지·완료 플로우)와 미설정 설치에서의
  // 제공기록지 섹션 비활성 판단에 쓴다. 목록 필터 자체는 section 파라미터로 서버가
  // 결정한다(산모 계약서 = 등록된 계약서 템플릿 화이트리스트).
  const serviceRecordTemplateIds = useMemo(
    () => serviceRecordTemplateData?.templateIds
      ?? (serviceRecordTemplateData?.templateId ? [serviceRecordTemplateData.templateId] : []),
    [serviceRecordTemplateData],
  );
  const isServiceRecordTemplateResolved =
    serviceRecordTemplateData !== undefined || isServiceRecordTemplateError;
  // API section 값: 페이지 섹션 이름(maternal-contracts)을 백엔드 값(maternity)으로 매핑한다.
  const sectionParam = activeSection === "maternal-contracts"
    ? "maternity"
    : activeSection === "service-records" ? "service-records" : undefined;
  // 산모 계약서 섹션은 서버가 필터를 결정하므로 클라이언트 데이터 없이 조회 가능.
  // 제공기록지 섹션은 템플릿이 미설정된 설치에서 비활성(빈 목록)을 유지한다 —
  // section=service-records를 보내도 서버가 필터를 구성하지 못해 전체가 반환되는
  // 것을 막는 클라이언트 게이트다.
  const sectionFilterReady =
    activeSection === "automations"
    || activeSection === "maternal-contracts"
    || (isServiceRecordTemplateResolved && serviceRecordTemplateIds.length > 0);
  const debouncedSearchQuery = useDebouncedValue(searchQuery.trim(), 300);
  const statusCategoryParam = FILTER_TO_STATUS_CATEGORY[activeFilter];
  const displayStatusParam = activeFilter in FILTER_TO_DISPLAY_STATUS
    ? FILTER_TO_DISPLAY_STATUS[activeFilter as keyof typeof FILTER_TO_DISPLAY_STATUS]
    : null;

  const {
    data: documentsData,
    documents: paginatedDocuments,
    totalRows,
    branchId,
    isLoading: isDocumentsLoading,
    isSuccess: isDocumentsSuccess,
    isError: isDocumentsError,
    isRefetching: isDocumentsRefetching,
    refetch: refetchDocuments,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    isLoadMoreError,
  } = useInfiniteContracts({
    statusCategory: statusCategoryParam,
    displayStatus: displayStatusParam,
    search: debouncedSearchQuery,
    section: sectionParam,
    enabled: isAuthenticated && activeSection !== "automations" && sectionFilterReady,
  });

  // 필터 pill 카운터: 목록과 동일한 선(先)필터가 적용된 상태 신호를 받아 클라이언트에서 접는다.
  const {
    data: statusCountsData,
    isSuccess: isStatusCountsSuccess,
    isError: isStatusCountsError,
    isRefetching: isStatusCountsRefetching,
    refetch: refetchStatusCounts,
  } = useQuery({
    // "eformsign-documents" 아래에 중첩 — 문서 변이가 광역 prefix 무효화만 해도
    // (삭제 훅, 생성 플로우, 지점 전환 removeQueries) 카운터가 함께 갱신된다.
    queryKey: [
      "eformsign-documents",
      "status-counts",
      branchId ?? "unknown",
      activeSection,
      debouncedSearchQuery,
    ],
    queryFn: () =>
      eformsignApi.getStatusCounts({
        section: sectionParam,
        search: debouncedSearchQuery || undefined,
        excludeDeleted: true,
      }),
    enabled: isAuthenticated && activeSection !== "automations" && sectionFilterReady && Boolean(branchId),
    staleTime: 1000 * 60 * 5,
  });

  // 이전에 성공한 목록 데이터가 남아 있으면 템플릿 조회가 끝나지 않았거나 실패해도 행을 지우지 않는다.
  const hasListData = documentsData !== undefined || paginatedDocuments.length > 0;
  const isSectionQueryPending =
    isAuthenticated
    && sectionFilterReady
    && (
      isDocumentsLoading
      || (!isDocumentsSuccess && !isDocumentsError)
    );
  const isContractsLoading =
    isAuthLoading ||
    (isAuthenticated && !isServiceRecordTemplateResolved && !hasListData) ||
    isSectionQueryPending;
  // 건수 알약의 로딩 표시는 캐시된 행 유무와 무관하다. 행이 남아 있어도 건수는 아직 모르므로
  // 템플릿 조회가 끝나기 전에는 "0"이 아니라 스켈레톤을 보여준다(규칙 S5).
  const isStatusCountsPending =
    isAuthLoading ||
    (isAuthenticated && !isServiceRecordTemplateResolved) ||
    isSectionQueryPending ||
    (isAuthenticated && sectionFilterReady && Boolean(branchId) && !isStatusCountsSuccess && !isStatusCountsError);
  // 불러오기 실패는 "없음"이 아니다(규칙 S5). 이전에 성공한 데이터가 없는 실패는 목록 영역을
  // 오류 상태로 바꾸고, 데이터가 남아 있는 실패(재조회·다음 페이지·템플릿 조회)는 행을
  // 그대로 두고 목록 위에 안내만 얹는다.
  const isTemplateIdLoadFailed =
    activeSection === "service-records"
    && isServiceRecordTemplateError
    && serviceRecordTemplateData === undefined;
  const isTemplateIdRefreshFailed =
    activeSection === "service-records"
    && isServiceRecordTemplateQueryError
    && serviceRecordTemplateData !== undefined;
  const isListLoadFailed =
    activeSection !== "automations"
    && !hasListData
    && (isTemplateIdLoadFailed || isDocumentsError);
  const isListStale =
    activeSection !== "automations"
    && hasListData
    && (isTemplateIdLoadFailed || isTemplateIdRefreshFailed || isDocumentsError);
  const isListStaleRetrying =
    ((isTemplateIdLoadFailed || isTemplateIdRefreshFailed) && isServiceRecordTemplateFetching)
    || (isDocumentsError && (isLoadMoreError ? isFetchingNextPage : isDocumentsRefetching));
  const retryStaleList = () => {
    if (isTemplateIdLoadFailed || isTemplateIdRefreshFailed) void refetchServiceRecordTemplate();
    if (isDocumentsError) void (isLoadMoreError ? fetchNextPage() : refetchDocuments());
  };
  const isStatusCountsUnavailable = (isStatusCountsError || isTemplateIdLoadFailed) && statusCountsData === undefined;
  const isStatusCountsStale = isStatusCountsError && statusCountsData !== undefined;
  const {
    data: documentClientSummaries = [],
    isPending: isClientSummariesPending,
    isFetching: isClientSummariesFetching,
  } = useQuery({
    queryKey: ["eformsign-doc-client-names"],
    queryFn: eformsignApi.getDocumentClientNames,
    enabled: isAuthenticated,
    staleTime: 1000 * 60 * 5,
  });
  const { data: notificationLogsData = [] } = useQuery<NotificationLogRecord[]>({
    queryKey: ["messages", "logs", "all"],
    queryFn: () => fetchAllMessageLogs<NotificationLogRecord>(),
    enabled: isAuthenticated,
    staleTime: 1000 * 60,
  });
  const notificationLogs = useMemo(
    () => (Array.isArray(notificationLogsData) ? notificationLogsData : []),
    [notificationLogsData],
  );
  const { data: selectedDocDetail, isPending: isSelectedDocDetailLoading } = useQuery({
    queryKey: ["eformsign-document-detail", selectedDoc?.id],
    queryFn: () => eformsignApi.getDocument(selectedDoc!.id),
    enabled: isAuthenticated && Boolean(selectedDoc?.id),
    staleTime: 1000 * 60,
  });

  const documentClientSummaryById = useMemo(
    () => new Map(documentClientSummaries.map((summary) => [summary.documentId, summary])),
    [documentClientSummaries],
  );
  // Untouched, the date follows the summaries: it waits while they load or refetch. A failed
  // refetch leaves the cached summary in place and the date uses it; the contract's own date
  // applies only when there is no summary at all.
  const isFinalizeEndDatePending = finalizeEndDateEdit === null
    && (isClientSummariesPending || isClientSummariesFetching);
  let finalizeEndDateInput = finalizeEndDateEdit ?? "";
  if (finalizeDoc && finalizeEndDateEdit === null && !isFinalizeEndDatePending) {
    finalizeEndDateInput = contractEndDateInputValue(
      finalizeDoc,
      documentClientSummaryById.get(finalizeDoc.id)?.clientEndDate,
    );
  }

  const missingCustomerNameDocumentIds = useMemo(
    () =>
      paginatedDocuments
        .filter((doc) => !isDeletedStatusCode(doc.current_status?.status_type))
        .filter((doc) => customerName(doc) === UNKNOWN_CUSTOMER_NAME)
        .map((doc) => doc.id)
        .filter((id): id is string => Boolean(id)),
    [paginatedDocuments],
  );

  const { data: missingCustomerNameDetails = [] } = useQuery<EformsignDocument[]>({
    queryKey: ["eformsign-document-details", "missing-customer-names", missingCustomerNameDocumentIds],
    queryFn: async () => {
      const results = await Promise.allSettled(
        missingCustomerNameDocumentIds.map((documentId) => eformsignApi.getDocument(documentId)),
      );

      return results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    },
    enabled: isAuthenticated && missingCustomerNameDocumentIds.length > 0,
    staleTime: 1000 * 60 * 5,
  });

  const missingCustomerNameDetailById = useMemo(
    () => new Map(missingCustomerNameDetails.map((doc) => [doc.id, doc])),
    [missingCustomerNameDetails],
  );

  const displayDocuments = useMemo(
    () =>
      paginatedDocuments.map((doc) =>
        mergeDocumentForDisplayData(doc, missingCustomerNameDetailById.get(doc.id)),
      ),
    [paginatedDocuments, missingCustomerNameDetailById],
  );

  const selectedListDoc = useMemo(() => {
    if (!selectedDoc?.id) return null;
    return displayDocuments.find((doc) => doc.id === selectedDoc.id) ?? null;
  }, [displayDocuments, selectedDoc?.id]);

  const documentIdsSignature = useMemo(
    () => paginatedDocuments.map((doc) => doc.id).join("|"),
    [paginatedDocuments],
  );

  useEffect(() => {
    if (!isAuthenticated || !documentIdsSignature) return;
    void queryClient.invalidateQueries({ queryKey: ["eformsign-doc-client-names"] });
  }, [documentIdsSignature, isAuthenticated, queryClient]);

  const selectedDetailDoc = useMemo(() => {
    if (!selectedDoc) return null;
    return {
      ...selectedDoc,
      ...(selectedListDoc?.id === selectedDoc.id ? selectedListDoc : null),
      ...(selectedDocDetail?.id === selectedDoc.id ? selectedDocDetail : null),
    };
  }, [selectedDoc, selectedDocDetail, selectedListDoc]);

  const selectedDocMetadata = useMemo(() => {
    const selectedIds = [selectedDoc?.id, selectedDetailDoc?.id, selectedListDoc?.id];
    for (const id of selectedIds) {
      if (!id) continue;
      const metadata = documentClientSummaryById.get(id);
      if (metadata) return metadata;
    }
    return undefined;
  }, [documentClientSummaryById, selectedDetailDoc?.id, selectedDoc?.id, selectedListDoc?.id]);

  const selectedMutationOutcomes: ContractOperationRecord[] = selectedDetailDoc?.id
    ? (["delete", "finalize", "receipt"] as ContractMutationOperation[]).flatMap((operation) => {
        const record = getContractOperationRecord(
          contractOperationStateRef.current,
          operation,
          selectedDetailDoc.id,
        );
        return record ? [record] : [];
      })
    : [];

  const refreshMutationOutcome = useCallback(
    (documentId: string) => {
      refreshContractMutationStatus([
        () => queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() }),
        () => queryClient.invalidateQueries({ queryKey: ["eformsign-doc-client-names"] }),
        () => queryClient.invalidateQueries({ queryKey: ["eformsign-document-detail", documentId] }),
        () => queryClient.invalidateQueries({ queryKey: ["messages", "logs", "all"] }),
      ]);
    },
    [queryClient],
  );

  const openValuesEdit = useCallback((doc: EformsignDocument) => {
    valuesEditLeftReviewRef.current = false;
    valuesEditOpeningRef.current += 1;
    setValuesEdit({ documentId: doc.id, opening: valuesEditOpeningRef.current });
  }, []);

  const findValuesEditReturnTarget = useCallback(() => {
    // A new end date outside the review window takes 문서 수정 away with the next refetch.
    const editAction = valuesEditLeftReviewRef.current
      ? null
      : document.querySelector<HTMLElement>('[data-slot="contract-edit-values-action"]:not(:disabled)');
    return editAction ?? document.querySelector<HTMLElement>('[data-slot="contract-options-trigger"]');
  }, []);

  const refreshAfterValuesEdit = useCallback(
    (documentId: string) => {
      invalidateContractDocumentQueries(queryClient, [
        eformsignQueryKeys.documents(),
        ["eformsign-doc-client-names"],
        ["eformsign-document-detail", documentId],
        ["eformsign-document-details"],
      ]);
    },
    [queryClient],
  );

  const focusFinalizeDate = useCallback(
    (documentId: string) => {
      const targetDocument = selectedDetailDoc?.id === documentId
        ? selectedDetailDoc
        : displayDocuments.find((item) => item.id === documentId);
      if (!targetDocument || isServiceRecordDocument(targetDocument, serviceRecordTemplateIds)) return;
      refreshDocumentClientSummaries();
      setFinalizeDoc(targetDocument);
      setFinalizeEndDateEdit(resolveFinalizeDateInput(finalizeDoc?.id, documentId, finalizeEndDateEdit, null));
      setFinalizeErrorHint(null);
      setIsServiceRecordFinalizeConfirmOpen(false);
      setIsFinalizeDialogOpen(true);
      setTimeout(() => {
        const input = document.getElementById(CONTRACT_FINALIZE_END_DATE_INPUT_ID);
        if (input instanceof HTMLElement) input.focus();
      }, 0);
    },
    [
      displayDocuments,
      finalizeDoc?.id,
      finalizeEndDateEdit,
      refreshDocumentClientSummaries,
      selectedDetailDoc,
      serviceRecordTemplateIds,
    ],
  );

  // 섹션·검색·삭제 필터는 서버가 페이지 slice 이전에 적용한다.
  //
  // 서버가 페이지를 나눈 뒤에 행을 더 걷어내면 total_rows가 화면에 그려지는 수보다
  // 커진 채로 남아, 목록이 도착하자마자 사라지는 페이지를 계속 요청하게 된다.
  // 비어 있던 고객명 제외 목록을 여기서 걷어낸 이유다 — 제외가 필요해지면
  // 조회 이후가 아니라 조회 조건에 넣어야 한다.
  // 서명 완료/검토 필요는 서버의 provider-review 스코프를 공유하지만, 가르는 일은
  // 서버가 이미 한다: displayStatus를 페이지 slice 전에 적용하므로(mirror-list
  // service) 돌아온 행은 전부 해당 카테고리다. 여기서 한 번 더 거르면 행을 뺄 수만
  // 있고 더할 수는 없어서, 서버가 센 total_rows보다 화면이 적어지는 쪽으로만
  // 어긋난다. 특히 display_status가 없어 categorize가 폴백으로 검토 창을
  // 브라우저 시계로 다시 계산할 때 서버 판정과 갈릴 수 있다.
  const filteredDocuments = displayDocuments;

  const filterItems = useMemo(() => {
    if (isStatusCountsPending && !isStatusCountsSuccess && !isStatusCountsError) {
      return FILTER_LABELS.map((label) => ({ label, count: "00", skeleton: true }));
    }

    // 목록과 동일한 선(先)필터가 적용된 신호를 문서와 같은 규칙으로 접는다.
    // 건수 조회가 실패했고 보여줄 이전 값이 없으면 "0"이 아니라 알 수 없는 값으로 표시한다.
    if (isStatusCountsUnavailable) {
      return FILTER_LABELS.map((label) => ({ label, count: "—" }));
    }

    const counts = countSignalsByFilter(statusCountsData?.documents ?? [], calendar);
    return FILTER_LABELS.map((label) => ({ label, count: String(counts[label]) }));
  }, [
    calendar,
    isStatusCountsPending,
    isStatusCountsError,
    isStatusCountsSuccess,
    isStatusCountsUnavailable,
    statusCountsData,
  ]);

  const sectionsFull = useMemo(() => {
    type Section = {
      key: string;
      title: string;
      fullDocs: EformsignDocument[];
      fullCount: number;
      category: ContractCategory;
    };
    const section = (
      key: string,
      title: string,
      docs: EformsignDocument[],
      category: ContractCategory,
    ): Section => ({ key, title, fullDocs: docs, fullCount: docs.length, category });

    if (filteredDocuments.length === 0) return [];

    // 활성 뷰당 1쿼리: 서버가 이미 활성 pill 기준으로 필터·정렬(생성일 내림차순)한
    // 목록을 내려주므로, 화면은 그 목록을 단일 섹션으로 그대로 보여준다.
    if (activeFilter === "전체") {
      return [section("all", "", filteredDocuments, "in-progress")];
    }
    const SECTION_META: Record<Exclude<FilterKey, "전체">, { key: string; title: string; category: ContractCategory }> = {
      "서명 완료": { key: "signed", title: "서명 완료", category: "signed" },
      "검토 필요": { key: "in-progress", title: "검토 필요", category: "in-progress" },
      반려됨: { key: "rejected-by-reviewer", title: "반려됨", category: "rejected-by-reviewer" },
      "서명 대기": { key: "drafting", title: "서명 대기", category: "drafting" },
      "계약 완료": { key: "completed", title: "계약 완료 · 최근", category: "completed" },
      "기간 만료": { key: "expired", title: "기간 만료/반려", category: "expired" },
      "알 수 없음": { key: "unknown", title: "알 수 없음", category: "unknown" },
    };
    const meta = SECTION_META[activeFilter];
    return [section(meta.key, meta.title, filteredDocuments, meta.category)];
  }, [activeFilter, filteredDocuments]);

  // 노출 한도는 서버의 필터 적용 후 총 건수 기준 — teaser/센티널이 로드된 페이지 너머까지 이어진다.
  const maxFullCount = totalRows;

  const { visibleCount, isInitialLoad, hasMore, sentinelRef, scrollContainerRef, loadMore } =
    useListInfiniteScroll({
      resetKey: `${activeSection}::${activeFilter}::${debouncedSearchQuery}`,
      totalItems: maxFullCount,
      fallbackInitialCount: CONTRACT_LIST_INITIAL_VISIBLE_COUNT,
    });

  // 노출 창(visibleCount)이 로드된 문서 끝에 다가서면 다음 서버 페이지(6건)를 미리 당겨온다.
  // react-query가 동시 요청을 dedupe하고, 실패 후에는 자동 재시도하지 않는다(무한 루프 방지) —
  // 필터/검색/지점 변경 또는 stale 재조회가 오류 상태를 자연스럽게 초기화한다.
  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage || isLoadMoreError) return;
    if (visibleCount + CONTRACTS_NEXT_PAGE_SIZE > paginatedDocuments.length) {
      void fetchNextPage();
    }
  }, [visibleCount, paginatedDocuments.length, hasNextPage, isFetchingNextPage, isLoadMoreError, fetchNextPage]);

  const visibleSections = useMemo(
    () =>
      sectionsFull
        .map((s) => ({ ...s, docs: s.fullDocs.slice(0, visibleCount) }))
        .filter((s) => s.docs.length > 0),
    [sectionsFull, visibleCount],
  );

  const totalDocs = totalRows;
  const activeSectionLabel = activeSection === "maternal-contracts" ? "산모 계약서" : activeSection === "service-records" ? "제공기록지" : "자동화";
  const listCount = activeSection === "automations" ? undefined : isContractsLoading ? (
    <span
      className="contracts-count-placeholder skeleton-base"
      data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_header_count-placeholder"
      data-slot="contracts-count-placeholder"
      aria-label="계약서 불러오는 중"
    />
  ) : isListLoadFailed ? (
    "—"
  ) : (
    `${totalDocs}건`
  );

  const isDetailSheetOpen = Boolean(selectedDoc) || (activeSection === "automations" && isAutomationEditorOpen);
  const closeDetailSheet = () => {
    setSelectedDoc(null);
    setIsAutomationEditorOpen(false);
  };
  const closeValuesEditor = () => setValuesEdit(null);
  const cancelDeleteDocument = () => {
    if (!isDeleteDocumentBusy) setDeleteTargetDoc(null);
  };
  const cancelServiceRecordFinalize = () => {
    setIsServiceRecordFinalizeConfirmOpen(false);
    setFinalizeDoc(null);
  };

  useBackClosesLayer(isDetailSheetOpen, closeDetailSheet, { closeDisabled: isValuesSaving });
  useBackClosesLayer(selectedDoc !== null && valuesEdit !== null, closeValuesEditor, { closeDisabled: isValuesSaving });
  useBackClosesLayer(deleteTargetDoc !== null, cancelDeleteDocument, { closeDisabled: isDeleteDocumentBusy });
  useBackClosesLayer(isServiceRecordFinalizeConfirmOpen, cancelServiceRecordFinalize, { closeDisabled: isFinalizeSubmitting });
  useBackClosesLayer(isFinalizeDialogOpen && finalizeDoc !== null, closeFinalizeDialog, { closeDisabled: isFinalizeSubmitting });

  const mainSheet = (
    <MobileDetailSheet data-component="mobile_contracts_detail-sheet"
      name="contracts"
      detailDataComponent="mobile_contracts_detail-sheet_stack_detail-page"
      isOpen={isDetailSheetOpen}
      onClose={closeDetailSheet}
      closeDisabled={isValuesSaving}
      onEscape={valuesEdit ? closeValuesEditor : undefined}
      headerBack={valuesEdit ? {
        label: "돌아가기",
        ariaLabel: "계약 상세로 돌아가기",
        onClick: closeValuesEditor,
      } : undefined}
      list={
        <div
          className="shell-content contracts-list-content flex-col gap-[calc(8px*var(--glint-ui-scale,1))]"
          data-component="mobile_contracts_detail-sheet_stack_list-page_content"
          data-slot="contracts-list-content"
        >
          <MobileSectionNav
            data-component="mobile_contracts_detail-sheet_stack_list-page_content_section-nav"
            ariaLabel="계약 문서 섹션"
            items={CONTRACT_SECTIONS}
            activeId={activeSection}
            onSelect={(sectionId) => {
              setActiveSection(sectionId);
              setActiveFilter("전체");
              setIsAutomationEditorOpen(false);
              setSelectedDoc(null);
            }}
          />
          {activeSection === "maternal-contracts" && branchId && (isAuthenticated || isAuthLoading) ? (
            <ContractDocumentJobsNotice
              key={branchId}
              branchId={branchId}
              enabled={isAuthenticated}
              onContractsChanged={refreshContractsFromEvent}
              data-component="mobile_contracts_detail-sheet_stack_list-page_content_document-jobs"
            />
          ) : null}

          {activeSection === "maternal-contracts" && (
            <ContractLinkConfirmationsNotice data-component="mobile_contracts_detail-sheet_stack_list-page_content_link-confirmations" branchId={branchId} />
          )}
          <ListCard
            data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card"
            title={activeSectionLabel}
            count={listCount}
            actionLabel={activeSection === "maternal-contracts" ? "계약 작성" : undefined}
            actionHref={activeSection === "maternal-contracts" ? "/contracts/new" : undefined}
            filters={activeSection === "automations" ? [] : filterItems}
            activeFilter={activeFilter}
            onFilterChange={(label) => setActiveFilter(label as FilterKey)}
            scrollRef={activeSection === "automations" ? undefined : scrollContainerRef}
            loadMore={activeSection === "automations" ? false : isContractsLoading ? (
              <div
                className="contracts-load-more-placeholder skeleton-base"
                data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_load-more_placeholder"
                data-slot="contracts-load-more-placeholder"
                aria-hidden="true"
              />
            ) : isInitialLoad && hasMore}
            onLoadMore={activeSection === "automations" ? undefined : loadMore}
            isLoadingMore={isFetchingNextPage}
            beforeScroll={activeSection === "automations" ? undefined : (
              <>
                {isStatusCountsError && (isStatusCountsUnavailable || isStatusCountsStale) && !isTemplateIdLoadFailed ? (
                  <QueryErrorState
                    dataComponent="mobile_contracts_detail-sheet_stack_list-page_content_list-card_counts-error"
                    size="inline"
                    title={isStatusCountsUnavailable
                      ? "상태별 건수 정보를 불러오지 못했습니다"
                      : "최신 건수 정보를 불러오지 못했습니다"}
                    isRetrying={isStatusCountsRefetching}
                    onRetry={() => void refetchStatusCounts()}
                  />
                ) : null}
                {isListStale ? (
                  <QueryErrorState
                    dataComponent="mobile_contracts_detail-sheet_stack_list-page_content_list-card_stale-error"
                    size="inline"
                    title="최신 정보를 불러오지 못했습니다"
                    isRetrying={isListStaleRetrying}
                    onRetry={retryStaleList}
                  />
                ) : null}
              </>
            )}
            beforeFilters={activeSection === "automations" ? undefined : (
              <MobileSearchBar
                data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_search"
                placeholder="고객명, 문서명, 문서 번호 검색"
                label="contracts"
                value={searchQuery}
                onChange={setSearchQuery}
              />
            )}
          >
            {activeSection === "automations" ? (
              <ContractAutomationsPanel
                data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_automations"
                onEdit={() => setIsAutomationEditorOpen(true)}
              />
            ) : isContractsLoading ? (
              <ContractListLoadingRows
                data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_loading-row"
                rowCount={CONTRACT_LIST_INITIAL_VISIBLE_COUNT}
                serviceRecords={activeSection === "service-records"}
              />
            ) : isListLoadFailed ? (
              <QueryErrorState
                dataComponent="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_load-error"
                size="panel"
                title={`${activeSectionLabel} 정보를 불러오지 못했습니다`}
                isRetrying={isTemplateIdLoadFailed ? isServiceRecordTemplateFetching : isDocumentsRefetching}
                onRetry={() => void (isTemplateIdLoadFailed ? refetchServiceRecordTemplate() : refetchDocuments())}
              />
            ) : visibleSections.length === 0 ? (
              <div
                style={{
                  padding: "32px 16px",
                  textAlign: "center",
                  fontSize: "0.82rem",
                  color: "hsl(var(--v3-text-muted))",
                }}
                data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_empty"
              >
                {searchQuery.trim() || activeFilter !== "전체"
                  ? `조건에 맞는 ${activeSectionLabel}가 없습니다.`
                  : `등록된 ${activeSectionLabel}가 없습니다.`}
              </div>
            ) : (
              <>
                {visibleSections.map((section) => (
                <div className="section-block" key={section.key}>
                  {section.docs.map((doc) => {
                    const cat = categorize(doc, calendar);
                    const tones = categoryTones(cat);
                    const meta = progressLabel(doc, calendar);
                    const isServiceRecordRow = activeSection === "service-records";
                    const mappedCustomerName = documentClientSummaryById.get(doc.id)?.clientName.trim();
                    const documentCustomerName = customerName(doc).trim();
                    const serviceRecordCustomerName = mappedCustomerName
                      || (documentCustomerName !== UNKNOWN_CUSTOMER_NAME ? documentCustomerName : "이름 없음");
                    const name = isServiceRecordRow
                      ? serviceRecordCustomerName === "-" ? "이름 없음" : serviceRecordCustomerName
                      : contractDisplayName(doc);
                    // 071 on a 제공기록지 keeps today's danger reading (계약-04 scopes 반려됨 to
                    // contracts); on a contract it is the solid 반려됨 pill.
                    const isRejectedByReviewer = cat === "rejected-by-reviewer";
                    const badgeLabel = isServiceRecordRow
                      ? isRejectedByReviewer
                        ? SERVICE_RECORD_REVIEWER_REJECTED_LABEL
                        : mapDocStatusLabel(doc.current_status, doc.contract_end_date, doc.display_status, calendar)
                      : tones.badge;

                    return (
                      <ListItemRow
                        key={doc.id}
                        className={isServiceRecordRow ? "service-record-list-item" : undefined}
                        data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row"
                        left={
                          <div
                            className={`list-avatar av-${tones.badgeTone}`}
                            data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_avatar"
                          >
                            {cat === "completed" ? (
                              <FileCheck2 size={16} strokeWidth={2.25} />
                            ) : cat === "drafting" ? (
                              <SquarePen size={16} strokeWidth={2.25} />
                            ) : (
                              <FileText size={16} strokeWidth={2.25} />
                            )}
                          </div>
                        }
                        name={name}
                        meta={
                          isServiceRecordRow ? (
                            <>
                              <span data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_subtitle">제공기록지</span>
                              <span
                                className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
                                data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_dates"
                              >
                                <span
                                  className="inline-flex items-center gap-1 whitespace-nowrap"
                                  data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_dates_sent-date"
                                >
                                  <Calendar className="size-3 shrink-0" />
                                  발송 {formatDate(doc.created_date)}
                                </span>
                                {cat === "completed" ? (
                                  <span
                                    className="inline-flex items-center gap-1 whitespace-nowrap"
                                    data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_dates_completed-date"
                                  >
                                    <CheckCircle2 className="size-3 shrink-0" />
                                    완료 {formatDate(doc.updated_date)}
                                  </span>
                                ) : null}
                              </span>
                            </>
                          ) : (
                            <span
                              className={
                                tones.badgeMini === "muted" || cat === "completed"
                                  ? "step-label muted"
                                  : "step-label"
                              }
                            >
                              {meta}
                            </span>
                          )
                        }
                        metaClassName={isServiceRecordRow ? "list-meta flex flex-col items-start gap-0.5" : undefined}
                        right={
                          isRejectedByReviewer && !isServiceRecordRow ? (
                            <StatusPill
                              data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_right_status"
                              data-slot="status-badge"
                              variant="rejected_by_reviewer"
                              size="sm"
                            >
                              {badgeLabel}
                            </StatusPill>
                          ) : (
                            <Badge
                              data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_row_right_status"
                              label={badgeLabel}
                              tone={tones.badgeTone}
                            />
                          )
                        }
                        onClick={() => {
                          setSelectedDoc(doc);
                          setActiveTab("basic");
                        }}
                      />
                    );
                  })}
                </div>
                ))}
                {!isInitialLoad && hasMore && (
                  <ListLoadMoreSentinel
                    sentinelRef={sentinelRef}
                    isLoading={isFetchingNextPage}
                    data-component="mobile_contracts_detail-sheet_stack_list-page_content_list-card_body_load-sentinel"
                  />
                )}
              </>
            )}
          </ListCard>
        </div>
      }
      detail={
        activeSection === "automations" && isAutomationEditorOpen ? (
          <ContractAutomationEditor onClose={() => setIsAutomationEditorOpen(false)} />
        ) : selectedDetailDoc ? (
          <SlidingCard
            data-component="mobile_contracts_detail-sheet_stack_detail-page_slide"
            chrome="plain"
            open={valuesEdit !== null}
            detailKey={valuesEdit ? String(valuesEdit.opening) : null}
            returnFocus={findValuesEditReturnTarget}
            list={
              <ContractDetailContent
                doc={selectedDetailDoc}
                metadata={selectedDocMetadata}
                isServiceRecord={isServiceRecordDocument(
                  selectedDetailDoc,
                  serviceRecordTemplateIds,
                )}
                notificationLogs={notificationLogs}
                activeTab={activeTab}
                onTabChange={setActiveTab}
                onFinalize={openFinalize}
                onOpenClient={handleOpenClientFromContract}
                isClientRegistrationPending={isClientRegistrationPending}
                isDetailLoading={isSelectedDocDetailLoading}
                onEditSend={handleEditSendFromContract}
                onDeleteRequest={(doc) => {
                  const operation = getContractOperationRecord(
                    contractOperationStateRef.current,
                    "delete",
                    doc.id,
                  );
                  if (operation?.state === "in-flight" || operation?.state === "blocked") return;
                  setDeleteTargetDoc(doc);
                }}
                mutationOutcomes={selectedMutationOutcomes}
                onRefreshMutationOutcome={refreshMutationOutcome}
                onSendReceiptLink={handleReceiptLinkSend}
                onFocusFinalizeDate={focusFinalizeDate}
                onEditValues={canManageBranch ? openValuesEdit : undefined}
              />
            }
            detail={valuesEdit ? (
              <ContractReviewEditPane
                key={valuesEdit.opening}
                data-component="mobile_contracts_detail-sheet_stack_detail-page_edit"
                documentId={valuesEdit.documentId}
                opening={valuesEdit.opening}
                onSavingChange={setIsValuesSaving}
                onClose={(leavesReview) => {
                  valuesEditLeftReviewRef.current = Boolean(leavesReview);
                  // A view already left must not close the one opened after it.
                  setValuesEdit((current) => (current?.opening === valuesEdit.opening ? null : current));
                }}
                onDocumentChanged={(saved) => {
                  refreshAfterValuesEdit(valuesEdit.documentId);
                  // A completion date typed before the new end date is out of date; prefill again.
                  if (saved?.contractEndDate !== undefined && finalizeDoc?.id === valuesEdit.documentId) {
                    setFinalizeEndDateEdit(null);
                  }
                }}
              />
            ) : null}
          />
        ) : (
          <div className="detail-body" />
        )
      }
    />
  );

  return (
    <>
      {mainSheet}

      <MobileTwoButtonModal
        data-component="mobile_contracts_delete-confirmation_modal"
        open={deleteTargetDoc !== null}
        title="계약서 삭제"
        description="전자문서가 취소되어 수신자가 더 이상 서명할 수 없어요. 복구할 수 없어요. 계약서를 삭제할까요?"
        cancelLabel="취소"
        confirmLabel="삭제"
        loading={isDeleteDocumentBusy}
        onOpenChange={(open) => {
          if (!open) cancelDeleteDocument();
        }}
        onCancel={cancelDeleteDocument}
        onConfirm={handleDeleteDocumentConfirm}
      />

      <MobileTwoButtonModal
        data-component="mobile_contracts_finalize-confirmation_modal"
        open={isServiceRecordFinalizeConfirmOpen}
        title="완료할까요?"
        cancelLabel="취소"
        confirmLabel="완료"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isFinalizeSubmitting}
        onOpenChange={(open) => {
          if (!open && !isFinalizeSubmitting) cancelServiceRecordFinalize();
        }}
        onCancel={cancelServiceRecordFinalize}
        onConfirm={handleFinalizeSubmit}
      />

      <MobileTwoButtonModal
        data-component="mobile_contracts_finalize-dialog"
        open={isFinalizeDialogOpen && finalizeDoc !== null}
        title="최종 확인"
        description="계약을 완료 처리하기 전에 서비스 종료일을 확인해주세요."
        cancelLabel="취소"
        confirmLabel="완료"
        confirmVariant="default"
        actionOrder="cancel-confirm"
        loading={isFinalizeSubmitting}
        confirmDisabled={isFinalizeEndDatePending}
        onOpenChange={(open) => {
          if (!open && !isFinalizeSubmitting) closeFinalizeDialog();
        }}
        onCancel={closeFinalizeDialog}
        onConfirm={handleFinalizeSubmit}
      >
        <ContractFinalizeEndDateField
          value={finalizeEndDateInput}
          placeholder={isFinalizeEndDatePending ? "종료일 불러오는 중" : "YYMMDD"}
          errorHint={finalizeErrorHint}
          onValueChange={setFinalizeEndDateEdit}
        />
      </MobileTwoButtonModal>

      <HeadlessProgressModal
        open={isFinalizeProgressOpen}
        title="최종 확인 처리 중"
        steps={
          finalizeDoc && isServiceRecordDocument(finalizeDoc, serviceRecordTemplateIds)
            ? SERVICE_RECORD_FINALIZE_PROGRESS_STEPS
            : CONTRACT_FINALIZE_PROGRESS_STEPS
        }
        progress={finalizeProgress}
        errorHint={finalizeErrorHint}
        data-component="mobile_contracts_finalize-progress"
      />

      {isStaffIframeOpen ? (
        <ContractStaffIframeModal iframeId={STAFF_COMPLETION_IFRAME_ID} onClose={closeStaffIframe} />
      ) : null}

    </>
  );
}
