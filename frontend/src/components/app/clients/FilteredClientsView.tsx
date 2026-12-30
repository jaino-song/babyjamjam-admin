"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import { getClientDocumentStatusMeta } from "@babyjamjam/shared/constants/client-document-status";
import type { StatusBadgeVariant } from "@babyjamjam/shared/tokens/status-badge";
import { useFilteredClients, useDeleteClient } from "@/hooks/useClients";
import { Client, DocumentStatus } from "@/lib/client/types";
import { ClientDetailModal } from "@/components/app/clients/ClientDetailModal";
import { ClientFormDialog } from "@/components/app/clients/ClientFormDialog";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { NotificationOneButtonModal } from "@/components/app/ui/NotificationOneButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";

const FILTER_CONFIG = {
    "starting-soon": { title: "7일 내 서비스 시작 예정" },
    "ending-soon": { title: "7일 내 서비스 종료 예정" },
    "incomplete-contracts": { title: "계약서 미완료" },
    "no-contract": { title: "계약서 미발송" },
};

function isClientFilter(filter: string | null): filter is keyof typeof FILTER_CONFIG {
    return filter !== null && Object.hasOwn(FILTER_CONFIG, filter);
}

const DOCUMENT_STATUS_BADGE_VARIANTS = {
    success: "success",
    warning: "warning",
    info: "info",
    primary: "info",
    danger: "destructive",
    neutral: "outline",
} as const satisfies Record<StatusBadgeVariant, string>;

const getDocumentStatusBadge = (status: DocumentStatus, hasSigned: boolean) => {
    const meta = getClientDocumentStatusMeta(status, { hasSigned });
    return <Badge variant={DOCUMENT_STATUS_BADGE_VARIANTS[meta.variant]}>{meta.label}</Badge>;
};

const formatDate = (dateStr: string | null): string => {
    return formatDateForDisplay(dateStr);
};

