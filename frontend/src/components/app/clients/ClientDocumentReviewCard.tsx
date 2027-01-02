"use client";

import { useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Eye, MoreVertical, RefreshCw, Send } from "lucide-react";
import { isContractReceiptSendable } from "@babyjamjam/shared/constants/eformsign-doc-status";

import { InfoCard, InfoRow, StatusBadge } from "@/components/app/v3";
import { Stepper } from "@/components/app/v3/Stepper";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { ContractFinalizeDialog } from "@/components/app/contracts/ContractFinalizeDialog";
import { DocumentDeleteDialog } from "@/components/app/contracts/DocumentDeleteDialog";
import { DocumentReRequestDialog } from "@/components/app/contracts/DocumentReRequestDialog";
import { ReceiptSendConfirmDialog } from "@/components/app/contracts/ReceiptSendConfirmDialog";
import { buildContractSteps, buildServiceRecordSteps } from "@/components/app/clients/client-document-steps";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { clientContractDocsQueryKey } from "@/components/app/clients/contract-link-confirm";
import { clientKeys } from "@/features/clients/hooks/keys";
import { useClient } from "@/features/clients/hooks/use-clients";
import {
    normalizeFinalizeEndDate,
    useContractFinalizeEndDate,
} from "@/features/contracts/use-contract-finalize-end-date";
import { useContractDetail } from "@/features/contracts/use-contract-detail";
import { createFinalizeRequestKey, useDocumentFinalization } from "@/features/contracts/use-document-finalization";
import { useSendReceiptLink } from "@/features/contracts/use-send-receipt-link";
import { isBranchContextAligned, useActiveBranchId } from "@/features/system-templates/branch-context";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { formatIsoDateInput } from "@/lib/date/format-iso-input";
import { CONTRACT_END_DATE_ALIASES, extractFieldDate } from "@/lib/eformsign/contract-field-dates";
import { canReRequestStatus } from "@/lib/eformsign/re-request";
import {
    calendarForEndDate,
    contractStatusBadgeType,
    getStatusCategory,
    mapDocStatusLabel,
    resolveDocDisplayStatus,
} from "@/lib/eformsign/status-codes";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { cn } from "@/lib/utils";
import type { LocalEformsignDocRecord } from "@/services/api";

// Loaded on demand (client only) like the e-documents page does.
const ContractDocumentPreviewModal = dynamic(
    () =>
        import("@/components/app/contracts/ContractDocumentPreviewModal").then(
            (module) => module.ContractDocumentPreviewModal,
        ),
    { ssr: false },
);

/**
 * The preview modal reads only id, name, number, created date and template name of the
 * snake_case document; the panel's camelCase record carries all five.
 */
const toPreviewDocument = (doc: LocalEformsignDocRecord, fallbackName: string): EformsignDocument => {
    const createdAt = Date.parse(doc.createdDate);
    return {
        id: doc.documentId,
        document_name: doc.documentName || doc.stepRecipientName || fallbackName,
        document_number: doc.documentNumber ?? "",
        created_date: Number.isNaN(createdAt) ? 0 : createdAt,
        template: doc.templateName ? { name: doc.templateName } : undefined,
    } as EformsignDocument;
};

const rowStatus = (doc: LocalEformsignDocRecord) => ({
    status_type: doc.statusType,
    step_type: doc.stepType,
    step_name: doc.stepName,
    step_index: doc.stepIndex,
});

export type ClientDocumentRow = { label: string; value: ReactNode };

interface ClientDocumentReviewCardProps {
    "data-component": string;
    kind: "contract" | "service-record";
    clientId: number;
    clientName: string;
    doc: LocalEformsignDocRecord;
    /** The document's detail is read only while its tab is open. */
    isActive: boolean;
    /** An earlier, closed document: shown inside the 이전 계약서 box, with no steps and no detail read. */
    isArchived?: boolean;
    /** Rows under the actions; the detail is undefined until it has loaded. */
    renderRows?: (detail: EformsignDocument | undefined) => ClientDocumentRow[];
    leadingActions?: ReactNode;
    trailingActions?: ReactNode;
}

