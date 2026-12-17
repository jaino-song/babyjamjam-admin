"use client";

import { redirect, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";

import { useClient } from "@/hooks/useClients";
import { useDashboardDue } from "@/hooks/useDashboardStats";
import { useKoreaToday } from "@/hooks/useKoreaToday";
import type { Client } from "@/lib/client/types";
import { isoDateInKorea } from "@/lib/date/business-days";
import { useInitialUser } from "@/providers/UserProvider";
import {
  StatsBar,
  SplitLayout,
  DetailEmptyState,
  DetailPanel,
  RecentActivitiesPanel,
} from "@/components/app/v3";
import { ClientDetailPanel } from "@/components/app/clients/ClientDetailPanel";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import {
  Users,
  Calendar,
  Send,
  MoreVertical,
  ExternalLink,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Block } from "@/components/app/v3/Block";

const DASHBOARD_STAT_KEYS = [
  { icon: Users, valueKey: "activeClients" as const, label: "서비스 진행 중", colorIndex: 0, counter: "명" },
  { icon: Calendar, valueKey: "starting" as const, label: "3일 내 시작 예정", colorIndex: 1, counter: "건" },
  { icon: Send, valueKey: "contractsNotSent" as const, label: "계약서 필요", colorIndex: 3, counter: "건" },
];

export default function DashboardPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const day = isoDateInKorea(useKoreaToday());
  const {
    data,
    isLoading,
    isPaused,
    isError,
    isFetching,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = useDashboardDue(day);
  const firstPage = data?.pages[0];
  const dashboardLoading = !firstPage && (isLoading || isPaused);
  const user = useInitialUser();
  const [selection, setSelection] = useState<{ urlClientId: string | null; client: Client | null }>({
    urlClientId: null,
    client: null,
  });
  const dashboardClientIdParam = searchParams.get("clientId");
  const numericId = Number(dashboardClientIdParam);
  const dashboardClientId = Number.isInteger(numericId) && numericId > 0 ? numericId : null;

  const dueRows = useMemo(() => {
    const rows = new Map<number, { client: Client; due: DashboardDueInfo }>();
    for (const page of data?.pages ?? []) {
      for (const { due, ...client } of page.data) {
        if (!rows.has(client.id)) rows.set(client.id, { client, due });
      }
    }
    return [...rows.values()];
  }, [data?.pages]);

  const listedClientForLink = dueRows.find(({ client }) => client.id === dashboardClientId)?.client;
  const lookupId = listedClientForLink ? 0 : dashboardClientId ?? 0;
  const lookup = useClient(lookupId);
  const lookupData = lookup.data;
  const lookedUpClient = lookupId !== 0 && lookupData && typeof lookupData === "object"
    && typeof lookupData.id === "number" && lookupData.id === lookupId ? lookupData : undefined;
  const lookupStatus = (lookup.error as { response?: { status?: unknown } } | null)?.response?.status;
  const lookupUnavailable = !lookup.isFetching && !lookup.isPaused && (
    (lookup.isSuccess && !lookedUpClient) ||
    (lookup.isError && (lookupStatus === 404 || lookupStatus === 403))
  );

  const updateDashboardClientQuery = useCallback((clientId: number | null) => {
    const currentClientId = searchParams.get("clientId");
    if (
      (clientId === null && currentClientId === null) ||
      (clientId !== null && currentClientId === String(clientId))
    ) {
      return;
    }

    const params = new URLSearchParams(searchParams.toString());
    if (clientId === null) {
      params.delete("clientId");
    } else {
      params.set("clientId", String(clientId));
    }

    const nextQuery = params.toString();
    router.replace(nextQuery ? `/dashboard?${nextQuery}` : "/dashboard", { scroll: false });
  }, [router, searchParams]);

  const [loadMoreRequest, setLoadMoreRequest] = useState<{
    day: string;
    promise: ReturnType<typeof fetchNextPage>;
  }>();
  const pendingLoadMore = loadMoreRequest?.day === day ? loadMoreRequest?.promise : undefined;
  const loadMore = useCallback(() => {
    setLoadMoreRequest({ day, promise: fetchNextPage({ cancelRefetch: false }) });
  }, [day, fetchNextPage]);
  const retry = useCallback(() => void refetch(), [refetch]);

  useEffect(() => {
    const promise = loadMoreRequest?.promise;
    if (!promise) return;
    // Let the sentinel disarm for a render even when Query batches fetch state changes.
    void promise.then(() => {
      setLoadMoreRequest((current) => current === loadMoreRequest ? undefined : current);
    });
  }, [loadMoreRequest]);

  const handleSelectClient = useCallback((client: Client) => {
    setSelection({ urlClientId: dashboardClientIdParam, client });
    updateDashboardClientQuery(client.id);
  }, [dashboardClientIdParam, updateDashboardClientQuery]);

  const handleClearSelectedClient = useCallback(() => {
    setSelection({ urlClientId: dashboardClientIdParam, client: null });
    updateDashboardClientQuery(null);
  }, [dashboardClientIdParam, updateDashboardClientQuery]);

  const removeClientLink = dashboardClientIdParam !== null
    && (dashboardClientId === null || (!listedClientForLink && lookupUnavailable));

  useEffect(() => {
    if (removeClientLink) updateDashboardClientQuery(null);
  }, [removeClientLink, updateDashboardClientQuery]);

  const clientForLink = listedClientForLink ?? (lookup.isSuccess && !lookup.isPaused ? lookedUpClient : undefined);
  // Keep the detail open during URL updates initiated by the list, and remember the
  // resolved client if a later due response moves it off the loaded pages.
  const selectionMatchesLink = selection.urlClientId === dashboardClientIdParam || selection.client?.id === dashboardClientId;
  const selectedClient = selectionMatchesLink ? selection.client : clientForLink ?? null;
  if (selection.urlClientId !== dashboardClientIdParam && (selectedClient || dashboardClientIdParam === null)) {
    setSelection({ urlClientId: dashboardClientIdParam, client: selectedClient });
  }

  const dashboardStats = {
    activeClients: firstPage?.stats.activeClients,
    starting: firstPage?.counts.starting,
    contractsNotSent: firstPage?.stats.contractsNotSent,
  };

  const selectedClientData = useMemo(() => {
    if (!selectedClient || removeClientLink) return null;
    const listedClient = dueRows.find(({ client }) => client.id === selectedClient.id)?.client;
    if (listedClient && listedClient.bookingConfirmedAt == null && selectedClient.bookingConfirmedAt != null) {
      return { ...listedClient, bookingConfirmedAt: selectedClient.bookingConfirmedAt, serviceStatus: selectedClient.serviceStatus };
    }
    return listedClient ?? (lookedUpClient?.id === selectedClient.id ? lookedUpClient : selectedClient);
  }, [dueRows, lookedUpClient, removeClientLink, selectedClient]);

  const handleBookingConfirmed = useCallback((booking: Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus">) => {
    setSelection((current) => current.client?.id === booking.id
      ? { ...current, client: { ...current.client, bookingConfirmedAt: booking.bookingConfirmedAt, serviceStatus: booking.serviceStatus } }
      : current);
  }, []);

  if (!user) {
    redirect("/logout");
  }

  return (
    <section
      data-component="desktop_dashboard_page"
      className="flex flex-col gap-4 h-[calc(100dvh-11rem)] md:h-[calc(100dvh-4rem)]"
    >
      <h1 className="sr-only">대시보드</h1>
      <Block name="desktop_dashboard_stats" className="shrink-0">
        <StatsBar
          name="desktop_dashboard" showDocumentJobs="whenActive"
          isLoading={dashboardLoading}
          density="responsive-square"
          items={DASHBOARD_STAT_KEYS.map((s) => ({
            icon: s.icon,
            value: dashboardStats[s.valueKey] ?? "—",
            label: s.label,
            counter: s.counter,
            colorIndex: s.colorIndex,
          }))}
        />
      </Block>

      <Block
        name="desktop_dashboard_split"
        className="flex-1 min-h-0"
      >
        <SplitLayout data-component="desktop_dashboard_split-layout"
          hasSelection={!!selectedClientData}
          onBack={handleClearSelectedClient}
        >
          <Block
            name="desktop_dashboard_split_activities-panel"
            data-slot="activities-panel"
            className="h-full min-h-0 flex flex-col"
          >
            {isError && firstPage ? (
              <QueryErrorState
                dataComponent="desktop_dashboard_split_activities-panel_load-error"
                size="inline"
                title="최신 정보를 불러오지 못했습니다"
                onRetry={retry}
                isRetrying={isFetching}
              />
            ) : null}
            <RecentActivitiesPanel
              items={dueRows}
              asOf={firstPage?.asOf ?? ""}
              isLoading={dashboardLoading}
              isError={isError && !firstPage}
              onRetry={retry}
              selectedId={selectedClientData?.id}
              onSelect={handleSelectClient}
              hasMore={hasNextPage && !isError && !pendingLoadMore}
              onLoadMore={loadMore}
              isFetchingMore={isFetchingNextPage}
            />
          </Block>

          {selectedClientData ? (
            <ClientDetailPanel
              client={selectedClientData}
              dataComponentPrefix="desktop_dashboard_client-detail_panel"
              messageHistoryDataComponentPrefix="desktop_dashboard_client-detail_panel_message-history"
              idPrefix="dashboard-client-detail"
              tabsAriaLabel="고객 상세 정보"
              onBookingConfirmed={handleBookingConfirmed}
              trailing={
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      data-component="desktop_dashboard_client-detail_panel_menu"
                      className="[&_svg]:size-5"
                      aria-label="고객 상세 메뉴"
                    >
                      <MoreVertical className="w-5 h-5 text-v3-text-muted" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[calc(140px*var(--glint-ui-scale,1))]">
                    <DropdownMenuItem asChild className="gap-2">
                      <Link href={`/clients?id=${selectedClientData.id}`}>
                        <ExternalLink className="w-4 h-4" />
                        고객 상세 보기
                      </Link>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            />
          ) : (
            <DetailPanel data-component="desktop_dashboard_split-layout_detail-panel"
              emptyState={
                <DetailEmptyState
                  message="항목을 선택하면 상세 정보가 표시됩니다"
                />
              }
            >
              {null}
            </DetailPanel>
          )}
        </SplitLayout>
      </Block>
    </section>
  );
}
