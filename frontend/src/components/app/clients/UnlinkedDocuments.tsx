"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Eye, FileWarning, Link2, RefreshCw, UserPlus } from "lucide-react";

import { ContractLinkConfirmDialog } from "@/components/app/clients/ContractLinkConfirmDialog";
import {
    allLinkConfirmationsQueryKey,
    describeLinkConfirmDifferences,
} from "@/components/app/clients/contract-link-confirm";
import { ContractClientRegistrationDialog } from "@/components/app/contracts/ContractClientRegistrationDialog";
import { DocumentDeleteDialog } from "@/components/app/contracts/DocumentDeleteDialog";
import { DocumentReRequestDialog } from "@/components/app/contracts/DocumentReRequestDialog";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import {
    DetailEmptyState,
    DetailPanel,
    DetailTabs,
    InfoCard,
    StatusBadge,
} from "@/components/app/v3";
import { Button } from "@/components/ui/button";
import { SelectableItemFrame } from "@/components/ui/selectable-item";
import { useContractDetail } from "@/features/contracts/use-contract-detail";
import { useActiveBranchId } from "@/features/system-templates/branch-context";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useInfiniteContracts, type UnlinkedDocumentScope } from "@/hooks/useInfiniteContracts";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { resolveDocumentCustomerName } from "@/lib/eformsign/display-name";
import { canReRequestStatus } from "@/lib/eformsign/re-request";
import { contractStatusBadgeType, getStatusCategory, mapDocStatusLabel } from "@/lib/eformsign/status-codes";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { eformsignApi, type EformsignLinkConfirmation } from "@/services/api";

const ContractDocumentPreviewModal = dynamic(
    () =>
        import("@/components/app/contracts/ContractDocumentPreviewModal").then(
            (module) => module.ContractDocumentPreviewModal,
        ),
    { ssr: false },
);

const SCOPE_TABS: Array<{ key: UnlinkedDocumentScope; label: string }> = [
    { key: "open", label: "진행 중" },
    { key: "closed", label: "완료·만료" },
];

/** Contracts that no client owns yet. Service records always start from a client. */
const useUnlinkedDocuments = (unlinked: UnlinkedDocumentScope, enabled = true) =>
    useInfiniteContracts({ section: "maternity", unlinked, enabled });

interface UnlinkedDocumentsCardProps {
    "data-component": string;
    isActive: boolean;
    onOpen: () => void;
}

/** Opens the unlinked documents from the client list; absent while every open document has a client. */
export function UnlinkedDocumentsCard({ "data-component": dataComponent, isActive, onOpen }: UnlinkedDocumentsCardProps) {
    const { totalCount } = useUnlinkedDocuments("open");
    if (totalCount === 0) return null;

    return (
        <SelectableItemFrame
            asChild
            isSelected={isActive}
            isInteractive
            data-component={dataComponent}
            className="flex w-full items-center gap-3 rounded-[18px] p-[calc(14px*var(--glint-ui-scale,1))] text-left"
        >
            <button type="button" aria-pressed={isActive} onClick={onOpen}>
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-v3-orange-light text-v3-orange">
                    <FileWarning className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-v3-dark">연결 안 된 전자문서 {totalCount}건</span>
                    <span className="block text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">
                        고객 등록이나 연결이 필요해요
                    </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-v3-text-muted" aria-hidden="true" />
            </button>
        </SelectableItemFrame>
    );
}

interface UnlinkedDocumentsPanelProps {
    "data-component": string;
    compactBackLabel: string;
}