/**
 * One e-document inside the client detail: how far it got, 문서 보기, and the review that
 * completes it. A contract also offers the receipt SMS. The review follows the same rules as the
 * 전자문서 page: only a settled detail that still reads 검토 필요 may be completed.
 */
export function ClientDocumentReviewCard({
    "data-component": dataComponent,
    kind,
    clientId,
    clientName,
    doc,
    isActive,
    isArchived = false,
    renderRows,
    leadingActions,
    trailingActions,
}: ClientDocumentReviewCardProps) {
    const isContract = kind === "contract";
    const queryClient = useQueryClient();
    const activeBranchId = useActiveBranchId();
    // Display-only: the built-in calendar stands in until the branch calendar loads.
    const { calendar } = useBusinessDayCalendar();
    const { query, detail, isCurrent, isRenderedDetailSettled } = useContractDetail(doc.documentId, {
        enabled: isActive && !isArchived,
    });
    const clientQuery = useClient(clientId);

    // The list row is refetched on every visit and carries the server's own status; the detail
    // decides only what may be submitted.
    const contractEndDate = doc.contractEndDate ?? null;
    const displayStatus = doc.voidedAt
        ? "voided"
        : resolveDocDisplayStatus(rowStatus(doc), contractEndDate, doc.displayStatus, calendar);
    const statusLabel = doc.voidedAt
        ? "파기됨"
        : mapDocStatusLabel(rowStatus(doc), contractEndDate, doc.displayStatus, calendar);
    const isReviewShown = displayStatus === "review";
    const canFinalize = isReviewShown && isCurrent && detail !== undefined
        && resolveDocDisplayStatus(
            detail.current_status,
            detail.contract_end_date ?? contractEndDate,
            detail.display_status,
            calendar,
        ) === "review";
    const isReceiptSendable = isContract && isContractReceiptSendable({
        displayStatus: doc.displayStatus,
        category: getStatusCategory(doc.statusType),
        currentStatus: rowStatus(doc),
        contractEndDate,
        voidedAt: doc.voidedAt,
        calendar: calendarForEndDate(contractEndDate, calendar),
    });

    const [isPreviewOpen, setIsPreviewOpen] = useState(false);
    const [isReRequestOpen, setIsReRequestOpen] = useState(false);
    const [isDeleteOpen, setIsDeleteOpen] = useState(false);
    const [isReceiptConfirmOpen, setIsReceiptConfirmOpen] = useState(false);
    const [isRecordConfirmOpen, setIsRecordConfirmOpen] = useState(false);
    const [finalizeOpening, setFinalizeOpening] = useState<{
        openingId: string;
        branchId: string | null;
        /** What the user typed; null while the field still shows the suggested date. */
        manualEndDate: string | null;
    } | null>(null);
    const activeOpening = finalizeOpening?.branchId === activeBranchId ? finalizeOpening : null;

    const finalization = useDocumentFinalization(doc.documentId, {
        onAccepted: () => {
            setFinalizeOpening(null);
            setIsRecordConfirmOpen(false);
        },
    });
    const sendReceiptLink = useSendReceiptLink({ onSent: () => setIsReceiptConfirmOpen(false) });

    // The suggestion is the last submitted session, then the client's end date, then the contract's.
    const latestServiceDate = useContractFinalizeEndDate({
        branchId: activeBranchId,
        clientId,
        documentId: doc.documentId,
        openingId: activeOpening?.openingId ?? null,
    });
    const isSuggestionPending = Boolean(clientQuery.isFetching) || latestServiceDate === undefined;
    const suggestedEndDate = isSuggestionPending
        ? ""
        : latestServiceDate
            ?? normalizeFinalizeEndDate(clientQuery.data?.endDate)
            ?? normalizeFinalizeEndDate(detail?.contract_end_date)
            ?? normalizeFinalizeEndDate(contractEndDate)
            ?? normalizeFinalizeEndDate(formatIsoDateInput(
                extractFieldDate(detail, CONTRACT_END_DATE_ALIASES, normalizeFinalizeEndDate) ?? "",
            ))
            ?? "";
    const endDate = activeOpening?.manualEndDate ?? suggestedEndDate;
    const canSubmitEndDate = normalizeFinalizeEndDate(endDate) !== null;

    const openReview = () => {
        if (!canFinalize || !isRenderedDetailSettled()) return;
        if (!isContract) {
            setIsRecordConfirmOpen(true);
            return;
        }
        // The cached client can predate a change to its end date; every opening reads it again.
        void queryClient.refetchQueries({ queryKey: clientKeys.detail(clientId) });
        setFinalizeOpening({ openingId: createFinalizeRequestKey(), branchId: activeBranchId, manualEndDate: null });
    };

    const submitFinalize = (prefillEndDate?: string) => {
        if (!canFinalize || !isRenderedDetailSettled() || finalization.isPending) return;
        if (activeBranchId && !isBranchContextAligned(activeBranchId)) return;
        finalization.mutate({ endDate: prefillEndDate });
    };

    const { steps, activeStep } = (isContract ? buildContractSteps : buildServiceRecordSteps)(doc, detail, displayStatus);
    const rows = renderRows?.(detail) ?? [];
    const title = isContract ? "산모 계약서" : "제공기록지 전자문서";
    const canReRequest = !isArchived && displayStatus !== "voided" && canReRequestStatus(rowStatus(doc));
    const hasFooter = Boolean(canReRequest || leadingActions || trailingActions || isReceiptSendable);

    return (
        <InfoCard
            title={title}
            description={doc.templateName || doc.documentName || undefined}
            titleTrailing={(
                <span className="ml-auto flex items-center gap-1">
                    <StatusBadge status={contractStatusBadgeType(statusLabel)} label={statusLabel} />
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                data-component={`${dataComponent}_more-menu_trigger`}
                                aria-label="문서 작업 더보기"
                            >
                                <MoreVertical className="h-4 w-4" aria-hidden="true" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent data-component={`${dataComponent}_more-menu_content`} align="end">
                            <DropdownMenuItem
                                data-component={`${dataComponent}_more-menu_content_delete`}
                                variant="destructive"
                                onSelect={() => setIsDeleteOpen(true)}
                            >
                                문서 삭제
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </span>
            )}
            data-component={dataComponent}
            // An archived document sits inside the 이전 계약서 box, which already draws the border.
            className={isArchived ? "rounded-none border-0" : undefined}
        >
            {query.isError ? (
                <QueryErrorState
                    dataComponent={`${dataComponent}_detail-error`}
                    title="문서의 최신 상태를 불러오지 못했습니다"
                    size="inline"
                    onRetry={() => void query.refetch()}
                    isRetrying={query.isFetching}
                />
            ) : null}
            {isArchived || displayStatus === "voided" ? null : (
                <div data-component={`${dataComponent}_steps`} className="mt-3">
                    <Stepper
                        steps={steps}
                        activeStep={activeStep}
                        size="md"
                        showCheckOnDone
                        connectorClassName="min-w-[calc(12px*var(--glint-ui-scale,1))]"
                    />
                </div>
            )}
            <div
                data-component={`${dataComponent}_primary-actions`}
                className={cn("mt-3 grid gap-2", isReviewShown && "grid-cols-2")}
            >
                <Button
                    type="button"
                    variant={isReviewShown ? "positive-outline" : "positive"}
                    size="sm"
                    className="w-full"
                    data-component={`${dataComponent}_preview`}
                    onClick={() => setIsPreviewOpen(true)}
                >
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    문서 보기
                </Button>
                {isReviewShown ? (
                    <Button
                        type="button"
                        variant="positive"
                        size="sm"
                        className="w-full"
                        data-component={`${dataComponent}_review`}
                        disabled={!canFinalize}
                        onClick={openReview}
                    >
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        검토 완료 확인
                    </Button>
                ) : null}
            </div>
            {rows.length > 0 ? (
                <div data-component={`${dataComponent}_rows`} className="@container mt-3">
                    {/* Two columns follow the panel's own width; a full last line drops both dividers. */}
                    <div className="grid grid-cols-1 gap-x-6 @md:grid-cols-2 @md:[&>*:nth-last-child(2):nth-child(odd)]:border-b-0">
                        {rows.map((row) => <InfoRow key={row.label} label={row.label} value={row.value} />)}
                    </div>
                </div>
            ) : null}
            {hasFooter ? (
                <div data-component={`${dataComponent}_actions`} className="mt-3 flex flex-wrap items-center gap-2">
                    {canReRequest ? (
                        <Button
                            type="button"
                            variant="neutral"
                            size="sm"
                            data-component={`${dataComponent}_re-request`}
                            onClick={() => setIsReRequestOpen(true)}
                        >
                            <RefreshCw className="h-4 w-4" aria-hidden="true" />
                            재요청
                        </Button>
                    ) : null}
                    {leadingActions}
                    {isReceiptSendable ? (
                        <Button
                            type="button"
                            variant="neutral"
                            size="sm"
                            data-component={`${dataComponent}_receipt-send`}
                            onClick={() => setIsReceiptConfirmOpen(true)}
                        >
                            <Send className="h-4 w-4" aria-hidden="true" />
                            영수증 문자 발송
                        </Button>
                    ) : null}
                    {trailingActions ? <div className="ml-auto">{trailingActions}</div> : null}
                </div>
            ) : null}

            <DocumentReRequestDialog
                data-component={`${dataComponent}_re-request-dialog`}
                documentId={doc.documentId}
                customerName={clientName}
                detail={detail}
                isDetailCurrent={isCurrent}
                isRenderedDetailSettled={isRenderedDetailSettled}
                detailError={query.isError
                    ? { onRetry: () => void query.refetch(), isRetrying: query.isFetching }
                    : undefined}
                open={isReRequestOpen}
                onOpenChange={setIsReRequestOpen}
            />
            <DocumentDeleteDialog
                data-component={`${dataComponent}_delete-dialog`}
                documentId={doc.documentId}
                open={isDeleteOpen}
                onOpenChange={setIsDeleteOpen}
                onDeleted={() => {
                    void queryClient.invalidateQueries({ queryKey: clientContractDocsQueryKey(clientId) });
                }}
            />

            <ContractDocumentPreviewModal
                data-component={`${dataComponent}_document-preview`}
                open={isPreviewOpen}
                onClose={() => setIsPreviewOpen(false)}
                document={isPreviewOpen ? toPreviewDocument(doc, title) : null}
                customerName={clientName}
                canDownloadReceipt={isContract && displayStatus === "completed"}
            />
            {isContract ? (
                <>
                    <ContractFinalizeDialog
                        data-component={`${dataComponent}_finalize`}
                        open={activeOpening !== null}
                        onOpenChange={(open) => {
                            if (!open && !finalization.isPending) setFinalizeOpening(null);
                        }}
                        documentId={doc.documentId}
                        isPending={finalization.isPending}
                        endDate={endDate}
                        onEndDateChange={(manualEndDate) =>
                            setFinalizeOpening((current) => current && { ...current, manualEndDate })}
                        canSubmit={canFinalize && canSubmitEndDate}
                        onSubmit={() => {
                            if (canSubmitEndDate) submitFinalize(endDate);
                        }}
                    />
                    <ReceiptSendConfirmDialog
                        open={isReceiptConfirmOpen}
                        customerName={clientName}
                        isPending={sendReceiptLink.isPending}
                        onConfirm={() => sendReceiptLink.mutate({ documentId: doc.documentId, clientId })}
                        onOpenChange={setIsReceiptConfirmOpen}
                        dataComponent={dataComponent}
                    />
                </>
            ) : (
                <TwoButtonModal
                    open={isRecordConfirmOpen}
                    onOpenChange={(open) => {
                        if (!finalization.isPending) setIsRecordConfirmOpen(open);
                    }}
                    data-component={`${dataComponent}_review-confirm`}
                    title="완료할까요?"
                    description="제공기록지를 검토 완료 처리합니다."
                    cancelLabel="취소"
                    approvalLabel="완료"
                    pendingLabel="처리 중"
                    isPending={finalization.isPending}
                    approvalDisabled={!canFinalize}
                    onApprove={() => submitFinalize()}
                />
            )}
        </InfoCard>
    );
}
