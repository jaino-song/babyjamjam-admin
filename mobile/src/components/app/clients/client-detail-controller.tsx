"use client";

import { getUserErrorMessage } from "@babyjamjam/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { User } from "lucide-react";

import { clientQueryKeys, fetchClient, useClient, useDeleteClient } from "@/hooks/useClients";
import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { useIssueContract } from "@/hooks/useIssueContract";
import { useClientMessageHistory } from "@/hooks/useClientMessageHistory";
import { useLocale } from "@/providers/LocaleProvider";
import { eformsignApi } from "@/services/api";
import { t } from "@/lib/i18n/translations";
import { toast } from "@/hooks/use-toast";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import {
  InfoCard,
  InfoRow,
  MobileDetailActions,
  MobileDetailHeader,
  MobileDetailPage,
  MobileDetailTabPanel,
} from "@/components/app/mobile-redesign/detail-sheet";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Client } from "@/lib/client/types";
import type { EformsignDocument } from "@/lib/eformsign/types";
import {
  ClientDetailContent,
  type ClientNotificationLogRecord,
  type DetailTabId,
} from "./client-detail";

const DETAIL_REFRESH_STATUS_LABEL = "고객 정보 새로고침 중";

// Static copy for the no-data pending state. It mirrors the loaded detail's labels so that only the
// values are missing; nothing here is client data.
const PENDING_CLIENT_INFO_ROWS = [
  { slug: "name", label: "이름" },
  { slug: "birthday", label: "생년월일" },
  { slug: "due-date", label: "출산 예정일" },
  { slug: "phone", label: "연락처" },
  { slug: "address", label: "주소" },
] as const;

// Lowercase DOM-name slug per tab; matches the loaded detail's `tab-panel_<slug>` naming.
const PENDING_TAB_SLUGS: Record<DetailTabId, string> = {
  basic: "basic",
  contracts: "contracts",
  message: "message",
  serviceRecords: "service-records",
};