/** Every contract without a client, each with the ways to give it one. */
export function UnlinkedDocumentsPanel({
    "data-component": dataComponent,
    compactBackLabel,
}: UnlinkedDocumentsPanelProps) {
    const branchId = useActiveBranchId();
    const [scope, setScope] = useState<UnlinkedDocumentScope>("open");
    const { documents, totalCount, isLoading, isError, isFetching, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } =
        useUnlinkedDocuments(scope);
    const confirmations = useQuery({
        queryKey: allLinkConfirmationsQueryKey(branchId),
        queryFn: () => eformsignApi.getLinkConfirmations(),
    });
    const confirmationById = new Map(confirmations.data?.map((entry) => [entry.documentId, entry]));

    return (
        <DetailPanel
            data-component={dataComponent}
            compactBackLabel={compactBackLabel}
            title="연결 안 된 전자문서"
            subtitle={isLoading || (isError && documents.length === 0)
                ? "아직 어느 고객의 문서인지 정해지지 않은 계약서예요"
                : `아직 어느 고객의 문서인지 정해지지 않은 계약서 ${totalCount}건이에요`}
            tabs={(
                <DetailTabs
                    data-component={`${dataComponent}_tabs`}
                    tabs={SCOPE_TABS}
                    activeTab={scope}
                    onTabChange={(key) => setScope(key as UnlinkedDocumentScope)}
                />
            )}
        >
            <div data-component={`${dataComponent}_documents`} className="space-y-3">
                {confirmations.isError ? (
                    <QueryErrorState
                        dataComponent={`${dataComponent}_documents_link-confirmations-error`}
                        size="inline"
                        title="연결할 수 있는 고객을 확인하지 못했습니다"
                        onRetry={() => void confirmations.refetch()}
                        isRetrying={confirmations.isFetching}
                    />
                ) : null}
                {isError ? (
                    <QueryErrorState
                        dataComponent={`${dataComponent}_documents_load-error`}
                        size={documents.length > 0 ? "inline" : "panel"}
                        title={documents.length > 0 ? "최신 정보를 불러오지 못했습니다" : "전자문서를 불러오지 못했습니다"}
                        onRetry={() => void refetch()}
                        isRetrying={isFetching}
                    />
                ) : null}
                {isLoading ? (
                    <LoadingState label="불러오는 중" data-component={`${dataComponent}_documents_loading`} />
                ) : null}
                {!isLoading && !isError && documents.length === 0 ? (
                    <DetailEmptyState icon={Link2} message="연결 안 된 전자문서가 없어요" />
                ) : null}
                {documents.map((document) => (
                    <UnlinkedDocumentCard
                        key={document.id}
                        data-component={`${dataComponent}_documents_card`}
                        document={document}
                        confirmation={confirmationById.get(document.id)}
                    />
                ))}
                {hasNextPage ? (
                    <Button
                        type="button"
                        variant="neutral"
                        size="sm"
                        className="w-full"
                        data-component={`${dataComponent}_documents_more`}
                        loading={isFetchingNextPage}
                        onClick={() => void fetchNextPage()}
                    >
                        더 보기
                    </Button>
                ) : null}
            </div>
        </DetailPanel>
    );
}

type OpenDialog = "preview" | "register" | "link" | "re-request" | "delete";

