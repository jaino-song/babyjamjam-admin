"use client";

import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";
import { keepPreviousData, useMutationState, useQuery } from "@tanstack/react-query";
import type { Mutation, QueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { api } from "@/lib/api/client";
import type { Client, PaginatedResponse } from "@/lib/client/types";
import { isoDateInKorea } from "@/lib/date/business-days";

import { clientMutationKeys } from "./client-mutation-keys";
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
type ClientPatch = Partial<Pick<Client, "name" | "type">>;
type DashboardDueOperation = { id: number } | { id: number; patch: ClientPatch };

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
  patch: ClientPatch,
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

export function projectDashboardDue(
  data: DashboardDueData | undefined,
  operations: readonly DashboardDueOperation[],
): DashboardDueData | undefined {
  if (!data || operations.length === 0) return data;

  // Fold edits in creation order. An omitted field does not undo an earlier edit.
  const patches = new Map<number, ClientPatch>();
  const deletions = new Set<number>();
  for (const operation of operations) {
    if (!("patch" in operation)) {
      deletions.add(operation.id);
    } else {
      const { name, type } = operation.patch;
      patches.set(operation.id, {
        ...patches.get(operation.id),
        ...(name !== undefined ? { name } : {}),
        ...(type !== undefined ? { type } : {}),
      });
    }
  }

  let projected: unknown = data;
  for (const [id, patch] of patches) projected = patchClientInDashboardDue(projected, id, patch);
  for (const id of deletions) projected = removeClientFromDashboardDue(projected, id);
  // Both transforms preserve the data shape and return their input on a no-op.
  return projected as DashboardDueData;
}

export function writeConfirmedDashboardDue(
  queryClient: QueryClient,
  transform: (data: unknown) => unknown,
): void {
  for (const [key, current] of queryClient.getQueriesData({ queryKey: dashboardQueryKeys.dueAll() })) {
    const next = transform(current);
    if (!Object.is(next, current)) queryClient.setQueryData(key, next);
  }
}

// Context may change during a second pending dispatch without changing the operation.
const selectMutation = ({ mutationId, state }: Mutation) => ({
  mutationId, status: state.status, variables: state.variables,
});

function isProjectedUpdate(variables: unknown): variables is { id: number; dto: ClientPatch } {
  if (!isRecord(variables) || typeof variables.id !== "number" || !isRecord(variables.dto)) return false;
  const { name, type } = variables.dto;
  return (name !== undefined || type !== undefined)
    && (name === undefined || typeof name === "string")
    && (type === undefined || type === null || typeof type === "string");
}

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
  const { data, error, isLoading, isPaused, isError, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: dashboardQueryKeys.due(day),
    queryFn: fetchDashboardDue,
    staleTime: DASHBOARD_DUE_STALE_TIME,
    placeholderData: keepPreviousData,
  });
  const updates = useMutationState({
    filters: {
      mutationKey: clientMutationKeys.update(),
      exact: true,
      predicate: (mutation) => isProjectedUpdate(mutation.state.variables),
    },
    select: selectMutation,
  });
  const deletes = useMutationState({
    filters: {
      mutationKey: clientMutationKeys.delete(),
      exact: true,
      predicate: (mutation) => typeof mutation.state.variables === "number",
    },
    select: selectMutation,
  });
  const [seenPendingIds, setSeenPendingIds] = useState<ReadonlySet<number>>(() => new Set());
  if (isPlaceholderData) {
    // Record during render so the next render can recognize a success without waiting for an effect.
    let nextSeenPendingIds: Set<number> | undefined;
    for (const { mutationId, status } of [...updates, ...deletes]) {
      if (status === "pending" && !seenPendingIds.has(mutationId)) {
        (nextSeenPendingIds ??= new Set(seenPendingIds)).add(mutationId);
      }
    }
    if (nextSeenPendingIds) setSeenPendingIds(nextSeenPendingIds);
  } else if (seenPendingIds.size > 0) {
    setSeenPendingIds(new Set());
  }

  // A success is a fact the memoized placeholder may not contain. The current
  // key already has the confirmed write or a server answer that may be newer.
  const shouldProject = ({ mutationId, status }: ReturnType<typeof selectMutation>) =>
    status === "pending" || (isPlaceholderData && status === "success" && seenPendingIds.has(mutationId));
  const operations: DashboardDueOperation[] = [];
  for (const mutation of updates) {
    const { variables } = mutation;
    if (shouldProject(mutation) && isProjectedUpdate(variables)) {
      const { id, dto: { name, type } } = variables;
      operations.push({ id, patch: { name, type } });
    }
  }
  for (const mutation of deletes) {
    const { variables } = mutation;
    if (shouldProject(mutation) && typeof variables === "number") operations.push({ id: variables });
  }

  // Key only the applied operations. String IDs keep non-finite numbers distinct in JSON.
  const signature = JSON.stringify(operations, (key, value: unknown) => key === "id" ? String(value) : value);
  const projected = useMemo(() => {
    const appliedOperations = JSON.parse(signature, (key, value: unknown) => key === "id" ? Number(value) : value) as DashboardDueOperation[];
    return projectDashboardDue(data, appliedOperations);
  }, [data, signature]);
  return { data: projected, error, isLoading, isPaused, isError, isFetching, refetch };
}
