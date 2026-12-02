"use client";

import type { DashboardDueInfo } from "@babyjamjam/shared/utils/dashboard-due-window";
import { useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Mutation, PlaceholderDataFunction, Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { useMemo, useState, useSyncExternalStore } from "react";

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

const emptyDeletedIds: ReadonlySet<number> = new Set();
const getServerDeletedIds = () => emptyDeletedIds;

function createConfirmedDeletes() {
  let ids = emptyDeletedIds;
  const listeners = new Set<() => void>();
  return {
    add(id: number) {
      if (ids.has(id)) return;
      ids = new Set(ids).add(id);
      listeners.forEach((listener) => listener());
    },
    getSnapshot: () => ids,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const confirmedDeletes = new WeakMap<QueryClient, ReturnType<typeof createConfirmedDeletes>>();

function getConfirmedDeletes(queryClient: QueryClient) {
  let store = confirmedDeletes.get(queryClient);
  if (!store) {
    store = createConfirmedDeletes();
    confirmedDeletes.set(queryClient, store);
  }
  return store;
}

// Soft deletes are permanent and IDs aren't reused. Remember them independently
// of query and mutation GC, without making a client change look like a new GET.
export function confirmClientDeleted(queryClient: QueryClient, id: number): void {
  getConfirmedDeletes(queryClient).add(id);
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

const acknowledgedEditSources = new WeakMap<object, WeakMap<Query, number>>();
const dashboardDueRequests = new WeakMap<Query, { issued: number; answered: number }>();

function isColdInFlight(query: Query): boolean {
  return query.state.data === undefined && query.state.fetchStatus !== "idle";
}

export function acknowledgeDashboardDueEdit(queryClient: QueryClient, variables: unknown): WeakMap<Query, number> | undefined {
  if (!isProjectedUpdate(variables)) return;
  const sources = new WeakMap<Query, number>();
  // A query rebuilt after GC can repeat its key and count, but not its object identity.
  // Resetting a dashboard query would restart the count on the same object; we never reset it.
  for (const query of queryClient.getQueryCache().findAll({ queryKey: dashboardQueryKeys.dueAll() })) {
    // An in-flight first response may still contain pre-save data.
    sources.set(query, query.state.dataUpdateCount + (isColdInFlight(query) ? 1 : 0));
  }
  acknowledgedEditSources.set(variables, sources);
  return sources;
}

export function invalidateDashboardAfterClientWrite(queryClient: QueryClient, sources?: WeakMap<Query, number>): void {
  const cache = queryClient.getQueryCache();
  for (const query of cache.findAll({ queryKey: dashboardQueryKeys.dueAll() })) {
    if (!isColdInFlight(query)) continue;
    const { dataUpdateCount } = query.state;
    const issued = dashboardDueRequests.get(query)?.issued ?? 0;
    const promise = query.promise;
    if (!promise) continue;

    const exactKey = { queryKey: query.queryKey, exact: true };
    const after = () => {
      if (cache.find(exactKey) !== query) return;
      // Another write's continuation may have issued a follow-up without changing which request answered.
      const answered = dashboardDueRequests.get(query)?.answered ?? 0;
      if (query.state.dataUpdateCount <= dataUpdateCount || answered > issued) sources?.delete(query);
      // Any refetch in flight after the first request settled started after all writes that registered on it.
      void queryClient.invalidateQueries(exactKey, { cancelRefetch: false });
    };
    // Invalidation joins an active first fetch but does not wait for inactive or paused ones.
    void promise.then(after, after);
  }
  void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() });
}

const selectUpdate = (mutation: Mutation) => {
  const { status, variables } = mutation.state;
  // Read the actual mutation variables before useMutationState can share an equal object.
  const sources = status === "success" && isProjectedUpdate(variables)
    ? acknowledgedEditSources.get(variables)
    : undefined;
  return { ...selectMutation(mutation), sources };
};

function latestSuccessfulFields(updates: readonly ReturnType<typeof selectUpdate>[]) {
  const byClient = new Map<number, { name?: number; type?: number }>();
  for (const { mutationId, status, variables } of updates) {
    if (status !== "success" || !isProjectedUpdate(variables)) continue;
    const { id, dto } = variables;
    const fields = byClient.get(id) ?? {};
    if (dto.name !== undefined) fields.name = Math.max(fields.name ?? -Infinity, mutationId);
    if (dto.type !== undefined) fields.type = Math.max(fields.type ?? -Infinity, mutationId);
    byClient.set(id, fields);
  }
  return byClient;
}

// Reuse the result on quick dashboard revisits to avoid extra requests and contract sync work.
export const DASHBOARD_DUE_STALE_TIME = 60_000;

async function fetchDuePage(page: number, signal?: AbortSignal, onSend?: () => void): Promise<DashboardDuePage> {
  const config = { params: { page, limit: PAGE_SIZE }, signal };
  // Axios runs request transforms once per actual send, including the client's replays.
  const { data } = await api.get<DashboardDuePage>("/dashboard/due", onSend ? {
    ...config,
    transformRequest: [(body: unknown) => {
      onSend();
      return body;
    }],
  } : config);
  return data;
}

export async function fetchDashboardDue({
  signal, client, queryKey,
}: { signal?: AbortSignal; client?: QueryClient; queryKey?: QueryKey } = {}): Promise<DashboardDueData> {
  const query = client && queryKey ? client.getQueryCache().find({ queryKey, exact: true }) : undefined;
  let requests = query && dashboardDueRequests.get(query);
  if (query && !requests) {
    requests = { issued: 0, answered: 0 };
    dashboardDueRequests.set(query, requests);
  }
  let ordinal = requests ? ++requests.issued : 0;

  let firstPageSends = 0;
  const onSend = requests ? () => {
    if (++firstPageSends > 1) ordinal = ++requests.issued;
  } : undefined;
  const firstPage = await fetchDuePage(1, signal, onSend);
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

  if (requests) requests.answered = Math.max(requests.answered, ordinal);
  return {
    asOf: firstPage.asOf,
    stats: firstPage.stats,
    counts: firstPage.counts,
    rows: [...rowsById.values()],
  };
}

type DisplayedSource = { query: Query; dataUpdateCount: number };
type DuePlaceholder = PlaceholderDataFunction<DashboardDueData, Error, DashboardDueData, ReturnType<typeof dashboardQueryKeys.due>>;

function createPlaceholderCapture() {
  let capture: (DisplayedSource & { data: DashboardDueData }) | undefined;
  const placeholderData: DuePlaceholder = (previousData, previousQuery) => {
    // useQuery doesn't expose the placeholder's source. Pair it with the snapshot
    // TanStack reads here, not with the snapshot React last rendered.
    // Equal-payload landings reuse the data object at a new count, so each observer
    // needs its own capture. A stable callback lets TanStack reuse both together.
    // Erase the callback's data/key generics as QueryCache does. Only identity
    // is used for the lookup, never the query's typed operations.
    capture = previousData && previousQuery
      ? { data: previousData, query: previousQuery as unknown as Query, dataUpdateCount: previousQuery.state.dataUpdateCount }
      : undefined;
    return previousData;
  };
  return {
    placeholderData,
    sourceFor: (data: DashboardDueData | undefined) => capture?.data === data ? capture : undefined,
  };
}

export function useDashboardDue() {
  const queryClient = useQueryClient();
  const day = isoDateInKorea(useKoreaToday());
  const queryKey = dashboardQueryKeys.due(day);
  const [placeholder] = useState(createPlaceholderCapture);
  const { data, error, isLoading, isPaused, isError, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey,
    queryFn: fetchDashboardDue,
    staleTime: DASHBOARD_DUE_STALE_TIME,
    placeholderData: placeholder.placeholderData,
  });
  // The own result and its count are both read from the live query in this render.
  const ownQuery = data && !isPlaceholderData ? queryClient.getQueryCache().find({ queryKey, exact: true }) : undefined;
  const displayedSource = isPlaceholderData ? placeholder.sourceFor(data)
    : ownQuery && { query: ownQuery, dataUpdateCount: ownQuery.state.dataUpdateCount };
  const updates = useMutationState({
    filters: {
      mutationKey: clientMutationKeys.update(),
      exact: true,
      predicate: (mutation) => isProjectedUpdate(mutation.state.variables),
    },
    select: selectUpdate,
  });
  const deletes = useMutationState({
    filters: {
      mutationKey: clientMutationKeys.delete(),
      exact: true,
      predicate: (mutation) => typeof mutation.state.variables === "number",
    },
    select: selectMutation,
  });
  const deleteStore = getConfirmedDeletes(queryClient);
  const confirmedIds = useSyncExternalStore(deleteStore.subscribe, deleteStore.getSnapshot, getServerDeletedIds);

  const operations: DashboardDueOperation[] = [];
  const latestSuccessByClient = useMemo(() => latestSuccessfulFields(updates), [updates]);
  for (const { mutationId, status, variables, sources } of updates) {
    // onSuccess records the count before a post-commit request can land. Counts
    // only grow, so equality identifies the acknowledgement snapshot regardless
    // of whether React rendered any snapshot or the pending mutation.
    const applyEdit = status === "pending" || (
      status === "success" && displayedSource !== undefined
      && sources?.get(displayedSource.query) === displayedSource.dataUpdateCount
    );
    if (applyEdit && isProjectedUpdate(variables)) {
      const { id, dto } = variables;
      const latest = latestSuccessByClient.get(id);
      // Once the server acknowledges a later edit, replaying an older value for
      // that field is a mistake. The reconciliation fetch settles the final value.
      const name = (latest?.name ?? -Infinity) > mutationId ? undefined : dto.name;
      const type = (latest?.type ?? -Infinity) > mutationId ? undefined : dto.type;
      if (name !== undefined || type !== undefined) operations.push({ id, patch: { name, type } });
    }
  }

  const pendingIds = new Set<number>();
  for (const { status, variables } of deletes) {
    if (status === "pending" && typeof variables === "number") pendingIds.add(variables);
  }
  // Keep the operation list stable across confirmation and ignore absent IDs,
  // so recording a deletion that is already reflected in the fetch is a no-op.
  if (data && (pendingIds.size || confirmedIds.size)) {
    for (const { id } of data.rows) {
      if (pendingIds.has(id) || confirmedIds.has(id)) operations.push({ id });
    }
  }

  // Key only the applied operations. String IDs keep non-finite numbers distinct in JSON.
  const signature = JSON.stringify(operations, (key, value: unknown) => key === "id" ? String(value) : value);
  const projected = useMemo(() => {
    const appliedOperations = JSON.parse(signature, (key, value: unknown) => key === "id" ? Number(value) : value) as DashboardDueOperation[];
    return projectDashboardDue(data, appliedOperations);
  }, [data, signature]);
  return { data: projected, error, isLoading, isPaused, isError, isFetching, refetch };
}
