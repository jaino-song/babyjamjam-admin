"use client";

import { getUserErrorMessage } from "@babyjamjam/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { clientQueryKeys, fetchClient, useClient, useDeleteClient } from "@/hooks/useClients";
import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { useIssueContract } from "@/hooks/useIssueContract";
import { useClientMessageHistory } from "@/hooks/useClientMessageHistory";
import { useLocale } from "@/providers/LocaleProvider";
import { eformsignApi } from "@/services/api";
import { t } from "@/lib/i18n/translations";
import { toast } from "@/hooks/use-toast";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button } from "@/components/ui/button";
import type { Client } from "@/lib/client/types";
import type { EformsignDocument } from "@/lib/eformsign/types";
import {
  ClientDetailContent,
  type ClientNotificationLogRecord,
  type DetailTabId,
} from "./client-detail";


export interface UseClientDetailControllerOptions {
  client?: Client | null;
  clientId?: number | null;
  initialTab?: DetailTabId;
  dataComponent: string;
  onClientUpdated?: (client: Client) => void;
  onClientDeleted?: (clientId: number) => void;
}

export interface ClientDetailControllerResult {
  detailClient: Client | null;
  detail: ReactNode;
  detailSheetTab: DetailTabId;
  setDetailSheetTab: (tab: DetailTabId) => void;
  isDetailRefreshing: boolean;
  detailRefreshError: boolean;
  retryDetail: () => void;
  deleteModal: ReactNode;
  deleteTargetClientId: number | null;
}

/**
 * Owns the client detail data and action workflow shared by the clients and
 * employee schedule screens. Callers only provide the selected row and mount
 * the returned detail node in their list-to-detail organism.
 */
