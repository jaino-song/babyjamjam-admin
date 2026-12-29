"use client";


import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryState,
  type QueryStatus,
} from "@tanstack/react-query";
import type { EformsignDocClientSummary } from "@babyjamjam/shared/types/eformsign";
import {
  CONTRACT_DOC_DISPLAY_STATUS_LABELS,
  isContractReceiptSendable,
} from "@babyjamjam/shared/constants/eformsign-doc-status";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import type { KrBusinessDayCalendar } from "@/lib/date/business-days";
import { formatKoreanPhoneNumber, normalizeKoreanPhoneDigits } from "@/lib/phone";
import {
  FileText,
  FileSignature,
  ClipboardList,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Send,
  Calendar,
  User,
  Mail,
  MoreVertical,
  Eye,
  MapPin,
  Briefcase,
  Bell,
  Workflow,
} from "lucide-react";
import {
  useContractClientCandidate,
  useDeleteEformsignDocument,
} from "@/hooks/useEformsignDocuments";
import { useEformsignAuth } from "@/hooks/useEformsignAuth";
import { useEformsignDocsLiveStream } from "@/hooks/useEformsignDocsLiveStream";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useInfiniteContracts, type ContractsSectionParam } from "@/hooks/useInfiniteContracts";
import { normalizeFinalizeEndDate, useContractFinalizeEndDate } from "@/features/contracts/use-contract-finalize-end-date";
import { ServiceRecordHeaderCard } from "@/features/service-records/components/ServiceRecordHeaderCard";
import { useClientServiceRecords } from "@/features/service-records/hooks/use-service-records";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import type { EformsignDocument, EformsignStatusCountsResponse } from "@/lib/eformsign/types";
import { useDebounce } from "use-debounce";
import {
  DocumentFilterType,
  type DocumentStatusCategory,
  contractStatusBadgeType,
  isCustomerSignedDisplayStatus,
  mapDocStatusLabel,
  resolveDocDisplayStatus,
  calendarForEndDate,
  getStatusCategory,
  foldContractStats,
} from "@/lib/eformsign/status-codes";
import {
  SplitLayout,
  ListPanel,
  DetailPanel,
  DetailTabs,
  DetailTabPanels,
  StatusBadge,
  InfoCard,
  InfoRow,
  ActivityTimeline,
  AnimatedSlotList,
  HeaderActionButton,
  SteppedWizardStepper,
  Stepper,
  EmptyState,
  PageSection,
  ListEmptyState,
  DetailEmptyState,
  SectionNav,
} from "@/components/app/v3";
import { ContractDetailLoadState } from "@/components/app/contracts/ContractDetailLoadState";
import { ContractStatsBar } from "@/components/app/contracts/ContractStatsBar";
import { ContractLinkConfirmationsNotice } from "@/components/app/contracts/ContractLinkConfirmationsNotice";
import { ContractAutomationsManager } from "@/components/app/contracts/ContractAutomationsManager";
import { EformsignBackupHistory } from "@/components/app/contracts/EformsignBackupHistory";
import { useInitialUser } from "@/providers/UserProvider";
import { ROLES } from "@/lib/constants/roles";
import type { StatusType } from "@/components/app/v3";
import { isBranchContextAligned, useActiveBranchId } from "@/features/system-templates/branch-context";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { ClientFormDialog } from "@/components/app/clients/ClientFormDialog";
import { ReceiptSendConfirmDialog } from "@/components/app/contracts/ReceiptSendConfirmDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField, FormHelperText, FormTextInput } from "@/components/app/ui/form-section";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { eformsignApi, withEformsignReauth, type EnqueueEformsignDocumentJobResponse } from "@/services/api";
import { cn } from "@/lib/utils";
import {
  extractDocumentAddress,
  extractDocumentContactInfo,
  extractDocumentFieldValue,
  extractDocumentFieldValues,
  extractCustomerSignedTimestamp,
  extractOpenEvents,
  extractReRequestEvents,
} from "@/lib/eformsign/document-details";
import { resolveDocumentCustomerName } from "@/lib/eformsign/display-name";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import { describeReceiptLinkError } from "@/lib/receipt-link";
import { formatIsoDateInput } from "@/lib/date/format-iso-input";
import { useAllVoucherPriceInfos } from "@/hooks/useVoucherData";
import { inferVoucherDurationFromAmounts } from "@/lib/voucher/duration";
import { contractCandidateToClientPrefill } from "@/lib/client/contract-client-prefill";
import { ContractsListItem } from "@/components/app/contracts/ContractsListItem";
import {
  ContractReviewActionButton,
  type ContractReviewAction,
} from "@/components/app/contracts/ContractReviewActionButton";
import {
  ContractCreationForm,
  CONTRACT_CREATION_STEPPER_STEPS,
} from "@/components/app/contracts/ContractCreationForm";
import { useFormStore } from "@/stores/form-store";
import { DocumentJobRecoveryDialog } from "@/components/app/contracts/DocumentJobRecoveryDialog";
import {
  HeadlessProgressStepper,
  type HeadlessProgressState,
  type HeadlessProgressStep,
} from "@/components/app/eformsign/HeadlessProgressStepper";
import { useEnqueueEformsignDocumentFinalization } from "@/hooks/useEformsignDocumentJobs";

const FINALIZE_PROGRESS_STEPS: readonly HeadlessProgressStep[] = [
  { key: "client-started", label: "전자문서 클라이언트 시작", errorLabel: "전자문서 클라이언트 시작 실패" },
  { key: "info-inserted", label: "서비스 종료일 적용중", errorLabel: "서비스 종료일 적용 실패" },
  { key: "creating", label: "전자문서 최종 확인중", errorLabel: "전자문서 최종 확인 실패" },
  { key: "sent", label: "전자문서 처리 완료", errorLabel: "전자문서 처리 실패" },
];

const SERVICE_RECORD_FINALIZE_PROGRESS_STEPS: readonly HeadlessProgressStep[] =
  FINALIZE_PROGRESS_STEPS.filter((step) => step.key !== "info-inserted");

const INITIAL_FINALIZE_PROGRESS: HeadlessProgressState = {
  step: null,
  completed: false,
  failed: false,
};

function createFinalizeProgressId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `finalize-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const documentClientSummariesKey = (branchId: string | null) => ["eformsign-client-names", branchId] as const;

const ContractDocumentPreviewModal = dynamic(
  () =>
    import("@/components/app/contracts/ContractDocumentPreviewModal").then(
      (module) => module.ContractDocumentPreviewModal
    ),
  { ssr: false }
);


const TAB_ITEMS = [
  { label: "전체", value: "all" },
  { label: "대기", value: "in-progress" },
  { label: "완료", value: "completed" },
  { label: "기간 만료", value: "expired" },
];

const SERVICE_RECORD_TAB_ITEMS = [
  { label: "전체", value: "all" },
  { label: "진행중", value: "in-progress" },
  { label: "완료", value: "completed" },
];

const DETAIL_TABS = [
  { key: "document", label: "문서정보" },
  { key: "provider", label: "제공인력 정보" },
  { key: "service", label: "서비스 정보" },
] as const;

type DetailTabKey = (typeof DETAIL_TABS)[number]["key"];

type InfoCardRow = {
  label: string;
  value: React.ReactNode;
  /** Wait on this one value while the rest of the card keeps its confirmed content. */
  waiting?: boolean;
  /** Visible lines of the value box (default 1); a longer value scrolls inside the box. */
  lines?: 1 | 2 | 3;
};

function matchesDocumentStatusTab(doc: EformsignDocument, tab: string): boolean {
  if (tab === "all") return true;
  return getStatusCategory(doc.current_status?.status_type) === tab;
}

function formatDate(timestamp: number): string {
  return formatDateForDisplay(timestamp);
}

// The on-screen fallback for an unresolved customer name (see `customerName` below).
// Off-screen copy — e.g. the receipt-link send confirmation's "OO 산모님께 …" — must
// treat this as "no name" rather than pass the dash through as a literal name.
const CUSTOMER_NAME_PLACEHOLDER = "–";

// A date of the same shape as every real one, only to size a loading chip value.
const DATE_CHIP_SIZER = formatDate(Date.UTC(2000, 10, 22, 12));

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function getSignatureProgress(
  category: DocumentStatusCategory,
  hasOpenedDocument: boolean,
  isCustomerSigned: boolean,
  isVoided = false,
) {
  const isCompleted = category === "completed";
  const isSigned = isCompleted || isCustomerSigned;
  const steps = [
    { label: "문서 생성", done: true },
    { label: "발송 완료", done: true },
    { label: "이용자 문서 열람", done: isSigned || hasOpenedDocument },
    { label: "이용자 서명 완료", done: isSigned },
    { label: isCompleted ? "제공기관 검토 완료" : "제공기관 검토 필요", done: isCompleted },
    { label: "계약서 완료", done: isCompleted },
  ];
  if (!isVoided) {
    return steps;
  }
  // A voided contract is closed: it shows only the stages it actually reached, ending in 파기됨,
  // so no un-reached stage (or live 제공기관 검토 필요 / 계약서 완료) stays ahead of the void.
  return [
    ...steps.filter((step) => step.done),
    { label: CONTRACT_DOC_DISPLAY_STATUS_LABELS.voided, done: true },
  ];
}

function formatCurrencyValue(value: string | null | undefined): string {
  if (!value) {
    return "–";
  }

  const digits = value.replace(/[^\d]/g, "");
  if (!digits) {
    return value;
  }

  return `${Number(digits).toLocaleString("ko-KR")}원`;
}

function formatFieldDate(year?: string | null, month?: string | null, day?: string | null): string | null {
  if (!year || !month || !day) {
    return null;
  }

  const normalizedYear = year.length === 2 ? `20${year}` : year;
  return formatDateForDisplay(
    `${normalizedYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
    "",
  ) || null;
}

function formatSingleFieldDate(
  value?: string | null,
  formatUnmatchedDate?: (value: string) => string | null,
): string | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(
    /^(\d{2,4})\s*(?:년|[./-])\s*(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})\s*(?:일)?\.?$/
  );
  if (!match) {
    if (formatUnmatchedDate) return formatUnmatchedDate(trimmed);
    const looksLikeDate = /\d{4}/.test(trimmed) && /[-./]/.test(trimmed);
    return looksLikeDate ? formatDateForDisplay(trimmed, trimmed) : trimmed;
  }

  const [, year, month, day] = match;
  return formatFieldDate(year, month, day);
}

function extractFieldDate(
  document: Pick<EformsignDocument, "fields" | "detail_template_info"> | null | undefined,
  aliases: {
    year: string[];
    month: string[];
    day: string[];
    full?: string[];
  },
  formatUnmatchedDate?: (value: string) => string | null,
): string | null {
  const splitDate = formatFieldDate(
    extractDocumentFieldValue(document, aliases.year),
    extractDocumentFieldValue(document, aliases.month),
    extractDocumentFieldValue(document, aliases.day)
  );
  if (splitDate) {
    return splitDate;
  }

  return formatSingleFieldDate(
    aliases.full ? extractDocumentFieldValue(document, aliases.full) : null,
    formatUnmatchedDate,
  );
}

const CONTRACT_END_DATE_ALIASES = {
  year: ["계약 종료 년도", "계약종료년도", "endYear"],
  month: ["계약 종료 월", "계약종료월", "endMonth"],
  day: ["계약 종료 일", "계약종료일", "endDay"],
  full: ["계약 종료일", "계약종료일", "endDate", "contractEndDate"],
};

function pickServiceDaysValue(values: string[]): string | null {
  const matchedValue = values.find((value) => /^\d+일?$/.test(value.trim()));
  if (!matchedValue) {
    return null;
  }

  return matchedValue.endsWith("일") ? matchedValue : `${matchedValue}일`;
}

function pickContractDurationValue(values: string[]): string | null {
  const rangeValue =
    values.find((value) => value.includes("~")) ??
    values.find((value) => /\s-\s/.test(value));
  if (!rangeValue) {
    return null;
  }

  const dateParts = rangeValue.includes("~")
    ? rangeValue.split(/\s*~\s*/)
    : rangeValue.split(/\s+-\s+/);
  if (dateParts.length !== 2) {
    return rangeValue;
  }

  const [startDate, endDate] = dateParts;
  const formattedStartDate = formatSingleFieldDate(startDate) ?? startDate;
  const formattedEndDate = formatSingleFieldDate(endDate) ?? endDate;
  return `${formattedStartDate} ~ ${formattedEndDate}`;
}

