"use client";

import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ServiceRecordHouseholdResetResult } from "@babyjamjam/shared/utils";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import {
    CalendarCheck,
    FileSignature,
    MoreVertical,
    Pencil,
    RotateCcw,
    Send,
    Trash2,
} from "lucide-react";

import { MaternityContractDialog } from "@/components/app/clients/MaternityContractDialog";
import { SendClientReceiptDialog } from "@/components/app/clients/SendClientReceiptDialog";
import {
    ServiceRecordLinkResetResultModal,
    ServiceRecordLinkResetScope,
} from "@/components/app/clients/ServiceRecordLinkResetResultModal";
import { canCreateNewContractDocument } from "@/components/app/contracts/ContractClientSelector";
import { ServiceRecordScheduleDialog } from "@/components/app/service-record/ServiceRecordScheduleDialog";
import { NotificationOneButtonModal } from "@/components/app/ui/NotificationOneButtonModal";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDeleteClient } from "@/features/clients/hooks/use-clients";
import { useSendClientReceipt } from "@/features/clients/hooks/use-send-client-receipt";
import { canEditServiceRecordSchedule } from "@/features/clients/types";
import { useResetServiceRecordHousehold } from "@/features/service-records/hooks/use-service-records";
import { useActiveBranchId } from "@/features/system-templates/branch-context";
import { dashboardQueryKeys } from "@/hooks/dashboard-due-keys";
import { useToast } from "@/hooks/use-toast";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import type { Client } from "@/lib/client/types";
import { t } from "@/lib/i18n/translations";
import { cn } from "@/lib/utils";
import { useLocale } from "@/providers/LocaleProvider";

export interface ClientDetailActionsOptions {
    /** The client shown in the detail panel; null keeps an inert menu slot. */
    client: Client | null;
    /** `data-component` of the menu trigger and prefix of its items. */
    menuName: string;
    /** `data-component` prefix of the dialogs the actions open. */
    dialogName: string;
    /** The client a receipt can be sent for now; null while the detail is covered. */
    receiptClientId: number | null;
    savedReceivedDate?: string | null;
    onEdit: (client: Client) => void;
    onDeleted: (clientId: number) => void;
    /** Page-specific item placed first in the menu. */
    leadingItem?: ReactNode;
}

