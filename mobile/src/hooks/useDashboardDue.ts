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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasDashboardDueRows(value: unknown): value is Pick<DashboardDueData, "rows" | "counts"> {
  return isRecord(value) && Array.isArray(value.rows) && isRecord(value.counts);
}

export function removeClientFromDashboardDue(current: unknown, id: number): unknown {
  if (!hasDashboardDueRows(current)) return current;
  const index = current.rows.findIndex((row) => row?.id === id);
  if (index === -1) return current;

  const { group } = current.rows[index].due;
  return {
    ...current,
    counts: {
      ...current.counts,
      [group]: Math.max(0, current.counts[group] - 1),
      total: Math.max(0, current.counts.total - 1),
    },
    rows: [...current.rows.slice(0, index), ...current.rows.slice(index + 1)],
  };
}

export function patchClientInDashboardDue(
  current: unknown,
  id: number,
  patch: Partial<Pick<Client, "name" | "type">>,
): unknown {
  if (!hasDashboardDueRows(current)) return current;
  const index = current.rows.findIndex((row) => row?.id === id);
  if (index === -1) return current;

  const row = current.rows[index];
  const { name, type } = patch;
  if ((name === undefined || name === row.name) && (type === undefined || type === row.type)) return current;

  const rows = [...current.rows];
  rows[index] = {
    ...row,
    ...(name !== undefined ? { name } : {}),
    ...(type !== undefined ? { type } : {}),
  };
  return { ...current, rows };
}

export const dashboardQueryKeys = {
  dueAll: () => ["dashboard", "due"] as const,
  due: (day: string) => [...dashboardQueryKeys.dueAll(), { day }] as const,
};

// Reuse the result on quick dashboard revisits to avoid extra requests and contract sync work.
export const DASHBOARD_DUE_STALE_TIME = 60_000;

async function fetchDuePage(page: number, signal?: AbortSignal): Promise<DashboardDuePage> {
  const { data } = await api.get<DashboardDuePage>("/dashboard/due", { params: { page, limit: PAGE_SIZE }, signal });
  return data;
}

export async function fetchDashboardDue({ signal }: { signal?: AbortSignal } = {}): Promise<DashboardDueData> {
  const firstPage = await fetchDuePage(1, signal);
  const rows = [...firstPage.data];
  const totalPages = Math.min(firstPage.totalPages, MAX_DUE_PAGES);
  for (let page = 2; page <= totalPages; page += 1) {
    if (signal?.aborted) throw signal.reason;
    const response = await fetchDuePage(page, signal);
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