function normalizeDocumentYear(value: string | null | undefined, fallbackTimestamp: number): number {
  const digits = value?.replace(/[^\d]/g, "") ?? "";
  if (digits) {
    const normalized = digits.length === 2 ? `20${digits}` : digits.slice(0, 4);
    const year = Number(normalized);
    if (Number.isInteger(year) && year >= 2000 && year <= 2999) {
      return year;
    }
  }

  return new Date(fallbackTimestamp).getFullYear();
}
function InfoRowsCard({
  "data-component": dataComponent,
  title,
  rows,
  loading = false,
  className,
}: {
  "data-component": string;
  title: string;
  rows: InfoCardRow[];
  loading?: boolean;
  className?: string;
}) {
  return (
    <InfoCard data-component={dataComponent} title={title} className={className}>
      {rows.map((row, index) => (
        <InfoRow
          key={row.label}
          data-component={`${dataComponent}_row-${index + 1}`}
          label={row.label}
          lineBox="fixed"
          lines={row.lines}
          loading={loading || row.waiting}
          skeletonClassName={row.label === "주소" ? "w-[78%]" : ["w-24", "w-20", "w-28", "w-32", "w-36", "w-24"][index % 6]}
          value={row.value}
        />
      ))}
    </InfoCard>
  );
}

const contractDetailQueryKey = (documentId: string) =>
  ["eformsign-documents", "detail", documentId] as const;

// A detail response may back a submission only while it is a settled success: a refetch in
// flight, an invalidation or a rejected refetch (which keeps the cached data for display)
// means the cached signature state may no longer match the server. The response must also be
// for the requested document: another document's data never backs this document's submission.
function isContractDetailQueryCurrent(
  state: QueryState<EformsignDocument> | undefined,
  documentId: string,
): boolean {
  return (
    state !== undefined &&
    state.data !== undefined &&
    state.data.id === documentId &&
    state.status === "success" &&
    state.fetchStatus === "idle" &&
    !state.isInvalidated
  );
}

function readContractDetailQueryState(queryClient: QueryClient, documentId: string) {
  return queryClient.getQueryState<EformsignDocument>(contractDetailQueryKey(documentId));
}

function canReRequestDocument(doc: EformsignDocument): boolean {
  return (
    getStatusCategory(doc.current_status?.status_type) === "in-progress" &&
    doc.current_status?.step_type === "05" &&
    Boolean(doc.current_status?.step_index)
  );
}

const NAV_SECTIONS = [
  { id: "maternity", label: "산모 계약서", icon: FileSignature },
  { id: "service-records", label: "제공기록지", icon: ClipboardList },
  { id: "caregiver", label: "제공인력 계약서", icon: Briefcase, disabled: true },
  { id: "documents", label: "전자문서 목록", icon: FileText, disabled: true },
  { id: "notifications", label: "알림 설정", icon: Bell, disabled: true },
  { id: "automations", label: "자동화", icon: Workflow },
  { id: "backups", label: "전자문서 백업", icon: FileText },
] as const;

type SectionId = (typeof NAV_SECTIONS)[number]["id"];

