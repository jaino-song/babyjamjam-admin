"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";

import { api } from "@/lib/api/client";
import type { Client, PaginatedResponse } from "@/lib/client/types";
import { isoDateInKorea } from "@/lib/date/business-days";

import { useKoreaToday } from "./useKoreaToday";

const PAGE_SIZE = 100;
const MAX_DUE_PAGES = 50;

type DashboardDueClient = Client & { due: DashboardDueInfo };

export interface DashboardDueData {
  asOf: string;
  stats: {
    activeClients: number;
    contractsNotSent: number;
    contractsPendingSignature: number;
    upcomingThisMonth: number;
    upcomingNextMonth: number;
  };
  counts: { starting: number; ending: number; total: number };
  rows: DashboardDueClient[];
}

type DashboardDuePage = Omit<DashboardDueData, "rows"> & PaginatedResponse<DashboardDueClient>;

export const dashboardQueryKeys = {
  dueAll: () => ["dashboard", "due"] as const,
  due: (day: string) => [...dashboardQueryKeys.dueAll(), { day }] as const,
};

// Reuse the result on quick dashboard revisits to avoid extra requests and contract sync work.
export const DASHBOARD_DUE_STALE_TIME = 60_000;

async function fetchDuePage(page: number): Promise<DashboardDuePage> {
  const { data } = await api.get<DashboardDuePage>("/dashboard/due", { params: { page, limit: PAGE_SIZE } });
  return data;
}

export async function fetchDashboardDue(): Promise<DashboardDueData> {
  const firstPage = await fetchDuePage(1);
  const rows = [...firstPage.data];
  const totalPages = Math.min(firstPage.totalPages, MAX_DUE_PAGES);
  for (let page = 2; page <= totalPages; page += 1) {
    const response = await fetchDuePage(page);
    rows.push(...response.data);
  }

  const rowsById = new Map<number, DashboardDueClient>();
  for (const row of rows) {
    if (!rowsById.has(row.id)) rowsById.set(row.id, row);
  }

  return {
    asOf: firstPage.asOf,
    stats: firstPage.stats,
    counts: firstPage.counts,
    rows: [...rowsById.values()],
  };
}

export function useDashboardDue() {
  const day = isoDateInKorea(useKoreaToday());
  const { data, error, isLoading, isPaused, isError, isFetching, refetch } = useQuery({
    queryKey: dashboardQueryKeys.due(day),
    queryFn: fetchDashboardDue,
    staleTime: DASHBOARD_DUE_STALE_TIME,
    placeholderData: keepPreviousData,
  });
  return { data, error, isLoading, isPaused, isError, isFetching, refetch };
}
