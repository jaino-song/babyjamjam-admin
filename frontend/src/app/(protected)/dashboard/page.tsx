"use client";

import { redirect, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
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
import type { ClientDetailUnresolvedState } from "@/components/app/clients/ClientDetailUnresolvedContent";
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

type LinkRejectionKind = "denied" | "missing";
type LinkRejection = { kind: LinkRejectionKind; dataUpdatedAt: number };
// The fresh client that lifted a rejection, with the list row (without due metadata) it outranked.
type RecoveredClient = { client: Client; listed: Client | undefined };

export default function DashboardPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // True from a list click until the router has settled every navigation that click started, even
  // when the URL (and Next's search params object) end up unchanged.
  const [navigating, startNavigation] = useTransition();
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
  // `intent` is the client (or null for "none") the user last chose while the URL still named
  // `urlClientId`; it ends when the URL moves. `via` lists the URLs of earlier clicks that were
  // replaced before they landed: only those may still pass through the URL before the intent.
  // `via` ends once the URL names the intent and the list's navigation transition has settled.
  const [selection, setSelection] = useState<{
    urlClientId: string | null;
    client: Client | null;
    intent?: number | null;
    via?: (string | null)[];
  }>({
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
  // A recovered payload is kept per client id, across selections and row moves, and holds only
  // while that client's list data is unchanged by value (not by object identity).
  const [recoveredById, setRecoveredById] = useState<ReadonlyMap<number, RecoveredClient>>(() => new Map());
  const recoveredFor = useCallback((id: number) => {
    const recovered = recoveredById.get(id);
    if (!recovered) return undefined;
    const listed = dueRows.find(({ client }) => client.id === id)?.client;
    const unchanged = recovered.listed === undefined || listed === undefined
      ? recovered.listed === listed
      : replaceEqualDeep(recovered.listed, listed) === recovered.listed;
    return unchanged ? recovered : undefined;
  }, [dueRows, recoveredById]);
  const dropRecovered = (id: number) => setRecoveredById((current) => {
    if (!current.has(id)) return current;
    const next = new Map(current);
    next.delete(id);
    return next;
  });

  // A 403/404/empty answer is kept per client id for this page instance. A rejected client is
  // looked up (and kept rejected) even if the list later shows it again.
  const [rejections, setRejections] = useState<ReadonlyMap<number, LinkRejection>>(() => new Map());
  // A click on a rejected client asks for a new lookup: once its URL is the current one, whatever
  // answer is cached then becomes the floor, and the lookup is refetched (even when re-clicked).
  // `joined`: a request without data was already running then, and the refetch joined it.
  const [reselect, setReselect] = useState<{ id: number; floored: boolean; joined: boolean } | null>(null);
  const rejectedLink = dashboardClientId !== null && rejections.has(dashboardClientId);
  const listedClientForLink = rejectedLink
    ? undefined
    : dueRows.find(({ client }) => client.id === dashboardClientId)?.client;
  const lookupId = listedClientForLink ? 0 : dashboardClientId ?? 0;
  const lookup = useClient(lookupId);
  const lookupData = lookup.data;
  const lookedUpClient = lookupId !== 0 && lookupData && typeof lookupData === "object"
    && typeof lookupData.id === "number" && lookupData.id === lookupId ? lookupData : undefined;
  const lookupStatus = (lookup.error as { response?: { status?: unknown } } | null)?.response?.status;

  // `force` issues the navigation even when the URL already names the target, to replace a pending
  // navigation to another client.
  const updateDashboardClientQuery = useCallback((clientId: number | null, force = false) => {
    const currentClientId = searchParams.get("clientId");
    if (
      !force && (
        (clientId === null && currentClientId === null) ||
        (clientId !== null && currentClientId === String(clientId))
      )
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

  // An earlier click's navigation has not reached the URL yet.
  const pendingIntent = selection.intent !== undefined
    && dashboardClientIdParam !== (selection.intent === null ? null : String(selection.intent));
  // The user's last choice (a client, or none) is held in the selection while a replaced click's
  // URL passes through; any other URL is a new link and is followed.
  const holdingChoice = selection.intent !== undefined
    && dashboardClientIdParam !== (selection.intent === null ? null : String(selection.intent))
    && (selection.via ?? []).includes(dashboardClientIdParam);
  const viaWhenReplacing = useCallback((replacing: boolean) => replacing
    ? { via: [...(selection.via ?? []), selection.intent == null ? null : String(selection.intent)] }
    : pendingIntent ? { via: selection.via } : {},
  [pendingIntent, selection.intent, selection.via]);
  // The URL names the intent and the navigations of the clicks that replaced each other have
  // settled (even if the URL never moved, so Next kept the same search params object): those
  // clicks are over, and a later link to one of them is an independent link.
  const viaSettled = selection.intent !== undefined && !pendingIntent
    && selection.via !== undefined && !navigating;
  if (viaSettled) setSelection({ ...selection, intent: undefined, via: undefined });

  const handleSelectClient = useCallback((client: Client) => {
    // A later click replaces a pending navigation to another target even when the URL names it.
    const supersedes = pendingIntent && selection.intent !== client.id;
    const rejected = rejections.has(client.id);
    // A client already rejected is not installed from its list row: whatever was open is hidden now,
    // and the client shows only after the URL reaches it and a new answer names it.
    // A recovered client keeps its fresh payload while its list data is unchanged.
    setSelection({
      urlClientId: dashboardClientIdParam,
      client: rejected ? null : recoveredFor(client.id)?.client ?? client,
      intent: supersedes || dashboardClientIdParam !== String(client.id) ? client.id : undefined,
      ...viaWhenReplacing(supersedes),
    });
    setReselect(rejected ? { id: client.id, floored: false, joined: false } : null);
    startNavigation(() => updateDashboardClientQuery(client.id, supersedes));
  }, [dashboardClientIdParam, pendingIntent, recoveredFor, rejections, selection.intent, setReselect, updateDashboardClientQuery, viaWhenReplacing]);

  const handleClearSelectedClient = useCallback(() => {
    const supersedes = pendingIntent && selection.intent !== null;
    setSelection({ urlClientId: dashboardClientIdParam, client: null, intent: null, ...viaWhenReplacing(supersedes) });
    setReselect(null);
    startNavigation(() => updateDashboardClientQuery(null, supersedes));
  }, [dashboardClientIdParam, pendingIntent, selection.intent, setReselect, updateDashboardClientQuery, viaWhenReplacing]);

  // Only a link that cannot name a client at all is dropped. A valid link stays in the URL while
  // it is pending, failed, denied or unmatched, until the user navigates somewhere else.
  const removeClientLink = dashboardClientIdParam !== null && dashboardClientId === null;

  useEffect(() => {
    if (removeClientLink) updateDashboardClientQuery(null);
  }, [removeClientLink, updateDashboardClientQuery]);

  const clientForLink = listedClientForLink ?? (lookup.isSuccess && !lookup.isPaused ? lookedUpClient : undefined);
  // Keep the detail open during URL updates initiated by the list, and remember the
  // resolved client if a later due response moves it off the loaded pages.
  const selectionMatchesLink = selection.urlClientId === dashboardClientIdParam
    || selection.client?.id === dashboardClientId || holdingChoice;
  const selectedClient = selectionMatchesLink ? selection.client : clientForLink ?? null;
  if (!holdingChoice && selection.urlClientId !== dashboardClientIdParam
    && (selectedClient || dashboardClientIdParam === null)) {
    setSelection({ urlClientId: dashboardClientIdParam, client: selectedClient });
  }

  const dashboardStats = {
    activeClients: firstPage?.stats.activeClients,
    starting: firstPage?.counts.starting,
    contractsNotSent: firstPage?.stats.contractsNotSent,
  };

  // A definite 403/404 (or an empty answer) for the requested client outranks a remembered
  // selection: the remembered client must not stand in for an answer that says it is unavailable.
  const currentRejection: LinkRejectionKind | null = lookupId === 0 ? null : lookup.isError
    ? lookupStatus === 403 ? "denied" : lookupStatus === 404 ? "missing" : null
    : lookup.isSuccess && !lookup.isFetching && !lookup.isPaused && !lookedUpClient ? "missing" : null;
  // The rejection is kept for that client id through a later error or a background fetch, and ends
  // only when a fresh answer names the client: a settled success whose update time is newer than
  // the one recorded with the rejection. A refetch that fails or is still running, a cached success
  // or another client's answer does not bring the cached client (which the rejection overruled) back.
  const answeredAt = Number.isFinite(lookup.dataUpdatedAt) ? lookup.dataUpdatedAt : 0;
  const recordedRejection = lookupId === 0 ? undefined : rejections.get(lookupId);
  const freshClientAnswer = Boolean(lookedUpClient) && lookup.isSuccess && !lookup.isFetching
    && !lookup.isPaused && !lookup.isPlaceholderData && answeredAt > (recordedRejection?.dataUpdatedAt ?? 0);
  const rejectionEnds = recordedRejection !== undefined && freshClientAnswer;
  const rememberedRejection = recordedRejection && !rejectionEnds ? recordedRejection.kind : null;
  const linkRejection = currentRejection ?? rememberedRejection;
  if (reselect && reselect.id === lookupId && (!reselect.floored || (reselect.joined && !lookup.isFetching))) {
    // The click's URL is current: an answer cached now is not new, and a lookup is started below.
    // A request without data that is already running is joined, not restarted: its answer is not
    // new either, and the lookup is started again once it settles.
    setRejections((current) => {
      const existing = current.get(lookupId);
      if (!existing || existing.dataUpdatedAt >= answeredAt) return current;
      return new Map(current).set(lookupId, { ...existing, dataUpdatedAt: answeredAt });
    });
    setReselect({ id: reselect.id, floored: true, joined: !reselect.floored && lookup.isFetching && lookupData === undefined });
  } else if (currentRejection && (!recordedRejection || recordedRejection.kind !== currentRejection
    || answeredAt > recordedRejection.dataUpdatedAt)) {
    const recordedAt = Math.max(answeredAt, recordedRejection?.dataUpdatedAt ?? 0);
    setRejections((current) => {
      const existing = current.get(lookupId);
      if (existing && existing.kind === currentRejection && existing.dataUpdatedAt >= recordedAt) return current;
      return new Map(current).set(lookupId, { kind: currentRejection, dataUpdatedAt: recordedAt });
    });
    dropRecovered(lookupId);
  } else if (rejectionEnds && !holdingChoice && !(selection.urlClientId === dashboardClientIdParam
    && selection.intent !== undefined && selection.intent !== lookupId)) {
    // A later click or clear that is still waiting for its URL is not overwritten by this answer.
    setSelection({ urlClientId: dashboardClientIdParam, client: lookedUpClient ?? null });
    if (lookedUpClient) {
      setRecoveredById((current) => new Map(current).set(lookupId, {
        client: lookedUpClient,
        listed: dueRows.find(({ client }) => client.id === lookupId)?.client,
      }));
    }
    setRejections((current) => {
      if (!current.has(lookupId)) return current;
      const next = new Map(current);
      next.delete(lookupId);
      return next;
    });
  }

  const refetchLookup = lookup.refetch;
  // Each click's reselect object refetches once, however often this effect re-runs.
  const firedReselect = useRef<typeof reselect>(null);
  useEffect(() => {
    if (!reselect?.floored || firedReselect.current === reselect) return;
    firedReselect.current = reselect;
    if (reselect.id === lookupId) void refetchLookup();
  }, [lookupId, refetchLookup, reselect]);

  // A recovered payload whose client's list data changed is retired for good.
  for (const id of recoveredById.keys()) if (!recoveredFor(id)) dropRecovered(id);

  const selectedClientData = useMemo(() => {
    // A rejection of the URL's client does not hide the choice held while that URL passes through.
    if (!selectedClient || removeClientLink || (linkRejection && !holdingChoice)) return null;
    // The fresh answer that lifted a rejection outranks the due row that predates it, until the
    // list delivers a different row for that client.
    const listedClient = dueRows.find(({ client }) => client.id === selectedClient.id)?.client;
    // With no list row there is nothing to outrank: a newer lookup answer is not masked.
    const recovered = listedClient ? recoveredFor(selectedClient.id) : undefined;
    if (recovered) return recovered.client;
    if (listedClient && listedClient.bookingConfirmedAt == null && selectedClient.bookingConfirmedAt != null) {
      return { ...listedClient, bookingConfirmedAt: selectedClient.bookingConfirmedAt, serviceStatus: selectedClient.serviceStatus };
    }
    return listedClient ?? (lookedUpClient?.id === selectedClient.id ? lookedUpClient : selectedClient);
  }, [dueRows, holdingChoice, lookedUpClient, linkRejection, recoveredFor, removeClientLink, selectedClient]);

  // What the detail area says about a requested client that is not (yet) selectable.
  let linkedClientState: ClientDetailUnresolvedState | null = null;
  if (dashboardClientId !== null && !selectedClientData) {
    if (linkRejection) {
      linkedClientState = linkRejection;
    } else if (lookup.isError) {
      linkedClientState = "error";
    } else {
      linkedClientState = "pending";
    }
  }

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
          name="desktop_dashboard" showDocumentJobs="always"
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
          compactBelowBreakpointCss
          hasSelection={!!selectedClientData || linkedClientState !== null}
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

          {selectedClientData || (linkedClientState && dashboardClientId !== null) ? (
            // One mounted frame from the first pending paint to the resolved client.
            <ClientDetailPanel
              client={selectedClientData}
              unresolved={selectedClientData || !linkedClientState || dashboardClientId === null ? undefined : {
                state: linkedClientState,
                clientId: dashboardClientId,
                onRetry: () => void lookup.refetch(),
                isRetrying: Boolean(lookup.isFetching),
              }}
              stableGeometry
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
                      disabled={!selectedClientData}
                      // Unresolved: keep the slot (same size, same DOM) but expose no trigger.
                      aria-hidden={selectedClientData ? undefined : true}
                      tabIndex={selectedClientData ? undefined : -1}
                      data-component="desktop_dashboard_client-detail_panel_menu"
                      className={selectedClientData ? "transition-none [&_svg]:size-5" : "invisible transition-none [&_svg]:size-5"}
                      aria-label="고객 상세 메뉴"
                    >
                      <MoreVertical className="w-5 h-5 text-v3-text-muted" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  {selectedClientData ? (
                    <DropdownMenuContent align="end" className="min-w-[140px]">
                      <DropdownMenuItem asChild className="gap-2">
                        <Link href={`/clients?id=${selectedClientData.id}`}>
                          <ExternalLink className="w-4 h-4" />
                          고객 상세 보기
                        </Link>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  ) : null}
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