export default function ContractsPage() {
  const isOwner = useInitialUser()?.role === ROLES.owner;
  const router = useRouter();
  // Display-only (status labels, stat counts): the built-in calendar stands in while it loads.
  const { calendar } = useBusinessDayCalendar();
  const searchParams = useSearchParams();
  const [activeSection, setActiveSection] = useState<SectionId>("maternity");
  const [activeTab, setActiveTab] = useState<string>("all");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [hasContractCreationSession, setHasContractCreationSession] = useState(false);
  // A creation form is open (shown or hidden behind a document), whatever its step. The
  // form reports a session only while it is processing, so this is what keeps an ordinary
  // editing draft mounted — and its component-local state — when the user looks away.
  // Cleared only by an explicit close, cancel, or successful submit (handleCloseContractCreation).
  const [hasOpenCreationDraft, setHasOpenCreationDraft] = useState(false);
  const [contractCreationActiveStep, setContractCreationActiveStep] = useState(0);
  const [deleteTargetDocumentId, setDeleteTargetDocumentId] = useState<string | null>(null);
  const [registerClientDocumentId, setRegisterClientDocumentId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [serviceRecordActiveTab, setServiceRecordActiveTab] = useState("all");
  const [serviceRecordSearchQuery, setServiceRecordSearchQuery] = useState("");
  const [selectedServiceRecordDocId, setSelectedServiceRecordDocId] = useState<string | null>(null);
  const [recoverJobId, setRecoverJobId] = useState<string | null>(null);
  const [contractCreationFormKey, setContractCreationFormKey] = useState(0);
  const { isAuthenticated, isLoading: isLoadingAuth, error: authError } = useEformsignAuth({
    requireAccessToken: false,
    syncOnWindowFocus: false,
  });
  const activeBranchId = useActiveBranchId();
  const isStatsBranchContextReady = isBranchContextAligned(activeBranchId);
  useEformsignDocsLiveStream(isAuthenticated);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const deleteDocument = useDeleteEformsignDocument();
  const registerCandidateQuery = useContractClientCandidate(registerClientDocumentId);
  const registerClientPrefill = useMemo(
    () => (registerCandidateQuery.data
      ? contractCandidateToClientPrefill(registerCandidateQuery.data)
      : undefined),
    [registerCandidateQuery.data],
  );
  const registerClientOpen =
    registerClientDocumentId !== null
    && (registerCandidateQuery.isSuccess || registerCandidateQuery.isError);
  useEffect(() => {
    if (registerClientDocumentId !== null && registerCandidateQuery.isError) {
      toast({
        variant: "destructive",
        title: "계약 정보를 불러오지 못했어요",
        description: "고객 정보를 직접 입력해 주세요",
      });
    }
  }, [registerCandidateQuery.isError, registerClientDocumentId, toast]);
  const {
    data: documentClientSummaries = [],
    isPending: isClientSummariesPending,
    status: clientSummariesStatus,
    fetchStatus: clientSummariesFetchStatus,
  } = useQuery({
    queryKey: documentClientSummariesKey(activeBranchId),
    queryFn: async () => {
      if (activeBranchId && !isBranchContextAligned(activeBranchId)) throw new Error("Active branch changed");
      const summaries = await eformsignApi.getDocumentClientNames();
      if (activeBranchId && !isBranchContextAligned(activeBranchId)) throw new Error("Active branch changed");
      return summaries;
    },
    enabled: isAuthenticated,
    staleTime: 1000 * 60 * 5,
  });
  const documentClientSummaryById = useMemo(
    () => new Map(documentClientSummaries.map((summary) => [summary.documentId, summary])),
    [documentClientSummaries],
  );
  const resolveCustomerName = useCallback(
    (doc: EformsignDocument | null): string | null => {
      if (!doc) return null;
      const mappedName = documentClientSummaryById.get(doc.id)?.clientName.trim();
      return resolveDocumentCustomerName(doc, mappedName);
    },
    [documentClientSummaryById],
  );
  const activeListTab = activeSection === "service-records" ? serviceRecordActiveTab : activeTab;
  const filterType: DocumentFilterType = activeListTab === "all" ? null : (activeListTab as DocumentFilterType);
  // Search is applied server-side (chosung-aware), so each keystroke would be a
  // request — debounce to one request per pause, matching mobile's
  // useDebouncedValue(searchQuery.trim(), 300). Each surface debounces its own
  // term so a section switch immediately uses that section's settled term.
  const [debouncedSearchQuery] = useDebounce(searchQuery.trim(), 300);
  const [debouncedServiceRecordSearchQuery] = useDebounce(serviceRecordSearchQuery.trim(), 300);
  const activeSearchQuery =
    activeSection === "service-records" ? debouncedServiceRecordSearchQuery : debouncedSearchQuery;
  // 템플릿 필터는 section 파라미터로 서버가 결정한다(산모 계약서 = 등록된 계약서
  // 템플릿 화이트리스트, 제공기록지 = 설정된 티어 템플릿). 클라이언트는 어느 섹션의
  // 목록인지만 알려준다 — frontend와 mobile이 같은 필터를 보장받는 단일 결정 지점.
  const contractsSection: ContractsSectionParam | undefined =
    activeSection === "maternity" || activeSection === "service-records"
      ? activeSection
      : undefined;
  const canFetchDocuments = isAuthenticated;
  // Fetch filtered docs with infinite scroll for the current tab
  const {
    documents: infiniteDocuments,
    isLoading: isLoadingInfinite,
    isFetching: isFetchingDocuments,
    hasNextPage,
    fetchNextPage,
    isError: isDocumentsError,
    isFetchNextPageError,
    refetch,
  } = useInfiniteContracts({
    enabled: canFetchDocuments,
    filterType,
    section: contractsSection,
    search: activeSearchQuery,
  });
  // 전체 탭 StatsBar 카운터: 서버가 지점(인천=회사 전체) 상태 신호를 한 번 모아 내려주고
  // foldContractStats로 접는다. 무한 스크롤 목록과 분리되어, 스크롤하지 않아도 정확하다.
  const statusCountsQuery = useQuery<EformsignStatusCountsResponse>({
    queryKey: contractStatsQueryKeys.statusCounts(activeBranchId),
    queryFn: () => activeBranchId
      ? eformsignApi.getDocumentStatusCounts()
      : Promise.reject(new Error("Branch selection required")),
    enabled: isAuthenticated && isStatsBranchContextReady,
    staleTime: 1000 * 60 * 5,
  });
  const statusCounts = isStatsBranchContextReady ? statusCountsQuery.data : undefined;
  const isBootstrappingAuth = isLoadingAuth && !isAuthenticated;
  const isInitialLoading = isBootstrappingAuth || isLoadingInfinite;
  const isContentLoading = !isInitialLoading && isLoadingInfinite;
  // Stats are independent of the current list tab; undefined is unavailable while a successful empty response remains genuine zero.
  const isStatsLoading = isBootstrappingAuth || (isAuthenticated && !isStatsBranchContextReady) || statusCountsQuery.isLoading;
  const statsError = isStatsBranchContextReady && statusCountsQuery.isError ? statusCountsQuery.error : null;
  const statsHasData = isStatsBranchContextReady && statusCounts !== undefined;
  const isStatsRefreshing = isStatsBranchContextReady && statusCountsQuery.isFetching;
  const isServiceRecordListLoading = isInitialLoading;

  // Search happens server-side (it is part of the query key), so what the
  // server returns is what renders — total_rows/hasNextPage describe the
  // searched set and pagination stops when the matches run out.
  const documents = infiniteDocuments;
  const retryDocuments = () => {
    if (isFetchNextPageError) {
      void fetchNextPage();
    } else {
      void refetch();
    }
  };

  const serviceRecordDocuments = useMemo(
    () => infiniteDocuments.filter(
      (doc) => matchesDocumentStatusTab(doc, serviceRecordActiveTab),
    ),
    [infiniteDocuments, serviceRecordActiveTab],
  );

  const stats = useMemo(
    () => getContractStatsValues(statusCounts, calendar),
    [statusCounts, calendar],
  );
  const selectedDocument = useMemo(() => {
    if (!selectedDocId) return null;
    return documents.find((d) => d.id === selectedDocId) ?? null;
  }, [selectedDocId, documents]);

  const selectedServiceRecordDocument = useMemo(() => {
    if (!selectedServiceRecordDocId) return null;
    return serviceRecordDocuments.find((d) => d.id === selectedServiceRecordDocId) ?? null;
  }, [selectedServiceRecordDocId, serviceRecordDocuments]);

  const handleTabChange = (value: string) => {
    setActiveTab(value);
    setSelectedDocId(null);
  };

  const handleServiceRecordTabChange = (value: string) => {
    setServiceRecordActiveTab(value);
    setSelectedServiceRecordDocId(null);
  };

  const handleStartContractCreation = useCallback(() => {
    setSelectedDocId(null);
    // A creation still in progress is resumed where it is, and so is a draft that was only
    // hidden behind a document (open but not showing); only a genuinely new contract starts
    // at the first step.
    const isHiddenDraft = hasOpenCreationDraft && !isCreating;
    if (!hasContractCreationSession && !isHiddenDraft) {
      setContractCreationActiveStep(0);
    }
    setHasOpenCreationDraft(true);
    setIsCreating(true);
  }, [hasContractCreationSession, hasOpenCreationDraft, isCreating]);

  useEffect(() => {
    if (searchParams.get("create") !== "1") return;

    setActiveSection("maternity");
    handleStartContractCreation();
    router.replace("/contracts", { scroll: false });
  }, [handleStartContractCreation, router, searchParams]);

  // Deep link used by notifications and the dashboard 검토 필요 card
  // (/contracts?documentId=…): select the document and clear the param.
  // Selection survives the replace — selectedDocument resolves reactively once
  // the list page containing the document loads.
  useEffect(() => {
    const documentIdParam = searchParams.get("documentId");
    if (!documentIdParam) return;

    setActiveSection("maternity");
    setSelectedDocId(documentIdParam);
    router.replace("/contracts", { scroll: false });
  }, [router, searchParams]);

  // Deep link used by failed-job notifications, popups and the jobs list
  // (/contracts?recoverJobId=…): open the recovery dialog and clear the param.
  useEffect(() => {
    const recoverJobIdParam = searchParams.get("recoverJobId");
    if (!recoverJobIdParam) return;

    setRecoverJobId(recoverJobIdParam);
    router.replace("/contracts", { scroll: false });
  }, [router, searchParams]);

  const handleCloseContractCreation = useCallback(() => {
    setIsCreating(false);
    setHasOpenCreationDraft(false);
    setHasContractCreationSession(false);
    setContractCreationActiveStep(0);
  }, []);

  const handleContractCreationSessionChange = useCallback((hasSession: boolean) => {
    // The session ending does not move the wizard: a failed run lands on 계약 정보
    // via the form's own step change, and real ends (cancel, new send, close) reset
    // the step themselves.
    setHasContractCreationSession(hasSession);
  }, []);

  const handleDeleteRequest = (documentId: string) => {
    setDeleteTargetDocumentId(documentId);
  };

  // The document whose detail is open in the visible section. A selected id that a list refresh
  // no longer resolves (or a section or creation form that hides the detail) is not open.
  const openDocumentId = isCreating
    ? null
    : activeSection === "maternity"
      ? selectedDocument?.id ?? null
      : activeSection === "service-records"
        ? selectedServiceRecordDocument?.id ?? null
        : null;

  // The delete confirmation outlives the detail it was opened from, so its target's detail
  // query is read here: deletion needs that detail to be the open document and freshly settled.
  const isDeleteTargetCurrent = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
      [queryClient],
    ),
    () =>
      deleteTargetDocumentId != null &&
      openDocumentId === deleteTargetDocumentId &&
      isContractDetailQueryCurrent(
        readContractDetailQueryState(queryClient, deleteTargetDocumentId),
        deleteTargetDocumentId,
      ),
    () => false,
  );

  const handleDeleteConfirm = async () => {
    if (deleteTargetDocumentId == null) return;
    if (
      openDocumentId !== deleteTargetDocumentId ||
      !isContractDetailQueryCurrent(
        readContractDetailQueryState(queryClient, deleteTargetDocumentId),
        deleteTargetDocumentId,
      )
    ) {
      return;
    }

    try {
      const response = await deleteDocument.mutateAsync(deleteTargetDocumentId);
      const deleted = response.result?.success_result?.includes(deleteTargetDocumentId);

      if (!deleted) {
        // Upstream per-item failure detail is never forwarded; locally
        // authored copy covers the vendor-side delete failure.
        throw new Error("문서 삭제에 실패했어요.");
      }

      if (selectedDocId === deleteTargetDocumentId) {
        setSelectedDocId(null);
      }
      if (selectedServiceRecordDocId === deleteTargetDocumentId) {
        setSelectedServiceRecordDocId(null);
      }

      setRegisterClientDocumentId(null);
      setDeleteTargetDocumentId(null);
      toast({
        variant: "success",
        title: "문서를 삭제했어요",
        description: "선택한 문서를 목록에서 지웠어요",
      });
    } catch (deleteError) {
      console.error("Failed to delete contract document:", summarizeErrorForLog(deleteError));
      // Registered problem message (verified) or locally authored copy —
      // upstream internals are never rendered.
      const normalized = normalizeApiError(deleteError, { locale: "ko-KR", operation: "mutation" });
      toast({
        title: "문서를 삭제하지 못했어요",
        description: normalized.verified ? normalized.message : "문서 삭제에 실패했어요.",
        variant: "destructive",
      });
    }
  };
  if (authError) {
    return (
      <div data-component="desktop_contracts_error" className="p-[calc(24px*var(--glint-ui-scale,1))]">
        <div data-component="desktop_contracts_error_banner" className="rounded-[18px] bg-v3-burgundy-light p-[calc(24px*var(--glint-ui-scale,1))] text-center text-v3-burgundy">
          {authError
            ? "인증에 실패했어요. 페이지를 새로고침 해 주세요."
            : "문서를 불러오는데 실패했어요."}
        </div>
      </div>
    );
  }

  return (
    <PageSection name="desktop_contracts_page">
      {/* TODO: 통계 카운트는 아직 제공기록지 문서를 포함한다. 후속 작업에서 통계 엔드포인트를 분리한다. */}
      <ContractStatsBar
        name="desktop_contracts_page" density="responsive-square"
        showDocumentJobs={true} statsError={statsError} statsHasData={statsHasData} isStatsRefreshing={isStatsRefreshing}
        isLoading={isStatsLoading} onRetryStats={isAuthenticated && isStatsBranchContextReady ? () => void statusCountsQuery.refetch() : undefined}
        items={[
          { icon: CheckCircle2, value: stats?.reviewNeeded ?? "—", label: "검토 필요", counter: "건", colorIndex: 0 },
          { icon: FileSignature, value: stats?.signed ?? "—", label: "서명 완료", counter: "건", colorIndex: 1 },
          { icon: Send, value: stats?.sendRequired ?? "—", label: "이용자 완료 필요", counter: "건", colorIndex: 1 },
          { icon: FileText, value: stats?.drafting ?? "—", label: "작성 대기중", counter: "건" },
          { icon: AlertTriangle, value: stats?.expired ?? "—", label: "기간 만료", counter: "건", colorIndex: 3 },
        ]}
      />

      {activeSection === "maternity" && <ContractLinkConfirmationsNotice />}
      <div
        data-component="desktop_contracts_page_sections"
        data-slot="contracts-sections"
        className="flex flex-1 min-h-0 flex-col gap-[calc(16px*var(--glint-ui-scale,1))] lg:flex-row"
      >
        <SectionNav
          data-component="desktop_contracts_page_sections_section-nav"
          items={NAV_SECTIONS.filter((section) => section.id !== "backups" || isOwner)}
          activeId={activeSection}
          onSelect={(id) => {
            setRegisterClientDocumentId(null);
            setActiveSection(id as SectionId);
          }}
        />

        <div
          data-component="desktop_contracts_page_sections_section-content"
          className="flex-1 min-w-0 min-h-0 flex flex-col"
        >
          {activeSection === "maternity" ? (
            <section
              data-component="desktop_contracts_page_sections_section-content_maternity-section"
              className="flex flex-1 min-h-0 flex-col"
            >
        <SplitLayout data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout"
          hasSelection={!!selectedDocument || Boolean(selectedDocId && (isInitialLoading || isDocumentsError)) || isCreating || hasContractCreationSession}
          onBack={() => {
            setSelectedDocId(null);
            setIsCreating(false);
          }}
        >
          <ListPanel data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel"
            title="계약 목록"
            tabs={TAB_ITEMS}
            activeTab={activeTab}
            onTabChange={handleTabChange}
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="고객명, 문서명 검색..."
            isLoading={isInitialLoading}
            isContentLoading={isContentLoading}
            headerActions={
              <HeaderActionButton
                onClick={handleStartContractCreation}
                icon={Send}
                label="전자문서 발송"
                data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel_header_send-contract"
                className={
                  isCreating || hasContractCreationSession
                    ? "bg-v3-primary text-white hover:bg-v3-primary"
                    : undefined
                }
              />
            }
            emptyState={documents.length === 0 && !isInitialLoading && !isContentLoading ? (
              isDocumentsError ? <QueryErrorState
                dataComponent="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel_load-error"
                size="panel"
                className="pointer-events-auto"
                onRetry={retryDocuments}
                isRetrying={isFetchingDocuments}
              /> : <ListEmptyState
                message={searchQuery.trim() ? "검색 결과가 없습니다" : "계약 문서가 없습니다"}
              />
            ) : undefined}
          >
            {isDocumentsError && documents.length > 0 ? (
              <QueryErrorState
                dataComponent="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel_load-error"
                size="inline"
                title="최신 정보를 불러오지 못했습니다"
                onRetry={retryDocuments}
                isRetrying={isFetchingDocuments}
              />
            ) : null}
            <AnimatedSlotList<EformsignDocument>
                data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel_list"
                items={documents}
                isLoading={isInitialLoading || isContentLoading}
                loadingCount={3}
                className="space-y-2"
                getItemKey={(doc) => doc.id}
                itemVariant="card"
                itemDataComponent="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel_list_item"
                getSlotState={({ item, isLoading }) => {
                  const isActive = !isLoading && item && selectedDocument?.id === item.id;
                  return {
                    isActive: Boolean(isActive),
                    isInteractive: !isLoading && Boolean(item),
                  };
                }}
                onSlotClick={(doc) => {
                  setIsCreating(false);
                  setRegisterClientDocumentId(null);
                  setSelectedDocId(doc.id);
                }}
                // Load more props
                hasMore={hasNextPage && !isFetchNextPageError}
                onLoadMore={fetchNextPage}
                isFetchingMore={isFetchingDocuments}
                render={({ item: doc, isLoading }) => {
                  const customerName = resolveCustomerName(doc);

                  return (
                    <ContractsListItem
                      data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_list-panel_item"
                      document={doc}
                      customerName={customerName}
                      isLoading={isLoading}
                      calendar={calendar}
                    />
                  );
                }}
              />
          </ListPanel>

          {/* SplitLayout regroups its children into a fragment only when there are more than two,
              which moves the creation form (and unmounts its session) the moment a document is
              selected. One stable detail group keeps the form mounted while it is hidden. */}
          <>
          {(isCreating || hasOpenCreationDraft || hasContractCreationSession) && (
            <div
              data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_creation-session"
              className={isCreating ? "contents" : "hidden"}
            >
                <ContractCreationForm
                  key={contractCreationFormKey}
                  onClose={handleCloseContractCreation}
                  onSessionStateChange={handleContractCreationSessionChange}
                  activeStep={contractCreationActiveStep}
                  onActiveStepChange={setContractCreationActiveStep}
                  renderLayout={({ content, footer, footerClassName }) => (
                    <DetailPanel data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_creation-session_detail-panel"
                      title="전자계약서 작성"
                      subtitle="고객에게 전자계약서를 발송합니다" stepperPlacement="below-title"
                      avatar={
                        <div
                          data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_creation-session_detail-panel_avatar"
                          className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary"
                        >
                          <Send className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                        </div>
                      }
                      stepper={
                        <SteppedWizardStepper
                          steps={CONTRACT_CREATION_STEPPER_STEPS}
                          currentStep={contractCreationActiveStep}
                        />
                      }
                      footerClassName={footerClassName}
                      footer={footer}
                      mainAnimationKey={contractCreationActiveStep}
                    >
                      {content}
                    </DetailPanel>
                  )}
                />
            </div>
          )}
          {(!isCreating && !hasContractCreationSession &&
            selectedDocId && !selectedDocument &&
            (isInitialLoading || isDocumentsError)
          ) ? (
            <ContractDetailLoadState
              data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_track_panel_detail-panel"
              isLoading={isInitialLoading}
              errorTitle="선택한 계약을 불러오지 못했습니다"
              isRetrying={isFetchingDocuments}
              onRetry={() => void refetch()}
            />
          ) : !isCreating && selectedDocument ? (
            <ContractDetail
              data-component="desktop_contracts_page_sections_section-content_maternity-section_split-layout_detail-panel-document"
              key={selectedDocument.id}
              document={selectedDocument}
              documentClientSummary={documentClientSummaryById.get(selectedDocument.id) ?? null}
              documentClientSummaryStatus={clientSummariesFetchStatus === "idle" ? clientSummariesStatus : "pending"}
              onDeleteRequest={handleDeleteRequest}
              onRegisterClient={isClientSummariesPending ? undefined : setRegisterClientDocumentId}
            />
          ) : !isCreating && !hasContractCreationSession ? (
            <EmptyState icon={FileText} message="계약을 선택하면 상세 정보가 표시됩니다" />
          ) : null}
          </>
        </SplitLayout>
            </section>
          ) : null}

          {activeSection === "service-records" ? (
            <section
              data-component="desktop_contracts_page_sections_section-content_service-records-section"
              className="flex flex-1 min-h-0 flex-col"
            >
              <SplitLayout data-component="desktop_contracts_page_sections_section-content_service-records-section_split-layout"
                hasSelection={!!selectedServiceRecordDocument || Boolean(selectedServiceRecordDocId && (isServiceRecordListLoading || isDocumentsError))}
                onBack={() => setSelectedServiceRecordDocId(null)}
              >
                <ListPanel data-component="desktop_contracts_page_sections_section-content_service-records-section_split-layout_list-panel"
                  title="제공기록지 목록"
                  tabs={SERVICE_RECORD_TAB_ITEMS}
                  activeTab={serviceRecordActiveTab}
                  onTabChange={handleServiceRecordTabChange}
                  searchValue={serviceRecordSearchQuery}
                  onSearchChange={setServiceRecordSearchQuery}
                  searchPlaceholder="고객명, 문서명 검색..."
                  isLoading={isServiceRecordListLoading}
                  isContentLoading={isContentLoading}
                  emptyState={
                    serviceRecordDocuments.length === 0 && !isServiceRecordListLoading && !isContentLoading ? (
                      isDocumentsError ? <QueryErrorState
                        dataComponent="desktop_contracts_page_sections_section-content_service-records-section_split-layout_list-panel_load-error"
                        size="panel"
                        className="pointer-events-auto"
                        onRetry={retryDocuments}
                        isRetrying={isFetchingDocuments}
                      /> : <ListEmptyState
                        message={serviceRecordSearchQuery.trim() ? "검색 결과가 없습니다" : "아직 제공기록지가 없습니다"}
                      />
                    ) : undefined
                  }
                >
                  {isDocumentsError && serviceRecordDocuments.length > 0 ? (
                    <QueryErrorState
                      dataComponent="desktop_contracts_page_sections_section-content_service-records-section_split-layout_list-panel_load-error"
                      size="inline"
                      title="최신 정보를 불러오지 못했습니다"
                      onRetry={retryDocuments}
                      isRetrying={isFetchingDocuments}
                    />
                  ) : null}
                  <AnimatedSlotList<EformsignDocument>
                    data-component="desktop_contracts_page_sections_section-content_service-records-section_split-layout_list-panel_list"
                    items={serviceRecordDocuments}
                    isLoading={isServiceRecordListLoading || isContentLoading}
                    loadingCount={3}
                    className="space-y-2"
                    getItemKey={(doc) => doc.id}
                    itemVariant="card"
                    itemDataComponent="desktop_contracts_page_sections_section-content_service-records-section_split-layout_list-panel_list_item"
                    getSlotState={({ item, isLoading }) => {
                      const isActive =
                        !isLoading && item && selectedServiceRecordDocument?.id === item.id;
                      return {
                        isActive: Boolean(isActive),
                        isInteractive: !isLoading && Boolean(item),
                      };
                    }}
                    onSlotClick={(doc) => setSelectedServiceRecordDocId(doc.id)}
                    hasMore={hasNextPage && !isFetchNextPageError}
                    onLoadMore={fetchNextPage}
                    isFetchingMore={isFetchingDocuments}
                    render={({ item: doc, isLoading }) => (
                      <ContractsListItem
                        data-component="desktop_contracts_page_sections_section-content_service-records-section_split-layout_list-panel_item"
                        document={doc}
                        customerName={resolveCustomerName(doc)}
                        subtitle="제공기록지"
                        isLoading={isLoading}
                        calendar={calendar}
                      />
                    )}
                  />
                </ListPanel>
                {(selectedServiceRecordDocId &&
                  !selectedServiceRecordDocument &&
                  (isServiceRecordListLoading || isDocumentsError)
                ) ? (
                  <ContractDetailLoadState
                    data-component="desktop_contracts_page_sections_section-content_service-records-section_split-layout_track_panel_detail-panel"
                    isLoading={isServiceRecordListLoading}
                    errorTitle="선택한 제공기록지를 불러오지 못했습니다"
                    isRetrying={isFetchingDocuments}
                    onRetry={() => void refetch()}
                  />
                ) : selectedServiceRecordDocument ? (
                  <ContractDetail
                    data-component="desktop_contracts_page_sections_section-content_service-records-section_split-layout_detail-panel-document"
                    key={selectedServiceRecordDocument.id}
                    document={selectedServiceRecordDocument}
                    documentClientSummary={documentClientSummaryById.get(selectedServiceRecordDocument.id) ?? null}
                    onDeleteRequest={handleDeleteRequest}
                    reviewAction="preview"
                  />
                ) : (
                  <EmptyState icon={ClipboardList} message="제공기록지를 선택하면 상세 정보가 표시됩니다" />
                )}
              </SplitLayout>
            </section>
          ) : null}

          {activeSection === "caregiver" ? (
            <section
              data-component="desktop_contracts_page_sections_section-content_caregiver-section"
              className="flex flex-1 min-h-0 flex-col"
            >
              <SplitLayout data-component="desktop_contracts_page_sections_section-content_caregiver-section_split-layout" hasSelection={false}>
                <ListPanel data-component="desktop_contracts_page_sections_section-content_caregiver-section_split-layout_list-panel"
                  title="제공인력 계약 목록"
                  subtitle="아직 준비중입니다"
                  avatar={
                    <div className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary">
                      <Briefcase className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                    </div>
                  }
                  emptyState={<ListEmptyState message="아직 준비중입니다" />}
                >
                  {null}
                </ListPanel>
                <DetailPanel data-component="desktop_contracts_page_sections_section-content_caregiver-section_split-layout_detail-panel"
                  title="제공인력 계약서"
                  subtitle="아직 준비중입니다"
                  avatar={
                    <div className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary">
                      <Briefcase className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                    </div>
                  }
                >
                  <DetailEmptyState icon={Briefcase} message="아직 준비중입니다" />
                </DetailPanel>
              </SplitLayout>
            </section>
          ) : null}

          {activeSection === "documents" ? (
            <section
              data-component="desktop_contracts_page_sections_section-content_documents-section"
              className="flex flex-1 min-h-0 flex-col"
            >
              <SplitLayout data-component="desktop_contracts_page_sections_section-content_documents-section_split-layout" hasSelection={false}>
                <ListPanel data-component="desktop_contracts_page_sections_section-content_documents-section_split-layout_list-panel"
                  title="전자문서 목록"
                  subtitle="아직 준비중입니다"
                  avatar={
                    <div className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary">
                      <FileText className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                    </div>
                  }
                  emptyState={<ListEmptyState message="아직 준비중입니다" />}
                >
                  {null}
                </ListPanel>
                <DetailPanel data-component="desktop_contracts_page_sections_section-content_documents-section_split-layout_detail-panel"
                  title="전자문서"
                  subtitle="아직 준비중입니다"
                  avatar={
                    <div className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary">
                      <FileText className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                    </div>
                  }
                >
                  <DetailEmptyState icon={FileText} message="아직 준비중입니다" />
                </DetailPanel>
              </SplitLayout>
            </section>
          ) : null}

          {activeSection === "notifications" ? (
            <section
              data-component="desktop_contracts_page_sections_section-content_notifications-section"
              className="flex flex-1 min-h-0 flex-col"
            >
              <SplitLayout data-component="desktop_contracts_page_sections_section-content_notifications-section_split-layout" hasSelection={false}>
                <ListPanel data-component="desktop_contracts_page_sections_section-content_notifications-section_split-layout_list-panel"
                  title="알림 설정"
                  subtitle="아직 준비중입니다"
                  avatar={
                    <div className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary">
                      <Bell className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                    </div>
                  }
                  emptyState={<ListEmptyState message="아직 준비중입니다" />}
                >
                  {null}
                </ListPanel>
                <DetailPanel data-component="desktop_contracts_page_sections_section-content_notifications-section_split-layout_detail-panel"
                  title="알림 설정"
                  subtitle="아직 준비중입니다"
                  avatar={
                    <div className="flex h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[16px] bg-v3-primary-light text-v3-primary">
                      <Bell className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
                    </div>
                  }
                >
                  <DetailEmptyState icon={Bell} message="아직 준비중입니다" />
                </DetailPanel>
              </SplitLayout>
            </section>
          ) : null}

          {activeSection === "automations" ? (
            <ContractAutomationsManager dataComponent="desktop_contracts_page_sections_section-content_automations-section" />
          ) : null}
          {activeSection === "backups" && isOwner ? (<EformsignBackupHistory data-component="desktop_contracts_page_sections_section-content_backups-section" />) : null}
        </div>
      </div>

      <TwoButtonModal
        open={deleteTargetDocumentId != null}
        onOpenChange={(open) => {
          if (!open && !deleteDocument.isPending) {
            setDeleteTargetDocumentId(null);
          }
        }}
        data-component="desktop_contracts_page_modals_delete-approval"
        title="문서를 삭제하시겠습니까?"
        description="전자문서가 취소되어 수신자가 더 이상 서명할 수 없어요. 복구할 수 없어요."
        approvalLabel="삭제"
        pendingLabel="삭제 중"
        approvalVariant="destructive"
        isPending={deleteDocument.isPending}
        approvalDisabled={!isDeleteTargetCurrent}
        onApprove={() => void handleDeleteConfirm()}
      />

      {registerClientDocumentId !== null && (
        <ClientFormDialog
          data-component="desktop_contracts_page_modals_register-client"
          open={registerClientOpen}
          onClose={() => setRegisterClientDocumentId(null)}
          prefill={registerClientPrefill}
          notice={registerCandidateQuery.isError
            ? "계약서에서 정보를 불러오지 못했습니다. 계약서의 전화번호와 동일하게 입력해야 자동 연결됩니다."
            : "전화번호를 변경하면 이 계약서와 자동 연결되지 않을 수 있습니다."}
          onSuccess={() => {
            setRegisterClientDocumentId(null);
            void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] });
            void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
          }}
        />
      )}

      {recoverJobId !== null && (
        <DocumentJobRecoveryDialog
          key={recoverJobId}
          jobId={recoverJobId}
          presentation="auto"
          hasCreationInProgress={isCreating || hasOpenCreationDraft || hasContractCreationSession}
          onStartFresh={() => {
            useFormStore.getState().discardDraft();
            setContractCreationFormKey(key => key + 1);
            setContractCreationActiveStep(0);
            setHasContractCreationSession(false);
            setActiveSection("maternity");
            setSelectedDocId(null);
            setHasOpenCreationDraft(true);
            setIsCreating(true);
          }}
          onViewDocument={documentId => {
            setActiveSection("maternity");
            setRegisterClientDocumentId(null);
            setSelectedDocId(documentId);
            setIsCreating(false);
          }}
          data-component="desktop_contracts_page_document-job-recovery"
          onClose={() => setRecoverJobId(null)}
        />
      )}
    </PageSection>
  );
}