/** The client detail panel's menu, contract action and dialogs, shared by /clients and /dashboard. */
export function useClientDetailActions({
    client,
    menuName,
    dialogName,
    receiptClientId,
    savedReceivedDate,
    onEdit,
    onDeleted,
    leadingItem,
}: ClientDetailActionsOptions) {
    const locale = useLocale();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const activeBranchId = useActiveBranchId();
    const canManageBranchFeatures = canManageBranchFromAuthQuery(useGetAuthUser());
    const deleteClient = useDeleteClient();
    const receipt = useSendClientReceipt(activeBranchId, receiptClientId, savedReceivedDate);
    const [maternityContractClient, setMaternityContractClient] = useState<Client | null>(null);
    const [deleteTargetClientId, setDeleteTargetClientId] = useState<number | null>(null);
    const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null);
    const [resetLinkTarget, setResetLinkTarget] = useState<{ clientId: number; branchId: string | null } | null>(null);
    const [resetLinkResult, setResetLinkResult] = useState<(ServiceRecordHouseholdResetResult & { branchId: string | null }) | null>(null);
    const resetLinkInFlight = useRef(false);
    const { reset: resetHousehold, review, discard } = useResetServiceRecordHousehold(resetLinkTarget?.branchId === activeBranchId ? resetLinkTarget.clientId : null);
    const [isResettingLink, setIsResettingLink] = useState(false);
    const [serviceRecordScheduleClient, setServiceRecordScheduleClient] = useState<Client | null>(null);

    const requestDelete = (clientId: number) => setDeleteTargetClientId(clientId);

    const refreshClients = async () => {
        void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
        await queryClient.invalidateQueries({ queryKey: ["clients"] });
    };

    const handleResetServiceRecordLinkConfirm = async () => {
        if (!resetLinkTarget || resetLinkTarget.branchId !== activeBranchId || !review.scope || resetLinkInFlight.current) return;

        resetLinkInFlight.current = true;
        setIsResettingLink(true);
        try {
            const result = await resetHousehold(resetLinkTarget.clientId, review.scope);
            discard();
            if (!result) {
                setResetLinkTarget(null);
                toast({ variant: "destructive",
                    description: "배정이 변경되었어요. 재설정할 제공기록지를 다시 확인해 주세요",
                });
                return;
            }

            setResetLinkTarget(null);
            setResetLinkResult({ ...result, branchId: activeBranchId });
        } catch {
            toast({
                description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요",
                variant: "destructive",
            });
        } finally {
            resetLinkInFlight.current = false;
            setIsResettingLink(false);
        }
    };

    const handleServiceRecordScheduleSaved = async () => {
        // The client form reads the toggles and dates from the client query.
        await refreshClients();
    };

    const handleCopyResetServiceRecordLink = async (serviceRecordUrl: string) => {
        try {
            await navigator.clipboard.writeText(serviceRecordUrl);
            toast({ variant: "success", description: "제공기록지 링크를 복사했어요" });
        } catch {
            toast({
                description: "링크를 복사하지 못했어요. 링크를 직접 선택해 복사해 주세요",
                variant: "destructive",
            });
        }
    };

    const handleDeleteConfirm = async () => {
        if (deleteTargetClientId === null) return;

        const clientId = deleteTargetClientId;
        setDeleteTargetClientId(null);

        try {
            await deleteClient.mutateAsync(clientId);
            onDeleted(clientId);
        } catch (err) {
            console.error("Failed to delete client:", summarizeErrorForLog(err));
            // Registered problem message (verified) or locally authored copy —
            // upstream body messages are never rendered.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setDeleteErrorMessage(
                normalized.verified ? normalized.message : "고객 삭제에 실패했어요. 다시 시도해 주세요.",
            );
        }
    };

    const handleMaternityContractSuccess = async () => {
        await refreshClients();
    };

    const onCreateContract = client && canCreateNewContractDocument(client)
        ? () => setMaternityContractClient(client)
        : undefined;

    const menu = (
        // Avoid overlapping Radix modal layers when an action opens a dialog.
        <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="고객 작업 메뉴 열기"
                    data-component={menuName}
                    disabled={!client}
                    // No client yet: the slot keeps its size but exposes no trigger.
                    aria-hidden={client ? undefined : true}
                    tabIndex={client ? undefined : -1}
                    className={cn("focus-visible:ring-0 focus-visible:ring-offset-0", !client && "invisible")}
                >
                    <MoreVertical className="h-5 w-5 text-v3-text-muted" aria-hidden="true" />
                </Button>
            </DropdownMenuTrigger>
            {client ? (
                <DropdownMenuContent align="end" className="min-w-[140px]">
                    {leadingItem}
                    <DropdownMenuItem onClick={() => onEdit(client)} className="gap-2">
                        <Pencil className="w-4 h-4" />
                        {t(locale, "common.edit")}
                    </DropdownMenuItem>
                    {canCreateNewContractDocument(client) && (
                        <DropdownMenuItem
                            data-component={`${menuName}_create-maternity-contract`}
                            onClick={() => setMaternityContractClient(client)}
                            className="gap-2"
                        >
                            <FileSignature className="w-4 h-4" />
                            서비스 계약서 생성
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                        data-component={`${menuName}_send-copayment-receipt`}
                        onClick={receipt.open}
                        className="gap-2"
                    >
                        <Send className="w-4 h-4" />
                        본인부담금 영수증 발송
                    </DropdownMenuItem>
                    {canManageBranchFeatures && (
                        <DropdownMenuItem
                            asChild
                            data-component={`${menuName}_view-service-record`}
                        >
                            <a
                                href={`/service-record-admin/${encodeURIComponent(String(client.id))}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="w-full"
                            >
                                <FileSignature className="w-4 h-4" />
                                제공기록지 보기
                            </a>
                        </DropdownMenuItem>
                    )}
                    {canManageBranchFeatures && canEditServiceRecordSchedule(client) && (
                        <DropdownMenuItem
                            data-component={`${menuName}_edit-service-record-schedule`}
                            onClick={() => setServiceRecordScheduleClient(client)}
                            className="gap-2"
                        >
                            <CalendarCheck className="w-4 h-4" />
                            제공기록지 일정 변경
                        </DropdownMenuItem>
                    )}
                    {canManageBranchFeatures && (
                        <DropdownMenuItem
                            data-component={`${menuName}_reset-service-record-link`}
                            onClick={() => setResetLinkTarget({ clientId: client.id, branchId: activeBranchId })}
                            className="gap-2"
                        >
                            <RotateCcw className="w-4 h-4" />
                            제공기록지 링크 재설정
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                        data-component={`${menuName}_delete`}
                        onClick={() => requestDelete(client.id)}
                        variant="destructive"
                        className="gap-2"
                    >
                        <Trash2 className="w-4 h-4" />
                        {t(locale, "common.delete")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            ) : null}
        </DropdownMenu>
    );

    const dialogs = (
        <>
            {receipt.dialog ? (
                <SendClientReceiptDialog
                    data-component={`${dialogName}_receipt-send-dialog`}
                    dialog={receipt.dialog}
                />
            ) : null}

            {maternityContractClient ? (
                <MaternityContractDialog
                    data-component={`${dialogName}_maternity-contract-dialog`}
                    open
                    client={maternityContractClient}
                    onClose={() => {
                        setMaternityContractClient(null);
                    }}
                    onSuccess={() => void handleMaternityContractSuccess()}
                />
            ) : null}

            <TwoButtonModal
                open={resetLinkTarget !== null && resetLinkTarget.branchId === activeBranchId}
                onOpenChange={(open) => {
                    if (!open && !isResettingLink) {
                        discard();
                        setResetLinkTarget(null);
                    }
                }}
                data-component={`${dialogName}_modals_reset-service-record-link-approval`}
                title="제공기록지 링크를 재설정하시겠습니까?"
                description="아기마다 재설정할 수 있는 제공기록지 링크를 모두 재설정해요. 메시지는 발송되지 않아요."
                isDescriptionVisuallyHidden={false}
                approvalLabel="링크 재설정"
                pendingLabel="재설정 중"
                isPending={isResettingLink}
                approvalDisabled={!review.scope?.plan.requests.length}
                onApprove={() => void handleResetServiceRecordLinkConfirm()}
            >
                <ServiceRecordLinkResetScope
                    data-component={`${dialogName}_modals_reset-service-record-link-approval_body_scope`}
                    loading={review.loading}
                    scope={review.scope}
                />
            </TwoButtonModal>

            <ServiceRecordLinkResetResultModal
                data-component={`${dialogName}_modals_reset-service-record-link-result`}
                open={resetLinkResult !== null && resetLinkResult.branchId === activeBranchId}
                household={resetLinkResult?.branchId === activeBranchId ? resetLinkResult : null}
                onClose={() => setResetLinkResult(null)}
                onCopy={(serviceRecordUrl) => void handleCopyResetServiceRecordLink(serviceRecordUrl)}
            />

            {serviceRecordScheduleClient ? (
                <ServiceRecordScheduleDialog
                    data-component={`${dialogName}_service-record-schedule-dialog`}
                    open
                    onOpenChange={(open) => {
                        if (!open) setServiceRecordScheduleClient(null);
                    }}
                    clientId={serviceRecordScheduleClient.id}
                    clientName={serviceRecordScheduleClient.name}
                    onSaved={handleServiceRecordScheduleSaved}
                />
            ) : null}

            <TwoButtonModal
                open={deleteTargetClientId !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteTargetClientId(null);
                }}
                data-component={`${dialogName}_modals_delete-approval`}
                title={t(locale, "clients.delete-confirm")}
                description="삭제한 고객은 목록에서 사라지고 복구할 수 없어요."
                approvalLabel={t(locale, "common.delete")}
                pendingLabel="삭제 중"
                approvalVariant="destructive"
                isPending={deleteClient.isPending}
                onApprove={() => void handleDeleteConfirm()}
            />

            <NotificationOneButtonModal
                open={deleteErrorMessage !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteErrorMessage(null);
                }}
                data-component={`${dialogName}_modals_delete-error-notification`}
                title="고객을 삭제하지 못했습니다."
                description={deleteErrorMessage ?? ""}
                isDescriptionVisuallyHidden={false}
                onAcknowledge={() => setDeleteErrorMessage(null)}
            />
        </>
    );

    return { menu, dialogs, onCreateContract, requestDelete };
}
