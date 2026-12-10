import type { Mutation, Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import type { Client } from "@/lib/client/types";

import { dashboardQueryKeys } from "./dashboard-due-keys";

export type ClientPatch = Partial<Pick<Client, "name" | "type">>;
export type DisplayedDueSource = { query: Query; dataUpdateCount: number; isPlaceholderData: boolean };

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

// Soft deletes are permanent and IDs are not reused, even across authority resets.
export function confirmClientDeleted(queryClient: QueryClient, id: number): void {
  getConfirmedDeletes(queryClient).add(id);
}

export function useConfirmedDeletedIds(queryClient: QueryClient) {
  const store = getConfirmedDeletes(queryClient);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, getServerDeletedIds);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isProjectedUpdate(variables: unknown): variables is { id: number; dto: ClientPatch } {
  if (!isRecord(variables) || typeof variables.id !== "number" || !isRecord(variables.dto)) return false;
  const { name, type } = variables.dto;
  return (name !== undefined || type !== undefined)
    && (name === undefined || typeof name === "string")
    && (type === undefined || type === null || typeof type === "string");
}

const acknowledgedEditSources = new WeakMap<object, WeakMap<Query, number>>();
const dueRequests = new WeakMap<Query, { issued: number; answered: number }>();

export function trackDashboardDueRequest(queryClient: QueryClient, queryKey: QueryKey): { sent: () => void; answered: () => void } {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (!query) return { sent: () => {}, answered: () => {} };
  let requests = dueRequests.get(query);
  if (!requests) {
    requests = { issued: 0, answered: 0 };
    dueRequests.set(query, requests);
  }
  let ordinal = ++requests.issued;
  let sends = 0;
  return {
    sent: () => {
      if (++sends > 1) ordinal = ++requests.issued;
    },
    answered: () => { requests.answered = ordinal; },
  };
}

function isColdInFlight(query: Query): boolean {
  return query.state.data === undefined && query.state.fetchStatus !== "idle";
}

export function acknowledgeDashboardDueEdit(queryClient: QueryClient, variables: unknown): WeakMap<Query, number> | undefined {
  if (!isProjectedUpdate(variables)) return;
  const sources = new WeakMap<Query, number>();
  // A query rebuilt after GC can repeat its key and count, but not its identity.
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
    const promise = query.promise;
    if (!promise) continue;
    const issued = dueRequests.get(query)?.issued ?? 0;
    const exactKey = { queryKey: query.queryKey, exact: true };
    const after = () => {
      if (cache.find(exactKey) !== query) return;
      // An earlier continuation can already have issued a follow-up, but it has not answered yet.
      const answered = dueRequests.get(query)?.answered ?? 0;
      if (query.state.dataUpdateCount <= dataUpdateCount || answered > issued) sources?.delete(query);
      // The captured fetch settled after these writes were acknowledged, so any in-flight refetch covers them all.
      void queryClient.invalidateQueries(exactKey, { cancelRefetch: false });
    };
    // The overview invalidation joins an active first fetch but does not wait for inactive or paused ones.
    void promise.then(after, after);
  }
  void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
}

// A second pending dispatch may add context but doesn't change the operation.
export const selectClientMutation = ({ mutationId, state }: Mutation) => ({
  mutationId, status: state.status, variables: state.variables,
});

export const selectDashboardDueUpdate = (mutation: Mutation) => {
  const { status, variables } = mutation.state;
  // Read the original variables before useMutationState can share an equal object.
  const sources = status === "success" && isProjectedUpdate(variables)
    ? acknowledgedEditSources.get(variables)
    : undefined;
  return { ...selectClientMutation(mutation), sources };
};
