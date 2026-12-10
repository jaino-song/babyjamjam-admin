"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, PlaceholderDataFunction, Query } from "@tanstack/react-query";
import { useState } from "react";

import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";

import { isBranchContextAligned } from "@/features/system-templates/branch-context";

import { api } from "@/lib/api/client";
import type { Client, PaginatedResponse } from "@/lib/client/types";

import { dashboardQueryKeys } from "./dashboard-due-keys";
import { trackDashboardDueRequest, type DisplayedDueSource } from "./dashboard-due-mutations";
import { useDashboardDueProjection } from "./dashboard-due-projection";

export { dashboardQueryKeys } from "./dashboard-due-keys";

export interface DashboardStats {
  activeClients: number;
  contractsNotSent: number;
  contractsPendingSignature: number;
  upcomingThisMonth: number;
  upcomingNextMonth: number;
}

export interface DashboardDue extends PaginatedResponse<Client & { due: DashboardDueInfo }> {
  asOf: string;
  windowBusinessDays: number;
  stats: DashboardStats;
  counts: { starting: number; ending: number; total: number };
}

async function fetchDashboardStats(): Promise<DashboardStats> {
  const response = await fetch("/api/clients/stats");
  if (!response.ok) {
    throw new Error(`Failed to fetch dashboard stats: ${response.status}`);
  }
  return response.json();
}

export function useDashboardStats(options: { branchId?: string | null; enabled?: boolean } = {}) {
  const scoped = options.branchId !== undefined;
  const ready = options.enabled !== false && (!scoped || isBranchContextAligned(options.branchId ?? null));
  const query = useQuery<DashboardStats>({
    queryKey: dashboardQueryKeys.stats(options.branchId),
    queryFn: () => {
      if (options.enabled === false || (scoped && !isBranchContextAligned(options.branchId ?? null))) {
        throw new Error("Branch selection required");
      }
      return fetchDashboardStats();
    },
    enabled: ready,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
  return { ...query, data: ready ? query.data : undefined };
}

type DuePages = InfiniteData<DashboardDue>;
type DuePlaceholder = PlaceholderDataFunction<DuePages, Error, DuePages, ReturnType<typeof dashboardQueryKeys.due>>;

function createPlaceholderCapture() {
  let capture: (DisplayedDueSource & { data: DuePages }) | undefined;
  const placeholderData: DuePlaceholder = (previousData, previousQuery) => {
    // Equal-payload fetches can reuse a data object at a new count. Capture the
    // source per observer and retain it when TanStack reuses the placeholder.
    // Erase the query generics as QueryCache does, since only its identity is used.
    capture = previousData && previousQuery
      ? {
        data: previousData,
        query: previousQuery as unknown as Query,
        dataUpdateCount: previousQuery.state.dataUpdateCount,
        isPlaceholderData: true,
      }
      : undefined;
    return previousData;
  };
  return {
    placeholderData,
    sourceFor: (data: DuePages | undefined) => capture?.data === data ? capture : undefined,
  };
}

export function useDashboardDue(day: string) {
  const limit = 50;
  const queryClient = useQueryClient();
  const queryKey = dashboardQueryKeys.due(limit, day);
  const [placeholder] = useState(createPlaceholderCapture);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, queryKey }) => {
      const request = trackDashboardDueRequest(queryClient, queryKey);
      const { data } = await api.get<DashboardDue>("/dashboard/due", {
        params: { page: pageParam, limit },
        // Axios runs request transforms once per actual send, including the client's replays.
        transformRequest: [(body: unknown) => {
          request.sent();
          return body;
        }],
      });
      request.answered();
      return data;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
    placeholderData: placeholder.placeholderData,
    staleTime: 5 * 60 * 1000,
  });
  const { data, isPlaceholderData } = query;
  const ownQuery = data && !isPlaceholderData ? queryClient.getQueryCache().find({ queryKey, exact: true }) : undefined;
  const displayedSource = isPlaceholderData ? placeholder.sourceFor(data)
    : ownQuery && { query: ownQuery, dataUpdateCount: ownQuery.state.dataUpdateCount, isPlaceholderData: false };
  const projected = useDashboardDueProjection(queryClient, data, displayedSource);
  return { ...query, data: projected };
}
