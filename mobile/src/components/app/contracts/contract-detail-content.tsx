"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CircleAlert,
  Download,
  FileCheck2,
  MessageCircle,
  MoreVertical,
  Send,
  Trash2,
  UserPlus,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import {
  CONTRACT_REVIEW_EDIT_COPY,
  isContractReviewEditStep,
  isMutationFailureMessage,
  resolveProblemPresentation,
} from "@babyjamjam/shared";
import { eformsignQueryKeys } from "@/hooks/useEformsignDocuments";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { useToast } from "@/hooks/use-toast";
import { useAllVoucherPriceInfos } from "@/hooks/useVoucherData";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { getStatusCategory, isReceiptSendableOnCalendar } from "@/lib/eformsign/status-codes";
import { UNKNOWN_CUSTOMER_NAME, contractDisplayName, customerName } from "@/lib/eformsign/display-name";
import { ContractPdfViewerPlaceholder } from "@/components/app/contracts/contract-pdf-viewer-placeholder";
import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import type { EformsignDocClientSummary } from "@babyjamjam/shared/types/eformsign";
import { eformsignApi, withEformsignReauth } from "@/services/api";
import { ActivityTimeline } from "@/components/app/v3";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DetailTabPills,
  InfoCard,
  InfoRow,
  MobileDetailActions,
  MobileDetailHeader,
  MobileDetailPage,
  MobileDetailTabPanel,
} from "@/components/app/mobile-redesign/detail-sheet";
import { buildContractServiceInfo, resolveContractVoucherYear } from "@/lib/contracts/contract-service-info";
import { downloadReceiptPng, getReceiptFileName, shareReceiptPng } from "@/lib/contracts/receipt-share";
import { downloadValidatedBinary, type DownloadBinaryKind } from "@/lib/contracts/document-download";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  getContractMutationFieldId,
  type ContractMutationOperation,
  type ContractOperationRecord,
} from "@/app/(shell)/contracts/contract-operation-guard";
import {
  type NotificationLogRecord,
  type DetailTabId,
  categorize,
  categoryTones,
  isReviewNeeded,
  hasDocumentSendFailure,
  canReRequestDocument,
  contractNumber,
  contractRecipientPhone,
  documentFieldValue,
  providerName,
  contractStageItems,
  notificationMatchesDocument,
  reRequestStepType,
  reRequestStepSeq,
  requestErrorMessage,
  detailHeaderStatusBadge,
  formatClientPhone,
  formatDate,
  notificationStatusTone,
  notificationChannelLabel,
  notificationTitle,
  formatNotificationTime,
  notificationStatusLabel,
} from "./contract-document-helpers";
import { ContractDocRow } from "./contract-doc-row";

const CONTRACT_PDF_VIEWER_ARIA_LABEL = "계약서 PDF 미리보기";

const ContractPdfViewer = dynamic(
  () =>
    import("@/components/app/contracts/contract-pdf-viewer").then(
      (module) => module.ContractPdfViewer
    ),
  {
    ssr: false,
    loading: () => (
      <ContractPdfViewerPlaceholder
        className="contract-preview-frame"
        data-component="mobile_contracts_detail-sheet_stack_detail-page_content_pdf-preview_frame"
        aria-label={CONTRACT_PDF_VIEWER_ARIA_LABEL}
      />
    ),
  }
);

const CONTRACT_MUTATION_OPERATION_LABELS: Record<ContractMutationOperation, string> = {
  delete: "삭제",
  finalize: "최종 확인",
  receipt: "영수증 문자",
};

const DROPDOWN_DIALOG_HANDOFF_DELAY_MS = 100;

