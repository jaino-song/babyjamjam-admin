"use client";

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";

import { isBranchContextAligned } from "@/features/system-templates/branch-context";

import { api } from "@/lib/api/client";
import type { Client, PaginatedResponse } from "@/lib/client/types";
import { isoDateInKorea } from "@/lib/date/business-days";
import { useKoreaToday } from "./useKoreaToday";

export interface DashboardStats {
  activeClients: number;
  contractsNotSent: number;
  contractsPendingSignature: number;
  upcomingThisMonth: number;
  upcomingNextMonth: number;
}

export const dashboardQueryKeys = {
  stats: (branchId?: string | null) => branchId === undefined
    ? ["dashboard", "stats"] as const
    : ["dashboard", "stats", { branchId }] as const,
  overview: (limit: number) => ["dashboard", "overview", { limit }] as const,
  due: (limit: number, day: string) => ["dashboard", "overview", "due", { limit, day }] as const,
  /** Prefix for overview and due queries. */
  overviewAll: () => ["dashboard", "overview"] as const,
};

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

export function useDashboardDue() {
  const day = isoDateInKorea(useKoreaToday());
  const limit = 50;

  const query = useInfiniteQuery({
    queryKey: dashboardQueryKeys.due(limit, day),
    queryFn: async ({ pageParam }) => {
      const { data } = await api.get<DashboardDue>("/dashboard/due", {
        params: { page: pageParam, limit },
      });
      return data;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60 * 1000,
  });

  const { fetchNextPage: fetchQueryNextPage } = query;
  const fetchNextPage = useCallback(
    () => fetchQueryNextPage({ cancelRefetch: false }),
    [fetchQueryNextPage],
  );

  return { ...query, fetchNextPage };
}