// Exported (in addition to the page default export) so page.test.tsx can render it in
// isolation to prove the receipt-send trigger/confirm-dialog wiring behaviorally, without
// standing up the full ContractsPage list/search tree.
export function ContractDetail({
  "data-component": dataComponent,
  document: doc,
  documentClientSummary,
  documentClientSummaryStatus = "success",
  onDeleteRequest,
  onRegisterClient,
  reviewAction = "finalize",
}: {
  "data-component": string;
  document: EformsignDocument;
  documentClientSummary?: EformsignDocClientSummary | null;
  documentClientSummaryStatus?: QueryStatus;
  onDeleteRequest?: (documentId: string) => void;
  onRegisterClient?: (documentId: string) => void;
  reviewAction?: ContractReviewAction;
}) {
  const isMobile = useIsMobile();
  const activeBranchId = useActiveBranchId();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Display-only (status label, receipt gate): the built-in calendar stands in while it loads.
  const { calendar } = useBusinessDayCalendar();
  const enqueueFinalizationMutation = useEnqueueEformsignDocumentFinalization();
  const detailQuery = useQuery<EformsignDocument>({
    queryKey: contractDetailQueryKey(doc.id),
    queryFn: async () => {
      const response = await eformsignApi.getDocument(doc.id);
      // A response for another document is a failed load, so it reaches the error state and its
      // retry instead of being cached as this document's detail.
      if (response.id !== doc.id) throw new Error("Contract detail response is for another document");
      return response;
    },
    placeholderData: doc,
    staleTime: 1000 * 60,
    refetchOnWindowFocus: false,
  });
  // A response for another document is never shown or trusted as this document's detail.
  const matchedDetail = detailQuery.data?.id === doc.id ? detailQuery.data : undefined;
  const detailedDocument = matchedDetail ?? doc;
  const isBaseDetailLoading = detailQuery.isPlaceholderData
    || (detailQuery.isFetching && detailQuery.data === undefined);
  // Only a settled detail response carries the current signature state and permissions; the
  // list row that stands in for it (or that remains after a rejection) never unlocks an action.
  const isDetailAuthoritative = matchedDetail !== undefined && !detailQuery.isPlaceholderData;
  const isDetailUnavailable = !isBaseDetailLoading && !isDetailAuthoritative;
  // A rejected refetch keeps the cached response for display, but that response may no longer
  // match the server: actions stay locked until a fresh detail succeeds.
  const isActionLocked = !isBaseDetailLoading && (!isDetailAuthoritative || detailQuery.isError);
  // A refetch in flight (e.g. after an invalidation) also holds actions: the cached response is
  // kept on screen, but only a settled, successful detail may back a submission. The layout
  // stays put, so this is a disabled state rather than a different header.
  const isDetailCurrent = isDetailAuthoritative && !detailQuery.isError && !detailQuery.isFetching;
  // Handlers re-read the cache so a submit from an already-open dialog cannot use a response
  // that was invalidated, rejected or replaced after the dialog rendered.
  const isRenderedDetailSettled = () =>
    isContractDetailQueryCurrent(readContractDetailQueryState(queryClient, doc.id), doc.id)
    && queryClient.getQueryData<EformsignDocument>(contractDetailQueryKey(doc.id)) === detailQuery.data;
  // The more menu closes when freshness is lost, and reopening needs a new user action.
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  if (isMoreMenuOpen && !isDetailCurrent) setIsMoreMenuOpen(false);
  const hasListDocumentName = Boolean(doc.document_name);
  const hasListSentDate = typeof doc.created_date === "number" && doc.created_date > 0;
  const mappedCustomerName = documentClientSummary?.clientName.trim();
  const customerName = resolveDocumentCustomerName(detailedDocument, mappedCustomerName) || CUSTOMER_NAME_PLACEHOLDER;
  const isServiceRecordDocument = reviewAction === "preview";
  const serviceRecordQuery = useClientServiceRecords(documentClientSummary?.clientId ?? null, {
    enabled: isServiceRecordDocument,
  });
  const serviceRecordHeader = serviceRecordQuery.data?.record?.header
    ?? serviceRecordQuery.data?.assignments.find((assignment) => assignment.header)?.header
    ?? null;
  const category = getStatusCategory(detailedDocument.current_status?.status_type);
  const contractEndDateIso = formatIsoDateInput(
    extractFieldDate(detailedDocument, CONTRACT_END_DATE_ALIASES) ?? "",
  );
  // The backend's serve-time display_status decides the label — the detail response carries it,
  // and the list row stands in until the detail loads. Without it an unassigned document at the
  // provider-review step resolved to 검토 필요 here and drew the finalize button the list hides.
  const docContractEndDate = detailedDocument.contract_end_date ?? (contractEndDateIso || null);
  const docDisplayStatusInput = detailedDocument.display_status ?? doc.display_status;
  const displayStatus = resolveDocDisplayStatus(
    detailedDocument.current_status,
    docContractEndDate,
    docDisplayStatusInput,
    calendar,
  );
  const statusLabel = mapDocStatusLabel(
    detailedDocument.current_status,
    docContractEndDate,
    docDisplayStatusInput,
    calendar,
  );
  const statusType: StatusType = contractStatusBadgeType(statusLabel);
  const [activeDetailTab, setActiveDetailTab] = useState<DetailTabKey>("document");
  const [isReRequestDialogOpen, setIsReRequestDialogOpen] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [receiptSendTarget, setReceiptSendTarget] = useState<{ id: string; customerName: string } | null>(null);
  const [isActivityOpen, setIsActivityOpen] = useState(false);
  const [finalizeDialog, setFinalizeDialog] = useState<{
    openingId: string;
    branchId: string | null;
    documentId: string;
    manualEndDate: string | null;
    lastSettledClientId: number | null | undefined;
  } | null>(null);
  const [isServiceRecordFinalizeConfirmOpen, setIsServiceRecordFinalizeConfirmOpen] = useState(false);
  const activeFinalizeDialog = finalizeDialog?.branchId === activeBranchId && finalizeDialog.documentId === doc.id
    ? finalizeDialog
    : null;
  if (finalizeDialog && !activeFinalizeDialog) setFinalizeDialog(null);

  const readFinalizeClientMapping = () => {
    // Read the cache in case the summaries observer has yet to deliver a refetch or a new mapping.
    const mapping = queryClient.getQueryState<EformsignDocClientSummary[]>(documentClientSummariesKey(activeBranchId));
    // A failed refetch keeps the cached summary, and it counts as the answer; only a failed first load has none.
    const status = mapping && mapping.fetchStatus !== "idle"
      ? "pending"
      : mapping?.status === "error" && mapping.data !== undefined ? "success" : mapping?.status ?? documentClientSummaryStatus;
    if (status !== "success") return { status, clientId: null, clientEndDate: null };
    const summary = mapping ? mapping.data?.findLast(({ documentId }) => documentId === doc.id) : documentClientSummary;
    const ownSummary = summary?.documentId === doc.id ? summary : null;
    return { status, clientId: ownSummary?.clientId ?? null, clientEndDate: ownSummary?.clientEndDate ?? null };
  };
  const finalizeMapping = activeFinalizeDialog ? readFinalizeClientMapping() : null;
  const isFinalizeMappingPending = finalizeMapping?.status === "pending";
  // Keep the lookup mounted for this opening while the linked-client mapping refreshes.
  const finalizeClientId = isFinalizeMappingPending
    ? activeFinalizeDialog?.lastSettledClientId ?? null
    : finalizeMapping?.clientId ?? null;
  if (activeFinalizeDialog && !isFinalizeMappingPending && activeFinalizeDialog.lastSettledClientId !== finalizeClientId) {
    setFinalizeDialog({ ...activeFinalizeDialog, lastSettledClientId: finalizeClientId });
  }
  const latestServiceDate = useContractFinalizeEndDate({
    branchId: activeBranchId,
    clientId: finalizeClientId,
    documentId: doc.id,
    openingId: activeFinalizeDialog?.openingId ?? null,
  });
  let finalizeEndDate = activeFinalizeDialog?.manualEndDate ?? "";
  if (activeFinalizeDialog?.manualEndDate === null
      && (!isFinalizeMappingPending || activeFinalizeDialog.lastSettledClientId !== undefined)
      && latestServiceDate !== undefined) {
    finalizeEndDate = latestServiceDate
      ?? normalizeFinalizeEndDate(finalizeMapping?.clientEndDate)
      ?? normalizeFinalizeEndDate(detailedDocument.contract_end_date)
      ?? normalizeFinalizeEndDate(doc.contract_end_date)
      ?? normalizeFinalizeEndDate(formatIsoDateInput(
        extractFieldDate(detailedDocument, CONTRACT_END_DATE_ALIASES, normalizeFinalizeEndDate) ?? "",
      ))
      ?? "";
  }
  const finalizeProgressSteps = isServiceRecordDocument
    ? SERVICE_RECORD_FINALIZE_PROGRESS_STEPS
    : FINALIZE_PROGRESS_STEPS;
  // A voided contract is closed: no re-request, whatever step the provider code still reports.
  const canReRequest = displayStatus !== "voided" && canReRequestDocument(detailedDocument);
  const reRequestStepType = detailedDocument.current_status?.step_type ?? "";
  const reRequestStepSeq = detailedDocument.current_status?.step_index ?? "";
  const currentRecipient = detailedDocument.current_status?.step_recipients?.[0];
  const contactInfo = extractDocumentContactInfo(detailedDocument);
  const initialRecipientPhone = normalizeKoreanPhoneDigits(currentRecipient?.sms);
  // Who the re-request goes to: a replacement recipient with the same number is still another person.
  const recipientIdentity = JSON.stringify([
    currentRecipient?.recipient_type ?? null,
    currentRecipient?.id ?? null,
    currentRecipient?.name ?? null,
    initialRecipientPhone,
  ]);
  // Only what the user typed is an override. The edit is bound to the recipient and step it was
  // typed against: when a refetch moves either, the stale edit is dropped and the field shows
  // the current recipient, so an untouched earlier number is never sent as a change.
  const recipientEditKey = `${reRequestStepType}|${reRequestStepSeq}|${recipientIdentity}`;
  // The recipient and step the open dialog was confirmed against (null while closed). When a
  // refetch moves either, submission stays locked until the user confirms the new recipient.
  const [reRequestConfirmedKey, setReRequestConfirmedKey] = useState<string | null>(null);
  const [recipientPhoneEdit, setRecipientPhoneEdit] = useState<{ key: string; digits: string } | null>(null);
  const activeRecipientPhoneEdit = recipientPhoneEdit?.key === recipientEditKey ? recipientPhoneEdit : null;
  if (recipientPhoneEdit && !activeRecipientPhoneEdit) setRecipientPhoneEdit(null);
  const recipientPhoneDigits = activeRecipientPhoneEdit?.digits ?? initialRecipientPhone;
  const hasEditedRecipientPhone = activeRecipientPhoneEdit !== null && recipientPhoneDigits !== initialRecipientPhone;
  const isRecipientPhoneValid =
    !hasEditedRecipientPhone || (recipientPhoneDigits.length >= 10 && recipientPhoneDigits.length <= 11);
  const documentAddress = extractDocumentAddress(detailedDocument);
  const customerAddress = documentAddress ?? null;
  const isCustomerInfoLoading = isBaseDetailLoading
    || (isServiceRecordDocument && serviceRecordQuery.isLoading);
  const customerBirthDate = normalizeBirthdayIsoDate(
    extractDocumentFieldValue(detailedDocument, [
      "이용자 생년월일",
      "이용자생년월일",
      "고객 생년월일",
      "고객생년월일",
      "산모 생년월일",
      "산모생년월일",
    ]),
  ) ?? "–";
  const provider1Names =
    extractDocumentFieldValues(detailedDocument, [
      "제공인력 1 성명",
      "제공인력1성명",
      "제공인력 성명",
      "제공인력성명",
    ]);
  const provider1Contact = extractDocumentFieldValue(detailedDocument, [
    "제공인력 1 연락처",
    "제공인력1연락처",
    "제공인력 연락처",
    "제공인력연락처",
  ]);
  const provider2Names =
    extractDocumentFieldValues(detailedDocument, [
      "제공인력 2 성명",
      "제공인력2성명",
      "추가 제공인력 성명",
      "추가제공인력성명",
    ]);
  const provider2Contact = extractDocumentFieldValue(detailedDocument, [
    "제공인력 2 연락처",
    "제공인력2연락처",
    "추가 제공인력 연락처",
    "추가제공인력연락처",
  ]);
  const provider1Name = provider1Names.join(", ");
  const provider2Name = provider2Names.join(", ");
  const providers = [
    {
      name: provider1Name,
      contact: provider1Contact,
    },
    {
      name: provider2Name,
      contact: provider2Contact,
    },
  ].filter((provider) => provider.name || provider.contact);
  const servicePriceValue = extractDocumentFieldValue(detailedDocument, [
    "서비스 비용",
    "서비스비용",
    "서비스 가격",
    "서비스가격",
    "fullPrice",
  ]);
  const governmentGrantValue = extractDocumentFieldValue(detailedDocument, [
    "정부지원금",
    "grant",
  ]);
  const outOfPocketValue = extractDocumentFieldValue(detailedDocument, [
    "본인부담금",
    "actualPrice",
  ]);
  const servicePrice = formatCurrencyValue(servicePriceValue);
  const governmentGrant = formatCurrencyValue(governmentGrantValue);
  const outOfPocket = formatCurrencyValue(outOfPocketValue);
  const servicePeriodValues = extractDocumentFieldValues(detailedDocument, [
    "서비스 기간",
    "서비스기간",
    "서비스 일수",
    "서비스일수",
    "days",
  ]);
  const voucherPriceYear = normalizeDocumentYear(
    extractDocumentFieldValue(detailedDocument, [
      "계약 시작 년도",
      "계약시작년도",
      "startYear",
      "voucherYear",
      "receiptYear",
    ]),
    detailedDocument.created_date
  );
  const allVoucherPriceInfosQuery = useAllVoucherPriceInfos(voucherPriceYear);
  const inferredServiceDays = useMemo(() => {
    const duration = inferVoucherDurationFromAmounts(allVoucherPriceInfosQuery.data, {
      fullPrice: servicePriceValue,
      grant: governmentGrantValue,
      actualPrice: outOfPocketValue,
    });

    return duration ? `${duration}일` : null;
  }, [
    allVoucherPriceInfosQuery.data,
    governmentGrantValue,
    outOfPocketValue,
    servicePriceValue,
  ]);
  const serviceDays = pickServiceDaysValue(servicePeriodValues) ?? inferredServiceDays ?? "–";
  const isServiceInfoLoading = isBaseDetailLoading || allVoucherPriceInfosQuery.isLoading;
  const contractDuration =
    pickContractDurationValue(servicePeriodValues) ??
    "–";
  const contractStartDate =
    extractFieldDate(detailedDocument, {
      year: ["계약 시작 년도", "계약시작년도", "startYear"],
      month: ["계약 시작 월", "계약시작월", "startMonth"],
      day: ["계약 시작 일", "계약시작일", "startDay"],
      full: ["계약 시작일", "계약시작일", "서비스 시작일", "서비스시작일", "startDate"],
    }) ?? "–";
  const contractEndDate =
    extractFieldDate(detailedDocument, {
      year: ["계약 종료 년도", "계약종료년도", "endYear"],
      month: ["계약 종료 월", "계약종료월", "endMonth"],
      day: ["계약 종료 일", "계약종료일", "endDay"],
      full: ["계약 종료일", "계약종료일", "서비스 종료일", "서비스종료일", "endDate"],
    }) ?? "–";
  const paymentDate =
    extractFieldDate(detailedDocument, {
      year: ["본인부담금 수령 년도", "본인부담금수령년도", "결제 년도", "결제년도", "paymentYear"],
      month: ["본인부담금 수령 월", "본인부담금수령월", "결제 월", "결제월", "paymentMonth"],
      day: ["본인부담금 수령 일", "본인부담금수령일", "결제 일", "결제일", "paymentDay"],
      full: ["본인부담금 수령일", "본인부담금수령일", "결제일", "paymentDate"],
    }) ?? "–";
  const receiptDate =
    extractFieldDate(detailedDocument, {
      year: ["영수증 년도", "영수증년도", "영수증 발행 년도", "영수증발행년도", "receiptYear"],
      month: ["영수증 월", "영수증월", "영수증 발행 월", "영수증발행월", "receiptMonth"],
      day: ["영수증 일", "영수증일", "영수증 발행 일", "영수증발행일", "receiptDay"],
      full: ["영수증 발행일", "영수증발행일", "영수증 날짜", "영수증날짜", "receiptDate"],
    }) ??
    // Contract creation currently stamps receipt fields with the document generation date.
    formatDate(detailedDocument.created_date);
  const reRequestEvents = extractReRequestEvents(detailedDocument);
  const openEvents = extractOpenEvents(detailedDocument);
  const hasOpenedDocument = openEvents.length > 0;
  // Decided from the display status (status code + workflow step), not from the label text:
  // an unassigned document ("고객 등록 필요") at the review step is customer-signed too.
  const isReviewNeeded = displayStatus === "review";
  // Finalization needs a fresh detail that still says 검토 필요: a rejected refetch or a response
  // that moved the document on (e.g. voided) stops both review surfaces, even when already open.
  const canFinalize = isDetailCurrent && isReviewNeeded;
  // The review action is drawn only from a settled detail (never the list row or a rejected one).
  const isReviewActionShown = !isBaseDetailLoading && !isActionLocked && isReviewNeeded;
  const isCustomerSigned = isCustomerSignedDisplayStatus(displayStatus);
  const isVoided = displayStatus === "voided";
  // A voided document's display status hides how far it got; the header stepper keeps the
  // stages it reached, so read the signature from the status it would have without the void.
  const wasCustomerSigned = isVoided
    ? isCustomerSignedDisplayStatus(
        resolveDocDisplayStatus(detailedDocument.current_status, docContractEndDate, null, calendar),
      )
    : isCustomerSigned;
  const steps = getSignatureProgress(category, hasOpenedDocument, wasCustomerSigned, isVoided);
  const customerSignedTimestamp = extractCustomerSignedTimestamp(detailedDocument);
  const customerSignedDate =
    customerSignedTimestamp != null ? formatDateTime(customerSignedTimestamp) : null;
  const sentDate = formatDateTime(detailedDocument.created_date);
  const sentDateLabel = formatDate(detailedDocument.created_date);
  const contractCompletedDate =
    category === "completed" ? formatDateTime(detailedDocument.updated_date) : null;
  const contractCompletedDateLabel =
    category === "completed" ? formatDate(detailedDocument.updated_date) : null;

  const expiredDate = detailedDocument.current_status?.expired_date;
  // Both date chips are laid out from the first paint, whatever the list row says: the list status
  // can differ from the settled detail, and the list response never carries an expiry date, so
  // neither chip's existence may depend on it. Each chip is an icon, a label and a value slot that
  // stays one flex item in every state; a hidden date-sized sizer fixes the slot's width and height,
  // and the skeleton or the real date sits on top of it. While the detail loads the value is a
  // skeleton; once settled, a chip with no date stays as an invisible placeholder, so a settled
  // detail changes nothing about the header's size. The dates themselves come only from the
  // settled detail.
  const hasCompletedDate = !isBaseDetailLoading
    && isDetailAuthoritative && Boolean(contractCompletedDate);
  const hasExpiredDate = !isBaseDetailLoading
    && isDetailAuthoritative && expiredDate != null && expiredDate > 0;
  const canSubmitFinalizeEndDate = normalizeFinalizeEndDate(finalizeEndDate) !== null
    && (!isFinalizeMappingPending || activeFinalizeDialog?.manualEndDate != null);

  const isReRequestRecipientChanged = isReRequestDialogOpen && reRequestConfirmedKey !== recipientEditKey;

  const handleReRequestDialogChange = (open: boolean) => {
    setIsReRequestDialogOpen(open);
    setReRequestConfirmedKey(open ? recipientEditKey : null);
    setRecipientPhoneEdit(null);
  };

  const resetFinalizeState = () => {
    setFinalizeDialog(null);
    setIsServiceRecordFinalizeConfirmOpen(false);
  };

  const reRequestMutation = useMutation({
    mutationFn: async () => {
      return withEformsignReauth(() =>
        eformsignApi.reRequestDocument(doc.id, {
          stepType: reRequestStepType,
          stepSeq: reRequestStepSeq,
          comment: "재요청입니다.",
          recipientPhone: hasEditedRecipientPhone
            ? {
                countryCode: "+82",
                phoneNumber: recipientPhoneDigits,
              }
            : undefined,
        }),
      );
    },
    onSuccess: () => {
      handleReRequestDialogChange(false);
      queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
      toast({
        variant: "success",
        description: `${customerName}님에게 전자문서 작성을 재요청했어요`,
      });
    },
    onError: (error) => {
      // Registered problem message (verified) or locally authored copy —
      // upstream internals are never rendered.
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        variant: "destructive",
        description: normalized.verified ? normalized.message : "재요청하지 못했어요",
      });
    },
  });

  // Re-request needs the settled detail to still show a re-requestable step, checked again at
  // submit because the dialog can stay open while the detail is refetched or replaced.
  const canSubmitReRequest = isDetailCurrent && canReRequest && isRecipientPhoneValid
    && !isReRequestRecipientChanged && !reRequestMutation.isPending;
  const handleReRequestSubmit = () => {
    if (!canSubmitReRequest || !isRenderedDetailSettled()) return;
    reRequestMutation.mutate();
  };

  const openStaffCompletionMutation = useMutation({
    mutationFn: ({ endDate }: { endDate?: string } = {}): Promise<EnqueueEformsignDocumentJobResponse> =>
      enqueueFinalizationMutation.mutateAsync({
        requestKey: createFinalizeProgressId(),
        documentId: doc.id,
        prefillEndDate: endDate,
      }),
    onSuccess: ({ existing, status }) => {
      // `existing` means the server kept a prior finalize job for this document
      // (the active key survives queued/processing and requires_attention), so
      // nothing new was created and "시작했어요" would be false.
      if (existing && (status === "failed" || status === "requires_attention")) {
        toast({
          variant: "destructive",
          title: "최종 확인을 마치지 못했어요",
          description: "이 계약서의 검토완료 작업이 처리중 목록에 남아 있어요. 처리중 목록에서 확인해 주세요.",
        });
        return;
      }
      setIsPreviewOpen(false);
      resetFinalizeState();
      if (existing) {
        toast({ description: "이 계약서의 검토완료가 이미 처리 중이에요." });
        return;
      }
      toast({ description: "전자문서 작업을 시작했어요" });
    },
    onError: (error) => {
      // Registered problem message (verified) or locally authored copy —
      // upstream internals are never rendered.
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        variant: "destructive",
        title: "최종 확인을 마치지 못했어요",
        description: normalized.verified ? normalized.message : "잠시 후 다시 시도해 주세요",
      });
    },
  });

  const sendReceiptLink = useMutation({
    mutationFn: (documentId: string) => eformsignApi.sendReceiptLink(documentId),
    onSuccess: (result) => {
      setReceiptSendTarget(null);
      // 방금 만든 대기 job이 알림 발송 목록에 바로 보이게 한다. 이 화면에는 고객 id가 없어
      // client-history는 prefix로 무효화한다.
      void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() });
      void queryClient.invalidateQueries({ queryKey: [...messageTriggerKeys.all, "client-history"] });
      toast({
        variant: "success",
        title: "서비스 종료 안내 발송 예약",
        description: `${result.clientName} 산모님께 1분 내 발송됩니다. 링크는 30일간 유효합니다.`,
      });
    },
    onError: (error) => {
      toast({
        variant: "destructive",
        title: "영수증 문자를 보내지 못했습니다",
        // Reason-code/problem-contract mapper output is policy-safe copy.
        description: describeReceiptLinkError(error),
      });
    },
  });

  const isFinalizePending = openStaffCompletionMutation.isPending;

  const openFinalizeDialog = () => {
    if (!canFinalize || !isRenderedDetailSettled()) return;
    // The cached summary can predate a change to the client's end date; every opening reads it again.
    void queryClient.refetchQueries({ queryKey: documentClientSummariesKey(activeBranchId), exact: true });
    setFinalizeDialog({
      openingId: createFinalizeProgressId(),
      branchId: activeBranchId,
      documentId: doc.id,
      manualEndDate: null,
      lastSettledClientId: undefined,
    });
  };

  const handleFinalizeDialogChange = (open: boolean) => {
    if (isFinalizePending) {
      return;
    }

    if (open) {
      openFinalizeDialog();
      return;
    }

    resetFinalizeState();
  };

  const handleFinalizeSubmit = () => {
    if (!canFinalize || !isRenderedDetailSettled()) return;
    if (!activeFinalizeDialog || !canSubmitFinalizeEndDate) return;
    if (activeBranchId && !isBranchContextAligned(activeBranchId)) return;
    if (activeFinalizeDialog.manualEndDate === null) {
      const mapping = readFinalizeClientMapping();
      if (mapping.status === "pending" || mapping.clientId !== finalizeClientId) return;
    }
    openStaffCompletionMutation.mutate({ endDate: finalizeEndDate });
  };

  const handleServiceRecordReviewConfirm = () => {
    if (!canFinalize || !isRenderedDetailSettled()) return;
    setIsPreviewOpen(false);
    setIsServiceRecordFinalizeConfirmOpen(true);
  };

  const handleServiceRecordFinalizeApprove = () => {
    if (!canFinalize || !isRenderedDetailSettled()) return;
    setIsServiceRecordFinalizeConfirmOpen(false);
    openStaffCompletionMutation.mutate({});
  };

  const activityItems: {
    icon: React.ComponentType<{ className?: string }>;
    iconVariant: "success" | "warning" | "info" | "danger";
    text: React.ReactNode;
    time: string;
  }[] = [
    {
      icon: FileText,
      iconVariant: "info",
      text: "문서가 생성되었습니다",
      time: formatDateTime(detailedDocument.created_date),
    },
    {
      icon: Send,
      iconVariant: "info",
      text: `${customerName}에게 발송되었습니다`,
      time: formatDateTime(detailedDocument.created_date),
    },
  ];

  const inFlightEvents = [
    ...reRequestEvents.map((event) => ({ ...event, type: "rerequest" as const })),
    ...openEvents.map((event) => ({ ...event, type: "open" as const })),
  ].sort((left, right) => left.timestamp - right.timestamp);

  for (const event of inFlightEvents) {
    if (event.type === "rerequest") {
      activityItems.push({
        icon: Send,
        iconVariant: "warning",
        text: `${customerName}에게 재요청을 보냈습니다`,
        time: formatDateTime(event.timestamp),
      });
      continue;
    }

    activityItems.push({
      icon: Eye,
      iconVariant: "info",
      text: `${customerName}님이 문서를 열람했습니다`,
      time: formatDateTime(event.timestamp),
    });
  }

  if (customerSignedTimestamp != null) {
    activityItems.push({
      icon: FileSignature,
      iconVariant: "info",
      text: `${customerName}님이 서명을 완료했습니다`,
      time: formatDateTime(customerSignedTimestamp),
    });
  }

  // 파기됨 overrides every provider code: eformsign keeps reporting 060/003/... for a voided
  // document. The void is a closed, last entry (no live marker); the sent/signed/completed events
  // are real history and stay, while a live/pending stage is never drawn for a voided document.
  const pushVoidedEvent = () => {
    const voidedAtTimestamp = detailedDocument.voided_at ? Date.parse(detailedDocument.voided_at) : NaN;
    activityItems.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "계약이 파기됐어요",
      time: Number.isNaN(voidedAtTimestamp) ? "" : formatDateTime(voidedAtTimestamp),
    });
  };

  if (category === "completed") {
    activityItems.push({
      icon: FileSignature,
      iconVariant: "success",
      text: "제공기관 검토 완료",
      time: formatDateTime(detailedDocument.updated_date),
    });
    activityItems.push({
      icon: CheckCircle2,
      iconVariant: "success",
      text: "계약서가 완료되었습니다",
      time: formatDateTime(detailedDocument.updated_date),
    });
    if (displayStatus === "voided") pushVoidedEvent();
  } else if (displayStatus === "voided") {
    pushVoidedEvent();
  } else if (statusLabel === "철회 요청됨") {
    // 040/045 share the "expired" category (tabs/filters) but are not over: the cancellation was
    // requested, and may still be refused or completed.
    activityItems.push({
      icon: AlertTriangle,
      iconVariant: "warning",
      text: "철회가 요청됐어요 — 아직 철회가 완료되지 않았어요",
      time: formatDateTime(detailedDocument.updated_date),
    });
  } else if (statusLabel === "반려됨") {
    // 071 is in the "in-progress" category (tabs/stats) and the customer's signature stays valid; the
    // provider's reviewer sent the document back, and a new review request (070) continues it.
    activityItems.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "제공기관 검토에서 반려됐어요 — 다시 검토가 요청되면 이어서 진행돼요",
      time: formatDateTime(detailedDocument.updated_date),
    });
  } else if (statusLabel === "철회됨") {
    // 042/090 share the "expired" category (tabs/filters) but the document was revoked, not timed out.
    activityItems.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "문서가 철회됐어요",
      time: formatDateTime(detailedDocument.updated_date),
    });
  } else if (category === "expired") {
    activityItems.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "문서 기간이 만료됐어요",
      time: formatDateTime(detailedDocument.updated_date),
    });
  } else {
    const pendingText = isReviewNeeded
      ? "제공기관 검토 필요"
      : isCustomerSigned
        ? "이용자 서명 완료 — 계약 종료 1영업일 전부터 검토할 수 있습니다"
        : hasOpenedDocument
          ? "이용자 서명 대기중입니다"
          : "이용자 문서 열람 대기중입니다";
    activityItems.push({
      icon: isCustomerSigned ? FileSignature : Eye,
      iconVariant: "warning",
      text: pendingText,
      time: "현재",
    });
  }

  // A rejected detail leaves only the list row: values only the detail knows must not read as "none".
  const unavailableOr = (value: React.ReactNode) => (isDetailUnavailable ? "확인 불가" : value);

  const documentTabCards = [
    isServiceRecordDocument ? (
      <div data-component={`${dataComponent}_content_document_header-section`} key="document-profile" className="grid content-start gap-5">
        {serviceRecordQuery.isError && (
          <QueryErrorState
            dataComponent={`${dataComponent}_content_document_header-error`}
            size="inline"
            title={serviceRecordQuery.data !== undefined
              ? "최신 정보를 불러오지 못했습니다"
              : "제공기록지 기본정보를 불러오지 못했습니다"}
            onRetry={() => { void serviceRecordQuery.refetch(); }}
            isRetrying={serviceRecordQuery.isFetching}
          />
        )}
        {(!serviceRecordQuery.isError || serviceRecordQuery.data !== undefined) && (
          <ServiceRecordHeaderCard
            data-component={`${dataComponent}_content_document_header-card`}
            header={serviceRecordHeader}
            isLoading={(serviceRecordQuery.data === undefined && isCustomerInfoLoading)
              || (serviceRecordQuery.isPaused && serviceRecordQuery.data === undefined)}
            showStatusBadge={false}
          />
        )}
      </div>
    ) : (
      <InfoRowsCard
        data-component={`${dataComponent}_content_document_client-card`}
        key="document-profile"
        title="고객 정보"
        loading={isCustomerInfoLoading}
        className="min-w-0 grid-cols-[minmax(0,1fr)] self-start"
        rows={[
        {
          label: "고객명",
          value: (
            <span className="flex w-full items-center justify-end gap-1.5 text-right">
              <User className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] shrink-0 text-v3-text-muted" />
              {customerName}
            </span>
          ),
        },
        { label: "생년월일", value: customerBirthDate },
        {
          label: "주소",
          lines: 2,
          value: customerAddress ? (
            <span className="flex w-full min-w-0 items-start justify-end gap-1.5 text-right">
              <MapPin className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] shrink-0 text-v3-text-muted" />
              <span className="min-w-0 break-keep whitespace-normal">{customerAddress}</span>
            </span>
          ) : (
            "–"
          ),
        },
        { label: "연락처", value: formatKoreanPhoneNumber(contactInfo.phone) || "–" },
        {
          label: "이메일",
          value: contactInfo.email ? (
            <span className="flex w-full items-center justify-end gap-1.5 text-right">
              <Mail className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] shrink-0 text-v3-text-muted" />
              {contactInfo.email}
            </span>
          ) : (
            "–"
          ),
        },
        ]}
      />
    ),
    <InfoRowsCard
      data-component={`${dataComponent}_content_document_contract-card`}
      key="document-contract"
      title="전자문서 정보"
      className="min-w-0 grid-cols-[minmax(0,1fr)]"
      rows={[
        {
          label: "문서명",
          value: isServiceRecordDocument ? "제공기록지" : detailedDocument.document_name,
          waiting: isBaseDetailLoading && !isServiceRecordDocument && !hasListDocumentName,
        },
        { label: "템플릿", value: unavailableOr(detailedDocument.template?.name ?? "–"), waiting: isBaseDetailLoading },
        { label: "문서번호", value: unavailableOr(detailedDocument.document_number ?? "–"), waiting: isBaseDetailLoading },
        { label: "발송일", value: sentDate, waiting: isBaseDetailLoading && !hasListSentDate },
        { label: "이용자 서명완료일", value: unavailableOr(customerSignedDate ?? "–"), waiting: isBaseDetailLoading },
        { label: "제공기관 최종확인일", value: unavailableOr(contractCompletedDate ?? "–"), waiting: isBaseDetailLoading },
        { label: "서명 완료일", value: unavailableOr(contractCompletedDate ?? "–"), waiting: isBaseDetailLoading },
        {
          label: "문서 ID",
          lines: 2,
          value: (
            <span className="max-w-[calc(224px*var(--glint-ui-scale,1))] break-all font-mono text-[calc(12px*var(--glint-ui-scale,1))]">
              {detailedDocument.id}
            </span>
          ),
        },
      ]}
    />,
  ];

  const presentProviderCards = [
    provider1Name || provider1Contact ? (
    <InfoRowsCard
      data-component={`${dataComponent}_content_provider_primary-card`}
      key="provider-primary"
      title={providers.length === 1 ? "제공인력" : "제공인력 1"}
      loading={isBaseDetailLoading}
      rows={[
        { label: "성명", value: provider1Name || "–" },
        { label: "연락처", value: formatKoreanPhoneNumber(provider1Contact) || "–" },
      ]}
    />
    ) : null,
    provider2Name || provider2Contact ? (
    <InfoRowsCard
      data-component={`${dataComponent}_content_provider_secondary-card`}
      key="provider-secondary"
      title={providers.length === 1 ? "제공인력" : "제공인력 2"}
      loading={isBaseDetailLoading}
      rows={[
        { label: "성명", value: provider2Name || "–" },
        { label: "연락처", value: formatKoreanPhoneNumber(provider2Contact) || "–" },
      ]}
    />
    ) : null,
  ].filter(Boolean);

  const providerTabCards =
    presentProviderCards.length > 0
      ? presentProviderCards
      : [
          <InfoRowsCard
            data-component={`${dataComponent}_content_provider_primary-card`}
            key="provider-empty"
            title="제공인력"
            loading={isBaseDetailLoading}
            rows={[
              { label: "성명", value: "–" },
              { label: "연락처", value: "–" },
            ]}
          />,
        ];

  const serviceTabCards = [
    <InfoRowsCard
      data-component={`${dataComponent}_content_service_schedule-card`}
      key="service-schedule"
      title="서비스 정보"
      loading={isServiceInfoLoading}
      className="min-w-0 grid-cols-[minmax(0,1fr)]"
      rows={[
        { label: "계약 기간", value: contractDuration },
        { label: "서비스 일수", value: serviceDays },
        { label: "계약 시작일", value: contractStartDate },
        { label: "계약 종료일", value: contractEndDate },
        { label: "본인부담금 수령일", value: paymentDate },
        { label: "영수증 발행일", value: receiptDate },
      ]}
    />,
    <InfoRowsCard
      data-component={`${dataComponent}_content_service_pricing-card`}
      key="service-pricing"
      title="서비스 비용"
      loading={isServiceInfoLoading}
      className="min-w-0 grid-cols-[minmax(0,1fr)]"
      rows={[
        { label: "서비스 비용", value: servicePrice },
        { label: "정부지원금", value: governmentGrant },
        { label: "본인부담금", value: outOfPocket },
        { label: "바우처 가격표 연도", value: `${voucherPriceYear}년` },
      ]}
    />,
  ];

  const canRegisterClient = Boolean(onRegisterClient && !documentClientSummary?.clientId);

  const stepperActions = (
    <div
      data-component={`${dataComponent}_header_stepper-actions`}
      className="flex items-start gap-[calc(8px*var(--glint-ui-scale,1))]"
    >
      <button
        type="button"
        data-component={`${dataComponent}_header_stepper-actions_activity-trigger`}
        className="overflow-visible rounded-[18px] p-[calc(4px*var(--glint-ui-scale,1))] transition-colors duration-200 ease-out hover:bg-black/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v3-primary/20"
        onClick={() => setIsActivityOpen(true)}
        aria-label="계약서 단계 보기"
        title="계약서 단계 보기"
      >
        <Stepper
          steps={steps}
          size={isMobile ? "sm" : "fluid"}
          collapseOnHeaderOverflow
        />
      </button>
      {(canReRequest || onDeleteRequest || canRegisterClient) && (
        <DropdownMenu
          open={isMoreMenuOpen && isDetailCurrent}
          onOpenChange={(open) => setIsMoreMenuOpen(open && isDetailCurrent)}
        >
          <DropdownMenuTrigger asChild disabled={!isDetailCurrent}>
            <Button
              variant="ghost"
              size="icon"
              data-component={`${dataComponent}_header_stepper-actions_more-menu_trigger`}
              disabled={!isDetailCurrent}
              className="mt-[calc(8px*var(--glint-ui-scale,1))] h-[calc(32px*var(--glint-ui-scale,1))] w-[calc(32px*var(--glint-ui-scale,1))] rounded-full border-0 p-0 text-v3-text-muted hover:bg-v3-dim-white hover:text-v3-primary"
              aria-label="계약 작업 더보기"
            >
              <MoreVertical className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            data-component={`${dataComponent}_header_stepper-actions_more-menu_content`}
            align="end"
            sideOffset={8}
            className="min-w-[8rem]"
          >
            {canRegisterClient && (
              <DropdownMenuItem
                data-component={`${dataComponent}_header_stepper-actions_more-menu_content_register-client`}
                onSelect={() => isDetailCurrent && onRegisterClient?.(doc.id)}
              >
                고객 등록
              </DropdownMenuItem>
            )}
            {canRegisterClient && (canReRequest || onDeleteRequest) && <DropdownMenuSeparator />}
            {canReRequest && (
              <DropdownMenuItem
                data-component={`${dataComponent}_header_stepper-actions_more-menu_content_rerequest`}
                onSelect={() => isDetailCurrent && handleReRequestDialogChange(true)}
              >
                재요청
              </DropdownMenuItem>
            )}
            {canReRequest && onDeleteRequest && <DropdownMenuSeparator />}
            {onDeleteRequest && (
              <DropdownMenuItem
                data-component={`${dataComponent}_header_stepper-actions_more-menu_content_delete`}
                variant="destructive"
                onSelect={() => isDetailCurrent && onDeleteRequest(doc.id)}
              >
                삭제
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );

  return (
    <DetailPanel data-component={dataComponent}
      title={isServiceRecordDocument ? "제공기록지" : detailedDocument.document_name}
      badges={<StatusBadge status={statusType} label={statusLabel} />}
      subtitle={
        <span
          data-component={`${dataComponent}_header_title-group_subtitle_chips`}
          className="flex flex-wrap items-center gap-x-[calc(16px*var(--glint-ui-scale,1))] gap-y-[calc(4px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-scale,1))]"
        >
          <span
            data-component={`${dataComponent}_header_title-group_subtitle_chips_sent`}
            className="flex shrink-0 items-center gap-[calc(4px*var(--glint-ui-scale,1))] whitespace-nowrap"
          >
            <Calendar className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] shrink-0" />
            발송일: {sentDateLabel}
          </span>
          <span
            data-component={`${dataComponent}_header_title-group_subtitle_chips_completed`}
            aria-hidden={isBaseDetailLoading || hasCompletedDate ? undefined : true}
            className={cn(
              "flex shrink-0 items-center gap-[calc(4px*var(--glint-ui-scale,1))] whitespace-nowrap",
              !isBaseDetailLoading && !hasCompletedDate && "invisible",
            )}
          >
            <CheckCircle2 className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] shrink-0" />
            <span data-component={`${dataComponent}_header_title-group_subtitle_chips_completed_label`}>
              서명 완료일:
            </span>
            <span
              data-component={`${dataComponent}_header_title-group_subtitle_chips_completed_value`}
              className="relative inline-flex shrink-0 tabular-nums"
            >
              <span aria-hidden="true" className="invisible">{DATE_CHIP_SIZER}</span>
              {isBaseDetailLoading ? (
                <Skeleton
                  data-component={`${dataComponent}_header_title-group_subtitle_chips_completed_skeleton`}
                  as="span"
                  aria-hidden="true"
                  className="absolute inset-y-0 my-auto block h-[0.6em] w-full"
                />
              ) : hasCompletedDate ? (
                <span className="absolute inset-0">{contractCompletedDateLabel}</span>
              ) : null}
            </span>
          </span>
          <span
            data-component={`${dataComponent}_header_title-group_subtitle_chips_expired`}
            aria-hidden={isBaseDetailLoading || hasExpiredDate ? undefined : true}
            className={cn(
              "flex shrink-0 items-center gap-[calc(4px*var(--glint-ui-scale,1))] whitespace-nowrap",
              !isBaseDetailLoading && !hasExpiredDate && "invisible",
            )}
          >
            <Clock className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] shrink-0" />
            <span data-component={`${dataComponent}_header_title-group_subtitle_chips_expired_label`}>
              만료일:
            </span>
            <span
              data-component={`${dataComponent}_header_title-group_subtitle_chips_expired_value`}
              className="relative inline-flex shrink-0 tabular-nums"
            >
              <span aria-hidden="true" className="invisible">{DATE_CHIP_SIZER}</span>
              {isBaseDetailLoading ? (
                <Skeleton
                  data-component={`${dataComponent}_header_title-group_subtitle_chips_expired_skeleton`}
                  as="span"
                  aria-hidden="true"
                  className="absolute inset-y-0 my-auto block h-[0.6em] w-full"
                />
              ) : hasExpiredDate ? (
                <span className="absolute inset-0">{formatDate(expiredDate ?? 0)}</span>
              ) : null}
            </span>
          </span>
        </span>
      }
      trailing={isMobile ? undefined : stepperActions}
      headerAction={
        <>
          {isMobile && stepperActions}
          {/* One two-slot frame in every state, so pending, locked, review and plain details
              keep the same position and size: 문서 보기 always leads, the review slot waits
              (skeleton), holds the review action, or stays empty. */}
          <div
            data-component={`${dataComponent}_header-action_actions`}
            className="grid grid-cols-2 gap-[calc(12px*var(--glint-ui-scale,1))] [&>button]:!w-full"
          >
            <Button
              variant={isReviewActionShown ? "positive-outline" : "positive"}
              size="sm"
              disabled={isBaseDetailLoading || isActionLocked}
              data-component={`${dataComponent}_header-action_actions_preview-trigger`}
              className="w-full"
              onClick={() => setIsPreviewOpen(true)}
            >
              <Eye className="h-4 w-4" />
              문서 보기
            </Button>
            {isBaseDetailLoading ? (
              <Skeleton
                data-component={`${dataComponent}_header-action_actions_action-skeleton`}
                className="h-9 w-full"
                role="status"
                aria-label="계약 작업 불러오는 중"
              />
            ) : isReviewActionShown ? (
              // Both review surfaces reuse the 문서 보기 trigger: 계약서 (finalize) previews the
              // contract, 제공기록지 (preview) previews the service-record document — the
              // shared modal carries that surface's 확인 review-confirm action.
              <ContractReviewActionButton
                data-component={`${dataComponent}_header-action_actions_review-trigger`}
                action={reviewAction}
                onPreview={handleServiceRecordReviewConfirm}
                onFinalize={openFinalizeDialog}
                disabled={!isDetailCurrent}
              />
            ) : null}
          </div>
        </>
      }
      tabs={
        <DetailTabs
          tabs={[...DETAIL_TABS]}
          activeTab={activeDetailTab}
          onTabChange={(key) => setActiveDetailTab(key as DetailTabKey)}
        />
      }
    >
      {detailQuery.isError && (
        <QueryErrorState
          dataComponent={`${dataComponent}_content_refresh-error`}
          size="inline"
          title="최신 정보를 불러오지 못했습니다"
          onRetry={() => { void detailQuery.refetch(); }}
          isRetrying={detailQuery.isRefetching || detailQuery.isFetching}
        />
      )}
      <DetailTabPanels
        insetPanels
        activeTab={activeDetailTab}
        data-component={`${dataComponent}_content`}
        data-panel-component={`${dataComponent}_content_panel`}
        panels={[
          {
            key: "document",
            className: "grid grid-cols-1 gap-5 lg:grid-cols-2",
            children: documentTabCards,
          },
          {
            key: "provider",
            className: "grid gap-5 lg:grid-cols-2",
            children: providerTabCards,
          },
          {
            key: "service",
            className: "grid grid-cols-1 gap-5 lg:grid-cols-2",
            children: serviceTabCards,
          },
        ]}
      />

      <Dialog open={isReRequestDialogOpen} onOpenChange={handleReRequestDialogChange}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>재요청</DialogTitle>
            <DialogDescription>
              {customerName} 님에게 전자문서 작성을 재요청 할까요?
            </DialogDescription>
          </DialogHeader>
          <FormField
            data-component={`${dataComponent}_dialogs_rerequest_phone-field`}
            className="pb-[calc(8px*var(--glint-ui-scale,1))]"
            htmlFor={`contract-rerequest-phone-${doc.id}`}
            label="전송 전화번호"
          >
            <FormTextInput
              data-component={`${dataComponent}_dialogs_rerequest_phone-field_input`}
              id={`contract-rerequest-phone-${doc.id}`}
              type="tel"
              inputMode="numeric"
              placeholder="010-1234-5678"
              value={formatKoreanPhoneNumber(recipientPhoneDigits)}
              onChange={(event) =>
                setRecipientPhoneEdit({
                  key: recipientEditKey,
                  digits: normalizeKoreanPhoneDigits(event.target.value).slice(0, 11),
                })
              }
              maxLength={20}
              className="h-[calc(48px*var(--glint-ui-scale,1))] px-[calc(16px*var(--glint-ui-scale,1))]"
              error={hasEditedRecipientPhone && !isRecipientPhoneValid}
              aria-describedby={
                hasEditedRecipientPhone && !isRecipientPhoneValid
                  ? `contract-rerequest-phone-error-${doc.id}`
                  : undefined
              }
            />
            {hasEditedRecipientPhone && !isRecipientPhoneValid && (
              <FormHelperText
                id={`contract-rerequest-phone-error-${doc.id}`}
                data-component={`${dataComponent}_dialogs_rerequest_phone-field_error`}
                tone="error"
              >
                전송할 전화번호를 올바르게 입력해 주세요.
              </FormHelperText>
            )}
          </FormField>
          {isReRequestRecipientChanged && (
            <div
              data-component={`${dataComponent}_dialogs_rerequest_recipient-changed`}
              role="alert"
              className="flex flex-col items-start gap-[calc(8px*var(--glint-ui-scale,1))]"
            >
              <FormHelperText
                data-component={`${dataComponent}_dialogs_rerequest_recipient-changed_message`}
                tone="error"
              >
                수신자나 단계가 바뀌었어요. 전송 전화번호를 확인한 뒤 다시 재요청해 주세요.
              </FormHelperText>
              <Button
                variant="neutral"
                size="sm"
                data-component={`${dataComponent}_dialogs_rerequest_recipient-changed_confirm`}
                onClick={() => setReRequestConfirmedKey(recipientEditKey)}
              >
                변경 확인
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="neutral"
              onClick={() => handleReRequestDialogChange(false)}
              disabled={reRequestMutation.isPending}
            >
              취소
            </Button>
            <Button
              variant="positive"
              onClick={handleReRequestSubmit}
              disabled={!canSubmitReRequest}
            >
              재요청
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <TwoButtonModal
        open={isServiceRecordFinalizeConfirmOpen}
        onOpenChange={setIsServiceRecordFinalizeConfirmOpen}
        data-component={`${dataComponent}_dialogs_service-record-review-confirm`}
        title="완료할까요?"
        description="제공기록지를 검토 완료 처리합니다."
        cancelLabel="취소"
        approvalLabel="완료"
        pendingLabel="처리 중"
        isPending={isFinalizePending}
        approvalDisabled={!canFinalize}
        onApprove={handleServiceRecordFinalizeApprove}
      />
      <Dialog open={activeFinalizeDialog !== null} onOpenChange={handleFinalizeDialogChange}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{isServiceRecordDocument ? "제공기록지 검토" : "최종 확인"}</DialogTitle>
            <DialogDescription>
              {isServiceRecordDocument
                ? "제공기록지를 완료 처리하고 있습니다."
                : "서비스 완료일을 수정한 뒤 확정해 주세요."}
            </DialogDescription>
          </DialogHeader>
          {isFinalizePending ? (
            <div
              data-component={`${dataComponent}_dialogs_finalize_progress-section`}
              className="flex justify-center py-[calc(8px*var(--glint-ui-scale,1))]"
            >
              <HeadlessProgressStepper
                steps={finalizeProgressSteps}
                progress={INITIAL_FINALIZE_PROGRESS}
                ariaLabel={
                  isServiceRecordDocument
                    ? "제공기록지 검토 진행 상태"
                    : "전자계약서 최종 확인 진행 상태"
                }
                data-component={`${dataComponent}_dialogs_finalize_progress`}
                testIdPrefix="contracts-finalize-progress"
                className="w-full max-w-[calc(320px*var(--glint-ui-scale,1))]"
              />
            </div>
          ) : (
            <>
              <FormField
                data-component={`${dataComponent}_dialogs_finalize_end-date-field`}
                className="pb-[calc(8px*var(--glint-ui-scale,1))]"
                htmlFor={`contract-finalize-end-date-${doc.id}`}
                label="서비스 완료일"
              >
                <FormTextInput
                  data-component={`${dataComponent}_dialogs_finalize_end-date-field_input`}
                  id={`contract-finalize-end-date-${doc.id}`}
                  type="text"
                  inputMode="numeric"
                  placeholder="YYYY-MM-DD"
                  pattern="\d{4}-\d{2}-\d{2}"
                  value={finalizeEndDate}
                  onChange={(event) => {
                    const manualEndDate = formatIsoDateInput(event.target.value);
                    setFinalizeDialog((current) => current && { ...current, manualEndDate });
                  }}
                />
              </FormField>
              <DialogFooter className="sm:justify-stretch">
                <Button
                  variant="neutral"
                  size="sm"
                  className="flex-1"
                  onClick={() => handleFinalizeDialogChange(false)}
                >
                  취소
                </Button>
                <Button
                  variant="positive"
                  size="sm"
                  className="flex-1"
                  onClick={handleFinalizeSubmit}
                  disabled={!canFinalize || !canSubmitFinalizeEndDate}
                >
                  완료
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={isActivityOpen} onOpenChange={setIsActivityOpen}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>계약서 단계</DialogTitle>
          </DialogHeader>
          <div data-component={`${dataComponent}_dialogs_activity_body`}>
            <div data-component={`${dataComponent}_dialogs_activity_body_timeline`}>
              <ActivityTimeline
                data-component={`${dataComponent}_dialogs_activity_body_timeline_activity-timeline`}
                items={activityItems}
                maxHeight="360px"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="positive" onClick={() => setIsActivityOpen(false)}>
              닫기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ContractDocumentPreviewModal
        data-component={`${dataComponent}_dialogs_document-preview`}
        open={isPreviewOpen}
        onClose={() => {
          if (!isFinalizePending) {
            setIsPreviewOpen(false);
          }
        }}
        document={detailedDocument}
        customerName={customerName}
        canDownloadReceipt={category === "completed" && reviewAction !== "preview"}
        onReviewConfirm={
          reviewAction === "preview" && canFinalize
            ? handleServiceRecordReviewConfirm
            : undefined
        }
        isReviewConfirming={isFinalizePending}
        // 영수증 문자 발송 is a maternity-contract action ("서비스 종료 안내" — the
        // contract's receipt link). ContractDetail is also instantiated for the
        // 제공기록지 preview surface (reviewAction="preview"), which must not offer it.
        // A document the customer has not signed yet must not offer it either — the
        // backend rejects such sends with contract_not_signed, so hide the button
        // instead of surfacing the error (shared isContractReceiptSendable rule).
        onSendReceiptLink={
          reviewAction === "preview" ||
          !isContractReceiptSendable({
            displayStatus: detailedDocument.display_status,
            category,
            currentStatus: detailedDocument.current_status,
            contractEndDate: detailedDocument.contract_end_date,
            calendar: calendarForEndDate(detailedDocument.contract_end_date, calendar),
          })
            ? undefined
            : () =>
                setReceiptSendTarget({
                  id: detailedDocument.id,
                  customerName: customerName === CUSTOMER_NAME_PLACEHOLDER ? "" : customerName,
                })
        }
        isSendingReceiptLink={sendReceiptLink.isPending}
      />
      <ReceiptSendConfirmDialog
        open={receiptSendTarget !== null}
        customerName={receiptSendTarget?.customerName ?? ""}
        isPending={sendReceiptLink.isPending}
        onConfirm={() => receiptSendTarget && sendReceiptLink.mutate(receiptSendTarget.id)}
        onOpenChange={(open) => {
          if (!open) {
            setReceiptSendTarget(null);
          }
        }}
        dataComponent={dataComponent}
      />
    </DetailPanel>
  );
}

export const contractStatsQueryKeys = {
  statusCounts: (branchId: string | null) =>
    ["eformsign-status-counts", branchId ?? "unavailable"] as const,
};

export function getContractStatsValues(
  statusCounts: EformsignStatusCountsResponse | undefined,
  calendar?: KrBusinessDayCalendar,
): ReturnType<typeof foldContractStats> | null {
  return statusCounts ? foldContractStats(statusCounts.documents, calendar) : null;
}