export function useClientDetailController({
  client,
  clientId,
  initialTab = "basic",
  dataComponent,
  onClientUpdated,
  onClientDeleted,
}: UseClientDetailControllerOptions): ClientDetailControllerResult {
  const locale = useLocale();
  const router = useRouter();
  const queryClient = useQueryClient();
  const deleteClient = useDeleteClient();
  // A URL-selected client is authoritative while the detail request is in
  // flight. A selected row may seed the controller only when it represents
  // that same URL identity (or when no URL identity was provided).
  const resolvedClientId = clientId ?? client?.id ?? null;
  const resolvedClient = client && (clientId === null || clientId === undefined || client.id === clientId)
    ? client
    : null;
  const detailQuery = useClient(resolvedClientId ?? 0);
  const [detailClient, setDetailClient] = useState<Client | null>(resolvedClient);
  const [detailSheetTab, setDetailSheetTab] = useState<DetailTabId>(initialTab);
  const [isDetailRefreshing, setIsDetailRefreshing] = useState(false);
  const [detailRefreshError, setDetailRefreshError] = useState(false);
  const [deleteTargetClientId, setDeleteTargetClientId] = useState<number | null>(null);
  const onClientUpdatedRef = useRef(onClientUpdated);
  const onClientDeletedRef = useRef(onClientDeleted);
  const resolvedClientIdRef = useRef(resolvedClientId);
  const detailRequestRef = useRef(0);
  const previousDetailIdRef = useRef<number | null>(resolvedClientId);
  const initialDetailIdRef = useRef<number | null>(null);
  const deletedDetailIdRef = useRef<number | null>(null);

  useEffect(() => {
    onClientUpdatedRef.current = onClientUpdated;
  }, [onClientUpdated]);

  useEffect(() => {
    onClientDeletedRef.current = onClientDeleted;
  }, [onClientDeleted]);

  useEffect(() => {
    resolvedClientIdRef.current = resolvedClientId;
  }, [resolvedClientId]);

  useEffect(() => {
    if (previousDetailIdRef.current === resolvedClientId) return;
    previousDetailIdRef.current = resolvedClientId;
    detailRequestRef.current += 1;
    initialDetailIdRef.current = null;
    if (deletedDetailIdRef.current !== resolvedClientId) deletedDetailIdRef.current = null;
    /* eslint-disable-next-line react-hooks/set-state-in-effect -- selected-row or URL identity changes reset controller state. */
    setDetailClient(resolvedClient);
    setDetailSheetTab(initialTab);
    setIsDetailRefreshing(false);
    setDetailRefreshError(false);
    setDeleteTargetClientId(null);
  }, [initialTab, resolvedClient, resolvedClientId]);

  useEffect(() => {
    if (
      resolvedClient ||
      resolvedClientId === null ||
      deletedDetailIdRef.current === resolvedClientId ||
      !detailQuery.data ||
      detailQuery.data.id !== resolvedClientId ||
      detailClient
    ) return;
    /* eslint-disable-next-line react-hooks/set-state-in-effect -- query completion supplies the URL-selected client. */
    setDetailClient(detailQuery.data);
    setDetailSheetTab(initialTab);
  }, [detailClient, detailQuery.data, initialTab, resolvedClient, resolvedClientId]);

  const retryDetail = useCallback(() => {
    if (resolvedClientId === null || deletedDetailIdRef.current === resolvedClientId) return;

    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    const targetClientId = resolvedClientId;
    setIsDetailRefreshing(true);
    setDetailRefreshError(false);
    void queryClient.fetchQuery({
      queryKey: clientQueryKeys.detail(targetClientId),
      queryFn: () => fetchClient(targetClientId),
      staleTime: 0,
    }).then((freshClient) => {
      if (detailRequestRef.current !== requestId || resolvedClientIdRef.current !== targetClientId) return;
      setDetailClient(freshClient);
      onClientUpdatedRef.current?.(freshClient);
    }).catch(() => {
      if (detailRequestRef.current !== requestId || resolvedClientIdRef.current !== targetClientId) return;
      setDetailRefreshError(true);
    }).finally(() => {
      if (detailRequestRef.current !== requestId || resolvedClientIdRef.current !== targetClientId) return;
      setIsDetailRefreshing(false);
    });
  }, [queryClient, resolvedClientId]);

  useEffect(() => {
    if (resolvedClientId === null || initialDetailIdRef.current === resolvedClientId) return;
    initialDetailIdRef.current = resolvedClientId;
    /* eslint-disable-next-line react-hooks/set-state-in-effect -- this effect starts the explicit fresh-detail request. */
    retryDetail();
  }, [resolvedClientId, retryDetail]);

  const {
    notificationLogs: detailNotificationLogs,
    hasMore: hasMoreNotificationLogs,
    isLoading: isNotificationLogsQueryLoading,
    isPaused: isNotificationLogsPaused,
    hasData: hasNotificationLogsData,
    isError: isNotificationLogsError,
    isFetching: isNotificationLogsFetching,
    refetch: refetchNotificationLogs,
  } = useClientMessageHistory(detailClient);
  // Offline, a first load is paused, not loading or failed. It is not an empty history either
  // (BJJ-434): hold the loading state until the load can actually succeed or fail.
  const isNotificationLogsLoading =
    isNotificationLogsQueryLoading || (isNotificationLogsPaused && !hasNotificationLogsData);
  const { data: detailContractDocument } = useQuery<EformsignDocument>({
    queryKey: ["eformsign-docs", "document", detailClient?.eDocId],
    queryFn: async () => {
      if (!detailClient?.eDocId) throw new Error("documentId is required");
      return eformsignApi.getDocument(detailClient.eDocId);
    },
    enabled: Boolean(detailClient?.eDocId && (detailSheetTab === "basic" || detailSheetTab === "contracts")),
    staleTime: 1000 * 60,
  });
  const linkConfirmationsQuery = useQuery({
    queryKey: ["eformsign-docs", "link-confirmations", resolvedClientId],
    queryFn: () => {
      if (resolvedClientId === null) throw new Error("clientId is required");
      return eformsignApi.getLinkConfirmations(resolvedClientId);
    },
    enabled: resolvedClientId !== null && detailSheetTab === "contracts",
  });

  const handleContractVoided = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["eformsign-docs", "document", detailClient?.eDocId] });
    retryDetail();
    void queryClient.invalidateQueries({ queryKey: clientQueryKeys.lists() });
    void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
    void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
  }, [detailClient?.eDocId, queryClient, retryDetail]);

  // The client detail response is the canonical contract projection. The
  // legacy eFormSign document is still passed through for field fallbacks,
  // but its status may lag after a reissue and must never override the
  // backend's hasSigned/documentStatus values.
  const localDetailClient = useMemo(() => (
    detailClient && detailClient.id === resolvedClientId ? detailClient : null
  ), [detailClient, resolvedClientId]);

  const handleClientUpdated = useCallback((updatedClient: Client) => {
    if (resolvedClientIdRef.current !== updatedClient.id) return;
    detailRequestRef.current += 1;
    setDetailClient(updatedClient);
    setIsDetailRefreshing(false);
    setDetailRefreshError(false);
    queryClient.setQueryData(clientQueryKeys.detail(updatedClient.id), updatedClient);
    void queryClient.invalidateQueries({ queryKey: clientQueryKeys.lists() });
    void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
    void queryClient.invalidateQueries({ queryKey: clientQueryKeys.detail(updatedClient.id) });
    onClientUpdatedRef.current?.(updatedClient);
  }, [queryClient]);

  const handleEdit = useCallback((target: Client) => {
    router.push(`/clients/new?clientId=${target.id}`);
  }, [router]);

  const handleMessage = useCallback(() => {
    if (localDetailClient) router.push(`/messages/new?clientId=${localDetailClient.id}`);
  }, [localDetailClient, router]);

  const handleIssueContract = useIssueContract();

  const handleDeleteConfirm = async () => {
    if (
      deleteTargetClientId == null ||
      deleteTargetClientId !== resolvedClientId ||
      deleteTargetClientId !== resolvedClientIdRef.current
    ) return;
    const targetClientId = deleteTargetClientId;

    try {
      await deleteClient.mutateAsync(targetClientId);
      const isCurrentDetail = resolvedClientIdRef.current === targetClientId;
      deletedDetailIdRef.current = targetClientId;
      queryClient.removeQueries({ queryKey: clientQueryKeys.detail(targetClientId) });
      if (isCurrentDetail) {
        detailRequestRef.current += 1;
        initialDetailIdRef.current = targetClientId;
        if (detailClient?.id === targetClientId) setDetailClient(null);
        setIsDetailRefreshing(false);
        setDetailRefreshError(false);
        setDeleteTargetClientId(null);
        onClientDeletedRef.current?.(targetClientId);
      }
      toast({
        variant: "success",
        title: t(locale, "clients.delete-success"),
        description: t(locale, "clients.delete-success-description"),
      });
    } catch {
      toast({
        title: t(locale, "clients.delete-fail"),
        description: getUserErrorMessage(t(locale, "clients.delete-fail-description")),
        variant: "destructive",
      });
    }
  };

  const detail = (
    <>
      {isDetailRefreshing ? (
        <LoadingState
          label="고객 정보 새로고침 중"
          data-component={`${dataComponent}_fresh-loading`}
        />
      ) : null}
      {detailRefreshError ? (
        <div
          className="detail-empty-state"
          role="alert"
          data-component={`${dataComponent}_fresh-error`}
        >
          <p>고객 정보를 불러오지 못했습니다.</p>
          <Button
            type="button"
            variant="v3-outline"
            size="sm"
            onClick={retryDetail}
            data-component={`${dataComponent}_fresh-error_retry`}
          >
            다시 시도
          </Button>
        </div>
      ) : null}
      {localDetailClient ? (
        <ClientDetailContent
          data-component={dataComponent}
          client={localDetailClient}
          contractDocument={detailContractDocument ?? null}
          linkConfirmations={linkConfirmationsQuery.data}
          isLinkConfirmationsError={linkConfirmationsQuery.isError}
          isLinkConfirmationsFetching={linkConfirmationsQuery.isFetching}
          refetchLinkConfirmations={linkConfirmationsQuery.refetch}
          onContractLinked={retryDetail}
          onContractVoided={handleContractVoided}
          activeTab={detailSheetTab}
          notificationLogs={detailNotificationLogs as ClientNotificationLogRecord[]}
          hasMoreNotificationLogs={hasMoreNotificationLogs}
          isNotificationLogsLoading={isNotificationLogsLoading}
          isNotificationLogsError={isNotificationLogsError}
          isNotificationLogsRetrying={isNotificationLogsFetching}
          onRetryNotificationLogs={() => {
            void refetchNotificationLogs();
          }}
          isIssuingContract={false}
          onTabChange={setDetailSheetTab}
          onMessage={handleMessage}
          onIssueContract={handleIssueContract}
          onEdit={handleEdit}
          onDelete={setDeleteTargetClientId}
          onClientUpdated={handleClientUpdated}
        />
      ) : null}
    </>
  );

  const deleteModal = (
    <MobileTwoButtonModal
      data-component={`${dataComponent}_delete-confirm-modal`}
      open={deleteTargetClientId != null && deleteTargetClientId === resolvedClientId}
      title={t(locale, "common.delete")}
      description={`${t(locale, "clients.delete-confirm")} ${t(locale, "clients.delete-confirm-question")}`}
      cancelLabel={t(locale, "common.cancel")}
      confirmLabel={t(locale, "common.delete")}
      loading={deleteClient.isPending}
      onOpenChange={(open) => {
        if (!open && !deleteClient.isPending) setDeleteTargetClientId(null);
      }}
      onCancel={() => setDeleteTargetClientId(null)}
      onConfirm={handleDeleteConfirm}
    />
  );

  return {
    detailClient: localDetailClient,
    detail,
    detailSheetTab,
    setDetailSheetTab,
    isDetailRefreshing,
    detailRefreshError,
    retryDetail,
    deleteModal,
    deleteTargetClientId,
  };
}
