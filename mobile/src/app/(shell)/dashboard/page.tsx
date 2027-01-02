"use client";


import { redirect, useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Calendar, File, Send, User } from "lucide-react";
import { normalizeApiError } from "@babyjamjam/shared";

const ALL_FILTER = "전체";

import { formatDashboardDueLabel, type DashboardDueGroup } from "@babyjamjam/shared/utils/dashboard-due-window";
import { dashboardQueryKeys, useDashboardDue } from "@/hooks/useDashboardDue";
import { clientQueryKeys, useDeleteClient } from "@/hooks/useClients";
import { useClientMessageHistory } from "@/hooks/useClientMessageHistory";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { useListInfiniteScroll } from "@/hooks/useListInfiniteScroll";
import type { Client } from "@/lib/client/types";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { toast } from "@/hooks/use-toast";
import { useInitialUser } from "@/providers/UserProvider";
import { ClientFormDialog } from "@/components/app/clients/ClientFormDialog";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { ClientDetailContent, type DetailTabId } from "@/components/app/clients/client-detail";
import { DashboardRedesign } from "@/components/app/mobile-redesign/DashboardRedesign";
import { ListLoadMoreSentinel } from "@/components/app/mobile-redesign/primitives";
import { formatAnalyticsCount } from "@/lib/dashboard/analytics";
import { MobileDetailSheet } from "@/components/app/mobile-redesign/detail-sheet";
import type {
  DashboardAnalytic,
  ListRow,
  SectionRows,
} from "@/components/app/mobile-redesign/mockup-data";
import { getMobileClientBadges } from "@/lib/client/badges";
import { useIssueContract } from "@/hooks/useIssueContract";
import { compactDashboardBadges, type DashboardStatusBadge } from "./dashboard-badges";
import { useDashboardRouteBody } from "@/components/app/dashboard/use-dashboard-route-body";
import "@/components/app/mobile-redesign/redesign.css";

const AVATAR_TONES: NonNullable<ListRow["avatarTone"]>[] = [
  "primary",
  "green",
  "burgundy",
  "orange",
  "purple",
];

function pickAvatarTone(name: string, fallback: number): NonNullable<ListRow["avatarTone"]> {
  const code = name.charCodeAt(0) || fallback;
  return AVATAR_TONES[code % AVATAR_TONES.length];
}

function clientInitial(name: string) {
  return name.trim().charAt(0) || "?";
}

function clientMeta(c: Client) {
  const type = c.type ?? "유형 미정";
  return c.primaryEmployee?.name ? `${type} · ${c.primaryEmployee.name}` : `${type} · 제공인력 미배정`;
}

type DashboardStatusRow = ListRow & { badges: DashboardStatusBadge[] };

function dashboardBadgesForClient(client: Client): DashboardStatusBadge[] {
  return getMobileClientBadges(client).map((badge) => ({
    label: badge.label,
    tone: badge.tone,
    order: badge.priority,
  }));
}

function compactRowBadges(row: DashboardStatusRow): ListRow {
  const badges = compactDashboardBadges(row.badges);
  const primaryBadge = badges[0];

  return {
    ...row,
    badge: primaryBadge?.label ?? row.badge,
    badgeTone: primaryBadge?.tone ?? row.badgeTone,
    badges: badges.map(({ label, tone }) => ({ label, tone })),
  };
}

