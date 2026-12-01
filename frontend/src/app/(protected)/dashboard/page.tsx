"use client";

import { redirect, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  isServiceEndingWithinDueWindow,
  isServiceStartingWithinDueWindow,
} from "@babyjamjam/shared/utils/dashboard-due-window";

import {
  fetchDashboardClientPage,
  useDashboardOverview,
} from "@/hooks/useDashboardStats";
import { Client } from "@/lib/client/types";
import { normalizeIsoDate } from "@/lib/dashboard/client-due";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useKoreaToday } from "@/hooks/useKoreaToday";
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
  { icon: Calendar, valueKey: "upcomingSoon" as const, label: "3일 내 시작 예정", colorIndex: 1, counter: "건" },
  { icon: Send, valueKey: "contractsRequired" as const, label: "계약서 필요", colorIndex: 3, counter: "건" },
];

function compareByServiceDate(dateKey: "startDate" | "endDate") {
  return (a: Client, b: Client) => {
    const aDate = normalizeIsoDate(a[dateKey]) ?? "";
    const bDate = normalizeIsoDate(b[dateKey]) ?? "";
    return aDate.localeCompare(bDate) || a.id - b.id;
  };
}

export default function DashboardPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    data: overview,
    isLoading: isOverviewLoading,
    isPaused: overviewPaused,
    isError: overviewError,
    isFetching: overviewFetching,
    refetch: refetchOverview,
  } = useDashboardOverview(50);
  const overviewLoading = isOverviewLoading || (overviewPaused && overview === undefined);
  const user = useInitialUser();
  // Display-only: the built-in calendar stands in until the branch calendar loads.
  const { calendar } = useBusinessDayCalendar();
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [extraClientPages, setExtraClientPages] = useState<Client[][]>([]);
  const [isFetchingNextClients, setIsFetchingNextClients] = useState(false);
  const dashboardClientIdParam = searchParams.get("clientId");

  const dashboardClientId = useMemo(() => {
    if (!dashboardClientIdParam) {
      return null;
    }

    const numericId = Number(dashboardClientIdParam);
    return Number.isInteger(numericId) && numericId > 0 ? numericId : null;
  }, [dashboardClientIdParam]);

  const initialClientsPage = overview?.clients;

  const clients = useMemo(() => {
    const initialClients = initialClientsPage?.data ?? [];
    return [...initialClients, ...extraClientPages.flat()];
  }, [extraClientPages, initialClientsPage?.data]);

  const hasMoreClients = Boolean(
    initialClientsPage && 1 + extraClientPages.length < initialClientsPage.totalPages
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

  const fetchNextClients = useCallback(async () => {
    if (!initialClientsPage || isFetchingNextClients || !hasMoreClients) return;

    setIsFetchingNextClients(true);
    try {
      const nextPage = 2 + extraClientPages.length;
      const page = await fetchDashboardClientPage(nextPage, initialClientsPage.limit);
      setExtraClientPages((prev) => [...prev, page.data]);
    } finally {
      setIsFetchingNextClients(false);
    }
  }, [extraClientPages.length, hasMoreClients, initialClientsPage, isFetchingNextClients]);

  const refetchClients = useCallback(async () => {
    setExtraClientPages([]);
    await refetchOverview();
  }, [refetchOverview]);

  const handleSelectClient = useCallback((client: Client) => {
    setSelectedClient(client);
    updateDashboardClientQuery(client.id);
  }, [updateDashboardClientQuery]);

  const handleClearSelectedClient = useCallback(() => {
    setSelectedClient(null);
    updateDashboardClientQuery(null);
  }, [updateDashboardClientQuery]);

  useEffect(() => {
    if (!dashboardClientIdParam) {
      return;
    }

    if (dashboardClientId === null) {
      updateDashboardClientQuery(null);
      return;
    }

    const matchingClient = clients.find((client) => client.id === dashboardClientId);
    if (matchingClient) {
      setSelectedClient((current) => (
        current?.id === matchingClient.id ? current : matchingClient
      ));
      return;
    }

    if (!overviewLoading && hasMoreClients && !isFetchingNextClients) {
      void fetchNextClients();
      return;
    }

    if (!overviewLoading && !overviewError && !hasMoreClients && !isFetchingNextClients) {
      updateDashboardClientQuery(null);
    }
  }, [
    clients,
    dashboardClientId,
    dashboardClientIdParam,
    fetchNextClients,
    hasMoreClients,
    isFetchingNextClients,
    overviewError,
    overviewLoading,
    updateDashboardClientQuery,
  ]);

  const koreaToday = useKoreaToday();
  const { dueRows, startingCount, now } = useMemo(() => {
    const seenClientIds = new Set<number>();
    const starting: Client[] = [];
    const ending: Client[] = [];

    for (const client of clients) {
      if (seenClientIds.has(client.id)) continue;
      seenClientIds.add(client.id);
      if (isServiceStartingWithinDueWindow(client, koreaToday, calendar)) {
        starting.push(client);
      } else if (isServiceEndingWithinDueWindow(client, koreaToday, calendar)) {
        ending.push(client);
      }
    }

    return {
      dueRows: [
        ...starting.sort(compareByServiceDate("startDate")).map((client) => ({ client, group: "start" as const })),
        ...ending.sort(compareByServiceDate("endDate")).map((client) => ({ client, group: "end" as const })),
      ],
      startingCount: starting.length,
      now: koreaToday,
    };
  }, [calendar, clients, koreaToday]);

  const dashboardStats = useMemo(() => {
    return {
      activeClients: clients.filter((client) => client.serviceStatus === "active").length,
      upcomingSoon: startingCount,
      // Counts the same badge the clients page renders, so both surfaces agree.
      contractsRequired: clients.filter((client) => (
        client.badges?.some((badge) => badge.key === "contract_required")
      )).length,
    };
  }, [clients, startingCount]);

  const selectedClientData = useMemo(() => {
    if (!selectedClient) return null;
    const listedClient = clients.find((client) => client.id === selectedClient.id);
    if (listedClient && listedClient.bookingConfirmedAt == null && selectedClient.bookingConfirmedAt != null) {
      return { ...listedClient, bookingConfirmedAt: selectedClient.bookingConfirmedAt, serviceStatus: selectedClient.serviceStatus };
    }
    return listedClient ?? selectedClient;
  }, [clients, selectedClient]);

  const handleBookingConfirmed = useCallback((booking: Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus">) => {
    setSelectedClient((currentClient) => currentClient?.id === booking.id
      ? { ...currentClient, bookingConfirmedAt: booking.bookingConfirmedAt, serviceStatus: booking.serviceStatus }
      : currentClient);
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
          isLoading={overviewLoading}
          density="responsive-square"
          items={DASHBOARD_STAT_KEYS.map((s) => ({
            icon: s.icon,
            value: overviewError && overview === undefined ? "—" : dashboardStats[s.valueKey],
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
            {overviewError && overview !== undefined ? (
              <QueryErrorState
                dataComponent="desktop_dashboard_split_activities-panel_load-error"
                size="inline"
                title="최신 정보를 불러오지 못했습니다"
                onRetry={() => void refetchOverview()}
                isRetrying={overviewFetching}
              />
            ) : null}
            <RecentActivitiesPanel
              items={dueRows}
              calendar={calendar}
              today={now}
              isLoading={overviewLoading}
              isError={overviewError && overview === undefined}
              onRetry={() => refetchClients()}
              selectedId={selectedClientData?.id}
              onSelect={handleSelectClient}
              hasMore={hasMoreClients}
              onLoadMore={() => void fetchNextClients()}
              isFetchingMore={isFetchingNextClients}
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
                  <DropdownMenuContent align="end" className="min-w-[140px]">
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