function isAbortErrorLike(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

export function ContractDetailContent({
  doc,
  metadata,
  isServiceRecord,
  notificationLogs,
  activeTab,
  onTabChange,
  onFinalize,
  onOpenClient,
  isClientRegistrationPending,
  isDetailLoading,
  onEditSend,
  onDeleteRequest,
  mutationOutcomes,
  onRefreshMutationOutcome,
  onSendReceiptLink: sendReceiptLink,
  onFocusFinalizeDate,
  onEditValues,
}: {
  doc: EformsignDocument;
  metadata?: EformsignDocClientSummary;
  isServiceRecord: boolean;
  notificationLogs: NotificationLogRecord[];
  activeTab: DetailTabId;
  onTabChange: (id: DetailTabId) => void;
  onFinalize?: (doc: EformsignDocument, metadata?: EformsignDocClientSummary) => void;
  onOpenClient: (doc: EformsignDocument, metadata?: EformsignDocClientSummary) => Promise<void>;
  isClientRegistrationPending: boolean;
  isDetailLoading: boolean;
  onEditSend: (doc: EformsignDocument, metadata?: EformsignDocClientSummary) => void;
  onDeleteRequest: (doc: EformsignDocument) => void;
  mutationOutcomes: readonly ContractOperationRecord[];
  onRefreshMutationOutcome: (documentId: string) => void;
  onSendReceiptLink: (doc: EformsignDocument) => void | Promise<void>;
  onFocusFinalizeDate: (documentId: string) => void;
  /** Passed only to roles that manage the branch. */
  onEditValues?: (doc: EformsignDocument) => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Display-only status labels: the built-in list is fine until the branch calendar loads.
  const { calendar } = useBusinessDayCalendar();
  const [previewDocumentId, setPreviewDocumentId] = useState<string | null>(null);
  const [isReRequesting, setIsReRequesting] = useState(false);
  const [isReceiptSendConfirmOpen, setIsReceiptSendConfirmOpen] = useState(false);
  const [isSendingReceiptLink, setIsSendingReceiptLink] = useState(false);
  const [detailMenuKey, setDetailMenuKey] = useState(0);
  const downloadControllersRef = useRef(new Map<DownloadBinaryKind, AbortController>());
  const receiptShareInFlightRef = useRef(false);
  const receiptShareControllerRef = useRef<AbortController | null>(null);
  const category = categorize(doc, calendar);
  const tones = categoryTones(category);
  const reviewNeeded = isReviewNeeded(doc, calendar);
  const shouldReRequest =
    category === "drafting" && !hasDocumentSendFailure(doc) && canReRequestDocument(doc);
  const shouldShareReceipt = category === "completed";
  const contractNum = contractNumber(doc);
  const name = contractDisplayName(doc, undefined, true);
  const resolvedCustomerName = metadata?.clientName.trim() || customerName(doc);
  // The receipt-send confirm copy reads "고객 미지정 산모님께 ..." if the shared
  // placeholder leaks through unmapped — blank it so the existing no-name fallback
  // ("본인부담금 영수증 링크가...") renders instead (parity with
  // frontend/src/app/(protected)/contracts/page.tsx's onSendReceiptLink mapping).
  const receiptSendCustomerName =
    resolvedCustomerName === UNKNOWN_CUSTOMER_NAME ? "" : resolvedCustomerName;
  const customerPhone =
    metadata?.clientPhone?.trim() ||
    contractRecipientPhone(doc) ||
    documentFieldValue(doc, ["연락처", "휴대폰", "전화번호", "customerContact", "customerPhone"]) ||
    null;
  const resolvedProviderName = metadata?.providerName?.trim() || providerName(doc);
  const voucherPriceYear = resolveContractVoucherYear(doc);
  const { data: voucherPriceInfos } = useAllVoucherPriceInfos(voucherPriceYear);
  const serviceInfo = buildContractServiceInfo(doc, voucherPriceInfos);
  const downloadUrl = eformsignApi.getDocumentDownloadUrl(doc.id);
  const receiptDownloadUrl = eformsignApi.getDocumentReceiptDownloadUrl(doc.id);
  const previewUrl = eformsignApi.getDocumentPreviewUrl(doc.id);
  const isPreviewOpen = previewDocumentId === doc.id;
  const closePreview = () => setPreviewDocumentId(null);
  const changeReceiptSendConfirmOpen = (open: boolean) => {
    if (!isSendingReceiptLink) setIsReceiptSendConfirmOpen(open);
  };
  const closeReceiptSendConfirm = () => changeReceiptSendConfirmOpen(false);
  useBackClosesLayer(isPreviewOpen, closePreview);
  useBackClosesLayer(isReceiptSendConfirmOpen, closeReceiptSendConfirm, { closeDisabled: isSendingReceiptLink });
  const statusLabel = tones.badge;
  const stageItems = contractStageItems(doc, category, calendar);
  const receiptCustomerName =
    resolvedCustomerName === UNKNOWN_CUSTOMER_NAME ? "" : resolvedCustomerName.trim();
  const receiptFilename = getReceiptFileName(receiptCustomerName);
  const receiptOperation = mutationOutcomes.find((record) => record.operation === "receipt");
  const isReceiptSendBlocked = receiptOperation?.state === "blocked"
    || receiptOperation?.state === "in-flight";
  const canEditValues = Boolean(onEditValues)
    && !isServiceRecord
    && reviewNeeded
    && isContractReviewEditStep(doc.current_status?.status_type, doc.current_status?.step_type)
    && !doc.voided_at;
  const finalizeOperation = mutationOutcomes.find((record) => record.operation === "finalize");
  // Completion and an edit of the same document must not run together. A completion that
  // has ended no longer blocks: the server's lock and live status check cover what is left.
  const isEditValuesBlocked = finalizeOperation?.state === "in-flight";
  const mutationOutcomeBase = "mobile_contracts_detail-sheet_stack_detail-page_content_mutation-outcome";
  useEffect(() => {
    const downloadControllers = downloadControllersRef.current;
    return () => {
      downloadControllers.forEach((controller) => controller.abort());
      downloadControllers.clear();
      receiptShareControllerRef.current?.abort();
      receiptShareControllerRef.current = null;
      receiptShareInFlightRef.current = false;
    };
  }, [doc.id]);
  const notificationRows = useMemo(
    () =>
      notificationLogs
        .filter((log) => notificationMatchesDocument(log, doc, metadata))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [doc, metadata, notificationLogs],
  );
  const handleDocumentReRequest = async () => {
    const stepType = reRequestStepType(doc);
    const stepSeq = reRequestStepSeq(doc);

    if (!stepSeq || stepType !== "05") {
      toast({
        variant: "destructive",
        description: "지금 단계에서는 재알림을 보낼 수 없어요",
      });
      return;
    }

    setIsReRequesting(true);
    try {
      await withEformsignReauth(() =>
        eformsignApi.reRequestDocument(doc.id, {
          stepType,
          stepSeq,
          comment: "재요청입니다.",
        }),
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() }),
        queryClient.invalidateQueries({ queryKey: ["eformsign-document-detail", doc.id] }),
        queryClient.invalidateQueries({ queryKey: ["messages", "logs", "all"] }),
      ]);
      toast({
        variant: "success",
        description: `${customerName(doc)}님에게 전자문서 작성을 재요청했어요`,
      });
    } catch (error) {
      toast({
        variant: "destructive",
        description: requestErrorMessage(error, "재알림을 보내지 못했어요"),
      });
    } finally {
      setIsReRequesting(false);
    }
  };
  const handleSendReceiptLink = async () => {
    if (isReceiptSendBlocked) return;
    setIsSendingReceiptLink(true);
    try {
      await sendReceiptLink(doc);
      setIsReceiptSendConfirmOpen(false);
    } finally {
      setIsSendingReceiptLink(false);
    }
  };
  const runValidatedDownload = useCallback(async (
    url: string,
    fileName: string,
    kind: DownloadBinaryKind,
  ) => {
    if (downloadControllersRef.current.has(kind)) {
      return;
    }

    const controller = new AbortController();
    downloadControllersRef.current.set(kind, controller);
    try {
      await downloadValidatedBinary(url, fileName, kind, { signal: controller.signal });
    } catch (error) {
      if (!isAbortErrorLike(error)) {
        toast({
          variant: "destructive",
          title: kind === "png" ? "영수증 다운로드 실패" : "PDF 다운로드 실패",
          description: "파일을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
        });
      }
    } finally {
      if (downloadControllersRef.current.get(kind) === controller) {
        downloadControllersRef.current.delete(kind);
      }
    }
  }, [toast]);
  const handleReceiptDownload = () => {
    void runValidatedDownload(receiptDownloadUrl, receiptFilename, "png");
  };
  const handlePdfDownload = () => {
    void runValidatedDownload(downloadUrl, `${name}.pdf`, "pdf");
  };
  const handleReceiptShare = async () => {
    if (receiptShareInFlightRef.current) {
      return;
    }

    receiptShareInFlightRef.current = true;
    const controller = new AbortController();
    receiptShareControllerRef.current = controller;
    try {
      await shareReceiptPng({
        url: receiptDownloadUrl,
        fileName: receiptFilename,
        navigatorObject: typeof navigator === "undefined" ? undefined : navigator,
        fileConstructor: typeof File === "undefined" ? undefined : File,
        signal: controller.signal,
        onDownload: (url, fileName, binary) => downloadReceiptPng(url, fileName, undefined, binary),
        onError: (message) =>
          toast({
            variant: "destructive",
            title: "영수증 공유 실패",
            // receipt-share emits locally authored copy only; render verbatim.
            description: message,
          }),
      });
    } finally {
      if (receiptShareControllerRef.current === controller) {
        receiptShareControllerRef.current = null;
        receiptShareInFlightRef.current = false;
      }
    }
  };

  return (
    <MobileDetailPage data-component="mobile_contracts_detail-sheet_stack_detail-page_content" name="contracts">
      <MobileDetailHeader data-component="mobile_contracts_detail-sheet_stack_detail-page_content_header"
        name="contracts"
        avatar={<FileCheck2 size={24} strokeWidth={2.5} />}
        avatarTone="primary"
        title={isServiceRecord ? "제공기록지" : name}
        badges={[
          detailHeaderStatusBadge(category, isServiceRecord),
          metadata?.clientId
            ? { label: "고객 등록 완료", tone: "green" }
            : { label: "고객 등록 필요", tone: "burgundy" },
        ]}
        menu={
          <DropdownMenu key={detailMenuKey} modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="flex-shrink-0 rounded-xl text-v3-text-muted transition-colors hover:bg-v3-dim-white [&_svg]:pointer-events-none [&_svg]:size-5"
                aria-label="계약 옵션"
                data-component="mobile_contracts_detail-sheet_stack_detail-page_content_header_menu-trigger"
                data-slot="contract-options-trigger"
              >
                <MoreVertical size={20} strokeWidth={2} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              className="z-[200] w-max min-w-[5.5rem] rounded-md p-0"
              data-component="mobile_contracts_detail-sheet_stack_detail-page_content_header_menu"
            >
              <DropdownMenuItem
                onClick={() => {
                  void onOpenClient(doc, metadata);
                }}
                disabled={isClientRegistrationPending}
                className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                data-component="mobile_contracts_detail-sheet_stack_detail-page_content_header_menu_client"
              >
                <UserPlus className="size-[15px]" strokeWidth={2} />
                {metadata?.clientId ? "고객 수정" : "고객 등록"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => onEditSend(doc, metadata)}
                className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                data-component="mobile_contracts_detail-sheet_stack_detail-page_content_header_menu_edit-send"
              >
                <Send className="size-[15px]" strokeWidth={2} />
                수정 전송
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setDetailMenuKey((key) => key + 1);
                  setTimeout(() => onDeleteRequest(doc), DROPDOWN_DIALOG_HANDOFF_DELAY_MS);
                }}
                className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                data-component="mobile_contracts_detail-sheet_stack_detail-page_content_header_menu_delete"
              >
                <Trash2 className="size-[15px]" strokeWidth={2} />
                삭제
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      {!isPreviewOpen || (reviewNeeded && onFinalize) ? (
        <MobileDetailActions data-component="mobile_contracts_detail-sheet_stack_detail-page_actions"
          name="contracts"
          // With 문서 수정 there are three or four actions; the class keeps their labels uncut.
          className={canEditValues && !isPreviewOpen ? "detail-actions-with-edit" : undefined}
          actions={[
            ...(!isPreviewOpen
              ? [
                  {
                    label: "미리보기",
                    variant: "secondary" as const,
                    onClick: () => setPreviewDocumentId(doc.id),
                    dataComponent: "mobile_contracts_detail-sheet_stack_detail-page_actions_preview",
                  },
                  ...(canEditValues
                    ? [
                        {
                          label: CONTRACT_REVIEW_EDIT_COPY.action,
                          variant: "secondary" as const,
                          onClick: () => onEditValues?.(doc),
                          disabled: isEditValuesBlocked,
                          dataComponent: "mobile_contracts_detail-sheet_stack_detail-page_actions_edit",
                          dataSlot: "contract-edit-values-action",
                        },
                      ]
                    : []),
                  // 영수증 문자 sends the service-end receipt link — this ContractDetailContent
                  // is shared with the 제공기록지 (service-record) detail, which has no receipt
                  // to send, so the action is gated to contracts only (isServiceRecord).
                  // It is also gated to customer-signed documents: the backend rejects
                  // sends until 서명 완료 (contract_not_signed), so hide the button instead
                  // of surfacing the error (shared isContractReceiptSendable rule, via isReceiptSendableOnCalendar).
                  ...(isServiceRecord ||
                  !isReceiptSendableOnCalendar({
                    displayStatus: doc.display_status,
                    category: getStatusCategory(doc.current_status?.status_type),
                    currentStatus: doc.current_status,
                    contractEndDate: doc.contract_end_date,
                    calendar,
                  })
                    ? []
                    : [
                        {
                          label: "영수증 문자 발송",
                          variant: "primary" as const,
                          onClick: () => setIsReceiptSendConfirmOpen(true),
                          disabled: isSendingReceiptLink || isReceiptSendBlocked,
                          dataComponent: "mobile_contracts_detail-sheet_stack_detail-page_actions_receipt-send",
                        },
                      ]),
                  ...(shouldReRequest || shouldShareReceipt
                    ? [
                        {
                          label: shouldReRequest ? "재알림 보내기" : "영수증 공유",
                          busyLabel: "재알림 보내는 중",
                          variant: "primary" as const,
                          onClick: shouldReRequest ? handleDocumentReRequest : handleReceiptShare,
                          disabled: shouldReRequest ? isReRequesting : false,
                          busy: shouldReRequest ? isReRequesting : false,
                          dataComponent: shouldReRequest
                            ? "mobile_contracts_detail-sheet_stack_detail-page_actions_rerequest"
                            : "mobile_contracts_detail-sheet_stack_detail-page_actions_receipt-share",
                        },
                      ]
                    : []),
                ]
              : []),
            ...(reviewNeeded && onFinalize
              ? [
                  {
                    label: "검토하기",
                    variant: "primary" as const,
                    onClick: () => onFinalize(doc, metadata),
                    dataComponent: "mobile_contracts_detail-sheet_stack_detail-page_actions_sign",
                  },
                ]
              : []),
          ]}
        />
      ) : null}
      {mutationOutcomes.map((record) => {
        const presentation = record.presentation;
        if (!presentation) return null;
        const outcomeBase = `${mutationOutcomeBase}_${record.operation}`;
        const isUncertain = presentation.outcome === "UNKNOWN"
          || presentation.outcome === "PARTIALLY_APPLIED";
        const fieldErrors = presentation.errors ?? [];
        return (
          <Alert
            key={`${record.operation}-${record.resourceId}`}
            data-component={outcomeBase}
            dataComponents={{
              root: outcomeBase,
              icon: `${outcomeBase}_icon`,
              content: `${outcomeBase}_content`,
            }}
            variant={presentation.retryAllowed ? "warning" : "destructive"}
          >
            <AlertDescription data-component={`${outcomeBase}_description`}>
              <p data-component={`${outcomeBase}_message`}>
                {CONTRACT_MUTATION_OPERATION_LABELS[record.operation]}: {presentation.message}
              </p>
              {fieldErrors.length > 0 ? (
                <ul className="mt-2 space-y-1" data-component={`${outcomeBase}_errors`}>
                  {fieldErrors.map((problemError, index) => {
                    const fieldId = getContractMutationFieldId(record.operation, problemError);
                    const label = fieldId ? "서비스 종료일" : resolveProblemPresentation("ko-KR").unmappedField;
                    const message = `${label}: ${problemError.detail}`;
                    return (
                      <li key={`${outcomeBase}-error-${index}`} data-component={`${outcomeBase}_errors_item-${index}`}>
                        {fieldId ? (
                          <Button
                            asChild
                            variant="link"
                            size="sm"
                            data-component={`${outcomeBase}_errors_item-${index}_link`}
                          >
                            <a
                              href={`#${fieldId}`}
                              onClick={(event) => {
                                event.preventDefault();
                                onFocusFinalizeDate(doc.id);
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
              {presentation.requestId ? (
                <p className="mt-2" data-component={`${outcomeBase}_request-id`}>
                  요청 ID: {presentation.requestId}
                </p>
              ) : null}
              {isUncertain && !isMutationFailureMessage(presentation.message) ? (
                <p className="mt-2" data-component={`${outcomeBase}_status-guidance`}>
                  {resolveProblemPresentation("ko-KR").checkStatus}
                </p>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                data-component={`${outcomeBase}_refresh`}
                onClick={() => onRefreshMutationOutcome(doc.id)}
              >
                상태 새로 확인하기
              </Button>
            </AlertDescription>
          </Alert>
        );
      })}
      {isPreviewOpen ? (
        <section
          className="contract-preview-panel"
          data-component="mobile_contracts_detail-sheet_stack_detail-page_content_pdf-preview"
          aria-label="계약서 PDF 미리보기"
        >
          <div className="contract-preview-header">
            <button
              type="button"
              className="contract-preview-back"
              data-component="mobile_contracts_detail-sheet_stack_detail-page_content_pdf-preview_header_back"
              aria-label="계약 상세로 돌아가기"
              onClick={closePreview}
            >
              <ArrowLeft size={18} strokeWidth={2.5} />
              <span>돌아가기</span>
            </button>
            <div
              className="contract-preview-header-actions"
              data-slot="contract-preview-header-actions"
            >
              <Button
                type="button"
                variant="ghost"
                className="contract-preview-receipt"
                data-component="mobile_contracts_detail-sheet_stack_detail-page_content_pdf-preview_header_receipt-download"
                aria-label={`${receiptFilename} 다운로드`}
                onClick={handleReceiptDownload}
              >
                <Download size={16} strokeWidth={2.5} />
                <span>영수증</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="contract-preview-download"
                data-component="mobile_contracts_detail-sheet_stack_detail-page_content_pdf-preview_header_pdf-download"
                aria-label={`${name} PDF 다운로드`}
                onClick={handlePdfDownload}
              >
                <Download size={16} strokeWidth={2.5} />
                <span>다운로드</span>
              </Button>
            </div>
          </div>
          <ContractPdfViewer
            key={previewUrl}
            className="contract-preview-frame"
            data-component="mobile_contracts_detail-sheet_stack_detail-page_content_pdf-preview_frame"
            title={CONTRACT_PDF_VIEWER_ARIA_LABEL}
            fileUrl={previewUrl}
            fallbackHref={downloadUrl}
          />
        </section>
      ) : (
        <>
          <DetailTabPills
            data-component="mobile_contracts_detail-sheet_stack_detail-page_content_tabs"
            tabs={[
              { id: "basic", label: "기본 정보" },
              { id: "signers", label: "계약서 정보" },
              { id: "messages", label: "알림 발송" },
            ]}
            activeTab={activeTab}
            onTabChange={(id) => onTabChange(id as DetailTabId)}
          />

          <MobileDetailTabPanel data-component="mobile_contracts_detail-sheet_stack_detail-page_tab-panel" name="contracts" tabId="basic" activeTab={activeTab}>
            <InfoCard data-component="mobile_contracts_detail-panel_info-card" title="이용자 정보" isLoading={isDetailLoading}>
              <InfoRow label="이용자" value={resolvedCustomerName} />
              <InfoRow
                label="연락처"
                value={customerPhone ? formatClientPhone(customerPhone) ?? customerPhone : null}
              />
              <InfoRow label="제공인력" value={resolvedProviderName} />
            </InfoCard>
            <InfoCard data-component="mobile_contracts_detail-panel_info-card-5" title="서비스 정보" delay={60} isLoading={isDetailLoading}>
              <InfoRow label="계약 기간" value={serviceInfo.contractPeriod} />
              <InfoRow label="서비스 일수" value={serviceInfo.serviceDays} />
              <InfoRow label="계약 시작일" value={serviceInfo.contractStartDate} />
              <InfoRow label="계약 종료일" value={serviceInfo.contractEndDate} />
              <InfoRow label="본인부담금 수령일" value={serviceInfo.paymentReceiptDate} />
              <InfoRow label="영수증 발행일" value={serviceInfo.receiptIssueDate} />
            </InfoCard>
            <InfoCard data-component="mobile_contracts_detail-panel_info-card-6" title="서비스 비용" delay={120} isLoading={isDetailLoading}>
              <InfoRow label="서비스 비용" value={serviceInfo.servicePrice} />
              <InfoRow label="정부지원금" value={serviceInfo.governmentGrant} />
              <InfoRow label="본인부담금" value={serviceInfo.outOfPocket} />
              <InfoRow label="바우처 가격표 연도" value={serviceInfo.voucherPriceYearLabel} />
            </InfoCard>
          </MobileDetailTabPanel>

          <MobileDetailTabPanel data-component="mobile_contracts_detail-sheet_stack_detail-page_tab-panel-2" name="contracts" tabId="signers" activeTab={activeTab}>
            <InfoCard data-component="mobile_contracts_detail-panel_info-card-2" title="계약 정보" isLoading={isDetailLoading}>
              <InfoRow
                label="문서번호"
                value={<span style={{ fontFamily: "'SF Mono', monospace" }}>{contractNum}</span>}
              />
              <InfoRow label="현재 단계" value={statusLabel} tone={tones.infoTone} />
              <InfoRow label="생성일" value={formatDate(doc.created_date)} />
              <InfoRow label="작성자" value={doc.creator?.name} />
              <InfoRow
                label="문서 ID"
                value={doc.id ? <span style={{ fontFamily: "'SF Mono', monospace", wordBreak: "break-all" }}>{doc.id}</span> : null}
              />
            </InfoCard>
            <InfoCard data-component="mobile_contracts_detail-panel_info-card-3" title="계약서 단계" delay={60}>
              <ActivityTimeline
                data-component="mobile_contracts_detail-panel_info-card-3_activity-timeline"
                items={stageItems}
                maxHeight="360px"
              />
            </InfoCard>
          </MobileDetailTabPanel>

          <MobileDetailTabPanel data-component="mobile_contracts_detail-sheet_stack_detail-page_tab-panel-3" name="contracts" tabId="messages" activeTab={activeTab}>
            <InfoCard data-component="mobile_contracts_detail-panel_info-card-4" title="발송 내역">
              {notificationRows.length > 0 ? (
                notificationRows.map((log) => {
                  const tone = notificationStatusTone(log.status);
                  const channel = notificationChannelLabel(log);
                  return (
                    <ContractDocRow
                      key={`${channel}-${log.id}`}
                      icon={
                        tone === "burgundy" ? (
                          <CircleAlert size={16} strokeWidth={2.5} />
                        ) : (
                          <MessageCircle size={16} strokeWidth={2.5} />
                        )
                      }
                      title={`${channel} · ${notificationTitle(log)}`}
                      meta={`${formatNotificationTime(log.createdAt)} · ${log.receiver}`}
                      badge={notificationStatusLabel(log.status)}
                      tone={tone}
                    />
                  );
                })
              ) : (
                <div
                  style={{
                    fontSize: "0.82rem",
                    color: "hsl(var(--v3-text-muted))",
                    padding: "12px 0",
                    textAlign: "center",
                  }}
                >
                  내역이 없습니다.
                </div>
              )}
            </InfoCard>
          </MobileDetailTabPanel>
        </>
      )}
      <ApprovalTwoButtonModal
        data-component="mobile_contracts_detail-sheet_stack_detail-page_dialogs_receipt-send-confirm"
        open={isReceiptSendConfirmOpen}
        onOpenChange={changeReceiptSendConfirmOpen}
        title="서비스 종료 안내 문자를 보낼까요?"
        description={`${receiptSendCustomerName ? `${receiptSendCustomerName} 산모님께 ` : ""}본인부담금 영수증 링크가 담긴 문자를 1분 내 발송합니다. 링크는 30일간 유효하며, 산모님이 생년월일로 본인 확인 후 열람합니다. 서비스 종료 안내 문자를 보낼까요?`}
        approvalLabel="발송하기"
        pendingLabel="발송 예약 중"
        onApprove={handleSendReceiptLink}
        isPending={isSendingReceiptLink}
        approvalVariant="positive"
        size="compact"
        isDescriptionVisuallyHidden={false}
      />
    </MobileDetailPage>
  );
}