function FilteredClientsTableSkeleton() {
    return (
        <Table>
            <TableHeader>
                <TableRow>
                    <TableHead className="whitespace-nowrap">이름</TableHead>
                    <TableHead className="whitespace-nowrap">시작일</TableHead>
                    <TableHead className="whitespace-nowrap">계약서</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {Array.from({ length: 6 }).map((_, index) => (
                    <TableRow
                        key={index}
                        data-component="desktop_clients-filtered_page_content_loading_table_row"
                    >
                        <TableCell>
                            <Skeleton className="h-4 w-24 bg-v3-dim-white" />
                        </TableCell>
                        <TableCell>
                            <Skeleton className="h-4 w-20 bg-v3-dim-white" />
                        </TableCell>
                        <TableCell>
                            <Skeleton className="h-6 w-14 rounded-full bg-v3-dim-white" />
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}

interface FilteredClientsViewProps {
    requestedFilter: string | null;
    onClose: () => void;
    onReturnToClients: () => void;
}

export function FilteredClientsView({ requestedFilter, onClose, onReturnToClients }: FilteredClientsViewProps) {
    const filter = isClientFilter(requestedFilter) ? requestedFilter : null;
    const filterConfig = filter === null ? null : FILTER_CONFIG[filter];

    const [selectedClient, setSelectedClient] = useState<Client | null>(null);
    const [detailModalOpen, setDetailModalOpen] = useState(false);
    const [editingClient, setEditingClient] = useState<Client | null>(null);
    const [formDialogOpen, setFormDialogOpen] = useState(false);
    const [deleteTargetClientId, setDeleteTargetClientId] = useState<number | null>(null);
    const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null);

    // The existing query is disabled when its filter is empty.
    const { data: clients, isLoading, isPaused, isError, isFetching, refetch } = useFilteredClients(filter ?? "");
    const deleteClient = useDeleteClient();

    const handleRowClick = (client: Client) => {
        setSelectedClient(client);
        setDetailModalOpen(true);
    };

    const handleEdit = (client: Client) => {
        setEditingClient(client);
        setFormDialogOpen(true);
        setDetailModalOpen(false);
    };

    const handleDeleteRequest = (id: number) => {
        setDeleteTargetClientId(id);
    };

    const handleDeleteConfirm = async () => {
        if (deleteTargetClientId === null) return;

        try {
            await deleteClient.mutateAsync(deleteTargetClientId);
            setDetailModalOpen(false);
            setDeleteTargetClientId(null);
        } catch (err) {
            console.error("Failed to delete client:", summarizeErrorForLog(err));
            setDeleteTargetClientId(null);
            // Registered problem message (verified) or locally authored copy —
            // upstream body messages are never rendered.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setDeleteErrorMessage(
                normalized.verified ? normalized.message : "고객 삭제에 실패했어요. 다시 시도해 주세요.",
            );
        }
    };

    return (
        <section data-component="desktop_clients-filtered_page" data-source-component="FilteredClientsView" className="bg-card min-h-screen">
            {/* Header */}
            <header data-component="desktop_clients-filtered_page_header" className="flex items-center justify-between px-4 py-3 border-b border-border">
                <h1 data-component="desktop_clients-filtered_page_header_title" className="text-lg font-semibold text-foreground">
                    {filterConfig?.title ?? "고객 필터 목록"}
                </h1>
                <Button data-component="desktop_clients-filtered_page_header_close" variant="ghost" size="icon" onClick={onClose} aria-label="닫기">
                    <X aria-hidden="true" className="w-6 h-6" />
                </Button>
            </header>

            {/* Content */}
            <div data-component="desktop_clients-filtered_page_content" className="px-4 sm:px-6 py-4">
                {filterConfig === null ? (
                    <div data-component="desktop_clients-filtered_page_content_invalid" className="flex flex-col items-start gap-4">
                        <Alert data-component="desktop_clients-filtered_page_content_invalid_message" variant="destructive">잘못된 필터입니다</Alert>
                        <Button
                            data-component="desktop_clients-filtered_page_content_invalid_return-to-clients"
                            type="button"
                            variant="outline"
                            onClick={onReturnToClients}
                        >
                            고객 목록으로
                        </Button>
                    </div>
                ) : (
                    <>
                        {isError && clients !== undefined ? (
                            <QueryErrorState
                                dataComponent="desktop_clients-filtered_page_content_load-error"
                                size="inline"
                                title="최신 정보를 불러오지 못했습니다"
                                onRetry={() => void refetch()}
                                isRetrying={isFetching}
                            />
                        ) : null}
                        {isLoading || (isPaused && clients === undefined) ? (
                            <div data-component="desktop_clients-filtered_page_content_loading">
                                <FilteredClientsTableSkeleton />
                            </div>
                        ) : isError && clients === undefined ? (
                            <QueryErrorState
                                dataComponent="desktop_clients-filtered_page_content_load-error"
                                size="panel"
                                title="고객 목록을 불러오지 못했습니다"
                                onRetry={() => void refetch()}
                                isRetrying={isFetching}
                            />
                        ) : !clients?.length ? (
                            <Alert variant="info" role="status">해당하는 클라이언트가 없습니다</Alert>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="whitespace-nowrap">이름</TableHead>
                                        <TableHead className="whitespace-nowrap">시작일</TableHead>
                                        <TableHead className="whitespace-nowrap">계약서</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {clients.map((client) => (
                                        <TableRow
                                            key={client.id}
                                            className="cursor-pointer hover:bg-muted/50"
                                            onClick={() => handleRowClick(client)}
                                        >
                                            <TableCell className="font-medium whitespace-nowrap">
                                                {client.name}
                                            </TableCell>
                                            <TableCell className="text-muted-foreground whitespace-nowrap">
                                                {formatDate(client.startDate)}
                                            </TableCell>
                                            <TableCell>
                                                {getDocumentStatusBadge(client.documentStatus, client.hasSigned)}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </>
                )}
            </div>

            <ClientDetailModal
                open={filterConfig !== null && detailModalOpen}
                onClose={() => setDetailModalOpen(false)}
                client={selectedClient}
                onEdit={handleEdit}
                onDelete={handleDeleteRequest}
            />

            <ClientFormDialog
                data-component="desktop_clients-filtered_page_form-dialog"
                open={filterConfig !== null && formDialogOpen}
                onClose={() => {
                    setFormDialogOpen(false);
                    setEditingClient(null);
                }}
                client={editingClient}
            />

            <TwoButtonModal
                open={filterConfig !== null && deleteTargetClientId !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteTargetClientId(null);
                }}
                data-component="desktop_clients-filtered_page_delete-approval"
                title="고객을 삭제하시겠습니까?"
                description="삭제한 고객은 목록에서 사라지고 복구할 수 없어요."
                approvalLabel="삭제"
                pendingLabel="삭제 중"
                approvalVariant="destructive"
                isPending={deleteClient.isPending}
                onApprove={() => void handleDeleteConfirm()}
            />

            <NotificationOneButtonModal
                open={filterConfig !== null && deleteErrorMessage !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteErrorMessage(null);
                }}
                data-component="desktop_clients-filtered_page_delete-error-notification"
                title="고객을 삭제하지 못했습니다."
                description={deleteErrorMessage ?? ""}
                isDescriptionVisuallyHidden={false}
                onAcknowledge={() => setDeleteErrorMessage(null)}
            />
        </section>
    );
}