function UnlinkedDocumentCard({
    "data-component": dataComponent,
    document,
    confirmation,
}: {
    "data-component": string;
    document: EformsignDocument;
    /** Set when a client with the same phone exists but the name or birthday differs. */
    confirmation: EformsignLinkConfirmation | undefined;
}) {
    const { calendar } = useBusinessDayCalendar();
    const [openDialog, setOpenDialog] = useState<OpenDialog | null>(null);
    // The entry as it was when the dialog opened: linking removes it from the list underneath.
    const [linkEntry, setLinkEntry] = useState<EformsignLinkConfirmation | null>(null);
    const closeDialog = () => setOpenDialog(null);
    const { query, detail, isCurrent, isRenderedDetailSettled } = useContractDetail(document.id, {
        enabled: openDialog === "re-request",
    });

    const customerName = resolveDocumentCustomerName(document) ?? confirmation?.document.name ?? null;
    const statusLabel = mapDocStatusLabel(
        document.current_status,
        document.contract_end_date,
        document.display_status,
        calendar,
    );
    const category = getStatusCategory(document.current_status?.status_type);
    const isVoided = document.display_status === "voided";
    // An expired or voided contract registers nobody. Linking to an existing client follows the
    // server's confirmation instead: it also covers a contract whose cancellation is only requested.
    const canRegister = !isVoided && category !== "expired";
    const canLink = !isVoided && confirmation?.canConfirm === true;
    const canReRequest = !isVoided && canReRequestStatus(document.current_status);

    return (
        <InfoCard
            data-component={dataComponent}
            title={customerName ?? "이름 없음"}
            description={`발송 ${formatDateForDisplay(document.created_date)} · ${document.document_name || "계약서"}`}
            titleTrailing={(
                <span className="ml-auto">
                    <StatusBadge status={contractStatusBadgeType(statusLabel)} label={statusLabel} />
                </span>
            )}
        >
            {canRegister || confirmation ? (
                <p data-component={`${dataComponent}_guide`} className="mt-3 text-sm text-v3-text-muted">
                    {confirmation
                        ? `전화번호가 같은 ${confirmation.client.name} 님이 있어요. ${describeLinkConfirmDifferences(confirmation.differences)}`
                        : "이 계약서의 고객이 아직 등록되지 않았어요. 고객을 등록하면 자동으로 연결돼요."}
                </p>
            ) : null}
            {confirmation && !confirmation.canConfirm ? (
                <p data-component={`${dataComponent}_manager-only`} className="mt-1 text-sm text-v3-text-muted">
                    지점 관리자만 연결을 확정할 수 있습니다
                </p>
            ) : null}
            <div data-component={`${dataComponent}_actions`} className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    variant="positive-outline"
                    size="sm"
                    data-component={`${dataComponent}_actions_preview`}
                    onClick={() => setOpenDialog("preview")}
                >
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    문서 보기
                </Button>
                {canLink ? (
                    <Button
                        type="button"
                        variant="positive"
                        size="sm"
                        data-component={`${dataComponent}_actions_link`}
                        onClick={() => {
                            setLinkEntry(confirmation);
                            setOpenDialog("link");
                        }}
                    >
                        <Link2 className="h-4 w-4" aria-hidden="true" />
                        {confirmation.client.name} 님에게 연결
                    </Button>
                ) : null}
                {canRegister ? (
                    <Button
                        type="button"
                        variant={confirmation ? "neutral" : "positive"}
                        size="sm"
                        data-component={`${dataComponent}_actions_register`}
                        loading={openDialog === "register"}
                        onClick={() => setOpenDialog("register")}
                    >
                        <UserPlus className="h-4 w-4" aria-hidden="true" />
                        {confirmation ? "새 고객 등록" : "이 내용으로 고객 등록"}
                    </Button>
                ) : null}
                {canReRequest ? (
                    <Button
                        type="button"
                        variant="neutral"
                        size="sm"
                        data-component={`${dataComponent}_actions_re-request`}
                        onClick={() => setOpenDialog("re-request")}
                    >
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        재요청
                    </Button>
                ) : null}
                <Button
                    type="button"
                    variant="negative-outline"
                    size="sm"
                    className="ml-auto"
                    data-component={`${dataComponent}_actions_delete`}
                    onClick={() => setOpenDialog("delete")}
                >
                    삭제
                </Button>
            </div>

            <ContractDocumentPreviewModal
                data-component={`${dataComponent}_document-preview`}
                open={openDialog === "preview"}
                onClose={closeDialog}
                document={openDialog === "preview" ? document : null}
                customerName={customerName ?? "이름 없음"}
                canDownloadReceipt={category === "completed"}
            />
            {openDialog === "register" ? (
                <ContractClientRegistrationDialog
                    data-component={`${dataComponent}_register-client`}
                    documentId={document.id}
                    onClose={closeDialog}
                />
            ) : null}
            {openDialog === "link" && linkEntry ? (
                <ContractLinkConfirmDialog
                    entry={linkEntry}
                    clientId={linkEntry.client.id}
                    dataComponentPrefix={dataComponent}
                    onClose={closeDialog}
                />
            ) : null}
            <DocumentReRequestDialog
                data-component={`${dataComponent}_re-request`}
                documentId={document.id}
                customerName={customerName ?? "고객"}
                detail={detail}
                isDetailCurrent={isCurrent}
                isRenderedDetailSettled={isRenderedDetailSettled}
                detailError={query.isError
                    ? { onRetry: () => void query.refetch(), isRetrying: query.isFetching }
                    : undefined}
                open={openDialog === "re-request"}
                onOpenChange={(open) => setOpenDialog(open ? "re-request" : null)}
            />
            <DocumentDeleteDialog
                data-component={`${dataComponent}_delete`}
                documentId={document.id}
                open={openDialog === "delete"}
                onOpenChange={(open) => setOpenDialog(open ? "delete" : null)}
            />
        </InfoCard>
    );
}