export default function DashboardPage() {
  const { data, isLoading, isPaused, isError, isFetching, refetch } = useDashboardDue();
  // A query started offline is paused before its first result arrives.
  const loading = !data && (isLoading || isPaused);
  const user = useInitialUser();
  const [activeFilter, setActiveFilter] = useState<string>(ALL_FILTER);

  useDashboardRouteBody();

  const router = useRouter();
  const queryClient = useQueryClient();
  const locale = useLocale();
  const deleteClient = useDeleteClient();
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTabId>("basic");
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [formDialogOpen, setFormDialogOpen] = useState(false);
  const [deleteTargetClientId, setDeleteTargetClientId] = useState<number | null>(null);
  const {
    notificationLogs: detailNotificationLogs,
    hasMore: hasMoreNotificationLogs,
    isLoading: isNotificationLogsLoading,
    isPaused: isNotificationLogsPaused,
    hasData: notificationLogsHasData,
    isError: isNotificationLogsError,
    isFetching: isNotificationLogsFetching,
    refetch: refetchNotificationLogs,
  } = useClientMessageHistory(selectedClient);

  const openClient = useCallback((c: Client) => {
    setSelectedClient(c);
    setDetailTab("basic");
  }, []);
  const handleClientUpdated = useCallback((updatedClient: Client) => {
    setSelectedClient(updatedClient);
    queryClient.setQueryData(clientQueryKeys.detail(updatedClient.id), updatedClient);
    queryClient.setQueriesData<{ data: Client[] }>(
      { queryKey: clientQueryKeys.lists() },
      (previous) => previous
        ? {
            ...previous,
            data: previous.data.map((client) =>
              client.id === updatedClient.id ? updatedClient : client,
            ),
          }
        : previous,
    );
    void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
  }, [queryClient]);
  const closeDetail = useCallback(() => setSelectedClient(null), []);
  const closeFormDialog = useCallback(() => {
    setFormDialogOpen(false);
    setEditingClient(null);
  }, []);
  const cancelDelete = useCallback(() => setDeleteTargetClientId(null), []);

  useBackClosesLayer(selectedClient !== null, closeDetail);
  useBackClosesLayer(deleteTargetClientId != null, cancelDelete, { closeDisabled: deleteClient.isPending });
  useBackClosesLayer(formDialogOpen, closeFormDialog);

  const handleEdit = useCallback((c: Client) => {
    setEditingClient(c);
    setFormDialogOpen(true);
  }, []);
  const handleMessage = useCallback((c: Client) => router.push(`/messages/new?clientId=${c.id}`), [router]);
  const handleIssueContract = useIssueContract();
  const handleDeleteRequest = useCallback((id: number) => setDeleteTargetClientId(id), []);
  const handleDeleteConfirm = async () => {
    if (deleteTargetClientId == null) return;
    try {
      await deleteClient.mutateAsync(deleteTargetClientId);
      if (selectedClient?.id === deleteTargetClientId) setSelectedClient(null);
      setDeleteTargetClientId(null);
      toast({
        variant: "success",
        title: t(locale, "clients.delete-success"),
        description: t(locale, "clients.delete-success-description"),
      });
    } catch (error) {
      // Shared problem contract resolution — a registered code drives the
      // surfaced message; the localized fallback covers unverified failures.
      const normalized = normalizeApiError(error, {
        locale: locale === "en" ? "en-US" : "ko-KR",
        operation: "mutation",
      });
      toast({
        title: t(locale, "clients.delete-fail"),
        description: normalized.verified ? normalized.message : t(locale, "clients.delete-fail-description"),
        variant: "destructive",
      });
    }
  };

  const stats = data?.stats;
  const counts = data?.counts;
  const analytics: DashboardAnalytic[] = [
    { label: "서비스 진행 중", value: formatAnalyticsCount(stats?.activeClients), tone: "primary", icon: User },
    { label: "3일 내 시작 예정", value: formatAnalyticsCount(counts?.starting), tone: "orange", icon: Calendar },
    {
      label: "검토 필요 문서",
      value: formatAnalyticsCount(stats?.contractsPendingSignature),
      tone: "green",
      icon: File,
      urgent: (stats?.contractsPendingSignature ?? 0) > 0,
    },
    {
      label: "계약서 발송 필요",
      value: formatAnalyticsCount(stats?.contractsNotSent),
      tone: "burgundy",
      icon: Send,
      urgent: (stats?.contractsNotSent ?? 0) > 0,
    },
  ];
  const filters = [
    { label: ALL_FILTER, count: counts ? String(counts.total) : "", skeleton: loading },
    { label: "시작 예정", count: counts ? String(counts.starting) : "", skeleton: loading },
    { label: "종료 예정", count: counts ? String(counts.ending) : "", skeleton: loading },
  ];

  const sectionsFull = useMemo<SectionRows[]>(() => {
    if (!data) return [];

    const groupedRows: Record<DashboardDueGroup, ListRow[]> = { starting: [], ending: [] };
    const allRows = data.rows.map((client) => {
      const badges = dashboardBadgesForClient(client);
      const primaryBadge = badges[0];
      const group = groupedRows[client.due.group];
      const row: DashboardStatusRow = {
        id: client.id,
        name: client.name,
        meta: clientMeta(client),
        initial: clientInitial(client.name),
        badge: primaryBadge?.label ?? "-",
        badgeTone: primaryBadge?.tone ?? "muted",
        badges,
        ...(client.servicePeriodMismatch === true ? { periodMismatch: true } : {}),
        avatarTone: pickAvatarTone(client.name, group.length),
        onClick: () => openClient(client),
        due: formatDashboardDueLabel(client.due, data.asOf),
        dueTone: "urgent",
      };

      group.push(row);
      return activeFilter === ALL_FILTER ? compactRowBadges(row) : row;
    });

    let section: SectionRows;
    if (activeFilter === "시작 예정") {
      section = { title: `시작 예정 · ${data.counts.starting}명`, rows: groupedRows.starting };
    } else if (activeFilter === "종료 예정") {
      section = { title: `종료 예정 · ${data.counts.ending}명`, rows: groupedRows.ending };
    } else {
      section = { title: `${ALL_FILTER} · ${data.counts.total}건`, rows: allRows };
    }
    return section.rows.length > 0 ? [section] : [];
  }, [activeFilter, data, openClient]);

  const maxFullCount = sectionsFull[0]?.rows.length ?? 0;

  const { visibleCount, hasMore, sentinelRef, scrollContainerRef } =
    useListInfiniteScroll({
      resetKey: activeFilter,
      totalItems: maxFullCount,
      autoLoadInitial: true,
    });

  const visibleSections = useMemo(
    () =>
      sectionsFull
        .map((section) => ({ ...section, rows: section.rows.slice(0, visibleCount) }))
        .filter((section) => section.rows.length > 0),
    [sectionsFull, visibleCount],
  );

  if (!user) {
    redirect("/logout");
  }

  return (
    <>
      <MobileDetailSheet data-component="mobile_dashboard_detail-sheet"
        name="dashboard"
        isOpen={Boolean(selectedClient)}
        onClose={closeDetail}
        list={
          <DashboardRedesign
            analytics={analytics}
            sections={visibleSections}
            filters={filters}
            activeFilter={activeFilter}
            onFilterChange={setActiveFilter}
            analyticsLoading={loading}
            loading={loading}
            isError={isError && !data}
            isStale={isError && Boolean(data)}
            isAnalyticsError={false}
            isAnalyticsStale={false}
            isRetrying={isFetching}
            isRetryingAnalytics={isFetching}
            onRetry={() => { void refetch(); }}
            onRetryAnalytics={() => { void refetch(); }}
            scrollRef={scrollContainerRef}
            loadMore={false}
            loadMoreSentinel={
              hasMore ? (
                <ListLoadMoreSentinel
                  data-component="mobile_dashboard_page_content_list-card_body_load-sentinel"
                  sentinelRef={sentinelRef}
                />
              ) : null
            }
          />
        }
        detail={
          selectedClient ? (
            <ClientDetailContent
              data-component="mobile_dashboard_detail-sheet_stack_detail-page_content"
              client={selectedClient}
              activeTab={detailTab}
              notificationLogs={detailNotificationLogs}
              hasMoreNotificationLogs={hasMoreNotificationLogs}
          isNotificationLogsLoading={isNotificationLogsLoading || (isNotificationLogsPaused && !notificationLogsHasData)}
              isNotificationLogsError={isNotificationLogsError}
              isNotificationLogsRetrying={isNotificationLogsFetching}
              onRetryNotificationLogs={() => {
                void refetchNotificationLogs();
              }}
              onTabChange={setDetailTab}
              onMessage={() => handleMessage(selectedClient)}
              onIssueContract={handleIssueContract}
              onEdit={handleEdit}
              onDelete={handleDeleteRequest}
              onClientUpdated={handleClientUpdated}
            />
          ) : (
            <div
              className="detail-body"
              data-component="mobile_dashboard_detail-sheet_stack_detail-page_empty"
            />
          )
        }
      />

      <MobileTwoButtonModal
        data-component="mobile_dashboard_detail-sheet_delete-modal"
        open={deleteTargetClientId != null}
        title={t(locale, "common.delete")}
        description={`${t(locale, "clients.delete-confirm")} ${t(locale, "clients.delete-confirm-question")}`}
        cancelLabel={t(locale, "common.cancel")}
        confirmLabel={t(locale, "common.delete")}
        loading={deleteClient.isPending}
        onOpenChange={(open) => {
          if (!open && !deleteClient.isPending) {
            cancelDelete();
          }
        }}
        onCancel={cancelDelete}
        onConfirm={handleDeleteConfirm}
      />

      <ClientFormDialog
        open={formDialogOpen}
        onClose={closeFormDialog}
        client={editingClient}
      />
    </>
  );
}
