import { useMutationState, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { clientMutationKeys } from "./dashboard-due-keys";
import {
  isProjectedUpdate,
  selectClientMutation,
  selectDashboardDueUpdate,
  useConfirmedDeletedIds,
  type ClientPatch,
  type DisplayedDueSource,
} from "./dashboard-due-mutations";
import type { DashboardDue } from "./useDashboardStats";

type DashboardDueOperation = { id: number } | { id: number; patch: ClientPatch };

function projectDashboardDue(
  data: InfiniteData<DashboardDue> | undefined,
  operations: readonly DashboardDueOperation[],
): InfiniteData<DashboardDue> | undefined {
  if (!data || operations.length === 0) return data;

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

  const counted = new Set<number>();
  const removedByGroup = { starting: 0, ending: 0 };
  const rowsByPage = data.pages.map((page) => {
    let changed = false;
    const rows = page.data.flatMap((row) => {
      if (deletions.has(row.id)) {
        if (!counted.has(row.id)) {
          counted.add(row.id);
          removedByGroup[row.due.group]++;
        }
        changed = true;
        return [];
      }
      const { name, type } = patches.get(row.id) ?? {};
      if ((name === undefined || name === row.name) && (type === undefined || type === row.type)) return [row];
      changed = true;
      return [{
        ...row,
        ...(name !== undefined ? { name } : {}),
        ...(type !== undefined ? { type } : {}),
      }];
    });
    return changed ? rows : page.data;
  });

  // Like the page, use the first page's summary. Count duplicate IDs only once.
  const firstCounts = data.pages[0]?.counts;
  const counts = counted.size && firstCounts ? {
    starting: Math.max(0, firstCounts.starting - removedByGroup.starting),
    ending: Math.max(0, firstCounts.ending - removedByGroup.ending),
    total: Math.max(0, firstCounts.total - counted.size),
  } : undefined;

  let changed = false;
  const pages = data.pages.map((page, index) => {
    const rows = rowsByPage[index];
    const nextCounts = counts ?? page.counts;
    const total = counted.size ? Math.max(0, page.total - counted.size) : page.total;
    if (rows === page.data && total === page.total && nextCounts.total === page.counts.total
      && nextCounts.starting === page.counts.starting && nextCounts.ending === page.counts.ending) return page;
    changed = true;
    return { ...page, data: rows, counts: nextCounts, total };
  });
  return changed ? { ...data, pages } : data;
}

function latestSuccessfulFields(updates: readonly ReturnType<typeof selectDashboardDueUpdate>[]) {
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

export function useDashboardDueProjection(
  queryClient: QueryClient,
  data: InfiniteData<DashboardDue> | undefined,
  displayedSource: DisplayedDueSource | undefined,
) {
  const updates = useMutationState({
    filters: {
      mutationKey: clientMutationKeys.update(),
      exact: true,
      predicate: (mutation) => isProjectedUpdate(mutation.state.variables),
    },
    select: selectDashboardDueUpdate,
  }, queryClient);
  const deletes = useMutationState({
    filters: {
      mutationKey: clientMutationKeys.delete(),
      exact: true,
      predicate: (mutation) => typeof mutation.state.variables === "number",
    },
    select: selectClientMutation,
  }, queryClient);
  const confirmedIds = useConfirmedDeletedIds(queryClient);

  const operations: DashboardDueOperation[] = [];
  const latestSuccessByClient = useMemo(() => latestSuccessfulFields(updates), [updates]);
  for (const { mutationId, status, variables, sources } of updates) {
    const acknowledgedCount = displayedSource && sources?.get(displayedSource.query);
    // A frozen placeholder may predate the live source's count at acknowledgement.
    const applyEdit = status === "pending" || (
      status === "success" && displayedSource !== undefined && acknowledgedCount !== undefined
      && (displayedSource.isPlaceholderData
        ? displayedSource.dataUpdateCount <= acknowledgedCount
        : displayedSource.dataUpdateCount === acknowledgedCount)
    );
    if (applyEdit && isProjectedUpdate(variables)) {
      const { id, dto } = variables;
      const latest = latestSuccessByClient.get(id);
      // Never replay a field that the server acknowledged for a later edit.
      const name = (latest?.name ?? -Infinity) > mutationId ? undefined : dto.name;
      const type = (latest?.type ?? -Infinity) > mutationId ? undefined : dto.type;
      if (name !== undefined || type !== undefined) operations.push({ id, patch: { name, type } });
    }
  }

  const pendingIds = new Set<number>();
  for (const { status, variables } of deletes) {
    if (status === "pending" && typeof variables === "number") pendingIds.add(variables);
  }
  // Keep the operation list stable across confirmation and ignore absent IDs.
  if (data && (pendingIds.size || confirmedIds.size)) {
    const scheduled = new Set<number>();
    for (const page of data.pages) {
      for (const { id } of page.data) {
        if (!scheduled.has(id) && (pendingIds.has(id) || confirmedIds.has(id))) {
          scheduled.add(id);
          operations.push({ id });
        }
      }
    }
  }

  // Key only the applied operations. String IDs keep non-finite numbers distinct in JSON.
  const signature = JSON.stringify(operations, (key, value: unknown) => key === "id" ? String(value) : value);
  return useMemo(() => {
    const applied = JSON.parse(signature, (key, value: unknown) => key === "id" ? Number(value) : value) as DashboardDueOperation[];
    return projectDashboardDue(data, applied);
  }, [data, signature]);
}