const PENDING_TAB_LABELS: Record<Exclude<DetailTabId, "basic">, string> = {
  contracts: "계약서 정보",
  message: "알림 발송",
  serviceRecords: "제공기록지",
};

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
  // The tab and the refresh error belong to one identity: a new identity reads the initial tab and no
  // error on its very first render, before the identity-change effect has reset anything.
  const [detailTabState, setDetailTabState] = useState<{ clientId: number | null; tab: DetailTabId }>({
    clientId: resolvedClientId,
    tab: initialTab,
  });
  const detailSheetTab = detailTabState.clientId === resolvedClientId ? detailTabState.tab : initialTab;
  const setDetailSheetTab = useCallback((tab: DetailTabId) => {
    setDetailTabState({ clientId: resolvedClientId, tab });
  }, [resolvedClientId]);
  // Each opening of an identity gets its own instance, so the content slot a sliding card caches while it
  // closes is not reused (with its in-pane selection) when the same client is reopened. Adjusted during
  // render, not in an effect, so the first commit of a new opening already carries the new key; the
  // instance is stable through refresh and retry of the same opening.
  const [detailOpening, setDetailOpening] = useState({ clientId: resolvedClientId, instance: 0 });
  if (detailOpening.clientId !== resolvedClientId) {
    setDetailOpening({ clientId: resolvedClientId, instance: detailOpening.instance + 1 });
  }
  const detailInstance = detailOpening.clientId === resolvedClientId
    ? detailOpening.instance
    : detailOpening.instance + 1;
  const [isDetailRefreshing, setIsDetailRefreshing] = useState(false);
  const [detailRefreshErrorId, setDetailRefreshErrorId] = useState<number | null>(null);
  const detailRefreshError = detailRefreshErrorId !== null && detailRefreshErrorId === resolvedClientId;
  const [deleteTargetClientId, setDeleteTargetClientId] = useState<number | null>(null);
  // Render-visible mirror of deletedDetailIdRef: a deleted detail must not fall back to the pending state.
  const [deletedDetailId, setDeletedDetailId] = useState<number | null>(null);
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
    setDeletedDetailId((current) => (current === resolvedClientId ? current : null));
    setDetailSheetTab(initialTab);
    setIsDetailRefreshing(false);
    setDetailRefreshErrorId(null);
    setDeleteTargetClientId(null);
  }, [initialTab, resolvedClient, resolvedClientId, setDetailSheetTab]);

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
  }, [detailClient, detailQuery.data, initialTab, resolvedClient, resolvedClientId, setDetailSheetTab]);

  const retryDetail = useCallback(() => {
    if (resolvedClientId === null || deletedDetailIdRef.current === resolvedClientId) return;

    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    const targetClientId = resolvedClientId;
    setIsDetailRefreshing(true);
    setDetailRefreshErrorId(null);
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
      setDetailRefreshErrorId(targetClientId);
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

  // The client detail response is the canonical contract projection. The
  // legacy eFormSign document is still passed through for field fallbacks,
  // but its status may lag after a reissue and must never override the
  // backend's hasSigned/documentStatus values.
  //
  // Derived from state and props only (no ref reads), so a selected row for a new id is the detail on its
  // very first render instead of a pending state until the identity-change effect copies it into state.
  // Both sources are same-identity by construction, and a deleted id never falls back to the row.
  const isDetailDeleted = deletedDetailId !== null && deletedDetailId === resolvedClientId;
  const localDetailClient = useMemo(() => {
    if (isDetailDeleted) return null;
    return detailClient && detailClient.id === resolvedClientId ? detailClient : resolvedClient;
  }, [detailClient, isDetailDeleted, resolvedClient, resolvedClientId]);

  const {
    notificationLogs: detailNotificationLogs,
    hasMore: hasMoreNotificationLogs,
    isLoading: isNotificationLogsQueryLoading,
    isPaused: isNotificationLogsPaused,
    hasData: hasNotificationLogsData,
    isError: isNotificationLogsError,
    isFetching: isNotificationLogsFetching,
    refetch: refetchNotificationLogs,
  } = useClientMessageHistory(localDetailClient);
  // Offline, a first load is paused, not loading or failed. It is not an empty history either
  // (BJJ-434): hold the loading state until the load can actually succeed or fail.
  const isNotificationLogsLoading =
    isNotificationLogsQueryLoading || (isNotificationLogsPaused && !hasNotificationLogsData);
  const { data: detailContractDocument, isLoading: isContractDocumentLoading } = useQuery<EformsignDocument>({
    queryKey: ["eformsign-docs", "document", localDetailClient?.eDocId],
    queryFn: async () => {
      if (!localDetailClient?.eDocId) throw new Error("documentId is required");
      return eformsignApi.getDocument(localDetailClient.eDocId);
    },
    enabled: Boolean(localDetailClient?.eDocId && (detailSheetTab === "basic" || detailSheetTab === "contracts")),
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
    void queryClient.invalidateQueries({ queryKey: ["eformsign-docs", "document", localDetailClient?.eDocId] });
    retryDetail();
    void queryClient.invalidateQueries({ queryKey: clientQueryKeys.lists() });
    void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
    void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
  }, [localDetailClient?.eDocId, queryClient, retryDetail]);

  const handleClientUpdated = useCallback((updatedClient: Client) => {
    if (resolvedClientIdRef.current !== updatedClient.id) return;
    detailRequestRef.current += 1;
    setDetailClient(updatedClient);
    setIsDetailRefreshing(false);
    setDetailRefreshErrorId(null);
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
      // Mirror the ref even when another client is selected now, so reopening this id is not left pending.
      setDeletedDetailId(targetClientId);
      queryClient.removeQueries({ queryKey: clientQueryKeys.detail(targetClientId) });
      if (isCurrentDetail) {
        detailRequestRef.current += 1;
        initialDetailIdRef.current = targetClientId;
        if (detailClient?.id === targetClientId) setDetailClient(null);
        setIsDetailRefreshing(false);
        setDetailRefreshErrorId(null);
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

  // Derived from state and props only (no ref reads), so the first no-data commit, which happens before
  // the fetch effect has run, already shows the pending state instead of a blank pane.
  const isDetailPending = resolvedClientId !== null
    && localDetailClient === null
    && !detailRefreshError
    && !isDetailDeleted;
  const showDetailStatus = isDetailPending || (localDetailClient !== null && isDetailRefreshing);
  const pendingComponent = `${dataComponent}_pending`;
  const pendingTabSlug = PENDING_TAB_SLUGS[detailSheetTab];

  const detail = (
    <>
      {showDetailStatus ? (
        <span
          role="status"
          aria-label={DETAIL_REFRESH_STATUS_LABEL}
          className="sr-only"
          data-component={`${dataComponent}_fresh-loading`}
          data-slot="detail-refresh-status"
        >
          {DETAIL_REFRESH_STATUS_LABEL}
        </span>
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
          key={`${localDetailClient.id}:${detailInstance}`}
          data-component={dataComponent}
          client={localDetailClient}
          contractDocument={detailContractDocument ?? null}
          areValuesPending={isDetailRefreshing || isContractDocumentLoading}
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
      {isDetailPending ? (
        <MobileDetailPage data-component={pendingComponent} name="clients">
          <MobileDetailHeader
            data-component={`${pendingComponent}_header`}
            name="clients"
            avatar={<User size={22} strokeWidth={2} />}
            title={<Skeleton data-component={`${pendingComponent}_header_title-group_name_skeleton`} className="h-5 w-24" aria-hidden="true" />}
          />
          {/* Inert spacing for the action row and tab bar the loaded detail has here, so the first card does
              not jump when the data arrives. Nothing in it is a control. */}
          <MobileDetailActions data-component={`${pendingComponent}_actions`} name="clients">
            <div data-component={`${pendingComponent}_actions_spacer`} className="h-10 w-full" aria-hidden="true" />
          </MobileDetailActions>
          <div
            className="filter-row detail-tabs"
            data-component={`${pendingComponent}_tabs`}
            data-slot="detail-tabs-pending"
            aria-hidden="true"
          >
            <span
              className="filter-pill invisible"
              data-component={`${pendingComponent}_tabs_spacer`}
              data-slot="detail-tab-pending"
            >
              {"\u00a0"}
            </span>
          </div>
          <MobileDetailTabPanel
            data-component={`${pendingComponent}_tab-panel_${pendingTabSlug}`}
            name="clients"
            tabId={detailSheetTab}
            activeTab={detailSheetTab}
          >
            {detailSheetTab === "basic" ? (
              <InfoCard data-component={`${pendingComponent}_tab-panel_basic_client-card`} title="고객 정보" isLoading>
                {PENDING_CLIENT_INFO_ROWS.map(({ slug, label }) => (
                  <InfoRow
                    key={slug}
                    data-component={`${pendingComponent}_tab-panel_basic_client-card_${slug}`}
                    label={label}
                    value={null}
                  />
                ))}
              </InfoCard>
            ) : (
              <InfoCard
                data-component={`${pendingComponent}_tab-panel_${pendingTabSlug}_card`}
                title={PENDING_TAB_LABELS[detailSheetTab]}
                isLoading
              >
                <InfoRow data-component={`${pendingComponent}_tab-panel_${pendingTabSlug}_card_row`} value={null} />
              </InfoCard>
            )}
          </MobileDetailTabPanel>
        </MobileDetailPage>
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
